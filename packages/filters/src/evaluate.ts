import type { FileFacts } from '@oxidian/protocol';
import type { BinOp, Expr } from './expr';

/** A file as filters see it: its path and the facts read out of it. */
export interface FilterFile {
	path: string;
	facts: FileFacts;
	size?: number;
	mtime?: number;
}

export interface EvalContext {
	/** Now, in milliseconds. */
	now?: number;
	/** Minutes to add to UTC for the person's time zone (Europe/Copenhagen in winter: 60). */
	zoneOffset?: number;
	/** The file a subscription or view is about (`this`). */
	this?: FilterFile;
	/**
	 * Read as Obsidian 1.15.1's Bases does (see "Reading as Obsidian does" below), and throw where the server
	 * can't be sure it would answer the same, so a lenient match skips that leaf. Off (the default) keeps
	 * Oxidian's older reading, which stored sharing rules and strict subscriptions depend on: `file.name` with
	 * `.md`, letter case ignored by inFolder/hasProperty/startsWith/endsWith/list contains, text never typed.
	 */
	obsidian?: boolean;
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
	/** Read as Obsidian does only: whether it has a time of day (a date alone equals any time that day). */
	time?: boolean;
}
type Value = string | number | boolean | null | DateValue | Value[] | FileValue | TagListValue;
interface FileValue {
	file: FilterFile;
}
/** Read as Obsidian does only: tags (`file.tags`, a `tags` property), which match any letter case and nested tags. */
interface TagListValue {
	tags: string[];
}

export class FilterEvalError extends Error {}

const DAY = 86_400_000;
const isDate = (v: Value): v is DateValue => typeof v === 'object' && v !== null && !Array.isArray(v) && 'date' in v;
const isFile = (v: Value): v is FileValue => typeof v === 'object' && v !== null && !Array.isArray(v) && 'file' in v;
const isTagList = (v: Value): v is TagListValue => typeof v === 'object' && v !== null && !Array.isArray(v) && 'tags' in v;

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
function property(facts: FileFacts, name: string, ctx: EvalContext): Value {
	const lower = name.toLowerCase();
	for (const [k, v] of Object.entries(facts.properties)) {
		if (k.toLowerCase() !== lower) continue;
		if (!ctx.obsidian) return toValue(v);
		return lower === 'tags' ? propertyTags(v) : typedAsObsidian(v);
	}
	return null;
}

function toValue(v: unknown): Value {
	if (Array.isArray(v)) return v.map(toValue);
	if (v === undefined) return null;
	if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
	return String(v);
}

/**
 * One `file.…` field of a file. `fullname` is the name with its extension whatever the reading; `name` drops a
 * note's `.md` only with `obsidian` (see EvalContext).
 * @throws FilterEvalError for a field outside FILE_FIELDS (parseFilter refuses those first, so this is a bug guard)
 */
