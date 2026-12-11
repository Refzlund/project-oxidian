/*
	──────────────────────────────
	   Changing events from a view
	──────────────────────────────
	The edits a screen makes without the editor: moving or resizing an occurrence (week view),
	deleting one, splitting one off. Each runs the engine, maps the result to commands
	(`commands.ts`), sends them in order and reports the outcome.
*/

import { addDays, deleteOccurrence, PROP, splitOff, type EditScope, type NewTimes, type Occurrence } from '@oxidian/calendar'
import { editCommands } from '../calendar/commands'
import { formFromEntry, planUpdate, type EventForm } from '../calendar/edit'
import type { Entry, Placed } from '../calendar/entries'
import { commandErrorText, notices } from '../notices.svelte'
import { app } from '../state.svelte'
import type { Command } from '../native/contract'

/** The scope question's answers, as every calendar asks it. */
export const SCOPE_CHOICES: { value: EditScope; label: string }[] = [
	{ value: 'one', label: 'Only this one' },
	{ value: 'following', label: 'This and the following' },
	{ value: 'all', label: 'All of them' }
]

/**
 * @description Sends commands and says how it went.
 * @param done - the notice on success
 * @returns true when everything was applied (or queued)
 */
export async function sendAndReport(cmds: readonly Command[], done: string): Promise<boolean> {
	if (!cmds.length) return true
	try {
		const refused = await app.sendAll(cmds)
		if (!refused) {
			notices.show(app.status?.queued ? `${done}. It’s sent when you’re back online.` : done)
			return true
		}
		const text = refused.result.error === 'changed' ? 'This event changed on another device since you opened it. Look again and retry.' : commandErrorText(refused.result.error)
		notices.show(text, { tone: 'error' })
		return false
	} catch (error) {
		// REPORT: the bridge failed; shown with its message, logged with its cause.
		console.error('[oxidian-companion] sending an edit failed', error)
		notices.show(`The change couldn’t be sent: ${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
		return false
	}
}

/**
 * @description Moves or retimes one occurrence (a week-view drag).
 * @param to - the new times, in the phone's wall clock
 * @param scope - for repeating events; ignored for others
 */
export async function moveEvent(placed: Placed, to: NewTimes, scope: EditScope): Promise<boolean> {
	const { entry, occ } = placed
	// A drag is the editor with only the times changed, so the same rules apply (zone
	// conversion, splitting off what a change entry can't hold).
	const before = formFromEntry(entry, occ)
	const form: EventForm = { ...before, startDay: to.start, startMinutes: to.startMinutes ?? before.startMinutes, endDay: to.end, endMinutes: to.endMinutes ?? before.endMinutes }
	const plan = planUpdate(entry, occ, before, form, entry.event.rule ? scope : 'all', app.zone)
	return sendAndReport(plan.commands, 'Moved')
}

/**
 * @description Deletes an event or some of its repetitions.
 * @param scope - `one`: pause this repetition; `following`: stop repeating from here (Repeat Until);
 *   `all` (or a one-off event): delete the note, recoverable from the vault's deleted files
 */
export async function deleteEvent(entry: Entry, occ: Occurrence | null, scope: EditScope): Promise<boolean> {
	const { item, event } = entry
	// Without the repetition in hand, only the whole series can be deleted, never "this one".
	if (event.rule && !occ && scope !== 'all') {
		notices.show('That repetition no longer happens, so only the whole event can be deleted.', { tone: 'error' })
		return false
	}
	if (!event.rule || !occ || scope === 'all' || (scope === 'following' && occ.original === event.start)) {
		return sendAndReport([{ t: 'delete-note', fileId: item.fileId }], 'Deleted')
	}
	if (scope === 'one') {
		const result = deleteOccurrence(item.properties, occ)
		const ok = await sendAndReport(editCommands(item.fileId, item.path, result), 'Deleted this one')
		if (ok) {
			// Undo puts the repetition back (and its change, if it had one).
			notices.show('Deleted this one', {
				action: {
					label: 'Undo',
					run: () => void sendAndReport([{ t: 'set-properties', fileId: item.fileId, drop: result.patch.add, add: result.patch.drop }], 'Restored')
				}
			})
		}
		return ok
	}
	return sendAndReport([{ t: 'set-properties', fileId: item.fileId, set: { [PROP.until]: addDays(occ.original, -1) } }], 'Stopped repeating from this day')
}

/** Makes one repetition its own note (the day is paused in the event). */
export async function splitOffEvent(entry: Entry, occ: Occurrence): Promise<boolean> {
	const result = splitOff(entry.event, entry.item.properties, entry.name, occ)
	return sendAndReport(editCommands(entry.item.fileId, entry.item.path, result), 'Made into its own note')
}
