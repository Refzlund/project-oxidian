/*
	──────────────────────────────
	   Engine edits → widget commands
	──────────────────────────────
	The engine's edits (`moveOccurrence`, `deleteOccurrence`, `splitOff`, the editor's diff) return
	a `PropertyPatch` for the event's note and maybe a new note. Here they become the commands the
	native side sends: the patch → one `set-properties`, the new note → one `add-note` with `name`.

	→ KEY: list properties change item by item (`add`/`drop`), so two phones adding a pause both keep theirs.
	→ The new note goes in the SAME folder as the note it came from (split-offs sit beside their event).
*/

import type { EditResult, NewEventNote, PropertyPatch } from '@oxidian/calendar'
import type { Command } from '../native/contract'

type SetProperties = Extract<Command, { t: 'set-properties' }>

/** True when a patch changes nothing. */
export function isEmptyPatch(patch: PropertyPatch): boolean {
	return !Object.keys(patch.set).length && !patch.remove.length && !Object.values(patch.add).some((v) => v.length) && !Object.values(patch.drop).some((v) => v.length)
}

/**
 * @description One `set-properties` command for a patch.
 * @param fileId - the note's file id
 * @param patch - the engine's patch
 * @param expect - the values of the properties as this phone last saw them; the server refuses a
 *   SET of a property changed elsewhere since (`changed`); removals are never refused. Omit to overwrite.
 * @returns the command, or null when the patch changes nothing
 */
export function patchCommand(fileId: string, patch: PropertyPatch, expect?: Record<string, unknown>): SetProperties | null {
	if (isEmptyPatch(patch)) return null
	const cmd: SetProperties = { t: 'set-properties', fileId }
	if (Object.keys(patch.set).length) cmd.set = { ...patch.set }
	if (patch.remove.length) cmd.remove = [...patch.remove]
	const add = Object.fromEntries(Object.entries(patch.add).filter(([, v]) => v.length))
	const drop = Object.fromEntries(Object.entries(patch.drop).filter(([, v]) => v.length))
	if (Object.keys(add).length) cmd.add = add
	if (Object.keys(drop).length) cmd.drop = drop
	if (expect && Object.keys(expect).length) cmd.expect = { ...expect }
	return cmd
}

/** The folder a note's path is in (`''` at the vault root). */
export const folderOfPath = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

/** One `add-note` command for a note the engine made (split-off, "this and the following"). */
export function createCommand(folder: string, note: NewEventNote): Command {
	const cmd: Command = { t: 'add-note', folder, name: note.name, properties: { ...note.properties } }
	if (note.body) cmd.body = note.body
	return cmd
}

/**
 * @description The commands for an engine edit, in the order to send them: the new note FIRST,
 * so a failure there leaves the original untouched (no pause without its split-off).
 * @param fileId - the edited note's file id
 * @param path - its path (the new note goes beside it)
 * @param result - what the engine returned
 * @param expect - see `patchCommand`
 */
export function editCommands(fileId: string, path: string, result: EditResult, expect?: Record<string, unknown>): Command[] {
	const out: Command[] = []
	if (result.create) out.push(createCommand(folderOfPath(path), result.create))
	const patch = patchCommand(fileId, result.patch, expect)
	if (patch) out.push(patch)
	return out
}

/**
 * @description The values `expect` should carry for a patch: what this phone last saw of each
 * property the patch sets or removes (the server only checks the set ones; list add/drop never conflict).
 * @param properties - the note's properties as this phone has them
 */
export function expectFor(properties: Record<string, unknown>, patch: PropertyPatch): Record<string, unknown> {
	const out: Record<string, unknown> = {}
	const valueOf = (name: string) => {
		const key = Object.keys(properties).find((k) => k.toLowerCase() === name.toLowerCase())
		return key === undefined ? null : (properties[key] ?? null)
	}
	for (const name of [...Object.keys(patch.set), ...patch.remove]) out[name] = valueOf(name)
	return out
}
