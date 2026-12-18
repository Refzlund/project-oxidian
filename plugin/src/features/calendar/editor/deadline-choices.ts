/*
	The event editor's Deadline hint: the line under the field saying when the entry starts counting down.
	The choices themselves (presets, which one a value is, the value written back) are shared with the
	companion app, in `@oxidian/calendar` (`deadline-choices.ts`).
*/

import { deadlineStartDay, type Day } from '@oxidian/calendar'
import { shortDate } from '../views/format'

/**
 * @description The line under the field: the day the entry starts showing as a deadline, worked out as the
 * engine does (the start's wall-clock moment, less the lead-up).
 * @param text - the field's text
 * @param start - the entry's start day (what it's due by)
 * @param startMinutes - its start time; null for all-day (midnight)
 * @returns the line, or null when there's no deadline or the text can't be read
 */
export function deadlineHint(text: string, start: Day, startMinutes: number | null): string | null {
	const from = deadlineStartDay(text, start, startMinutes)
	if (from === null) return null
	if (from === start) return 'Counts down on the day itself, up to its start.'
	return `Counts down from ${shortDate(from, Number(start.slice(0, 4)))} to its start.`
}
