import { parseDateText, wallOf, unsure, formatDate, printTime } from './dates';
import { resolveLinkpath, withoutSubpath } from './links';
import { regexSafety } from './regex';
import {
	BValue,
	type BasesEnv,
	bool,
	BooleanValue,
	DateValue,
	ErrorValue,
	FileValue,
	LinkValue,
	ListValue,
	NULL,
	NullValue,
	NumberValue,
	obsidianThrows,
	ObjectValue,
	parseDurationValue,
	RegexValue,
	TagValue,
	TextValue,
	UrlValue,
	strictEquals
} from './values';
import { building, charge, reading } from './work';

/*
	──────────────────────────────
	   Functions and methods
	──────────────────────────────
	Every global function and every method of Obsidian 1.15.1's Bases, by the type it belongs to, as its own
	registry has them (80 entries). Names are found in any letter case (`file.HASTAG()` works); `list.map`,
	`filter` and `reduce` with their exact names are worked out by the evaluator instead, which gives them
	`value`, `index` and `acc`.

	→ KEY: arguments are checked as Obsidian checks them, before a function runs (evaluate.ts, `callFunction`):
	  a missing (null) argument where one is required makes the whole call null; one of the wrong type throws.
	→ GOTCHA: a plugin may add functions to Obsidian's registry, so a name not found here is unsure, not an error.
	→ NOTE (security): regular expressions run only when cheap (regex.ts), and every function charges its work
	  before doing it (work.ts), because a filter comes from whoever subscribes.
*/

/** A parameter type: which values it takes. */
export type ParamType = (v: BValue) => boolean;

/** One parameter of a function: the types it takes, and whether it may be left out or repeated. */
export interface Param {
	types: ParamType[];
	optional?: boolean;
	variadic?: boolean;
}

/** A function or method: its parameters (a method's first is the value it's called on) and its work. */
export interface BasesFunction {
	params: Param[];
	/** @param args - the checked arguments; null for an optional one left out or given as null */
	apply(env: BasesEnv, args: (BValue | null)[]): BValue;
}

/** Values of a class (and its subclasses), as Obsidian's type check takes them. */
const is =
	(...classes: (abstract new (...a: never[]) => BValue)[]): ParamType =>
	(v) =>
		classes.some((c) => v instanceof c);
/** Any value at all, null included (Obsidian's `Any`). */
const ANY: ParamType = () => true;
/** Any value but null or an error (Obsidian's base of real values). */
const VALUE: ParamType = (v) => !(v instanceof NullValue) && !(v instanceof ErrorValue);

const one = (...types: ParamType[]): Param => ({ types });
const optional = (...types: ParamType[]): Param => ({ types, optional: true });
const many = (...types: ParamType[]): Param => ({ types, variadic: true });

const TEXT = is(TextValue);
const NUMBER = is(NumberValue);
const LIST = is(ListValue);

/** A function's text argument (a link's own text where it's a link: unsure where the server lost it). */
const str = (v: BValue | null) => (v as TextValue).raw();
const num = (v: BValue | null) => (v as NumberValue).data;

/** Whether text is a web address `link()` makes a URL of: parsed by the browser, not a script or data URL. */
function isUrl(text: string): boolean {
	if (!text) return false;
	let protocol: string;
	try {
		protocol = new URL(text).protocol;
	} catch {
		// RECOVER: not a URL is an answer here, as in Obsidian.
		return false;
	}
	return protocol !== 'javascript:' && protocol !== 'vbscript:' && protocol !== 'data:';
}

/** The vault, or unsure where the caller gave none. */
const vaultOf = (env: BasesEnv) => env.vault ?? unsure('a function that needs the vault');

/** A file value for a path the reader may see, or NULL. */
function fileAt(env: BasesEnv, path: string | null): BValue {
	const file = path === null ? null : vaultOf(env).file(path);
	return file ? new FileValue(file, env) : NULL;
}

