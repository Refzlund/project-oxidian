/*
	──────────────────────────────
	     Writing event notes
	──────────────────────────────
	Every calendar write in Obsidian goes through here: a property patch applied
	with `processFrontMatter`, a new note made with `vault.create`, a note moved to
	the trash, each handing back an undo for the notice.

	→ KEY: undo puts back only the properties the write CHANGED, each to its value in
	  the snapshot taken inside the same `processFrontMatter` call (or removes it when
	  it was not there before). Anything else changed since, such as a pause synced
	  from the phone or a Properties-panel edit, is left alone.
	→ A split-off note is named from the title and day, so two devices splitting the
	  same repetition reach the same note. A note already at that name is reused only
	  when it IS that split (`Repeat Of` this note, same `Start` day). Any other note
	  there, such as a one-off "Gym 2026-12-17", is never touched: the split takes the
	  next free name (see `pickSplitName` in the engine's names.ts).
	→ KEY: patches and new notes are built in the STANDARD names (`Start`); `patchNote` and `applyEdit`
	  write them under the names the note itself uses (`Start Date`), or each list's first name for a
	  field it lacks (see the engine's property-names.ts). Undo then puts back the note's own keys, since
	  it is measured on the frontmatter as written.
*/

import { normalizePath, Notice, stringifyYaml, TFile, type App, type TFolder } from 'obsidian'
import {
	applyPatch,
	canonical,
	FIELDS,
	noteKey,
	pickSplitName,
	prop,
	PROP,
	type EditResult,
	type ExistingSplit,
	type Field,
	type PropertyNames,
	type PropertyPatch
} from '@oxidian/calendar'
import { keyInNote } from '../../../shared/frontmatter'
import { cleanFolder } from './calendars-note'

/**
 * A write that can be taken back. Running it hands back its own reversal (the redo, which in turn hands back
 * the undo), or nothing when it cannot be redone: something else is in the way, or the write is one-way.
 */
export type Undo = () => Promise<Undo | void>

/** An undo with nothing to take back; its reversal is itself. */
export const nothingToUndo: Undo = async () => nothingToUndo

/**
 * @description Several writes taken back together, the last one first.
 * @param undos - in the order the writes were made
 * @returns an undo whose reversal redoes them all in their order; none when any part cannot be redone
 */
export function undoAll(undos: Undo[]): Undo {
	return async () => {
		const redos: Undo[] = []
		for (const undo of [...undos].reverse()) {
			const redo = await undo()
			if (redo) redos.push(redo)
		}
		// The redos were collected last write first, which is the order `undoAll` lists writes in reverse.
		return redos.length === undos.length ? undoAll(redos) : undefined
	}
}

/** True when a patch changes nothing. */
export const isEmptyPatch = (patch: PropertyPatch): boolean =>
	!Object.keys(patch.set).length && !patch.remove.length && !Object.keys(patch.add).length && !Object.keys(patch.drop).length

/** The folder a note is in ('' for the vault root). */
export const folderOf = (file: TFile): string => file.parent?.path === '/' ? '' : (file.parent?.path ?? '')

/** A note path in a folder. */
export const notePath = (folder: string, name: string): string => normalizePath(cleanFolder(folder) ? `${cleanFolder(folder)}/${name}.md` : `${name}.md`)

/**
 * @description Whether a note name is taken in a folder, ignoring capitals (Windows and macOS file systems do).
 * @param folder - the folder's path
 */
export function takenIn(app: App, folder: string): (name: string) => boolean {
	const clean = cleanFolder(folder)
	const dir = clean ? app.vault.getFolderByPath(normalizePath(clean)) : app.vault.getRoot()
	const names = new Set((dir?.children ?? []).map((f) => f.name.toLowerCase()))
	return (name) => names.has(`${name.toLowerCase()}.md`)
}

/** The note at a path, matched without regard to capitals, or null. */
function existingNote(app: App, path: string): TFile | null {
	const exact = app.vault.getFileByPath(path)
	if (exact) return exact
	const slash = path.lastIndexOf('/')
	const dir = slash < 0 ? app.vault.getRoot() : app.vault.getFolderByPath(path.slice(0, slash))
	const wanted = path.slice(slash + 1).toLowerCase()
	const found = dir?.children.find((f) => f.name.toLowerCase() === wanted)
	return found instanceof TFile ? found : null
}

