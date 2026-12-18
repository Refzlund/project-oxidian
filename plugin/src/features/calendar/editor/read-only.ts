/*
	The one guard every calendar edit passes for an entry its CALENDAR repeats (@oxidian/calendar views/pattern.ts).
	Its own file so it is tested without the editor's Svelte modules.
*/

import { Notice } from 'obsidian'
import type { CalendarEntry } from '../host'

/**
 * @description Refuses, with a word to the person, an edit to an entry its CALENDAR repeats
 * (@oxidian/calendar views/pattern.ts): its repetitions aren't in its note, so moving or pausing one would write a
 * `Repeat Pauses` into, say, a person's note, or move their `Date of Birth`. The views already offer
 * no such edit; this is the one place every edit passes.
 * @returns true when the edit is refused
 */
export function refusesReadOnly(entry: CalendarEntry): boolean {
	if (!entry.pattern) return false
	new Notice(`${entry.event.title || entry.file.basename} repeats with its calendar, so it can't be changed here. Open the note to change it.`)
	return true
}