/**
 * How many times `part` (not empty) is in `text`, without overlaps, as `split` and `replace` find it.
 * Charged as reading the text once (work.ts).
 */
function occurrences(text: string, part: string): number {
	reading(text.length);
	let count = 0;
	for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count++;
	return count;
}

/** Each function, by its name in lower case. */
export const GLOBALS = new Map<string, BasesFunction>();
/** Each class's methods, by name in lower case. */
const METHODS = new Map<abstract new (...a: never[]) => BValue, Map<string, BasesFunction>>();

const global = (name: string, fn: BasesFunction) => GLOBALS.set(name.toLowerCase(), fn);
const method = (type: abstract new (...a: never[]) => BValue, name: string, fn: BasesFunction) => {
	const methods = METHODS.get(type) ?? new Map<string, BasesFunction>();
	methods.set(name.toLowerCase(), fn);
	METHODS.set(type, methods);
};

/** The method `name` of a value's type, or of a type it derives from; null when there's none. */
export function findMethod(value: BValue, name: string): BasesFunction | null {
	const lower = name.toLowerCase();
	for (let type = value.constructor as Function | null; type && type !== Object; type = Object.getPrototypeOf(type)) {
		const fn = METHODS.get(type as abstract new (...a: never[]) => BValue)?.get(lower);
		if (fn) return fn;
		if (type === BValue) break;
	}
	return null;
}

// ── Globals ──

