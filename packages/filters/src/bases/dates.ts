import { FilterEvalError } from '../evaluate';

/*
	──────────────────────────────
	   Dates as Obsidian keeps them
	──────────────────────────────
	Obsidian's dates are JavaScript Dates on the reader's device: an instant, read and changed through its local
	fields. Here too a date is an instant; its WALL-CLOCK time (local fields written as if in UTC, so
	`getUTCHours()` is the local hour) is worked on, and `OffsetAt` turns one into the other in that time zone.

	→ KEY: a wall time becomes an instant only through `toInstant`, as a JavaScript Date's local fields do: a time
	  in the hour skipped when the clocks go forward moves on by that hour (02:30 → 03:30), and one in the hour
	  that repeats when they go back is the first of the two.
	→ GOTCHA: offsets are whole minutes (`zoneOffsetAt` rounds), where JavaScript keeps seconds: only a local mean
	  time from before about 1900 has seconds, and only an instant (`timestamp`, `x`) shows them.
*/

/** The reader's time zone: minutes ahead of UTC at an instant, daylight saving included. */
export type OffsetAt = (instant: number) => number;

export const DAY = 86_400_000;
const MINUTE = 60_000;

/**
 * The server can't be sure it reads this as Obsidian does.
 * @throws FilterEvalError always: a lenient match counts the leaf as unknown
 */
export function unsure(what: string): never {
	throw new FilterEvalError(`not read as Obsidian reads it: ${what}`);
}

/** The local wall-clock time of an instant. */
export const toWall = (instant: number, offsetAt: OffsetAt): number => instant + offsetAt(instant) * MINUTE;

/**
 * The instant of a wall-clock time, as JavaScript picks it: the earlier of two in a repeated hour, and for a
 * skipped one the offset from before the change (so the time lands after the gap).
 */
export function toInstant(wall: number, offsetAt: OffsetAt): number {
	// Changes are months apart, so a day either side sees the offsets on both sides of any change near `wall`.
	const before = offsetAt(wall - DAY);
	const after = offsetAt(wall + DAY);
	const fits = [...new Set([before, after])].map((o) => wall - o * MINUTE).filter((at) => toWall(at, offsetAt) === wall);
	return fits.length ? Math.min(...fits) : wall - before * MINUTE;
}

/**
 * A wall-clock time from its fields, with JavaScript's overflow (month 13 is January next year) and with years
 * 0–99 kept as they are (Date.UTC would read 99 as 1999).
 */
export function wallOf(year: number, month: number, day: number, hours = 0, minutes = 0, seconds = 0, ms = 0): number {
	const d = new Date(0);
	d.setUTCFullYear(year, month, day);
	d.setUTCHours(hours, minutes, seconds, ms);
	return d.getTime();
}