function fileField(file: FilterFile, field: string, ctx: EvalContext): Value {
	switch (field) {
		case 'file':
			return { file };
		case 'name':
			// Obsidian's TFile.getShortName(): the basename for a Markdown file, the whole name for any other.
			return ctx.obsidian && extOf(file.path).toLowerCase() === 'md' ? stripExt(baseName(file.path)) : baseName(file.path);
		case 'fullname':
			return baseName(file.path);
		case 'basename':
			return stripExt(baseName(file.path));
		case 'path':
			return file.path;
		case 'folder':
			// Obsidian's root folder's path is "/".
			return ctx.obsidian && !file.path.includes('/') ? '/' : folderOf(file.path);
		case 'ext':
			// Obsidian's extension is in lower case: `Meeting.MD` is a note, `md`.
			return ctx.obsidian ? extOf(file.path).toLowerCase() : extOf(file.path);
		case 'size':
			return file.size ?? null;
		case 'mtime':
			// The device's clock as an instant, where other dates here are wall-clock: Obsidian's differs by the zone.
			if (ctx.obsidian) return unsure('file.mtime');
			return file.mtime === undefined ? null : { date: file.mtime };
		case 'tags':
			if (!ctx.obsidian) return file.facts.tags;
			if (!frontmatterTagsAsObsidian(file.facts.properties)) return unsure("a note whose tags Obsidian reads differently");
			return { tags: file.facts.tags };
		case 'links':
		case 'embeds':
		case 'properties':
			// Obsidian's are links it resolves, and an object of typed values: nothing the server can repeat.
			if (ctx.obsidian) return unsure(`file.${field}`);
			return field === 'properties' ? Object.keys(file.facts.properties) : file.facts[field];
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

export const truthy = (v: Value): boolean =>
	Array.isArray(v) ? v.length > 0 : isTagList(v) ? v.tags.length > 0 : isDate(v) || isFile(v) ? true : v !== null && v !== false && v !== '' && v !== 0;

const contains = (hay: Value, needle: Value): boolean => {
	if (Array.isArray(hay)) return hay.some((x) => (typeof x === 'string' && typeof needle === 'string' ? x.toLowerCase() === needle.toLowerCase() : eq(x, needle)));
	if (typeof hay === 'string' && typeof needle === 'string') return hay.toLowerCase().includes(needle.toLowerCase());
	return false;
};

export function evaluate(e: Expr, file: FilterFile, ctx: EvalContext): Value {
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
				return fileField(subject, fields[0].toLowerCase(), ctx);
			}
			if (head === 'note' || head === 'this') return path.length ? property(subject.facts, path.join('.'), ctx) : null;
			return property(subject.facts, path.join('.'), ctx);
		}
		case 'call':
			return call(e.fn, e.args.map(ev), ctx);
		case 'method':
			return method(e, file, ctx);
		case 'not':
			return !truthy(ev(e.e));
		case 'bin': {
			if (e.op === '&&') return truthy(ev(e.a)) && truthy(ev(e.b));
			if (e.op === '||') return truthy(ev(e.a)) || truthy(ev(e.b));
			const a = ev(e.a);
			const b = ev(e.b);
			if (ctx.obsidian) return operateAsObsidian(e.op, a, b);
			if (e.op === '==') return eq(a, b);
			if (e.op === '!=') return !eq(a, b);
			if (e.op === '+' || e.op === '-') {
				const sign = e.op === '+' ? 1 : -1;
				const da = asDate(a);
				if (isDate(a) && typeof b === 'string') return { date: addDuration(a.date, b, sign) };
				if (da !== null && isDate(b)) return e.op === '-' ? (da - b.date) : null;
				if (typeof a === 'number' && typeof b === 'number') return a + sign * b;
				if (e.op === '+' && typeof a === 'string') return a + String(b ?? '');
				return null;
			}
			const c = compare(a, b);
			if (c === null) return false;
			return e.op === '>' ? c > 0 : e.op === '<' ? c < 0 : e.op === '>=' ? c >= 0 : c <= 0;
		}
	}
}

