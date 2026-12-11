/*
	──────────────────────────────
	   Standard names ↔ the note's own
	──────────────────────────────
	The vault's `Property Names` lists say which property each calendar field is read from (`Start` may be
	`Start Date` in one vault, `Due` in another; see packages/calendar/src/property-names.ts). The app reads
	every note through those lists ONCE, at the door, and writes through them ONCE, at the door out:

	  in   `readNote`: a snapshot note's properties under the standard names (`canonical`), so every reader
	       (`readEvent`, `formFromEntry`, `expectFor`, the engine's edits) keeps reading `PROP.x`.
	  out  `toNoteCommand`: a command built in standard names, renamed to the note's own keys (the key the
	       note already uses, else the list's first name). `AppState` runs every command through it.

	→ KEY: the server's `changed` refusal names the properties as the command did (the note's own keys);
	  `toNoteCommand`'s `result` turns them back, so the editor's conflict code compares like with like.
	→ GOTCHA: a NEW note (add-note: a new event, quick add, a split-off) takes the lists' FIRST names, even
	  a split-off of a note that used a later alias: the engine copies it in standard names, and the
	  command carries no link back to the note it came from.
	→ NOTE: only calendar notes are renamed. A `set-properties` on a note that isn't one (the Calendars
	  note from settings) and an `add-note` without a `Start` pass through untouched, as do `ink` (the
	  server writes handwriting notes in the standard names, which the lists always fall back to) and the
	  to-do commands.
*/

import { canonical, namesFor, noteKey, PROP, toNoteProperties, type Field, type PropertyNames } from '@oxidian/calendar'
import type { Command, CommandResult, NoteItem } from '../native/contract'

/** The note's own key for each calendar field it has (from `canonical`). */
export type NoteKeys = Partial<Record<Field, string>>

/**
 * @description A snapshot note read through the lists.
 * @param item - the note as the native side sent it (its own property names)
 * @param names - the vault's lists
 * @returns the same note with its properties under the standard names, and the note's own key per field
 */
export function readNote(item: NoteItem, names: PropertyNames): { item: NoteItem; keys: NoteKeys } {
	const c = canonical(item.properties, names)
	return { item: { ...item, properties: c.properties }, keys: c.keys }
}

/**
 * @description The own keys of every calendar note of the snapshot (a note with a start under any listed
 * name), by file id: what `toNoteCommand` renames a `set-properties` with.
 */
export function keysByFile(items: readonly NoteItem[], names: PropertyNames): Map<string, NoteKeys> {
	const out = new Map<string, NoteKeys>()
	for (const item of items) {
		const { keys } = canonical(item.properties, names)
		if (keys.start !== undefined) out.set(item.fileId, keys)
	}
	return out
}

/** A command in the note's own names, and how to read its answer back in standard names. */
export interface NoteCommand {
	cmd: Command
	/** The answer with a `changed` refusal's `current` named in standard names again. */
	result(result: CommandResult): CommandResult
}

/** Renames a record's keys; unchanged keys keep their value, and the first key to land on a name wins. */
function renameKeys<T>(record: Record<string, T>, rename: (key: string) => string): Record<string, T> {
	const out: Record<string, T> = {}
	for (const [key, value] of Object.entries(record)) {
		const to = rename(key)
		if (!Object.hasOwn(out, to)) out[to] = value
	}
	return out
}

/** True when a new note's properties make it a calendar note (it has `Start`, any capitals). */
const isCalendarNote = (properties: Record<string, unknown>) => Object.keys(properties).some((k) => k.toLowerCase() === PROP.start.toLowerCase())

/**
 * @description A command built in standard names, renamed to the note's own (see the file header).
 * @param cmd - the command as the screens built it
 * @param names - the vault's lists
 * @param keysOf - a calendar note's own keys by file id (`keysByFile`); undefined for any other note
 * @example
 *   toNoteCommand({ t: 'set-properties', fileId: 'f', set: { Start: '2026-12-11' } }, names, () => ({ start: 'Start Date' })).cmd
 *   // { t: 'set-properties', fileId: 'f', set: { 'Start Date': '2026-12-11' } }
 */
export function toNoteCommand(cmd: Command, names: PropertyNames, keysOf: (fileId: string) => NoteKeys | undefined): NoteCommand {
	const unchanged: NoteCommand = { cmd, result: (r) => r }
	if (cmd.t === 'add-note') {
		if (!cmd.properties || !isCalendarNote(cmd.properties)) return unchanged
		return { cmd: { ...cmd, properties: toNoteProperties(cmd.properties, names) }, result: (r) => r }
	}
	if (cmd.t !== 'set-properties') return unchanged
	const keys = keysOf(cmd.fileId)
	if (!keys) return unchanged

	// Every name the command uses, standard → the note's; the reverse reads a refusal back.
	const toNote = (name: string) => noteKey(name, keys, names)
	const back = new Map<string, string>()
	for (const name of [...Object.keys(cmd.set ?? {}), ...(cmd.remove ?? []), ...Object.keys(cmd.expect ?? {})]) back.set(toNote(name).toLowerCase(), name)

	const out: Extract<Command, { t: 'set-properties' }> = { t: 'set-properties', fileId: cmd.fileId }
	if (cmd.set) out.set = renameKeys(cmd.set, toNote)
	if (out.set || cmd.remove) {
		// A removed field (in `remove`, or set to null) loses EVERY name its list reads it from, as in
		// Obsidian, so a lower-listed name the note also has never becomes its value. A name `set` writes stays.
		const written = new Set(Object.entries(out.set ?? {}).filter(([, v]) => v !== null).map(([k]) => k.toLowerCase()))
		const removed = [...(cmd.remove ?? []), ...Object.entries(cmd.set ?? {}).filter(([, v]) => v === null).map(([k]) => k)]
		const all = new Map<string, string>()
		for (const name of cmd.remove ?? []) all.set(toNote(name).toLowerCase(), toNote(name))
		for (const name of removed) for (const alias of namesFor(name, names)) if (!all.has(alias.toLowerCase())) all.set(alias.toLowerCase(), alias)
		for (const lower of written) all.delete(lower)
		if (all.size) out.remove = [...all.values()]
	}
	if (cmd.add) out.add = renameKeys(cmd.add, toNote)
	if (cmd.drop) out.drop = renameKeys(cmd.drop, toNote)
	if (cmd.expect) out.expect = renameKeys(cmd.expect, toNote)
	return {
		cmd: out,
		result: (r) => {
			if (r.ok || r.error !== 'changed' || !('current' in r)) return r
			return { ...r, current: renameKeys(r.current, (k) => back.get(k.toLowerCase()) ?? k) }
		}
	}
}