/** Makes a folder and any missing parents. */
async function ensureFolder(app: App, folder: string): Promise<void> {
	const clean = cleanFolder(folder)
	if (!clean) return
	let path = ''
	for (const part of clean.split('/')) {
		path = path ? `${path}/${part}` : part
		const existing: TFolder | null = app.vault.getFolderByPath(path)
		if (!existing) await app.vault.createFolder(path)
	}
}

/** A note's text: the properties as YAML frontmatter, then the body. */
export function noteText(properties: Record<string, unknown>, body: string): string {
	return `---\n${stringifyYaml(properties)}---\n${body}`
}

/**
 * @description Creates an event note with the public `vault.create`, or finds the one already there.
 * @param folder - its folder ('' for the vault root)
 * @param name - its name without `.md`
 * @param properties - written exactly as given: an event's are first put in the note's names
 *   (`toNoteProperties`, or `applyEdit` for a split); the Calendars note's are fixed names
 * @returns the note, and whether it existed already (then nothing was written)
 */
export async function createEventNote(app: App, folder: string, name: string, properties: Record<string, unknown>, body: string): Promise<{ file: TFile; existed: boolean }> {
	const path = notePath(folder, name)
	const existing = existingNote(app, path)
	if (existing) return { file: existing, existed: true }
	await ensureFolder(app, folder)
	return { file: await app.vault.create(path, noteText(properties, body)), existed: false }
}

/**
 * @description The properties whose value differs between two frontmatters, including ones added or removed.
 * Compared by value (JSON), so a list rewritten with the same items does not count.
 */
function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)])
	return [...keys].filter((key) => (key in before) !== (key in after) || JSON.stringify(before[key]) !== JSON.stringify(after[key]))
}

/**
 * @description Runs a change written in the standard names on a note's frontmatter, and writes each property
 * it changed back under the note's own name (`noteKey`). A calendar field the change removes loses every
 * name its list reads it from, so a lower-listed name the note also has never surfaces as its value.
 * @param frontmatter - the note's properties as written; changed in place
 * @param names - the lists in effect
 * @param change - edits the properties, which it sees in the standard names
 */
export function editInNoteNames(frontmatter: Record<string, unknown>, names: PropertyNames, change: (properties: Record<string, unknown>) => void): void {
	const { properties, keys } = canonical(frontmatter, names)
	const before = structuredClone(properties)
	change(properties)
	for (const key of changedKeys(before, properties)) {
		const own = noteKey(key, keys, names)
		if (key in properties) {
			frontmatter[keyInNote(frontmatter, own)] = properties[key]
			continue
		}
		const field = FIELDS.find((f: Field) => PROP[f].toLowerCase() === key.toLowerCase())
		for (const name of field ? [own, ...names[field]] : [own]) delete frontmatter[keyInNote(frontmatter, name)]
	}
}

/**
 * @description Applies a patch to a note's frontmatter, snapshotting it first. The patch (and `extra`) are in
 * the standard names and land on the note's own names (`editInNoteNames`).
 * @param names - the lists in effect for this note (its entry's)
 * @param extra - further changes made in the same write (after the patch), also in the standard names
 * @returns an undo that puts back ONLY the properties this write changed: each to its snapshot value, or
 * removed when it was not there before. Properties changed by anything else since are left as they are.
 */
export async function patchNote(app: App, file: TFile, patch: PropertyPatch, names: PropertyNames, extra?: (properties: Record<string, unknown>) => void): Promise<Undo> {
	if (isEmptyPatch(patch) && !extra) return nothingToUndo
	let snapshot: Record<string, unknown> = {}
	let touched: string[] = []
	await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
		const before = structuredClone(frontmatter)
		editInNoteNames(frontmatter, names, (properties) => {
			applyPatch(properties, patch)
			extra?.(properties)
		})
		// Measured on the result rather than read off the patch: `applyPatch` matches keys without regard to
		// capitals, and `extra` can change anything.
		touched = changedKeys(before, frontmatter)
		snapshot = before
	})
	return touched.length ? putBack(app, file, touched, snapshot) : nothingToUndo
}