function call(fn: string, args: Value[], ctx: EvalContext): Value {
	const now = (ctx.now ?? Date.now()) + (ctx.zoneOffset ?? 0) * 60_000;
	if (ctx.obsidian) return callAsObsidian(fn, args, now);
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

function method(e: Extract<Expr, { k: 'method' }>, file: FilterFile, ctx: EvalContext): Value {
	const args = e.args.map((x) => evaluate(x, file, ctx));
	// file.hasTag(...) and friends act on the file the method is called on (`file` or `this.file`).
	if (e.target.k === 'name' && (e.target.path[0] === 'file' || (e.target.path[0] === 'this' && e.target.path[1] === 'file'))) {
		const subject = e.target.path[0] === 'this' ? ctx.this : file;
		if (!subject) return false;
		if (ctx.obsidian && FILE_METHODS.has(e.name)) {
			// Obsidian has these on the file itself only (`file.hasTag`), never on one of its fields.
			const onFile = e.target.path.length === (e.target.path[0] === 'this' ? 2 : 1);
			return onFile ? fileMethodAsObsidian(e.name, subject, args) : unsure(`${e.name} of a file's field`);
		}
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
	}
	const target = evaluate(e.target, file, ctx);
	if (ctx.obsidian) return valueMethodAsObsidian(e.name, target, args);
	switch (e.name) {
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
	throw new FilterEvalError(`unknown method "${e.name}"`);
}

/*
	──────────────────────────────
	  Reading as Obsidian does
	──────────────────────────────
	`EvalContext.obsidian`: each rule below was read from Obsidian 1.15.1's own Bases code (its app bundle), not
	from its documentation. Where the server can't be sure it answers as Obsidian would, it throws (`unsure`), and
	a lenient match counts that leaf the way that keeps its answer a superset of Obsidian's.

	→ KEY: a note's text values are typed as Obsidian types them: `2026-12-09` is a date (no time),
	  `2026-12-09T10:30` a date-time, `[[x]]` a link and `a:b` (no spaces, parses as a URL) a URL. Links, URLs,
	  date-times with a time zone, and objects aren't modelled: unsure.
	→ GOTCHA: `==` is JavaScript's loose `==` between texts, numbers and yes/no (Obsidian's looseEquals: `1 ==
	  "1"`, letter case counts); `<`/`>` with a missing value is false; texts and numbers compare as JavaScript
	  does once each side is a number or its text.
*/

/** Obsidian's file methods (`file.hasTag(…)` and the like). */
const FILE_METHODS: ReadonlySet<string> = new Set(['hasTag', 'inFolder', 'hasProperty', 'hasLink']);

/**
 * The server can't be sure it reads this as Obsidian does.
 * @throws FilterEvalError always: a lenient match counts the leaf as unknown (`matchesLenient`)
 */
function unsure(what: string): never {
	throw new FilterEvalError(`not read as Obsidian reads it: ${what}`);
}

/** Obsidian's date-only text, and its date-time text (seconds, a fraction and a time zone optional). */
const OBSIDIAN_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OBSIDIAN_DATE_TIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(?:\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)?$/;
/** A duration Obsidian reads in date arithmetic, of the units the server adds as Obsidian does (no hours or less). */
const OBSIDIAN_DURATION = /^(\d+) ?(d|w|M|y|(?:day|week|month|year)s?)$/;

/**
 * Text as Obsidian reads it where it may be a date: a date without a time, or with one (and no time zone).
 * @returns the date, or null when it isn't one (Obsidian keeps such text as text)
 * @throws FilterEvalError for a date-time with a time zone: Obsidian's is an instant, the server's wall-clock
 */
function obsidianDateOf(text: string): DateValue | null {
	if (OBSIDIAN_DATE.test(text)) return { date: parseDate(text)!, time: false };
	const m = OBSIDIAN_DATE_TIME.exec(text);
	if (!m) return null;
	if (m[2]) return unsure('a date-time with a time zone');
	return { date: parseDate(text)!, time: true };
}

/** A note's value typed as Obsidian types a property's value (see the section's KEY), list items included. */
function typedAsObsidian(v: unknown): Value {
	if (Array.isArray(v)) return v.map(typedAsObsidian);
	if (v === undefined || v === null) return null;
	if (typeof v === 'number' || typeof v === 'boolean') return v;
	if (typeof v !== 'string') return unsure('a property holding an object');
	if (v.startsWith('[[') && v.endsWith(']]')) return unsure('a property holding a link');
	if (!v.includes(' ') && URL.canParse(v)) return unsure('a property holding a URL');
	return obsidianDateOf(v) ?? v;
}

/**
 * Whether the server read a note's frontmatter tags into its facts as Obsidian 1.15.1 does (its
 * parseFrontMatterTags). Obsidian reads one `tags` key (any case), keeps texts only, trims them, drops those with
 * a space and never splits on commas; the server also reads `tag`, splits on spaces and commas, reads numbers,
 * strips every leading `#` and drops all-digit tags. They agree when every text holds one tag either way.
 */
function frontmatterTagsAsObsidian(properties: Record<string, unknown>): boolean {
	const keys = Object.keys(properties).filter((k) => /^tags?$/i.test(k));
	if (keys.length === 0) return true;
	if (keys.length > 1 || keys[0].toLowerCase() !== 'tags') return false;
	const value = properties[keys[0]];
	const items = Array.isArray(value) ? value : [value];
	return items.every((item) => {
		// Neither reads anything else from a list (null, yes/no, an object); a number only the server reads.
		if (typeof item === 'number') return false;
		if (typeof item !== 'string') return true;
		const text = item.trim();
		if (text === '') return true;
		// One tag, at most one `#` before it, not all digits: the server keeps exactly what Obsidian does.
		return !/[\s,]/.test(text) && !text.startsWith('##') && /[^0-9]/.test(text.replace(/^#/, ''));
	});
}

/** A `tags` property (any letter case), which Obsidian reads as tags when it's a text or a list of texts. */
function propertyTags(v: unknown): Value {
	if (typeof v === 'string') return { tags: [v] };
	if (Array.isArray(v) && v.every((t) => typeof t === 'string')) return { tags: v as string[] };
	return typedAsObsidian(v);
}

/** Obsidian's folder argument: runs of `/` or `\\` as one `/`, none at either end, `/` for the root. */
function obsidianFolder(text: string): string {
	const trimmed = text.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '') || '/';
	return trimmed.replace(/\u00A0|\u202F/g, ' ').normalize('NFC');
}

/** A file method as Obsidian answers it. `hasLink` resolves links as the vault does, which the server can't. */
function fileMethodAsObsidian(name: string, subject: FilterFile, args: Value[]): Value {
	const [first] = args;
	switch (name) {
		case 'hasTag':
			if (!args.every((t) => typeof t === 'string')) return unsure('hasTag of something not a text');
			if (!frontmatterTagsAsObsidian(subject.facts.properties)) return unsure("a note whose tags Obsidian reads differently");
			return (args as string[]).some((t) => subject.facts.tags.some((have) => tagMatches(have, t)));
		case 'inFolder': {
			if (args.length !== 1 || typeof first !== 'string') return unsure('inFolder of other than one text');
			const folder = obsidianFolder(first);
			// Letter case counts.
			return folder === '/' || subject.path.startsWith(folder + '/');
		}
		case 'hasProperty':
			if (args.length !== 1 || typeof first !== 'string') return unsure('hasProperty of other than one text');
			// The key as written: letter case counts here, unlike reading the property.
			return Object.hasOwn(subject.facts.properties, first);
	}
	return unsure(`file.${name}()`);
}

/** A value's method as Obsidian answers it; any other method, or a type it isn't defined for, is unsure. */
function valueMethodAsObsidian(name: string, target: Value, args: Value[]): Value {
	const [first] = args;
	switch (name) {
		case 'contains':
		case 'containsAny':
		case 'containsAll':
			return containsAsObsidian(name, target, args);
		case 'startsWith':
		case 'endsWith':
			if (typeof target !== 'string' || args.length !== 1 || typeof first !== 'string') return unsure(`${name} of other than texts`);
			return name === 'startsWith' ? target.startsWith(first) : target.endsWith(first);
		case 'isEmpty':
			if (target === null) return true;
			if (typeof target === 'string' || Array.isArray(target)) return target.length === 0;
			if (isTagList(target)) return target.tags.length === 0;
			if (typeof target === 'number' || isDate(target)) return false;
			return unsure('isEmpty of a yes/no or a file');
		case 'lower':
			if (typeof target !== 'string') return unsure('lower of other than a text');
			return target.toLowerCase();
	}
	// `length()`: Obsidian has `length` as a field of texts and lists, never a method.
	return unsure(`${name}()`);
}

/**
 * contains / containsAny / containsAll as Obsidian answers them. Text: any letter case, and `contains("")` alone
 * is false. A list: Obsidian's looseEquals per item; containsAny/containsAll given one list take its items. Tags:
 * a text names a tag or one it nests (`#a` holds `#a/b`), any case; anything else matches no tag.
 */
function containsAsObsidian(name: string, target: Value, args: Value[]): Value {
	if (typeof target === 'string') {
		if (!args.every((a) => typeof a === 'string') || (name === 'contains' && args.length !== 1)) return unsure(`${name} of something not a text`);
		const hay = target.toLowerCase();
		const found = (args as string[]).map((a) => hay.includes(a.toLowerCase()));
		if (name === 'contains') return args[0] !== '' && found[0];
		return name === 'containsAny' ? found.some(Boolean) : found.every(Boolean);
	}
	if (!Array.isArray(target) && !isTagList(target)) return unsure(`${name} of a value that's neither a text nor a list`);
	if (name === 'contains' && args.length !== 1) return unsure('contains of other than one value');
	const [only] = args;
	const needles = name !== 'contains' && args.length === 1 && Array.isArray(only) ? only : args;
	const each = needles.map((n): boolean => (isTagList(target) ? typeof n === 'string' && target.tags.some((t) => tagMatches(t, n)) : target.some((item) => looseEquals(item, n))));
	return name === 'containsAll' ? each.every(Boolean) : each.some(Boolean);
}

/**
 * Obsidian's looseEquals: JavaScript's `==` between texts, numbers and yes/no; null only equals null; a date
 * equals a date (or a text that is one) at the same moment, or the same day when either has no time.
 * @throws FilterEvalError (unsure) for lists, tags and files, whose rules the server doesn't model
 */
function looseEquals(a: Value, b: Value): boolean {
	if (a === null || b === null) return a === b;
	if (isDate(a) || isDate(b)) {
		const x = isDate(a) ? a : typeof a === 'string' ? obsidianDateOf(a) : null;
		const y = isDate(b) ? b : typeof b === 'string' ? obsidianDateOf(b) : null;
		if (!x || !y) return false;
		return x.time && y.time ? x.date === y.date : Math.floor(x.date / DAY) === Math.floor(y.date / DAY);
	}
	if (typeof a === 'object' || typeof b === 'object') return unsure('== with a list, tags or a file');
	// Loose on purpose: Obsidian's own rule for its text, number and yes/no values (`1 == "1"`).
	return a == b;
}

/**
 * A comparison or arithmetic as Obsidian answers it. Comparisons: null on either side is false; a date compares
 * by its moment (text on the right that is a date counts as one), a number as itself, anything else as its text.
 * Arithmetic, in Obsidian's order: numbers; a date plus or minus a duration in days, weeks, months or years; `+`
 * with text on either side joins them as text (null as nothing); then null on either side is null.
 */
function operateAsObsidian(op: BinOp, a: Value, b: Value): Value {
	if (op === '==' || op === '!=') return looseEquals(a, b) === (op === '==');
	if (op === '+' || op === '-') {
		if (typeof a === 'number' && typeof b === 'number') return op === '+' ? a + b : a - b;
		if (isDate(a) && typeof b === 'string' && OBSIDIAN_DURATION.test(b)) return { date: addDuration(a.date, b, op === '+' ? 1 : -1), time: a.time };
		if (op === '+' && (typeof a === 'string' || typeof b === 'string')) {
			// A date, list or file as text is written Obsidian's way, which the server doesn't repeat.
			if (!isPlain(a) || !isPlain(b)) return unsure('+ of text and a date, list or file');
			return (a === null ? '' : String(a)) + (b === null ? '' : String(b));
		}
		if (a === null || b === null) return null;
		return unsure(`${op} of these values`);
	}
	if (a === null || b === null) return false;
	const right = isDate(a) && typeof b === 'string' ? (obsidianDateOf(b) ?? b) : b;
	// A date's moment is wall-clock here and an instant there: only another date compares the same way. A date
	// against text that isn't a number compares to NaN in both, which is false either way.
	if (isDate(a) !== isDate(right) && [a, right].some(isNumberLike)) return unsure('a date compared with a number');
	// As Obsidian's code compares them: JavaScript's own rules for a number or text on each side.
	const x = comparable(a) as number;
	const y = comparable(right) as number;
	return op === '>' ? x > y : op === '<' ? x < y : op === '>=' ? x >= y : x <= y;
}

/** Text, a number, yes/no or null: what Obsidian writes as text exactly as JavaScript does (null as nothing). */
const isPlain = (v: Value): boolean => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/** A number, or text JavaScript reads as one when comparing (`"5"`, not `""` or `"five"`). */
const isNumberLike = (v: Value): boolean => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));

/** What Obsidian compares a value by: a date's moment, a number, or text (a yes/no as `true`/`false`). */
function comparable(v: Value): number | string {
	if (isDate(v)) return v.date;
	if (typeof v === 'number' || typeof v === 'string') return v;
	if (typeof v === 'boolean') return String(v);
	return unsure('comparing a list, tags or a file');
}

/** today(), now(), date(…) and if(…) as Obsidian answers them. `now`: the subscriber's wall-clock now. */
function callAsObsidian(fn: string, args: Value[], now: number): Value {
	const [first] = args;
	switch (fn) {
		case 'today':
			return { date: Math.floor(now / DAY) * DAY, time: false };
		case 'now':
			return { date: now, time: true };
		case 'date':
			if (isDate(first)) return first;
			// Obsidian also reads other date formats here, which the server doesn't.
			return (typeof first === 'string' ? obsidianDateOf(first) : null) ?? unsure('date() of other than an ISO date');
		case 'if':
			return truthy(first ?? null) ? (args[1] ?? null) : (args[2] ?? null);
	}
	return unsure(`${fn}()`);
}
