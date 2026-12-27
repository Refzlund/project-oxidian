import type { FileFacts } from '@oxidian/protocol';
import type { FilterVault } from './bases/links';
import type { Meter } from './bases/work';
import { leftOf, type BinOp, type Expr } from './expr';

/** A file as filters see it: its path and the facts read out of it. */
export interface FilterFile {
	path: string;
	facts: FileFacts;
	size?: number;
	mtime?: number;
	/**
	 * Lenient only: the server can't trust this note's facts (it couldn't read them, and `facts` is then empty; or
	 * an older reader read them), so its properties, tags and links are unknown: every leaf reading them is unsure,
	 * and only its path and what follows from it (`file.name`, `file.folder`, `file.inFolder(…)`…) are answered.
	 * For the file a filter is matched against, and for one a link leads to.
	 */
	unread?: boolean;
	/**
	 * Lenient only: the note's text, read when a filter asks about its links, to tell whether `facts.links` and
	 * `facts.embeds` are the ones Obsidian reads (bases/note-facts.ts). Absent: a note's links are unsure.
	 */
	text?: () => string;
}

export interface EvalContext {
	/** Now, in milliseconds. */
	now?: number;
	/** Minutes to add to UTC for the person's time zone (Europe/Copenhagen in winter: 60). */
	zoneOffset?: number;
	/** The file a subscription or view is about (`this`): for a lenient match, the base the view belongs to. */
	this?: FilterFile;
	/**
	 * Lenient only: minutes ahead of UTC at an instant in the person's time zone, daylight saving included (from
	 * an IANA zone). Absent: `zoneOffset` all year.
	 */
	offsetAt?: (instant: number) => number;
	/**
	 * Lenient only: the vault as the reader sees it, for links, `file()` and other files' fields. Every file it
	 * answers with must be one the reader may see (see FilterVault). Absent: following a link is unsure.
	 */
	vault?: FilterVault;
	/** Lenient only: the base's `formulas:` (name → formula text). Absent: `formula.…` is unsure. */
	formulas?: Readonly<Record<string, unknown>>;
	/**
	 * Lenient only: work shared by a batch of matches (one subscription over the vault), charged on top of each
	 * match's own budget (`FILE_WORK`); once spent, every leaf left is unsure. Absent: each match is bounded alone.
	 */
	work?: Meter;
}

/**
 * The `file.…` fields filters can read, as Obsidian's Bases names them (Obsidian 1.15 also has `ctime` and
 * `backlinks`, which the server can't read: it has no creation time, and no index of who links where).
 */
export const FILE_FIELDS: ReadonlySet<string> = new Set([
	'file',
	'name',
	'basename',
	'fullname',
	'path',
	'folder',
	'ext',
	'size',
	'mtime',
	'tags',
	'links',
	'embeds',
	'properties'
]);

/** A date or date-time, as milliseconds of local wall-clock time (so a date with no time is local midnight). */
interface DateValue {
	date: number;
}
type Value = string | number | boolean | null | DateValue | Value[] | FileValue;
interface FileValue {
	file: FilterFile;
}

export class FilterEvalError extends Error {}

const DAY = 86_400_000;
const isDate = (v: Value): v is DateValue => typeof v === 'object' && v !== null && !Array.isArray(v) && 'date' in v;
const isFile = (v: Value): v is FileValue => typeof v === 'object' && v !== null && !Array.isArray(v) && 'file' in v;

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const stripExt = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name);
const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const extOf = (path: string) => {
	const n = baseName(path);
	return n.lastIndexOf('.') > 0 ? n.slice(n.lastIndexOf('.') + 1) : '';
};

/** "2026-12-09", "2026-12-09T10:30", "2026-12-09 10:30:00" → local wall-clock milliseconds. */
export function parseDate(text: string): number | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text.trim());
	if (!m) return null;
	return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
}