/**
 * @description Puts some of a note's properties back to given values, as an undo.
 * @param keys - the properties to put back, as written in the note
 * @param values - their values; a key missing here is removed
 * @returns an undo whose reversal puts them back to what they were just before it ran (the redo); none when
 *   the note is gone
 */
function putBack(app: App, file: TFile, keys: string[], values: Record<string, unknown>): Undo {
	return async () => {
		if (!app.vault.getFileByPath(file.path)) return
		const current: Record<string, unknown> = {}
		await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			for (const key of keys) {
				if (key in frontmatter) current[key] = structuredClone(frontmatter[key])
				if (key in values) frontmatter[key] = structuredClone(values[key])
				else delete frontmatter[key]
			}
		})
		return putBack(app, file, keys, current)
	}
}

/**
 * @description What is at a split's candidate name: nothing, the very split this edit would make (another
 * device made it first), or some other note that must not be touched.
 * @param event - the event's own note, which is never reused (a "following" series can be named like a split)
 * @param folder - the folder the split goes in
 * @param day - the split's `Start` day
 * @param names - the lists the split is written with, so a split another device made under them is recognised
 */
function splitAt(app: App, event: TFile, folder: string, name: string, day: string, names: PropertyNames): ExistingSplit {
	const note = existingNote(app, notePath(folder, name))
	if (!note) return 'free'
	if (note.path === event.path) return 'other'
	const frontmatter = canonical(app.metadataCache.getFileCache(note)?.frontmatter ?? {}, names).properties
	const link = /^\s*\[\[([^\]|#]+)/.exec(String(prop(frontmatter, PROP.repeatOf) ?? ''))?.[1]?.trim()
	const target = link ? app.metadataCache.getFirstLinkpathDest(link, note.path) : null
	const start = String(prop(frontmatter, PROP.start) ?? '').slice(0, 10)
	return target?.path === event.path && start === day ? 'same' : 'other'
}

/** What applying an engine edit did. */
export interface Applied {
	undo: Undo
	/** The note made alongside the patch ("this and the following", a split), if any. */
	created: TFile | null
	/** The made note's properties as written to it (in the note's own names), or null when none was made. */
	written: Record<string, unknown> | null
}

/** Properties written in the standard names, under the names a note uses (`noteKey`). */
function inNoteNames(properties: Record<string, unknown>, keys: Partial<Record<Field, string>>, names: PropertyNames): Record<string, unknown> {
	return Object.fromEntries(Object.entries(properties).map(([key, value]) => [noteKey(key, keys, names), value]))
}

/**
 * @description Applies an engine edit: the patch to the event's note, and any new note in the same folder.
 * The new note's name is picked here from its final `Title` and `Start` day (`result.create.name` is not
 * used), so a different note already at that name is never mistaken for it.
 * @param file - the event's note
 * @param result - what the engine worked out, in the standard names (from the entry's `properties`)
 * @param names - the lists in effect for the event's note (its entry's)
 * @param shapeNew - last changes to the new note's properties before it is written (the editor's other
 *   fields), in the standard names
 */
export async function applyEdit(app: App, file: TFile, result: EditResult, names: PropertyNames, shapeNew?: (properties: Record<string, unknown>) => void): Promise<Applied> {
	// Read before the patch: the new note uses the same names as the one it comes from.
	const keys = canonical(app.metadataCache.getFileCache(file)?.frontmatter ?? {}, names).keys
	const undoPatch = await patchNote(app, file, result.patch, names)
	let created: TFile | null = null
	let written: Record<string, unknown> | null = null
	let existed = false
	if (result.create) {
		const properties: Record<string, unknown> = { ...result.create.properties }
		shapeNew?.(properties)
		const folder = folderOf(file)
		// Named from the note as it will be written (after the editor's changes), so the name, its `Title`
		// and its `Start` day always agree.
		const title = prop(properties, PROP.title)
		const day = String(prop(properties, PROP.start) ?? '').slice(0, 10)
		const picked = pickSplitName(typeof title === 'string' ? title : file.basename, day, (name) => splitAt(app, file, folder, name, day, names))
		written = inNoteNames(properties, keys, names)
		if (picked.reuse) {
			created = existingNote(app, notePath(folder, picked.name))
			existed = true
		} else {
			const made = await createEventNote(app, folder, picked.name, written, result.create.body)
			created = made.file
			existed = made.existed
		}
	}
	// A note another device had already made is left alone.
	return { created, written, undo: undoAll([undoPatch, created && !existed ? undoCreate(app, created) : nothingToUndo]) }
}

/**
 * @description Moves a note to the trash (the person's trash setting decides which), keeping its text for undo.
 * @returns an undo that writes the note back at its path, whose reversal trashes it again; none when another
 *   note has taken the path since
 */
export async function trashNote(app: App, file: TFile): Promise<Undo> {
	const path = file.path
	const text = await app.vault.read(file)
	await app.fileManager.trashFile(file)
	return async () => {
		if (app.vault.getAbstractFileByPath(path)) return
		const slash = path.lastIndexOf('/')
		await ensureFolder(app, slash < 0 ? '' : path.slice(0, slash))
		const made = await app.vault.create(path, text)
		return undoCreate(app, made)
	}
}

/**
 * @description The undo of making a note: trashes it, keeping its text so the redo writes it back. Does nothing
 * when the note has gone since.
 */
export function undoCreate(app: App, file: TFile): Undo {
	return async () => (app.vault.getFileByPath(file.path) === file ? trashNote(app, file) : undefined)
}

/** A note's whole text at a path, or null for no note there. */
export interface NoteState {
	path: string
	text: string | null
}

/** @description The text of the note at a path now, or null when there is none. */
export async function noteStateAt(app: App, path: string): Promise<NoteState> {
	const file = app.vault.getFileByPath(path)
	return { path, text: file ? await app.vault.read(file) : null }
}

/**
 * @description Puts notes back to whole texts, as an undo: a note that was not there is moved to the trash,
 * one that was gone is made again, any other is rewritten. For notes the calendar alone writes (the
 * handwriting notes), where a whole-text restore loses nothing of the person's.
 * @param states - each note's text to put back
 * @returns an undo whose reversal puts each note back to what it was just before it ran (the redo)
 */
export function restoreNotes(app: App, states: readonly NoteState[]): Undo {
	return async () => {
		const now = await Promise.all(states.map((state) => noteStateAt(app, state.path)))
		for (const { path, text } of states) {
			const file = app.vault.getFileByPath(path)
			if (text === null) {
				if (file) await app.fileManager.trashFile(file)
			} else if (file) {
				await app.vault.modify(file, text)
			} else {
				const slash = path.lastIndexOf('/')
				await ensureFolder(app, slash < 0 ? '' : path.slice(0, slash))
				await app.vault.create(path, text)
			}
		}
		return restoreNotes(app, now)
	}
}

/**
 * @description Renames a note (links follow, as the person's settings say).
 * @returns an undo that names it back, whose reversal renames it again; none when another note has taken the
 *   old name since
 */
export async function renameNote(app: App, file: TFile, path: string): Promise<Undo> {
	const from = file.path
	await app.fileManager.renameFile(file, path)
	return async () => (app.vault.getFileByPath(file.path) !== file || app.vault.getAbstractFileByPath(from) ? undefined : renameNote(app, file, from))
}

/**
 * @description Runs a calendar write, reporting a failure as a notice (the boundary for every calendar action).
 * @param what - the action, for the message ("move the event")
 * @returns the write's result, or null when it failed
 */
export async function reportFailure<T>(what: string, write: () => Promise<T>): Promise<T | null> {
	try {
		return await write()
	} catch (error) {
		console.error(`[Oxidian calendar] Could not ${what}`, error)
		new Notice(`Could not ${what}: ${error instanceof Error ? error.message : String(error)}`)
		return null
	}
}
