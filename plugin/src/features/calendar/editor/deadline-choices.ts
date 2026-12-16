/*
	The event editor's Deadline field: the lead-up choices it offers, which one a note's `Deadline`
	value matches, and the value written back (a plain number of days stays a number, so a note reads
	`Deadline: 7`, as the owner described it).
*/

import { addMinutes, parseDeadline, type Day } from '@oxidian/calendar'
import { shortDate } from '../views/format'

/** The choice for "not a deadline" (no `Deadline` property). */
export const NO_DEADLINE = ''
/** The choice that shows a text field for any lead-up (`2 weeks`, `3 hours`, `10`). */
export const CUSTOM_DEADLINE = 'custom'

/** The lead-ups offered in the menu, in days. */
export const DEADLINE_PRESETS: readonly { value: string; label: string }[] = [
	{ value: '1', label: '1 day before' },
	{ value: '3', label: '3 days before' },
	{ value: '7', label: '1 week before' },
	{ value: '14', label: '2 weeks before' },
	{ value: '30', label: '1 month before' }
]

/**
 * @description Which menu choice a `Deadline` text is: none, a preset of the same length, or custom.
 * @param text - the field's text as written in the note ('' for none)
 */
export function deadlineChoice(text: string): string {
	const trimmed = text.trim()
	if (!trimmed) return NO_DEADLINE
	const minutes = parseDeadline(trimmed)
	const preset = DEADLINE_PRESETS.find((p) => Number(p.value) * 1440 === minutes)
	return preset ? preset.value : CUSTOM_DEADLINE
}

/**
 * @description The value to write for a `Deadline` text: a number when it's a plain number of days,
 * otherwise the text as typed.
 */
export function deadlineValue(text: string): string | number {
	const trimmed = text.trim()
	return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed
}

/**
 * @description The line under the field: the day the entry starts showing as a deadline, worked out as the
 * engine does (the start's wall-clock moment, less the lead-up).
 * @param text - the field's text
 * @param start - the entry's start day (what it's due by)
 * @param startMinutes - its start time; null for all-day (midnight)
 * @returns the line, or null when there's no deadline or the text can't be read
 */
export function deadlineHint(text: string, start: Day, startMinutes: number | null): string | null {
	if (!text.trim()) return null
	const minutes = parseDeadline(text.trim())
	if (minutes === null) return null
	const from = addMinutes(start, startMinutes ?? 0, -minutes).day
	if (from === start) return 'Counts down on the day itself, up to its start.'
	return `Counts down from ${shortDate(from, Number(start.slice(0, 4)))} to its start.`
}
