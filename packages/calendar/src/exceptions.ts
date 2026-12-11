/*
	──────────────────────────────
	     Pauses and changes
	──────────────────────────────
	`Repeat Pauses` entries: `2027-02-10` or `2026-12-21 to 2027-01-03`.
	`Repeat Changes` entries, naming the day a repetition was SUPPOSED to happen:
	  `2026-12-16 08:00-13:00`                 new times that day
	  `2026-12-16 22:00-02:00`                 an end before the start means the next day
	  `2026-12-16 moved to 2026-12-17`         another day, same times
	  `2026-12-16 moved to 2026-12-17 08:00-15:00`
*/

import { clock, parseClock, parseWhen, type Day } from './dates';

/** A pause: every repetition supposed to start from `from` to `to` (inclusive) is skipped. */
export interface Pause {
	from: Day;
	to: Day;
}

/** A change to one repetition, named by the day it was supposed to happen on. */
export interface Change {
	/** The day the repetition would have happened. */
	original: Day;
	/** The day it happens instead; null keeps the original day. */
	day: Day | null;
	/** New start and end, minutes after midnight; null keeps the event's own times. */
	times: { start: number; end: number } | null;
}

const asDay = (text: string): Day | null => {
	const when = parseWhen(text);
	return when && when.minutes === null ? when.day : null;
};

/** Reads one pause entry; null when unreadable. */
export function parsePause(text: string): Pause | null {
	const t = text.trim();
	const range = /^(\S+) to (\S+)$/i.exec(t);
	if (range) {
		const from = asDay(range[1]);
		const to = asDay(range[2]);
		return from && to && from <= to ? { from, to } : null;
	}
	const day = asDay(t);
	return day ? { from: day, to: day } : null;
}

/** Writes a pause entry. */
export const formatPause = (p: Pause): string => (p.from === p.to ? p.from : `${p.from} to ${p.to}`);

function parseTimes(text: string): { start: number; end: number } | null {
	const m = /^(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})$/.exec(text.trim());
	if (!m) return null;
	const start = parseClock(m[1]);
	const end = parseClock(m[2]);
	return start === null || end === null || start === end ? null : { start, end };
}

/** Reads one change entry; null when unreadable. */
export function parseChange(text: string): Change | null {
	const t = text.trim().replace(/\s+/g, ' ');
	const moved = /^(\S+) moved to (\S+)(?: (.+))?$/i.exec(t);
	if (moved) {
		const original = asDay(moved[1]);
		const day = asDay(moved[2]);
		const times = moved[3] ? parseTimes(moved[3]) : null;
		if (!original || !day || (moved[3] && !times)) return null;
		return { original, day, times };
	}
	const timed = /^(\S+) (.+)$/.exec(t);
	if (!timed) return null;
	const original = asDay(timed[1]);
	const times = parseTimes(timed[2]);
	return original && times ? { original, day: null, times } : null;
}

/** Writes a change entry. */
export function formatChange(c: Change): string {
	const times = c.times ? ` ${clock(c.times.start)}-${clock(c.times.end)}` : '';
	return c.day ? `${c.original} moved to ${c.day}${times}` : `${c.original}${times}`;
}
