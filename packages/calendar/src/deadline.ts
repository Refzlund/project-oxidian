/*
	──────────────────────────────
	          Deadlines
	──────────────────────────────
	An entry with a `Deadline` property is a deadline. `Deadline` is the lead-up: how long before the
	entry's start it becomes present (a number is days; text like `2 weeks` or `3 hours` is read too).
	The entry's start is what it's due by; `Start` and `End` keep meaning what they always meant.

	→ KEY: the stage comes from whole calendar days left, in the viewer's zone: over 7 is `far`, 3–7
	  `soon`, 1–2 `near`, 0 `today`, below 0 `overdue`.
	→ KEY: only a ONE-DAY entry that doesn't repeat can be overdue; it stays until it's done. One-day
	  means it ends on the day it starts, with or without an `End` (the editor writes `End` for every
	  timed entry, so "no End" could not be the test). A longer entry (a trip) shows `now` while it runs
	  and then leaves. A past repetition just leaves: there's nowhere to mark one repetition done.
	→ GOTCHA: an overdue entry is expanded from two days before its `Start`: `Start` is a day in the
	  event's own zone, and a zoned entry can fall on the day before in the viewer's.
	→ GOTCHA: mirrored in the Kotlin port (`Deadline.kt`) and graded by `deadlines` in the shared
	  example table, so both engines agree on the stage, the days left and the countdown.
*/

import { addDays, daysBetween, fromInstant, toInstant, type Day } from './dates';
import type { CalEvent } from './event';
import { expand, type Occurrence } from './expand';

/** How far along a deadline is, from far off to past due. */
export type DeadlineStage = 'far' | 'soon' | 'near' | 'today' | 'overdue' | 'now';

/** The urgency colour per stage; null for `far`, which uses the theme's text colour. */
export const DEADLINE_COLORS: Readonly<Record<DeadlineStage, string | null>> = {
	far: null,
	soon: '#f5b14c',
	near: '#ff8a4c',
	today: '#ff4d5e',
	overdue: '#ff4d5e',
	now: '#ff4d5e'
};

/** One deadline as it stands at a moment. */
export interface DeadlineState {
	/** The occurrence that's due: for a repeating entry, the next one. */
	occurrence: Occurrence;
	stage: DeadlineStage;
	/** Whole days from today to the due day, in the viewer's zone; negative when overdue. */
	daysLeft: number;
	/** The share of the lead-up that has passed, 0 to 1 (1 from the due moment on). */
	progress: number;
	/** The countdown shown beside the name: `14d`, `Tomorrow`, `Today`, `2d late`, `Now`. */
	countdown: string;
	/** The urgency colour, or null for the theme's text colour. */
	color: string | null;
	/** The instant the lead-up began (ms). */
	presentFrom: number;
	/** The instant it's due (ms): the occurrence's start, midnight for an all-day entry. */
	dueAt: number;
}

const UNIT_MINUTES: Record<string, number> = {
	m: 1,
	min: 1,
	mins: 1,
	minute: 1,
	minutes: 1,
	h: 60,
	hour: 60,
	hours: 60,
	d: 1440,
	day: 1440,
	days: 1440,
	w: 10080,
	week: 10080,
	weeks: 10080,
	month: 43200,
	months: 43200
};

/**
 * @description Reads a `Deadline` value as the lead-up's length.
 * @param value - the property's value: a number of days, or text such as `7`, `2 weeks`, `3 hours`, `5d`
 * @returns the lead-up in minutes, or null when it can't be read (negative, or an unknown unit)
 * @example parseDeadline('2 weeks') // 20160
 */
export function parseDeadline(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 1440) : null;
	if (typeof value !== 'string') return null;
	const match = /^(\d+(?:[.,]\d+)?)\s*([a-z]*)$/.exec(value.trim().toLowerCase());
	if (!match) return null;
	const amount = Number(match[1].replace(',', '.'));
	const unit = match[2] === '' ? 1440 : UNIT_MINUTES[match[2]];
	return unit === undefined ? null : Math.round(amount * unit);
}

/** The words that say an entry is done, in a checkbox or a text property such as `Status`. */
const DONE_WORDS = new Set(['true', 'yes', 'done', 'complete', 'completed', 'finished']);

/**
 * @description True when a `Done` value says the entry is done: a ticked checkbox, or text such as
 * `Done`, `Completed` or `Finished` in any capitals (so a `Status` property can stand in for `Done`).
 */
export function isDoneValue(value: unknown): boolean {
	if (value === true) return true;
	if (Array.isArray(value)) return value.some(isDoneValue);
	return typeof value === 'string' && DONE_WORDS.has(value.trim().toLowerCase());
}

/**
 * @description The value that marks an entry done, matching what its `Done` property holds now: the
 * word `Done` where it holds text, `Done` added where it holds a list (the list kept), a tick where
 * it's a checkbox. A property the note doesn't have yet is a tick when it's `Done` itself, and the
 * word when the vault reads done from another property (a `Status`).
 * @param current - the property's value now; undefined when the note doesn't have it
 * @param textual - true when the property is not the standard `Done` (the vault's lists name another)
 */
