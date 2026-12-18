/*
	──────────────────────────────
	   Undo for a property edit
	──────────────────────────────
	The command that puts a note's properties back as they were before an edit this phone sent: a save in
	the editor, a drag, Mark done. Built in the STANDARD names, like every command the screens build
	(`AppState.sendAll` renames it to the note's own).

	→ KEY: only an edit that is ONE `set-properties` can be undone. A split-off or "this and the following"
	  also makes a new note, and its file id is the server's to choose (unknown while offline), so undoing
	  it would leave that note behind.
	→ KEY: a value the undo SETS back carries `expect` = what the edit wrote, so it's refused (`changed`)
	  rather than overwriting a change made on another device in the meantime. A property the edit ADDED is
	  undone by a plain removal, which the server never checks: a change made elsewhere to it since is lost.
*/

import type { Command } from '../native/contract'

type SetProperties = Extract<Command, { t: 'set-properties' }>

/** A value a command can write back (`PropValue` in the protocol). */
type Writable = string | number | boolean | string[] | null

/** True when a value can be written back by a command as it was read. */
function isWritable(value: unknown): value is Writable {
	if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true
	return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/** The note's actual key for a property name, matched regardless of capitals (as Obsidian matches them). */
const keyIn = (properties: Record<string, unknown>, name: string) => Object.keys(properties).find((k) => k.toLowerCase() === name.toLowerCase())

/**
 * @description The command that undoes an edit.
 * @param commands - the edit's commands, as sent (standard names)
 * @param properties - the note's properties before the edit (standard names, as `Entry.item.properties`)
 * @returns the undo, or null when the edit can't be undone: more than one command, a new note, or a value
 *   that can't be written back (a nested map)
 * @example
 *   undoOf([{ t: 'set-properties', fileId: 'f', set: { Done: true } }], {})
 *   // { t: 'set-properties', fileId: 'f', remove: ['Done'] } (a removal is never refused, so it expects nothing)
 */
export function undoOf(commands: readonly Command[], properties: Record<string, unknown>): SetProperties | null {
	if (commands.length !== 1 || commands[0].t !== 'set-properties') return null
	const edit = commands[0]
	const undo: SetProperties = { t: 'set-properties', fileId: edit.fileId }
	const set: Record<string, Writable> = {}
	const remove: string[] = []
	const expect: Record<string, unknown> = {}

	for (const name of new Set([...Object.keys(edit.set ?? {}), ...(edit.remove ?? [])])) {
		const key = keyIn(properties, name)
		const written = edit.set && Object.hasOwn(edit.set, name) ? edit.set[name] : null
		if (key === undefined) {
			// The note didn't have it: a removal undoes a set, and undoing a removal of nothing does nothing.
			if (written !== null) remove.push(name)
			continue
		}
		const was = properties[key]
		if (!isWritable(was)) return null
		set[name] = was
		expect[name] = written
	}

	if (Object.keys(set).length) undo.set = set
	if (remove.length) undo.remove = remove
	// List items come back out (and go back in) item by item, as they went.
	if (edit.drop && Object.keys(edit.drop).length) undo.add = edit.drop
	if (edit.add && Object.keys(edit.add).length) undo.drop = edit.add
	if (Object.keys(expect).length) undo.expect = expect
	return undo.set || undo.remove || undo.add || undo.drop ? undo : null
}
