/*
	──────────────────────────────
	    The Deadline field's choices
	──────────────────────────────
	What every event editor (the plugin's, the companion app's) offers for `Deadline`: the lead-up
	presets, which one a note's value matches, and the value written back. A plain number of days stays
	a NUMBER, so a note reads `Deadline: 7`, as the owner described it.

	→ KEY: the presets are in days and match a note's value by LENGTH, so `1 week` opens as "1 week before".
*/

import { addMinutes, type Day } from './dates';
import { parseDeadline } from './deadline';

/** The choice for "not a deadline" (no `Deadline` property). */
export const NO_DEADLINE = '';
/** The choice that shows a text field for any lead-up (`2 weeks`, `3 hours`, `10`). */
export const CUSTOM_DEADLINE = 'custom';

/** The lead-ups offered in the menu, in days. */
export const DEADLINE_PRESETS: readonly { value: string; label: string }[] = [
	{ value: '1', label: '1 day before' },
	{ value: '3', label: '3 days before' },
	{ value: '7', label: '1 week before' },
	{ value: '14', label: '2 weeks before' },
	{ value: '30', label: '1 month before' }
];

/**
 * @description Which menu choice a `Deadline` text is: none, a preset of the same length, or custom.
 * @param text - the field's text as written in the note ('' for none)
 */
export function deadlineChoice(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return NO_DEADLINE;
	const minutes = parseDeadline(trimmed);
	const preset = DEADLINE_PRESETS.find((p) => Number(p.value) * 1440 === minutes);
	return preset ? preset.value : CUSTOM_DEADLINE;
}

/**
 * @description The value to write for a `Deadline` text: a number when it's a plain number of days,
 * otherwise the text as typed.
 */
export function deadlineValue(text: string): string | number {
	const trimmed = text.trim();
	return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed;
}

/**
 * @description `Deadline` as an editor's field shows it: its text, or any other value as written (`true`),
 * so an unreadable one shows as an error that can be cleared rather than as "Not a deadline".
 * @param value - the property's value; undefined or null when the note has none
 * @returns the text, '' when the note has no `Deadline`
 */
export function deadlineFieldText(value: unknown): string {
	if (value === null || value === undefined) return '';
	let text = '';
	if (typeof value === 'string') text = value.trim();
	else if (typeof value === 'number') text = String(value);
	else if (value instanceof Date) text = value.toISOString().slice(0, 10);
	return text || String(value);
}

/**
 * @description The day an entry starts showing as a deadline, worked out as the engine does (the start's
 * wall-clock moment, less the lead-up), for the line under an editor's field.
 * @param text - the field's text
 * @param start - the entry's start day (what it's due by)
 * @param startMinutes - its start time; null for all-day (midnight)
 * @returns the day, or null when there's no deadline or the text can't be read
 */
export function deadlineStartDay(text: string, start: Day, startMinutes: number | null): Day | null {
	if (!text.trim()) return null;
	const minutes = parseDeadline(text.trim());
	if (minutes === null) return null;
	return addMinutes(start, startMinutes ?? 0, -minutes).day;
}
