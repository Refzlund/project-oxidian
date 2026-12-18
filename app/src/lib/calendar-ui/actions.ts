/*
	──────────────────────────────
	   Changing events from a view
	──────────────────────────────
	The edits a screen makes without the editor: moving or resizing an occurrence (week and month
	views), deleting one, splitting one off, marking a deadline done. Each runs the engine, maps the
	result to commands (`commands.ts`), sends them in order and reports the outcome, with Undo where the
	edit can be put back (`undo.ts`).
*/

import { addDays, deleteOccurrence, PROP, splitOff, type EditScope, type NewTimes, type Occurrence } from '@oxidian/calendar'
import { editCommands } from '../calendar/commands'
import { markDonePlan } from '../calendar/done'
import type { Entry, Placed } from '../calendar/entries'
import { planMove } from '../calendar/moves'
import { sendPinningUndo, type NoteNames } from '../calendar/note-keys'
import { canChange, readOnlyText } from '../calendar/views'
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
 * @description The Undo a notice offers.
 * @param undo - the command that puts the edit back
 * @param pinned - the note's names from BEFORE the edit was sent (`sendPinningUndo`), so it writes back to the
 *   same properties even if the edit took the note out of the calendar view
 */
export function undoAction(undo: Command, pinned: ReadonlyMap<string, NoteNames>): { label: string; run: () => void } {
	return { label: 'Undo', run: () => void sendAndReport([undo], 'Undone', null, pinned) }
}

/**
 * @description Sends commands and says how it went.
 * @param done - the notice on success
 * @param undo - a command that puts it back, offered as Undo on the notice; null for none
 * @param pinned - notes' names kept from when the commands were planned (an Undo's own); null for the names now
 * @returns true when everything was applied (or queued)
 */
export async function sendAndReport(cmds: readonly Command[], done: string, undo: Command | null = null, pinned: ReadonlyMap<string, NoteNames> | null = null): Promise<boolean> {
	if (!cmds.length) return true
	try {
		const { result: refused, undoNames } = await sendPinningUndo(undo, () => app.noteNames, () => app.sendAll(cmds, pinned))
		const offer = undo && undoNames ? undoAction(undo, undoNames) : null
		if (!refused) {
			const text = app.status?.queued ? `${done}. It’s sent when you’re back online.` : done
			notices.show(text, offer ? { action: offer } : {})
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
 * @description Refuses a change to an entry only its calendar view repeats (a birthday), saying why.
 * The views offer no such change; this guards every path that could still reach one.
 * @returns true when refused
 */
function refusesReadOnly(entry: Entry): boolean {
	if (canChange(entry)) return false
	notices.show(readOnlyText(entry) ?? 'This event can’t be changed here.', { tone: 'error' })
	return true
}

/**
 * @description Moves or retimes one occurrence (a week- or month-view drag).
 * @param to - the new times, in the phone's wall clock
 * @param scope - for repeating events; ignored for others
 */
export async function moveEvent(placed: Placed, to: NewTimes, scope: EditScope): Promise<boolean> {
	if (refusesReadOnly(placed.entry)) return false
	const plan = planMove(placed, to, scope, app.zone)
	return sendAndReport(plan.commands, 'Moved', plan.undo)
}

/**
 * @description Marks a deadline done (`done.ts`), with Undo.
 * @param entry - a deadline that doesn't repeat (`canMarkDone`)
 */
export async function markDone(entry: Entry): Promise<boolean> {
	if (refusesReadOnly(entry)) return false
	const { command, undo } = markDonePlan(entry, entry.names)
	return sendAndReport([command], `Marked ${entry.event.title.trim() || '(No title)'} done`, undo)
}

/**
 * @description Deletes an event or some of its repetitions.
 * @param scope - `one`: pause this repetition; `following`: stop repeating from here (Repeat Until);
 *   `all` (or a one-off event): delete the note, recoverable from the vault's deleted files
 */
export async function deleteEvent(entry: Entry, occ: Occurrence | null, scope: EditScope): Promise<boolean> {
	if (refusesReadOnly(entry)) return false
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
		// Undo puts the repetition back (and its change, if it had one).
		const undo: Command = { t: 'set-properties', fileId: item.fileId, drop: result.patch.add, add: result.patch.drop }
		return sendAndReport(editCommands(item.fileId, item.path, result), 'Deleted this one', undo)
	}
	return sendAndReport([{ t: 'set-properties', fileId: item.fileId, set: { [PROP.until]: addDays(occ.original, -1) } }], 'Stopped repeating from this day')
}

/** Makes one repetition its own note (the day is paused in the event). */
export async function splitOffEvent(entry: Entry, occ: Occurrence): Promise<boolean> {
	if (refusesReadOnly(entry)) return false
	const result = splitOff(entry.event, entry.item.properties, entry.name, occ)
	return sendAndReport(editCommands(entry.item.fileId, entry.item.path, result), 'Made into its own note')
}