/** Obsidian's date-only text (a date's property value, `date("…")`). */
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Obsidian's date-time text: a `T` or a space, seconds, a fraction and a zone optional. */
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})([ T])(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** A date Obsidian read from text: its instant, and whether it has a time of day. */
export interface ParsedDate {
	instant: number;
	time: boolean;
}

/**
 * Text as Obsidian reads it into a date (its Date value's parseFromString): `2026-12-09` is that day at local
 * midnight, `2026-12-09T10:30` (or with a space) a local date-time, and one with `Z` or `+01:00` that instant.
 * @returns the date, or null when the text isn't one (Obsidian keeps such text as text)
 * @throws FilterEvalError where the server can't be sure how the browser engine reads it: a day, month or time
 *   out of range, more than three digits of a second, or a zone other than `Z`/`±hh:mm` after a `T`
 */
export function parseDateText(text: string, offsetAt: OffsetAt): ParsedDate | null {
	const day = DATE_ONLY.exec(text);
	if (day) return { instant: toInstant(checkedWall(+day[1], +day[2], +day[3], 0, 0, 0, 0), offsetAt), time: false };
	const m = DATE_TIME.exec(text);
	if (!m) return null;
	const [, y, mo, d, sep, h, mi, s, fraction, zone] = m;
	if (fraction && fraction.length > 3) return unsure('a date-time with more than milliseconds');
	if ((fraction || zone) && sep === ' ') return unsure('a date-time with a space and a fraction or zone');
	const ms = fraction ? +fraction.padEnd(3, '0') : 0;
	const wall = checkedWall(+y, +mo, +d, +h, +mi, +(s ?? 0), ms);
	if (!zone) return { instant: toInstant(wall, offsetAt), time: true };
	if (zone !== 'Z' && !/^[+-]\d{2}:\d{2}$/.test(zone)) return unsure('a time zone written without a colon');
	const offset = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (+zone.slice(1, 3) * 60 + +zone.slice(4, 6));
	return { instant: wall - offset * MINUTE, time: true };
}

/**
 * A date's wall-clock time from text fields, refusing what a browser engine may read differently.
 * @throws FilterEvalError for a month, day, hour, minute or second out of range
 */
function checkedWall(year: number, month: number, day: number, hours: number, minutes: number, seconds: number, ms: number): number {
	const days = new Date(wallOf(year, month, 0)).getUTCDate();
	if (month < 1 || month > 12 || day < 1 || day > days || hours > 23 || minutes > 59 || seconds > 59) return unsure('a date out of range');
	return wallOf(year, month - 1, day, hours, minutes, seconds, ms);
}

/** `YYYY-MM-DD` of a wall-clock time (the year padded to four digits). */
export function printDate(wall: number): string {
	const d = new Date(wall);
	return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** `HH:mm:ss` of a wall-clock time. */
export function printTime(wall: number): string {
	const d = new Date(wall);
	return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The parts of a duration, as Obsidian keeps them (scaling may leave fractions). */
export interface DurationParts {
	years: number;
	months: number;
	days: number;
	hours: number;
	minutes: number;
	seconds: number;
	milliseconds: number;
}

/** An ISO duration anywhere in the text: `P`, optional years to days, then a `T` that must be there. */
const ISO_DURATION = /P(?:([.,\d]+)Y)?(?:([.,\d]+)M)?(?:([.,\d]+)W)?(?:([.,\d]+)D)?T(?:([.,\d]+)H)?(?:([.,\d]+)M)?(?:([.,\d]+)S)?/;
/** A duration of one unit: `3d`, `-2 weeks`, `1M` (a month), `1m` (a minute). */
const UNIT_DURATION = /^(-?\d+) ?([dhmswMy]|(?:second|minute|hour|day|week|month|year)s?)$/;

/**
 * Text as Obsidian reads it into a duration (its Duration value's parseFromString).
 * → GOTCHA: the ISO form isn't anchored and needs its `T`: `"SEPT"` is a zero duration and `"P1D"` is none;
 *   `"1 day"` is a day, `"1 Day"` and `"5ms"` are none.
 * @returns the duration, or null when the text isn't one
 * @throws FilterEvalError for an ISO part that reads as no number (`P.YT`)
 */
export function parseDuration(text: string): DurationParts | null {
	const iso = ISO_DURATION.exec(text);
	if (iso) {
		const n = (part: string | undefined) => (part === undefined ? 0 : parseInt(part));
		const parts = { years: n(iso[1]), months: n(iso[2]), days: n(iso[3]) * 7 + n(iso[4]), hours: n(iso[5]), minutes: n(iso[6]), seconds: n(iso[7]), milliseconds: 0 };
		if (Object.values(parts).some(Number.isNaN)) return unsure('a duration part that is no number');
		return parts;
	}
	const one = UNIT_DURATION.exec(text);
	if (!one) return null;
	const n = parseFloat(one[1]);
	const unit = one[2];
	const parts = { years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0, milliseconds: 0 };
	if (/^(y|years?)$/.test(unit)) parts.years = n;
	else if (/^(M|months?)$/.test(unit)) parts.months = n;
	else if (/^(w|weeks?)$/.test(unit)) parts.days = n * 7;
	else if (/^(d|days?)$/.test(unit)) parts.days = n;
	else if (/^(h|hours?)$/.test(unit)) parts.hours = n;
	else if (/^(m|minutes?)$/.test(unit)) parts.minutes = n;
	else parts.seconds = n;
	return parts;
}

/**
 * An instant moved by a duration as Obsidian moves a date: years, then months, days, hours, minutes, seconds and
 * milliseconds, each through the local field (so a month from 31 January is 3 March, and a day across a clock
 * change keeps the time of day), each step read back into an instant as JavaScript does.
 * @param sign - 1 to add, -1 to subtract
 * @returns the new instant, and whether a part under a day moved it (the result then has a time)
 * @throws FilterEvalError when a part is no number (the date would be invalid)
 */
export function addDuration(instant: number, d: DurationParts, sign: 1 | -1, offsetAt: OffsetAt): { instant: number; timed: boolean } {
	let at = instant;
	const step = (amount: number, get: (x: Date) => number, set: (x: Date, v: number) => void) => {
		if (amount === 0) return;
		const local = new Date(toWall(at, offsetAt));
		// JavaScript's setters drop a fraction towards zero.
		const value = Math.trunc(get(local) + sign * amount);
		if (!Number.isFinite(value)) unsure('a date moved by no number');
		set(local, value);
		at = toInstant(local.getTime(), offsetAt);
	};
	step(d.years, (x) => x.getUTCFullYear(), (x, v) => x.setUTCFullYear(v));
	step(d.months, (x) => x.getUTCMonth(), (x, v) => x.setUTCMonth(v));
	step(d.days, (x) => x.getUTCDate(), (x, v) => x.setUTCDate(v));
	step(d.hours, (x) => x.getUTCHours(), (x, v) => x.setUTCHours(v));
	step(d.minutes, (x) => x.getUTCMinutes(), (x, v) => x.setUTCMinutes(v));
	step(d.seconds, (x) => x.getUTCSeconds(), (x, v) => x.setUTCSeconds(v));
	step(d.milliseconds, (x) => x.getUTCMilliseconds(), (x, v) => x.setUTCMilliseconds(v));
	return { instant: at, timed: d.hours !== 0 || d.minutes !== 0 || d.seconds !== 0 || d.milliseconds !== 0 };
}

/*
	`date.format(…)`: moment.js's tokens, those that read the same in every language. A token named by a
	language (month and day names, `Do`, `A`, `L`…) or one rarely used (weeks, eras) makes the format unsure.
*/

/**
 * moment's tokens in its own order of trying them: a `[…]` literal (1), a backslash (2) before a token (3) or
 * any other character (4). A character no alternative takes (a line break) is dropped, as moment drops it.
 */
const FORMAT_TOKEN =
	/(\[[^[]*\])|(\\?)(?:([Hh]mm(?:ss)?|Mo|MM?M?M?|Do|DDDo|DD?D?D?|ddd?d?|do?|w[o|w]?|W[o|W]?|Qo?|N{1,5}|YYYYYY|YYYYY|YYYY|YY|y{2,4}|yo?|gg(?:ggg?)?|GG(?:GGG?)?|e|E|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?)|(.))/g;
/** moment's language-named formats (`L`, `LT`, `ll`…), which it expands first. */
const LOCAL_TOKEN = /\[[^[]*\]|\\?(?:LTS|LT|LL?L?L?|l{1,4})/g;

/**
 * A date written with a moment.js format, as `date.format(…)` writes it.
 * @param wall - the date's wall-clock time
 * @param instant - the same date as an instant (for `X`, `x`, `Z`)
 * @param offset - minutes ahead of UTC at that instant
 * @throws FilterEvalError for a token the server doesn't write as Obsidian would (see above)
 */
export function formatDate(format: string, wall: number, instant: number, offset: number): string {
	for (const m of format.matchAll(LOCAL_TOKEN)) if (!m[0].startsWith('[') && !m[0].startsWith('\\')) unsure(`the date format "${m[0]}"`);
	const d = new Date(wall);
	const fields = {
		year: d.getUTCFullYear(),
		month: d.getUTCMonth() + 1,
		day: d.getUTCDate(),
		weekday: d.getUTCDay(),
		hours: d.getUTCHours(),
		minutes: d.getUTCMinutes(),
		seconds: d.getUTCSeconds(),
		ms: d.getUTCMilliseconds()
	};
	const dayOfYear = Math.round((wallOf(fields.year, fields.month - 1, fields.day) - wallOf(fields.year, 0, 1)) / DAY) + 1;
	const zero = (n: number, width: number) => (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(width, '0');
	const h12 = fields.hours % 12 || 12;
	const zoneText = (sep: string) => {
		const abs = Math.abs(offset);
		return (offset < 0 ? '-' : '+') + zero(Math.trunc(abs / 60), 2) + sep + zero(abs % 60, 2);
	};
	const write: Record<string, () => string> = {
		M: () => String(fields.month),
		MM: () => zero(fields.month, 2),
		D: () => String(fields.day),
		DD: () => zero(fields.day, 2),
		DDD: () => String(dayOfYear),
		DDDD: () => zero(dayOfYear, 3),
		d: () => String(fields.weekday),
		E: () => String(fields.weekday || 7),
		Q: () => String(Math.ceil(fields.month / 3)),
		YY: () => zero(fields.year % 100, 2),
		YYYY: () => zero(fields.year, 4),
		H: () => String(fields.hours),
		HH: () => zero(fields.hours, 2),
		h: () => String(h12),
		hh: () => zero(h12, 2),
		k: () => String(fields.hours || 24),
		kk: () => zero(fields.hours || 24, 2),
		m: () => String(fields.minutes),
		mm: () => zero(fields.minutes, 2),
		s: () => String(fields.seconds),
		ss: () => zero(fields.seconds, 2),
		Hmm: () => `${fields.hours}${zero(fields.minutes, 2)}`,
		Hmmss: () => `${fields.hours}${zero(fields.minutes, 2)}${zero(fields.seconds, 2)}`,
		hmm: () => `${h12}${zero(fields.minutes, 2)}`,
		hmmss: () => `${h12}${zero(fields.minutes, 2)}${zero(fields.seconds, 2)}`,
		X: () => String(Math.floor(instant / 1000)),
		x: () => String(instant),
		Z: () => zoneText(':'),
		ZZ: () => zoneText('')
	};
	let out = '';
	for (const [, literal, escaped, token, other] of format.matchAll(FORMAT_TOKEN)) {
		if (literal !== undefined) out += literal.slice(1, -1);
		// moment drops every backslash of an escaped token and writes the rest as it is.
		else if (escaped) out += (token ?? other).replace(/\\/g, '');
		else if (other !== undefined) out += other;
		else if (/^S{1,9}$/.test(token)) {
			const n = token.length;
			const digits = n < 3 ? Math.trunc(fields.ms / 10 ** (3 - n)) : fields.ms * 10 ** (n - 3);
			out += String(digits).padStart(n, '0');
		}
		else if (Object.hasOwn(write, token)) out += write[token]();
		else unsure(`the date format token "${token}"`);
	}
	return out;
}