function addDuration(date: number, text: string, sign: 1 | -1): number {
	const m = /^\s*(\d+)\s*([a-zA-Z]*)\s*$/.exec(text);
	if (!m) throw new FilterEvalError(`not a duration: "${text}"`);
	const n = +m[1] * sign;
	const unit = m[2];
	const d = new Date(date);
	if (/^(M|months?)$/.test(unit)) d.setUTCMonth(d.getUTCMonth() + n);
	else if (/^(y|years?)$/i.test(unit)) d.setUTCFullYear(d.getUTCFullYear() + n);
	else if (/^(w|weeks?)$/i.test(unit)) return date + n * 7 * DAY;
	else if (/^(d|days?|)$/i.test(unit)) return date + n * DAY;
	else if (/^(h|hours?)$/i.test(unit)) return date + n * 3_600_000;
	else if (/^(m|minutes?)$/.test(unit)) return date + n * 60_000;
	else throw new FilterEvalError(`unknown duration unit "${unit}"`);
	return d.getTime();
}

/** A note property by name, any letter case (as Obsidian finds it); null when the note has none. */
function property(facts: FileFacts, name: string): Value {
	const lower = name.toLowerCase();
	for (const [k, v] of Object.entries(facts.properties)) if (k.toLowerCase() === lower) return toValue(v);
	return null;
}

function toValue(v: unknown): Value {
	if (Array.isArray(v)) return v.map(toValue);
	if (v === undefined) return null;
	if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
	return String(v);
}

/**
 * One `file.…` field of a file, in Oxidian's older reading: `name` keeps a note's `.md` (lenient filters read
 * fields as Obsidian does, bases/values.ts).
 * @throws FilterEvalError for a field outside FILE_FIELDS (parseFilter refuses those first, so this is a bug guard)
 */
function fileField(file: FilterFile, field: string): Value {
	switch (field) {
		case 'file':
			return { file };
		case 'name':
		case 'fullname':
			return baseName(file.path);
		case 'basename':
			return stripExt(baseName(file.path));
		case 'path':
			return file.path;
		case 'folder':
			return folderOf(file.path);
		case 'ext':
			return extOf(file.path);
		case 'size':
			return file.size ?? null;
		case 'mtime':
			return file.mtime === undefined ? null : { date: file.mtime };
		case 'tags':
			return file.facts.tags;
		case 'links':
		case 'embeds':
			return file.facts[field];
		case 'properties':
			return Object.keys(file.facts.properties);
	}
	throw new FilterEvalError(`unknown file field "${field}"`);
}