global('now', { params: [], apply: (env) => new DateValue(env.now, true, env) });
global('today', { params: [], apply: (env) => new DateValue(env.now, true, env).dateOnly() });
global('date', {
	params: [one(is(TextValue, DateValue))],
	apply: (env, [input]) => {
		if (input instanceof DateValue) return input;
		const text = str(input);
		const parsed = parseDateText(text, env.offsetAt);
		if (parsed) return new DateValue(parsed.instant, parsed.time, env);
		// `YYYYMMDDHHmm` and `YYYYMMDD`: local times through JavaScript's Date(…), where a year under 100 is 19xx.
		const digits = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?$/.exec(text);
		if (!digits || (digits[4] === undefined) !== (digits[5] === undefined)) return NULL;
		const year = +digits[1] < 100 ? +digits[1] + 1900 : +digits[1];
		const timed = digits[4] !== undefined;
		return DateValue.fromWall(wallOf(year, +digits[2] - 1, +digits[3], timed ? +digits[4] : 0, timed ? +digits[5] : 0), timed, env);
	}
});
global('if', {
	params: [one(is(BooleanValue)), one(ANY), optional(ANY)],
	apply: (_env, [condition, yes, no]) => ((condition as BooleanValue).data ? yes! : (no ?? NULL))
});
global('random', { params: [], apply: () => unsure('random()') });
global('min', { params: [many(NUMBER)], apply: (_env, args) => (args.length ? new NumberValue(Math.min(...args.map(num))) : unsure('min() of nothing')) });
global('max', { params: [many(NUMBER)], apply: (_env, args) => (args.length ? new NumberValue(Math.max(...args.map(num))) : unsure('max() of nothing')) });
global('list', { params: [one(VALUE)], apply: (_env, [self]) => (self instanceof ListValue ? self : new ListValue([self])) });
global('link', {
	params: [one(is(TextValue, FileValue)), optional(ANY)],
	apply: (env, [self, display]) => {
		if (self instanceof UrlValue || (self instanceof TextValue && isUrl(str(self)))) return new UrlValue(str(self), display);
		if (self instanceof FileValue) return new LinkValue(self.file.path, '', display, env);
		return LinkValue.parse(str(self), '', env) ?? new LinkValue(str(self), '', display, env);
	}
});
global('number', {
	params: [one(VALUE)],
	apply: (_env, [input]) => {
		if (input instanceof NumberValue) return input;
		if (input instanceof TextValue) {
			const n = parseFloat(str(input));
			if (Number.isNaN(n)) obsidianThrows(`Unable to parse "${str(input)}" as a number.`);
			return new NumberValue(n);
		}
		if (input instanceof BooleanValue) return new NumberValue(input.data ? 1 : 0);
		if (input instanceof DateValue) return new NumberValue(input.instant);
		return obsidianThrows('Unable to convert this value to a number.');
	}
});
global('duration', { params: [one(TEXT)], apply: (env, [input]) => parseDurationValue(str(input), env) ?? NULL });
global('image', { params: [one(is(TextValue, FileValue))], apply: () => unsure('image(), which only changes what a view shows') });
global('icon', { params: [one(TEXT)], apply: () => unsure('icon(), which only changes what a view shows') });
global('html', { params: [one(TEXT)], apply: () => unsure('html(), which only changes what a view shows') });
global('file', {
	params: [one(is(TextValue, FileValue))],
	apply: (env, [input]) => {
		if (input instanceof FileValue) return input;
		if (input instanceof LinkValue) return fileAt(env, input.resolve());
		return fileAt(env, resolveLinkpath(vaultOf(env), withoutSubpath(str(input)), ''));
	}
});
/** What `escapeHTML` writes for each character it escapes. */
const ESCAPED: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
global('escapeHTML', {
	params: [one(TEXT)],
	apply: (_env, [input]) => {
		const text = str(input);
		// Up to six characters for one: the text it makes, measured first.
		reading(text.length);
		let length = 0;
		for (const c of text) length += ESCAPED[c]?.length ?? c.length;
		building(length);
		return new TextValue(text.replace(/[&<>"]/g, (c) => ESCAPED[c]));
	}
});

// ── Any value ──

method(BValue, 'toString', { params: [one(ANY)], apply: (_env, [self]) => new TextValue(self!.text()) });
method(BValue, 'isTruthy', { params: [one(ANY)], apply: (_env, [self]) => bool(self!.isTruthy()) });
method(BValue, 'isType', {
	params: [one(ANY), one(TEXT)],
	apply: (_env, [self, type]) => {
		const wanted = str(type).toLowerCase();
		for (let c = self!.constructor as typeof BValue; ; c = Object.getPrototypeOf(c)) {
			if (c.typeName.toLowerCase() === wanted) return bool(true);
			if (c === BValue) return bool(false);
		}
	}
});
method(NullValue, 'isEmpty', { params: [one(ANY)], apply: () => bool(true) });

// ── Text ──

// Each text method reads its text once at least: charged as such (work.ts), more where it reads it again.
const textOp = (fn: (text: string, ...args: (BValue | null)[]) => BValue, ...more: Param[]): BasesFunction => ({
	params: [one(TEXT), ...more],
	apply: (_env, [self, ...args]) => {
		reading(str(self).length);
		return fn(str(self), ...args);
	}
});
method(TextValue, 'startsWith', textOp((t, q) => bool(t.startsWith(str(q))), one(TEXT)));
method(TextValue, 'endsWith', textOp((t, q) => bool(t.endsWith(str(q))), one(TEXT)));
method(TextValue, 'trim', { params: [one(TEXT)], apply: (_env, [self]) => (str(self).trim() === str(self) ? self! : new TextValue(str(self).trim())) });
method(TextValue, 'title', textOp((t) => {
	// A word at a time: as many pieces as spaces.
	charge(occurrences(t, ' ') + 1);
	return new TextValue(t.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' '));
}));
method(TextValue, 'isEmpty', textOp((t) => bool(t.length === 0)));
method(TextValue, 'replace', {
	params: [one(TEXT), one(is(TextValue, RegexValue)), one(TEXT)],
	apply: (_env, [self, pattern, replacement]) => {
		const text = str(self);
		const by = str(replacement);
		if (pattern instanceof RegexValue) {
			const regex = pattern.regexp;
			// Without `g`, a `y` expression starts where it last stopped, which differs from file to file in Obsidian.
			if (regex.sticky && !regex.global) unsure('replace() with the y flag');
			const run = regexSafety(pattern, text);
			// At most a match per place in the text, each written as the replacement, whose `$…` may copy the text.
			const matches = regex.global ? text.length + 1 : 1;
			building(text.length + matches * by.length * (by.includes('$') ? text.length + 1 : 1));
			return new TextValue(text.replace(run, by));
		}
		const what = str(pattern);
		if (what === '') return self!;
		// Split into the pieces between its occurrences, then joined.
		const count = occurrences(text, what);
		charge(count + 1);
		building(text.length + count * (by.length - what.length));
		return new TextValue(text.split(what).join(by));
	}
});
method(TextValue, 'reverse', textOp((t) => {
	// Split into one piece per character first.
	charge(t.length);
	return new TextValue(t.split('').reverse().join(''));
}));
method(TextValue, 'lower', textOp((t) => new TextValue(t.toLowerCase())));
method(TextValue, 'split', {
	params: [one(TEXT), one(is(TextValue, RegexValue)), optional(NUMBER)],
	apply: (_env, [self, separator, n]) => {
		const text = str(self);
		if (separator instanceof RegexValue) {
			const by = regexSafety(separator, text);
			return new ListValue(n ? text.split(by, num(n)) : text.split(by));
		}
		const by = str(separator);
		// The pieces, counted before they're made: one per character for no separator.
		building(by === '' ? text.length : occurrences(text, by) + 1);
		return new ListValue(n ? text.split(by, num(n)) : text.split(by));
	}
});
method(TextValue, 'contains', textOp((t, v) => bool(str(v) !== '' && t.toLowerCase().includes(str(v).toLowerCase())), one(TEXT)));
method(TextValue, 'containsAny', textOp((t, ...v) => {
	reading(t.length * v.length);
	return bool(v.some((x) => t.toLowerCase().includes(str(x).toLowerCase())));
}, many(TEXT)));
method(TextValue, 'containsAll', textOp((t, ...v) => {
	reading(t.length * v.length);
	return bool(v.every((x) => t.toLowerCase().includes(str(x).toLowerCase())));
}, many(TEXT)));
method(TextValue, 'slice', textOp((t, start, end) => new TextValue(t.slice(num(start), end ? num(end) : undefined)), one(NUMBER), optional(NUMBER)));
method(
	TextValue,
	'repeat',
	textOp((t, count) => {
		// JavaScript's own refusal (a RangeError), which Obsidian's view meets too.
		const times = Math.trunc(num(count));
		if (times < 0 || times === Infinity) obsidianThrows(`Invalid count value: ${num(count)}`);
		building(t.length * times);
		return new TextValue(t.repeat(num(count)));
	}, one(NUMBER))
);

// ── Numbers ──

const numberOp = (fn: (n: number) => number): BasesFunction => ({ params: [one(NUMBER)], apply: (_env, [self]) => new NumberValue(fn(num(self))) });
method(NumberValue, 'round', {
	params: [one(NUMBER), optional(NUMBER)],
	apply: (_env, [self, digits]) => {
		if (digits && num(digits) > 0) {
			const scale = Math.pow(10, num(digits));
			return new NumberValue(Math.round(num(self) * scale) / scale);
		}
		return new NumberValue(Math.round(num(self)));
	}
});
method(NumberValue, 'ceil', numberOp(Math.ceil));
method(NumberValue, 'floor', numberOp(Math.floor));
method(NumberValue, 'abs', numberOp(Math.abs));
method(NumberValue, 'toFixed', {
	params: [one(NUMBER), one(NUMBER)],
	apply: (_env, [self, precision]) => {
		try {
			return new TextValue(num(self).toFixed(num(precision)));
		} catch (e) {
			// PROPAGATE as Obsidian's own throw: a precision past 100 is refused there too.
			if (e instanceof RangeError) obsidianThrows(e.message);
			throw e;
		}
	}
});
method(NumberValue, 'isEmpty', { params: [one(NUMBER)], apply: () => bool(false) });

// ── Lists ──

/** The raw numbers of a list, and its typed numbers' data; anything else is passed over. */
function numbersOf(list: ListValue): number[] {
	charge(list.ordered().data.length);
	return list.data.flatMap((item) => (typeof item === 'number' ? [item] : item instanceof NumberValue ? [item.data] : []));
}

/** The instants of a list's dates: raw text that is a date, text values that are, and dates. */
function datesOf(list: ListValue, env: BasesEnv): number[] {
	const out: number[] = [];
	charge(list.ordered().data.length);
	for (const item of list.data) {
		const text = typeof item === 'string' ? item : item instanceof TextValue ? item.raw() : null;
		const parsed = text !== null ? parseDateText(text, env.offsetAt) : null;
		if (parsed) out.push(parsed.instant);
		else if (item instanceof DateValue) out.push(item.instant);
	}
	return out;
}

const listOp = (fn: (list: ListValue, env: BasesEnv, ...args: (BValue | null)[]) => BValue, ...more: Param[]): BasesFunction => ({
	params: [one(LIST), ...more],
	apply: (env, [self, ...args]) => fn(self as ListValue, env, ...args)
});
const numbersOr = (list: ListValue, fn: (ns: number[]) => number): BValue => {
	const ns = numbersOf(list);
	return ns.length ? new NumberValue(fn(ns)) : NULL;
};
const sumOf = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
/** The comparisons sorting `n` items takes, about. */
const sortCost = (n: number) => n * Math.ceil(Math.log2(n + 1));

method(ListValue, 'isEmpty', listOp((l) => bool(l.data.length === 0)));
// A new date from the list's dates has a time, even when theirs don't, as Obsidian makes it.
method(ListValue, 'earliest', listOp((l, env) => {
	const ds = datesOf(l, env);
	return ds.length ? new DateValue(Math.min(...ds), true, env) : NULL;
}));
method(ListValue, 'latest', listOp((l, env) => {
	const ds = datesOf(l, env);
	return ds.length ? new DateValue(Math.max(...ds), true, env) : NULL;
}));
method(ListValue, 'median', listOp((l) => numbersOr(l, (ns) => {
	charge(sortCost(ns.length));
	ns.sort((a, b) => a - b);
	const mid = ns.length / 2;
	return ns.length % 2 === 0 ? (ns[mid] + ns[mid - 1]) / 2 : ns[(ns.length - 1) / 2];
})));
// The mean divides by every item, numbers or not.
method(ListValue, 'mean', listOp((l) => numbersOr(l, (ns) => sumOf(ns) / l.length())));
method(ListValue, 'max', listOp((l) => numbersOr(l, (ns) => Math.max(...ns))));
method(ListValue, 'min', listOp((l) => numbersOr(l, (ns) => Math.min(...ns))));
method(ListValue, 'sum', listOp((l) => numbersOr(l, sumOf)));
method(ListValue, 'stddev', listOp((l) => numbersOr(l, (ns) => {
	const mean = sumOf(ns) / ns.length;
	return Math.sqrt(sumOf(ns.map((n) => (n - mean) ** 2)) / ns.length);
})));
method(ListValue, 'join', listOp((l, _env, separator) => new TextValue(l.join(str(separator))), one(TEXT)));
method(ListValue, 'reverse', listOp((l) => new ListValue(l.ordered().data.slice().reverse())));
method(ListValue, 'flat', listOp((l) => {
	const out: unknown[] = [];
	// Charged per list visited, before its items are copied: one list held many times over makes a long one.
	const visit = (items: unknown[]) => {
		charge(items.length);
		for (const item of items) {
			if (item instanceof ListValue) visit(item.ordered().data);
			else if (Array.isArray(item)) visit(item);
			else out.push(item);
		}
	};
	visit(l.ordered().data);
	return new ListValue(out);
}));
method(ListValue, 'unique', listOp((l) => {
	// Grouped by text, the groups in JavaScript's key order: number-like keys first, in order.
	const groups: Record<string, BValue[]> = {};
	charge(l.length());
	for (let i = 0; i < l.length(); i++) {
		const item = l.get(i);
		const key = item.text();
		if (!Object.hasOwn(groups, key)) groups[key] = [item];
		else {
			charge(groups[key].length);
			if (!groups[key].some((seen) => strictEquals(item, seen))) groups[key].push(item);
		}
	}
	return new ListValue(Object.values(groups).flat());
}));
method(ListValue, 'contains', listOp((l, _env, value) => bool(l.includes(value!)), one(ANY)));
method(ListValue, 'containsAny', listOp((l, _env, ...values) => {
	const [only] = values;
	if (values.length === 1 && only instanceof ListValue) {
		for (let i = 0; i < only.data.length; i++) if (l.includes(only.get(i))) return bool(true);
		return bool(false);
	}
	return bool(values.some((v) => l.includes(v!)));
}, many(ANY)));
method(ListValue, 'containsAll', listOp((l, _env, ...values) => {
	const [only] = values;
	if (values.length === 1 && only instanceof ListValue) {
		for (let i = 0; i < only.data.length; i++) if (!l.includes(only.get(i))) return bool(false);
		return bool(true);
	}
	return bool(values.every((v) => l.includes(v!)));
}, many(ANY)));
method(ListValue, 'slice', listOp((l, _env, start, end) => new ListValue(l.ordered().data.slice(num(start), end ? num(end) : undefined)), one(NUMBER), optional(NUMBER)));
method(ListValue, 'sort', listOp((l) => {
	const data = l.ordered().data.slice();
	const key = (item: unknown) => (item instanceof NumberValue || item instanceof BooleanValue || item instanceof TextValue ? (item as TextValue).raw() : item instanceof BValue ? item.text() : item);
	// Text sorts by the device's language (a collator), which the server can't repeat: only numbers sort here.
	if (!data.every((item) => typeof key(item) === 'number')) unsure('sorting other than numbers');
	charge(sortCost(data.length));
	data.sort((a, b) => (key(a) as number) - (key(b) as number));
	return new ListValue(data);
}));
// Reached only when the name's case differs from `map`/`filter`/`reduce` (the evaluator works those out):
// Obsidian's registered ones then return the list as it is.
method(ListValue, 'map', listOp((l) => l, one(ANY)));
method(ListValue, 'filter', listOp((l) => l, one(is(BooleanValue))));
method(ListValue, 'reduce', listOp((l) => l, one(ANY), one(ANY)));

// ── Objects ──

method(ObjectValue, 'isEmpty', { params: [one(is(ObjectValue))], apply: (_env, [self]) => bool(!self!.isTruthy()) });
method(ObjectValue, 'keys', { params: [one(is(ObjectValue))], apply: (_env, [self]) => new ListValue((self as ObjectValue).keys()) });
// The values as stored, raw ones untyped: a property's date text is text here.
method(ObjectValue, 'values', { params: [one(is(ObjectValue))], apply: (_env, [self]) => new ListValue(Object.values((self as ObjectValue).data)) });
method(ObjectValue, 'map', { params: [one(is(ObjectValue)), one(ANY)], apply: (_env, [self]) => new ListValue(Object.values((self as ObjectValue).data)) });
method(ObjectValue, 'filter', { params: [one(is(ObjectValue)), one(is(BooleanValue))], apply: (_env, [self]) => self! });

// ── Regular expressions, dates, files, links, tags ──

method(RegexValue, 'matches', {
	params: [one(is(RegexValue)), one(TEXT)],
	apply: (_env, [self, value]) => {
		const regex = self as RegexValue;
		// One expression object serves every file in Obsidian, so `g` or `y` carry state from file to file.
		if (regex.regexp.global || regex.regexp.sticky) unsure('matches() with the g or y flag');
		return bool(regexSafety(regex, str(value)).test(str(value)));
	}
});

const dateOp = (fn: (d: DateValue, env: BasesEnv, ...args: (BValue | null)[]) => BValue, ...more: Param[]): BasesFunction => ({
	params: [one(is(DateValue)), ...more],
	apply: (env, [self, ...args]) => fn(self as DateValue, env, ...args)
});
method(DateValue, 'format', dateOp((d, env, format) => {
	// A token writes at most 17 characters for each of its own (`x`: the milliseconds since 1970, signed).
	building(str(format).length * 17);
	return new TextValue(formatDate(str(format), d.wall, d.instant, env.offsetAt(d.instant)));
}, one(TEXT)));
method(DateValue, 'date', dateOp((d) => d.dateOnly()));
method(DateValue, 'time', dateOp((d) => new TextValue(printTime(d.wall))));
method(DateValue, 'relative', dateOp((d, env) => new DateValue(d.instant, d.time, env, true)));
method(DateValue, 'isEmpty', dateOp(() => bool(false)));

const fileOp = (fn: (f: FileValue, env: BasesEnv, ...args: (BValue | null)[]) => BValue, ...more: Param[]): BasesFunction => ({
	params: [one(is(FileValue)), ...more],
	apply: (env, [self, ...args]) => fn(self as FileValue, env, ...args)
});
method(FileValue, 'asLink', fileOp((f, env, display) => new LinkValue(f.file.path, '', display, env), optional(ANY)));
method(
	FileValue,
	'hasLink',
	fileOp(
		(f, env, dest) => {
			// The file the destination names (when it names one), and the text an unresolved link must be.
			let target: string | null;
			let written: string;
			if (dest instanceof FileValue) {
				target = dest.file.path;
				written = target;
			} else if (dest instanceof LinkValue) {
				target = dest.resolve();
				written = target ?? dest.raw();
			} else {
				target = resolveLinkpath(vaultOf(env), withoutSubpath(str(dest)), '');
				written = str(dest);
			}
			const links = f.getLinks();
			charge(links.data.length);
			for (const link of links.data as LinkValue[]) {
				if (target ? link.resolve() === target : link.writtenAs(written)) return bool(true);
			}
			return bool(false);
		},
		one(is(FileValue, LinkValue, TextValue))
	)
);
method(FileValue, 'inFolder', fileOp((f, _env, folder) => {
	const wanted = obsidianFolder(str(folder));
	return bool(wanted === '/' || f.file.path.startsWith(wanted + '/'));
}, one(TEXT)));
method(FileValue, 'hasTag', fileOp((f, _env, ...tags) => {
	const wanted = tags.map((t) => new TagValue(str(t)));
	const have = f.getTags();
	charge(have.data.length * wanted.length);
	return bool(have.data.some((t) => wanted.some((w) => (t as TagValue).matches(w))));
}, many(TEXT)));
// The key as written: letter case counts here, unlike reading the property.
method(FileValue, 'hasProperty', fileOp((f, _env, property) => bool(f.getProps().keys().includes(str(property))), one(TEXT)));

method(LinkValue, 'linksTo', {
	params: [one(is(LinkValue)), one(is(FileValue))],
	// The link's whole text as written, `#…` kept (so `[[Plan#Goals]]` never leads to `Plan.md`), resolved from no
	// particular file: where the link is written doesn't count.
	apply: (env, [self, file]) => bool(resolveLinkpath(vaultOf(env), (self as LinkValue).raw(), '') === (file as FileValue).file.path)
});
method(LinkValue, 'asFile', { params: [one(is(LinkValue))], apply: (env, [self]) => fileAt(env, (self as LinkValue).resolve()) });

method(TagValue, 'matches', { params: [one(is(TagValue)), one(TEXT)], apply: (_env, [self, tag]) => bool((self as TagValue).matches(tag!)) });

/** Obsidian's folder argument: runs of `/` or `\\` as one `/`, none at either end, `/` for the root. */
function obsidianFolder(text: string): string {
	const trimmed = text.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '') || '/';
	return trimmed.replace(/\u00A0|\u202F/g, ' ').normalize('NFC');
}