export function doneValueFor(current: unknown, textual = false): true | string | unknown[] {
	if (Array.isArray(current)) return [...current, 'Done'];
	if (typeof current === 'string') return current.trim() === '' || current.trim().toLowerCase() === 'false' ? (textual ? 'Done' : true) : 'Done';
	if (current === undefined || current === null) return textual ? 'Done' : true;
	return true;
}

/** The stage for a number of whole days left. */
function stageFor(daysLeft: number): DeadlineStage {
	if (daysLeft < 0) return 'overdue';
	if (daysLeft === 0) return 'today';
	if (daysLeft <= 2) return 'near';
	if (daysLeft <= 7) return 'soon';
	return 'far';
}

/** The countdown text for a stage and days left. */
function countdownFor(stage: DeadlineStage, daysLeft: number): string {
	if (stage === 'now') return 'Now';
	if (stage === 'today') return 'Today';
	if (stage === 'overdue') return `${-daysLeft}d late`;
	if (daysLeft === 1) return 'Tomorrow';
	return `${daysLeft}d`;
}

/** True when an occurrence ends on the day it starts (a timed one ending at midnight counts). */
function isOneDay(o: Occurrence): boolean {
	if (o.end === o.start) return true;
	return !o.allDay && o.endMinutes === 0 && daysBetween(o.start, o.end) === 1;
}

/**
 * @description The stage of an occurrence whose lead-up has begun, or null when it has passed and is gone.
 * Before its start it counts down. While it runs it's `now` (an all-day one-day entry: `today`). After
 * it ends, a one-day entry stays `today` for the rest of its day, then is overdue when it can be;
 * anything else is gone.
 */
function stageAt(now: number, span: { start: number; end: number }, o: Occurrence, daysLeft: number, canBeOverdue: boolean): DeadlineStage | null {
	if (now < span.start) return stageFor(daysLeft);
	const oneDay = isOneDay(o);
	if (now < span.end) return o.allDay && oneDay ? 'today' : 'now';
	if (!oneDay) return null;
	if (daysLeft >= 0) return 'today';
	return canBeOverdue ? 'overdue' : null;
}

/** The instant an occurrence starts, and the instant it ends, in the viewer's zone. */
function spanOf(o: Occurrence, zone: string): { start: number; end: number } {
	if (o.allDay) return { start: toInstant(o.start, 0, zone), end: toInstant(addDays(o.end, 1), 0, zone) };
	return { start: toInstant(o.start, o.startMinutes ?? 0, zone), end: toInstant(o.end, o.endMinutes ?? 0, zone) };
}

/**
 * @description An entry's deadline as it stands at `now`.
 * @param event - the entry, read with `readEvent`
 * @param now - the moment (ms)
 * @param zone - the viewer's IANA zone; days are counted in it
 * @returns the state, or null when the entry isn't a deadline, is done, or isn't present at `now`
 *   (its lead-up hasn't begun, or it has passed and can't be overdue)
 */
export function deadlineState(event: CalEvent, now: number, zone: string): DeadlineState | null {
	if (event.deadline === null || event.done) return null;
	const lead = event.deadline;
	const today = fromInstant(now, zone).day;
	// Only a one-off can be overdue (whether it's one day long is decided per occurrence, in `stageAt`).
	const canBeOverdue = event.rule === null;

	// An entry that can be overdue is looked at from its own start, however long ago that was (see the header's GOTCHA).
	const recent = addDays(today, -2);
	const ownStart = addDays(event.start, -2);
	const from = canBeOverdue && ownStart < recent ? ownStart : recent;
	const to = addDays(today, Math.ceil(lead / 1440) + 2);
	for (const occurrence of expand(event, from, to, zone)) {
		const span = spanOf(occurrence, zone);
		const presentFrom = span.start - lead * 60_000;
		// Occurrences come in order, so every later one is further off too.
		if (now < presentFrom) return null;
		const daysLeft = daysBetween(today, occurrence.start);
		const stage = stageAt(now, span, occurrence, daysLeft, canBeOverdue);
		if (stage === null) continue;
		const progress = lead === 0 || now >= span.start ? 1 : (now - presentFrom) / (span.start - presentFrom);
		return { occurrence, stage, daysLeft, progress, countdown: countdownFor(stage, daysLeft), color: DEADLINE_COLORS[stage], presentFrom, dueAt: span.start };
	}
	return null;
}

/** A deadline in a list, with whatever the caller keeps beside it (the note, the calendar). */
export interface ListedDeadline<T> {
	item: T;
	state: DeadlineState;
}

/**
 * @description The deadlines present at `now`, overdue first, then by when they're due.
 * @param items - the entries, each with its event
 * @param now - the moment (ms)
 * @param zone - the viewer's IANA zone
 */
export function presentDeadlines<T>(items: Iterable<{ item: T; event: CalEvent }>, now: number, zone: string): ListedDeadline<T>[] {
	const out: ListedDeadline<T>[] = [];
	for (const { item, event } of items) {
		const state = deadlineState(event, now, zone);
		if (state) out.push({ item, state });
	}
	return out.sort((a, b) => {
		const overdue = Number(b.state.stage === 'overdue') - Number(a.state.stage === 'overdue');
		return overdue || a.state.dueAt - b.state.dueAt;
	});
}

/** The day a deadline is due on, for tests and lists. */
export const dueDay = (state: DeadlineState): Day => state.occurrence.start;