/** Whether a link target (as written) points at `path`: by path, by path without `.md`, or by name. */
export function linkMatches(target: string, path: string): boolean {
	const t = target.toLowerCase().replace(/^\.?\//, '');
	const p = path.toLowerCase();
	return t === p || t + '.md' === p || t === baseName(p) || t + '.md' === baseName(p);
}

const tagMatches = (have: string, want: string) => {
	const h = have.toLowerCase().replace(/^#/, '');
	const w = want.toLowerCase().replace(/^#/, '');
	return h === w || h.startsWith(w + '/');
};

function eq(a: Value, b: Value): boolean {
	if (isDate(a) || isDate(b)) {
		const x = asDate(a);
		const y = asDate(b);
		return x !== null && x === y;
	}
	if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
	if (typeof a === 'number' && typeof b === 'string') return a === Number(b);
	if (typeof b === 'number' && typeof a === 'string') return b === Number(a);
	return a === b;
}

function asDate(v: Value): number | null {
	if (isDate(v)) return v.date;
	if (typeof v === 'string') return parseDate(v);
	return null;
}

function compare(a: Value, b: Value): number | null {
	if (isDate(a) || isDate(b)) {
		const x = asDate(a);
		const y = asDate(b);
		return x === null || y === null ? null : x - y;
	}
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
	if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !isNaN(+b)) return a - +b;
	if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && !isNaN(+a)) return +a - b;
	return null;
}

export const truthy = (v: Value): boolean => (Array.isArray(v) ? v.length > 0 : isDate(v) || isFile(v) ? true : v !== null && v !== false && v !== '' && v !== 0);

const contains = (hay: Value, needle: Value): boolean => {
	if (Array.isArray(hay)) return hay.some((x) => (typeof x === 'string' && typeof needle === 'string' ? x.toLowerCase() === needle.toLowerCase() : eq(x, needle)));
	if (typeof hay === 'string' && typeof needle === 'string') return hay.toLowerCase().includes(needle.toLowerCase());
	return false;
};

/**
 * Evaluates a strict filter's expression (Oxidian's older reading, which stored sharing rules and strict
 * subscriptions depend on). Lenient filters are evaluated as Obsidian does instead (bases/evaluate.ts).
 * @throws FilterEvalError where it can't be worked out (a duration it doesn't read, an unknown name)
 */
export function evaluate(e: Expr, file: FilterFile, ctx: EvalContext): Value {
	// Down what stands to the left, and back up it: a row of any length (`a || b || c`) is one step down.
	const row: { node: Expr; args: Value[] }[] = [];
	let first = e;
	for (let left = leftOf(first); left && !onFile(first); left = leftOf(first)) {
		row.push({ node: first, args: first.k === 'method' ? first.args.map((x) => evaluate(x, file, ctx)) : [] });
		first = left;
	}
	let value = start(first, file, ctx);
	for (let above = row.pop(); above; above = row.pop()) {
		const { node, args } = above;
		if (node.k === 'method') value = method(node.name, value, args);
		else if (node.k === 'bin') value = joined(node, value, file, ctx);
	}
	return value;
}

/** An operator's value, what stands left of it worked out: the right side of `&&` and `||` only when that leaves it open. */
function joined(e: Extract<Expr, { k: 'bin' }>, a: Value, file: FilterFile, ctx: EvalContext): Value {
	if (e.op === '&&') return truthy(a) && truthy(evaluate(e.b, file, ctx));
	if (e.op === '||') return truthy(a) || truthy(evaluate(e.b, file, ctx));
	return operate(e.op, a, evaluate(e.b, file, ctx));
}

/** An expression that has nothing to its left, or asks a file itself (`onFile`). */
function start(e: Expr, file: FilterFile, ctx: EvalContext): Value {
	const ev = (x: Expr) => evaluate(x, file, ctx);
	switch (e.k) {
		case 'lit':
			return e.v;
		case 'list':
			return e.items.map(ev);
		case 'name': {
			const [head, ...rest] = e.path;
			let subject = file;
			let path = rest;
			if (head === 'this') {
				if (!ctx.this) return null;
				subject = ctx.this;
				if (!rest.length) return { file: subject };
			} else if (head !== 'file' && head !== 'note') path = e.path;
			if (head === 'file' || (head === 'this' && rest[0] === 'file')) {
				const fields = head === 'file' ? rest : rest.slice(1);
				if (!fields.length) return { file: subject };
				// Any letter case, as Obsidian reads a file's fields.
				return fileField(subject, fields[0].toLowerCase());
			}
			if (head === 'note' || head === 'this') return path.length ? property(subject.facts, path.join('.')) : null;
			return property(subject.facts, path.join('.'));
		}
		case 'call':
			return call(e.fn, e.args.map(ev), ctx);
		case 'method':
			return fileMethod(e, e.args.map(ev), file, ctx);
		case 'not':
			return !truthy(ev(e.e));
	}
	throw new FilterEvalError('an expression with nothing to its left was expected');
}

/** `==`, `!=`, comparisons and `+`/`-` (dates and durations, numbers, text) in Oxidian's older reading. */
function operate(op: BinOp, a: Value, b: Value): Value {
	if (op === '==') return eq(a, b);
	if (op === '!=') return !eq(a, b);
	if (op === '+' || op === '-') {
		const sign = op === '+' ? 1 : -1;
		const da = asDate(a);
		if (isDate(a) && typeof b === 'string') return { date: addDuration(a.date, b, sign) };
		if (da !== null && isDate(b)) return op === '-' ? da - b.date : null;
		if (typeof a === 'number' && typeof b === 'number') return a + sign * b;
		if (op === '+' && typeof a === 'string') return a + String(b ?? '');
		return null;
	}
	const c = compare(a, b);
	if (c === null) return false;
	return op === '>' ? c > 0 : op === '<' ? c < 0 : op === '>=' ? c >= 0 : c <= 0;
}

function call(fn: string, args: Value[], ctx: EvalContext): Value {
	const now = (ctx.now ?? Date.now()) + (ctx.zoneOffset ?? 0) * 60_000;
	switch (fn) {
		case 'today':
			return { date: Math.floor(now / DAY) * DAY };
		case 'now':
			return { date: now };
		case 'date': {
			const d = typeof args[0] === 'string' ? parseDate(args[0]) : null;
			return d === null ? null : { date: d };
		}
		case 'if':
			return truthy(args[0]) ? (args[1] ?? null) : (args[2] ?? null);
	}
	throw new FilterEvalError(`unknown function "${fn}"`);
}

/** Whether an expression is a method called on a file itself (`file.hasTag("a")`, `this.file.inFolder("b")`). */
function onFile(e: Expr): boolean {
	return e.k === 'method' && e.target.k === 'name' && (e.target.path[0] === 'file' || (e.target.path[0] === 'this' && e.target.path[1] === 'file'));
}

/** file.hasTag(...) and friends act on the file the method is called on (`file` or `this.file`). */
function fileMethod(e: Extract<Expr, { k: 'method' }>, args: Value[], file: FilterFile, ctx: EvalContext): Value {
	const subject = e.target.k === 'name' && e.target.path[0] === 'this' ? ctx.this : file;
	if (!subject) return false;
	switch (e.name) {
		case 'hasTag':
			return args.some((t) => typeof t === 'string' && subject.facts.tags.some((have) => tagMatches(have, t)));
		case 'inFolder':
			return args.some((f) => typeof f === 'string' && (f === '' || subject.path.toLowerCase().startsWith(f.toLowerCase().replace(/\/$/, '') + '/')));
		case 'hasProperty':
			return args.some((p) => typeof p === 'string' && Object.keys(subject.facts.properties).some((k) => k.toLowerCase() === p.toLowerCase()));
		case 'hasLink':
			return args.some((t) => {
				const path = isFile(t) ? t.file.path : typeof t === 'string' ? t : null;
				return !!path && [...subject.facts.links, ...subject.facts.embeds].some((l) => linkMatches(l, path) || linkMatches(path, l));
			});
	}
	return method(e.name, evaluate(e.target, file, ctx), args);
}

/** A method of a value (`tags.contains("x")`). */
function method(name: string, target: Value, args: Value[]): Value {
	switch (name) {
		case 'contains':
			return contains(target, args[0] ?? null);
		case 'containsAny':
			return args.some((a) => contains(target, a));
		case 'containsAll':
			return args.every((a) => contains(target, a));
		case 'startsWith':
			return typeof target === 'string' && typeof args[0] === 'string' && target.toLowerCase().startsWith(args[0].toLowerCase());
		case 'endsWith':
			return typeof target === 'string' && typeof args[0] === 'string' && target.toLowerCase().endsWith(args[0].toLowerCase());
		case 'isEmpty':
			return !truthy(target);
		case 'lower':
			return typeof target === 'string' ? target.toLowerCase() : target;
		case 'length':
			return Array.isArray(target) || typeof target === 'string' ? target.length : null;
	}
	throw new FilterEvalError(`unknown method "${name}"`);
}
