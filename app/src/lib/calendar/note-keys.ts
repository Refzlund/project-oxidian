/*
	──────────────────────────────
	   Standard names ↔ the note's own
	──────────────────────────────
	The vault's `Property Names` lists say which property each calendar field is read from (`Start` may be
	`Start Date` in one vault, `Due` in another; see packages/calendar/src/property-names.ts), and a calendar
	view may list its own over them (a Birthdays view: `Start` from `Date of Birth`). The app reads every note
	through its lists ONCE, at the door, and writes through the SAME lists ONCE, at the door out:

	  in   `readNote`: a snapshot note's properties under the standard names (`canonical`), so every reader
	       (`readEvent`, `formFromEntry`, `expectFor`, the engine's edits) keeps reading `PROP.x`.
	  out  `toNoteCommand`: a command built in standard names, renamed to the note's own keys (the key the
	       note already uses, else the list's first name). `AppState` runs every command through it.

	→ KEY: the server's `changed` refusal names the properties as the command did (the note's own keys);
	  `toNoteCommand`'s `result` turns them back, so the editor's conflict code compares like with like.
	→ GOTCHA: a NEW note (add-note: a new event, quick add, a split-off) takes the shown view's lists' (else
	  the vault's) FIRST names, even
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

/** How one calendar note is written: its own keys, and the lists it was read with (the vault's, or its view's). */
export interface NoteNames {
	keys: NoteKeys
	names: PropertyNames
}

/**
 * @description How every entry shown is written, by file id: what `toNoteCommand` renames a `set-properties`
 * with. A note shown twice (by the view and by a calendar it brings in) is written as the first to show it
 * reads it, as the screens show it.
 * @param entries - the entries shown, in order (`AppState.entries`)
 */
export function notesByFile(entries: Iterable<{ item: { fileId: string }; keys: NoteKeys; names: PropertyNames }>): Map<string, NoteNames> {
	const out = new Map<string, NoteNames>()
	for (const entry of entries) if (!out.has(entry.item.fileId)) out.set(entry.item.fileId, { keys: entry.keys, names: entry.names })
	return out
}

/**
 * @description How the notes some commands touch are written NOW, kept for sending them later (an Undo): by
 * then the note may have left the calendar view, and would otherwise be written in the standard names.
 * @param cmds - the commands to be sent later
 * @param noteNames - every shown note's names now (`notesByFile`)
 * @returns the names of each note they touch that has any
 */
export function pinNames(cmds: readonly Command[], noteNames: ReadonlyMap<string, NoteNames>): Map<string, NoteNames> {
	const out = new Map<string, NoteNames>()
	for (const cmd of cmds) {
		const note = 'fileId' in cmd ? noteNames.get(cmd.fileId) : undefined
		if (note && 'fileId' in cmd) out.set(cmd.fileId, note)
	}
	return out
}

/**
 * @description How a command finds a note's names when it is sent: those pinned when it was planned (an
 * Undo's), else the names now. What `AppState` renames every command with.
 * @param pinned - names kept from when the command was planned (`pinNames`); null for none
 * @param now - every note's names now (`notesByFile`)
 */
export function namesLookup(pinned: ReadonlyMap<string, NoteNames> | null, now: ReadonlyMap<string, NoteNames>): (fileId: string) => NoteNames | undefined {
	return (fileId) => pinned?.get(fileId) ?? now.get(fileId)
}

/**
 * @description Sends an edit that offers an Undo, pinning the Undo's names BEFORE the edit is sent: the edit
 * can take the note out of the calendar view, and the names read after it would no longer have it.
 * @param undo - the command that puts the edit back; null when it can't be undone
 * @param namesNow - every note's names at the moment it's called (`AppState.noteNames`)
 * @param send - sends the edit (and reloads the local copy)
 * @returns the send's result, and the Undo's pinned names (null without an Undo)
 */
export async function sendPinningUndo<R>(undo: Command | null, namesNow: () => ReadonlyMap<string, NoteNames>, send: () => Promise<R>): Promise<{ result: R; undoNames: Map<string, NoteNames> | null }> {
	const undoNames = undo ? pinNames([undo], namesNow()) : null
	const result = await send()
	return { result, undoNames }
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
 * @param newNames - the lists a NEW note is written with (the shown view's, else the vault's: `newEventNames`)
 * @param noteOf - a calendar note's own keys and lists by file id (`notesByFile`); undefined for any other note
 * @example
 *   toNoteCommand({ t: 'set-properties', fileId: 'f', set: { Start: '2026-12-11' } }, names, () => ({ keys: { start: 'Start Date' }, names })).cmd
 *   // { t: 'set-properties', fileId: 'f', set: { 'Start Date': '2026-12-11' } }
 */
export function toNoteCommand(cmd: Command, newNames: PropertyNames, noteOf: (fileId: string) => NoteNames | undefined): NoteCommand {
	const unchanged: NoteCommand = { cmd, result: (r) => r }
	if (cmd.t === 'add-note') {
		if (!cmd.properties || !isCalendarNote(cmd.properties)) return unchanged
		return { cmd: { ...cmd, properties: toNoteProperties(cmd.properties, newNames) }, result: (r) => r }
	}
	if (cmd.t !== 'set-properties') return unchanged
	const note = noteOf(cmd.fileId)
	if (!note) return unchanged
	// The note is written with the lists it was READ with: a birthday's start goes back to `Date of Birth`.
	const { keys, names } = note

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
