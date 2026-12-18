/*
	Marks a deadline done from the phone, as the desktop's Mark done does (plugin/.../editor/mark-done.ts):
	`Done` is written where the note keeps it (the vault's lists may name another property, such as `Status`,
	and `AppState.sendAll` renames it there), with the value that matches what it holds now (`doneValueFor`).

	→ KEY: only a deadline that doesn't repeat can be marked done: `Done` on a repeating note would end
	  every later repetition's deadline too, and there's nowhere to mark one repetition done.
*/

import { doneValueFor, prop, PROP, type DeadlineState, type PropertyNames } from '@oxidian/calendar'
import type { Command } from '../native/contract'
import type { Entry } from './entries'
import { undoOf } from './undo'

type SetProperties = Extract<Command, { t: 'set-properties' }>

/**
 * @description True when an entry's deadline can be marked done here.
 * @param entry - the entry
 * @param state - its deadline now, or null when it isn't a present deadline
 */
export const canMarkDone = (entry: Entry, state: DeadlineState | null): boolean => state !== null && entry.event.rule === null

/**
 * @description The command that marks an entry done.
 * @param entry - the entry (its properties under the standard names)
 * @param names - the entry's property lists (`Entry.names`): a vault or view reading done from another property (a `Status`)
 *   gets the word there, not a tick
 * @returns the `set-properties`, in the standard names, expecting the value it replaces
 */
export function markDoneCommand(entry: Entry, names: PropertyNames): SetProperties {
	const textual = names.done[0].toLowerCase() !== PROP.done.toLowerCase()
	const current = prop(entry.item.properties, PROP.done)
	const value = doneValueFor(current, textual)
	// A list's items go back as text: a command can only write lists of text.
	const written = Array.isArray(value) ? value.map(String) : value
	return { t: 'set-properties', fileId: entry.item.fileId, set: { [PROP.done]: written }, expect: { [PROP.done]: current ?? null } }
}

/**
 * @description Marking an entry done as the phone sends it: the command, and the Undo that puts `Done` back as
 * the note held it (removed when it had none).
 * @param entry - the entry (its properties under the standard names)
 * @param names - the entry's property lists (`Entry.names`)
 */
export function markDonePlan(entry: Entry, names: PropertyNames): { command: SetProperties; undo: Command | null } {
	const command = markDoneCommand(entry, names)
	return { command, undo: undoOf([command], entry.item.properties) }
}
