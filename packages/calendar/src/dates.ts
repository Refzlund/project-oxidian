/*
	──────────────────────────────
	       Calendar dates
	──────────────────────────────
	Wall-clock dates and times as plain strings and numbers, never `Date`, so a
	"floating" event (no time zone) means the same clock time on every device.

	→ A day is `YYYY-MM-DD`; a moment on the wall clock is `YYYY-MM-DDTHH:MM`.
	→ GOTCHA: the Kotlin port (`android/calendar`) mirrors every function here.
	  Change one, change both, and add an example to `examples/examples.json`.
*/

/** A calendar day, written `YYYY-MM-DD`. */
export type Day = string;

/** A wall-clock moment, written `YYYY-MM-DDTHH:MM`. */
export type DayTime = string;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** Weekday names, Monday first (ISO numbering: Monday is 1). */
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
] as const;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/**
 * @description Reads a value written as a day or a day and time.
 * @param value - a property value: a string, or a `Date` a YAML reader made from it
 * @returns the day and, for timed values, minutes after midnight; null when unreadable
 */
export function parseWhen(value: unknown): { day: Day; minutes: number | null } | null {
	if (value instanceof Date && !Number.isNaN(value.getTime())) {
		// A YAML reader turns `2026-12-24` into midnight UTC; read it back the same way.
		const day = `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
		const minutes = value.getUTCHours() * 60 + value.getUTCMinutes();
		return { day, minutes: minutes === 0 ? null : minutes };
	}
	if (typeof value !== 'string') return null;
	const text = value.trim();
	const d = DAY.exec(text);
	if (d) return validDay(+d[1], +d[2], +d[3]) ? { day: text, minutes: null } : null;
	const t = DAY_TIME.exec(text);
	if (!t) return null;
	const [, y, m, dd, hh, mm] = t;
	if (!validDay(+y, +m, +dd) || +hh > 23 || +mm > 59) return null;
	return { day: `${y}-${m}-${dd}`, minutes: +hh * 60 + +mm };
}

function validDay(y: number, m: number, d: number): boolean {
	return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

/** True for a leap year in the Gregorian calendar. */
export const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Days in month `m` (1–12) of year `y`. */
export function daysInMonth(y: number, m: number): number {
	return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** Splits a day into numbers. */
export function parts(day: Day): { y: number; m: number; d: number } {
	return { y: +day.slice(0, 4), m: +day.slice(5, 7), d: +day.slice(8, 10) };
}

/** Builds a day from numbers (no range check). */
export const dayOf = (y: number, m: number, d: number): Day => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** Days since 1970-01-01 (negative before it), the arithmetic base for every day sum. */
export function ordinal(day: Day): number {
	const { y, m, d } = parts(day);
	return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** The day `n` days after 1970-01-01. */
export function fromOrdinal(n: number): Day {
	const date = new Date(n * 86_400_000);
	return dayOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** The day `n` days after `day` (n may be negative). */
export const addDays = (day: Day, n: number): Day => fromOrdinal(ordinal(day) + n);

/** Whole days from `a` to `b`. */
export const daysBetween = (a: Day, b: Day): number => ordinal(b) - ordinal(a);

/** ISO weekday: Monday 1 … Sunday 7. */
export function weekday(day: Day): number {
	// 1970-01-01 was a Thursday (4).
	return ((((ordinal(day) + 3) % 7) + 7) % 7) + 1;
}

/** The Monday of `day`'s week. */
export const mondayOf = (day: Day): Day => addDays(day, 1 - weekday(day));

/** ISO week number and its year, as in "Week 51 of 2026". */
export function isoWeek(day: Day): { week: number; year: number } {
	const thursday = addDays(day, 4 - weekday(day));
	const year = parts(thursday).y;
	const week = Math.floor(daysBetween(dayOf(year, 1, 1), thursday) / 7) + 1;
	return { week, year };
}

/** Writes a wall-clock moment. */
export const dayTime = (day: Day, minutes: number): DayTime => `${day}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** Moves a wall-clock moment by `minutes`, carrying into other days. */
export function addMinutes(day: Day, minutes: number, delta: number): { day: Day; minutes: number } {
	const total = minutes + delta;
	const days = Math.floor(total / 1440);
	return { day: addDays(day, days), minutes: total - days * 1440 };
}

/** Writes minutes after midnight as `HH:MM`. */
export const clock = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** Reads `HH:MM` (or `H:MM`) into minutes after midnight; null when unreadable. */
export function parseClock(text: string): number | null {
	const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
	if (!m || +m[1] > 23 || +m[2] > 59) return null;
	return +m[1] * 60 + +m[2];
}

/*
	──────────────────────────────
	         Time zones
	──────────────────────────────
	Wall clock ↔ instant, matching java.time's rules so the phone agrees:
	→ a wall time that doesn't exist (spring forward) moves later by the gap;
	→ a wall time that happens twice (fall back) takes the earlier instant.
*/

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
	let f = formatters.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit'
		});
		formatters.set(zone, f);
	}
	return f;
}

/** True when `zone` is an IANA zone this runtime knows. */
export function isZone(zone: string): boolean {
	try {
		formatter(zone);
		return true;
	} catch {
		// RECOVER: an unknown zone is reported to the caller as "not a zone".
		return false;
	}
}

/** Minutes the zone is ahead of UTC at `instant` (ms). */
export function offsetAt(zone: string, instant: number): number {
	const p = Object.fromEntries(formatter(zone).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
	const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
	return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / 60_000);
}

/**
 * @description The instant (ms since epoch) a wall-clock moment happens in `zone`.
 * @param day - the wall-clock day
 * @param minutes - minutes after midnight on that day
 * @param zone - an IANA zone
 */
export function toInstant(day: Day, minutes: number, zone: string): number {
	const local = ordinal(day) * 86_400_000 + minutes * 60_000;
	// The two offsets around this wall time: before and after any change within a day.
	const before = offsetAt(zone, local - 86_400_000);
	const after = offsetAt(zone, local + 86_400_000);
	const candidates = [...new Set([before, after])].map((o) => local - o * 60_000).filter((t) => {
		const back = local - offsetAt(zone, t) * 60_000;
		return back === t;
	});
	if (candidates.length) return Math.min(...candidates);
	// A gap (spring forward): java.time moves the wall time later by the gap's length.
	return local - before * 60_000;
}

/** The wall clock in `zone` at `instant`. */
export function fromInstant(instant: number, zone: string): { day: Day; minutes: number } {
	const shifted = instant + offsetAt(zone, instant) * 60_000;
	const dayNumber = Math.floor(shifted / 86_400_000);
	return { day: fromOrdinal(dayNumber), minutes: Math.floor((shifted - dayNumber * 86_400_000) / 60_000) };
}
