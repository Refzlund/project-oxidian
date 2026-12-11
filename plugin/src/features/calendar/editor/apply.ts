/*
	──────────────────────────────
	     Writing event notes
	──────────────────────────────
	Every calendar write in Obsidian goes through here: a property patch applied
	with `processFrontMatter`, a new note made with `vault.create`, a note moved to
	the trash, each handing back an undo for the notice and Ctrl+Z.

	→ KEY: an undo compares the vault with what its write LEFT before it changes
	  anything, and refuses (changing nothing) where taking the write back would
	  overwrite, or clash with, something done since. Ctrl+Z reaches an undo long
	  after its write, so without this an old snapshot would overwrite whatever
	  changed since (another device's writing, the Bases toolbar's options). A
	  property write compares the properties it changed; a whole-note write, the
	  note's text; a rename, only that the note is still the one it renamed, at the
	  name it gave.
	→ KEY: a property write's undo puts back only the properties it CHANGED. A list
	  (pauses, changes, reminders) is undone item by item: the items it added are
	  taken out, so a pause synced from the phone since stays. The items it took out
	  come back only while nothing else was added to the list since, as a
	  `Repeat Changes` entry for the same day would then show that day twice.
	→ An undo finds its note as the `TFile` it wrote, renamed or not, and follows it
	  to the note an undo made again in its place (undoing a delete makes a new
	  `TFile`, and every older undo of that note must still work: `madeAgain`). A
	  different note that took its old name is not it.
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

import { getFrontMatterInfo, normalizePath, Notice, parseYaml, stringifyYaml, TFile, type App, type TFolder } from 'obsidian'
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

/** Why an undo (or a redo) did not run. Nothing was changed. */
export interface Refusal {
	/** What is in the way, as a sentence to follow "Could not undo Moved Gym: ". */
	reason: string
	/**
	 * True when the person can clear the way (a note now stands where one is to come back) and try again, so
	 * the step is kept: for a deleted note it holds the only copy of the text when the trash setting is
	 * "Permanently delete". False when what the write left changed since, which no retry can mend.
	 */
	retry: boolean
}

/** What running an undo (or a redo) did: done, with its reversal, or refused. */
export type Outcome = { kind: 'done'; redo: Undo } | { kind: 'refused'; refusal: Refusal }

/**
 * A write that can be taken back. Both methods compare the vault with what the write left (see the header).
 * Running it hands back its own reversal (the redo), which in turn hands back the undo.
 */
export interface Undo {
	/** @returns why it cannot run now, or null when it can. Changes nothing. */
	check(): Promise<Refusal | null>
	/** Runs it, checking again first: the vault may have moved since `check`. */
	run(): Promise<Outcome>
}

/** An undo with nothing to take back; its reversal is itself. */
export const nothingToUndo: Undo = {
	check: async () => null,
	run: async () => ({ kind: 'done', redo: nothingToUndo })
}

/** The name a note goes by in a message: its file name, without `.md`. */
const shownName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')

/** The refusal for a note that is no longer as the write left it. */
const changedSince = (path: string): Refusal => ({ reason: `${shownName(path)} changed since, so it was left as it is.`, retry: false })

/** The refusal for a note that is not there any more. */
const goneSince = (path: string): Refusal => ({ reason: `${shownName(path)} is no longer there.`, retry: false })

/** The refusal for a note in the way of one coming back (or of a rename back). */
const pathTaken = (path: string): Refusal => ({ reason: `a note named ${shownName(path)} is there now. Move or rename it, then try again.`, retry: true })

/**
 * Thrown by a combined undo (or redo, `undoAll`) that stopped part way and then could not put back every part
 * it had already run: the vault is left partly undone. The history drops the step, as it can no longer run
 * whole, and offers `redo` the other way.
 */
export class PartlyRun extends Error {
	/** Takes back the parts left run: after an undo, it redoes the parts left undone, in the order they were written. */
	readonly redo: Undo

	/**
	 * @param message - which notes were left as they are and why, as a sentence ending in a full stop
	 * @param redo - takes back the parts left run
	 */
	constructor(message: string, redo: Undo, options?: ErrorOptions) {
		super(message, options)
		this.name = 'PartlyRun'
		this.redo = redo
	}
}

/**
 * @description Several writes taken back together, the last one first: all of them or none. Every part is
 * checked before any runs; a part that refuses or fails while running anyway (the vault moved in between)
 * has the parts already run put back.
 * @param undos - in the order the writes were made
 * @returns an undo whose reversal redoes them all in their order
 * @throws PartlyRun when a part stopped it and a part already run could not be put back
 */
export function undoAll(undos: readonly Undo[]): Undo {
	const lastFirst = [...undos].reverse()
	const check = async (): Promise<Refusal | null> => {
		// Every part is asked: one that no retry can mend outranks one the person can clear, or the step would be
		// kept for a retry that, once the way is clear, only meets the other refusal.
		let retryable: Refusal | null = null
		for (const undo of lastFirst) {
			const refusal = await undo.check()
			if (refusal && !refusal.retry) return refusal
			retryable ??= refusal
		}
		return retryable
	}
	return guarded(check, async () => {
		// Collected last write first, which is the order `undoAll` lists writes in reverse.
		const redos: Undo[] = []
		for (const undo of lastFirst) {
			let outcome: Outcome
			try {
				outcome = await undo.run()
			} catch (error) {
				// PROPAGATE, after putting back what ran: the history then reports it with nothing half done (or, when
				// a part cannot be put back, as the PartlyRun that `putBackRun` throws instead).
				await putBackRun(redos, error)
				throw error
			}
			if (outcome.kind === 'refused') {
				await putBackRun(redos, outcome.refusal.reason)
				return outcome
			}
			redos.push(outcome.redo)
		}
		return { kind: 'done', redo: undoAll(redos) }
	})
}

/**
 * @description Redoes the parts of a combined undo that already ran, latest first, after a later part stopped it.
 * Every part is tried, even after one fails, so as little as possible is left half done.
 * @param redos - the parts' reversals, in the order the parts ran
 * @param why - what stopped it (an error or a refusal's reason), kept as the cause
 * @throws PartlyRun when a part cannot be redone, saying why; its `redo` redoes the parts left undone
 */
async function putBackRun(redos: readonly Undo[], why: unknown): Promise<void> {
	// The parts left undone, in the order they ran (as `redos`), why each was, and what was thrown.
	const left: Undo[] = []
	const reasons: string[] = []
	const errors: unknown[] = []
	for (const redo of [...redos].reverse()) {
		try {
			const outcome = await redo.run()
			if (outcome.kind === 'done') continue
			reasons.push(outcome.refusal.reason)
		} catch (error) {
			// PROPAGATE, inside the PartlyRun below, once the other parts are put back.
			errors.push(error)
			const message = error instanceof Error ? error.message : String(error)
			reasons.push(/[.!?]$/.test(message) ? message : `${message}.`)
		}
		left.unshift(redo)
	}
	if (!left.length) return
	throw new PartlyRun(reasons.join(' '), undoAll(left), { cause: errors.length ? new AggregateError([why, ...errors]) : why })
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

/** @description Makes a folder and any missing parents ('' or '/' is the vault root, which is always there). */
export async function ensureFolder(app: App, folder: string): Promise<void> {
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
 * @description Applies a patch to a note's frontmatter. The patch (and `extra`) are in the standard names and
 * land on the note's own names (`editInNoteNames`).
 * @param names - the lists in effect for this note (its entry's)
 * @param extra - further changes made in the same write (after the patch), also in the standard names
 * @returns an undo that puts back ONLY the properties this write changed (`editFrontmatter`)
 */
export async function patchNote(app: App, file: TFile, patch: PropertyPatch, names: PropertyNames, extra?: (properties: Record<string, unknown>) => void): Promise<Undo> {
	if (isEmptyPatch(patch) && !extra) return nothingToUndo
	return editFrontmatter(app, file, (frontmatter) =>
		editInNoteNames(frontmatter, names, (properties) => {
			applyPatch(properties, patch)
			extra?.(properties)
		})
	)
}

/**
 * @description Changes a note's frontmatter in one `processFrontMatter` call, measuring what the change did.
 * @param edit - changes the frontmatter as written (the note's own keys), in place
 * @returns an undo that puts back ONLY the properties the change changed, each to its value just before (or
 *   removed when it was not there), while they still hold what the change left (`putBack`)
 */
export async function editFrontmatter(app: App, file: TFile, edit: (frontmatter: Record<string, unknown>) => void): Promise<Undo> {
	const ref: NoteRef = { path: file.path, file }
	let undo = nothingToUndo
	await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
		const before = structuredClone(frontmatter)
		edit(frontmatter)
		// Measured on the result rather than read off the change: `applyPatch` matches keys without regard to
		// capitals, and a change can touch anything.
		const touched = changedKeys(before, frontmatter)
		if (touched.length) undo = putBack(app, ref, { keys: touched, left: valuesOf(frontmatter, touched), back: valuesOf(before, touched), order: Object.keys(before) })
	})
	return undo
}

/** Where a write went: the note itself, and its path then (for a message, once it is gone or renamed). */
interface NoteRef {
	path: string
	file: TFile
}

/**
 * Each note an undo made again (a delete undone, `restoreNote`), from the `TFile` it stands in for, so a write
 * recorded against the old one follows it (`noteNow`). Weak: a note no undo can reach any more is let go.
 */
const madeAgain = new WeakMap<TFile, TFile>()

/**
 * The note a write went to, now: the `TFile` it wrote while that is in the vault (renamed or not), else the
 * note an undo made again in its place; null when there is neither. A different note that took its path since
 * is not it (its text is someone else's).
 */
function noteNow(app: App, ref: NoteRef): TFile | null {
	let file: TFile | undefined = ref.file
	// A deleted `TFile` keeps its path, so the vault hands back another note there, or none.
	while (file && app.vault.getFileByPath(file.path) !== file) file = madeAgain.get(file)
	return file ?? null
}

/** A property that is not in the note (removed, or never there). */
const absent = Symbol('absent')

/** A property's value in a frontmatter, or `absent`. */
const valueIn = (record: Record<string, unknown>, key: string): unknown => (key in record ? record[key] : absent)

/** Some properties' values, copied; a key the record lacks is left out. */
function valuesOf(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
	return Object.fromEntries(keys.filter((key) => key in record).map((key) => [key, structuredClone(record[key])]))
}

/** Whether two property values (or list items) are the same, compared by value. */
const sameValue = (a: unknown, b: unknown): boolean => (a === absent || b === absent ? a === b : JSON.stringify(a) === JSON.stringify(b))

/**
 * @description The value a property goes back to: `back`, while it still holds what the write left. A list
 * changed since goes back item by item: the items the write added are taken out, and whatever else was added
 * since stays; the items it took out come back while nothing else was added.
 * @param now - its value now (`absent` for none); `left` and `back` likewise
 * @returns the value to write (`absent`: remove it), or null when it cannot go back: a value that is not a
 *   list changed since; an item the write added was taken out since (someone else changed that item, perhaps
 *   to another value for the same day, which undoing would then fight); or the write took an item out and the
 *   list gained another since
 */
function valueToPutBack(now: unknown, left: unknown, back: unknown): { to: unknown } | null {
	if (sameValue(now, left)) return { to: back }
	const [current, wrote, before] = [now, left, back].map((value) => (value === absent ? [] : value))
	if (!Array.isArray(current) || !Array.isArray(wrote) || !Array.isArray(before)) return null
	const has = (list: unknown[], item: unknown) => list.some((other) => sameValue(other, item))
	const added = wrote.filter((item) => !has(before, item))
	if (added.some((item) => !has(current, item))) return null
	const removed = before.filter((item) => !has(wrote, item))
	// Equal text is all this can compare, and a `Repeat Changes` entry is keyed by the day it names: an entry the
	// write took out, brought back beside one for the same day added since, would show that day twice. So it
	// comes back only when the list gained nothing but itself.
	const gained = current.filter((item) => !has(wrote, item) && !has(removed, item))
	if (removed.length && gained.length) return null
	// An item it took out that is back already is not added twice.
	const to = [...current.filter((item) => !has(added, item)), ...removed.filter((item) => !has(current, item))]
	return { to: to.length || back !== absent ? to : absent }
}

/** A property write, as its undo needs it. */
interface PropertyWrite {
	/** The properties it changed, as written in the note. */
	keys: readonly string[]
	/** Their values as it left them; a key missing here was removed by it. */
	left: Record<string, unknown>
	/** Their values before it, to put back; a key missing here was not there. */
	back: Record<string, unknown>
	/** Every property of the note before it, in order, so one it removed goes back where it stood. */
	order: readonly string[]
}

/**
 * @description The undo (or redo) of a property write: puts the properties it changed back, while they still
 * hold what it left (`valueToPutBack`). Properties it did not change are never looked at.
 * @param ref - the note written
 * @returns an undo whose reversal puts them back to what they were just before it ran (the redo)
 */
function putBack(app: App, ref: NoteRef, write: PropertyWrite): Undo {
	const { keys, left, back, order } = write
	/** Each key's value to write into a frontmatter as it is now, or null when one of them cannot go back. */
	const plan = (frontmatter: Record<string, unknown>) => {
		const values = keys.map((key) => valueToPutBack(valueIn(frontmatter, key), valueIn(left, key), valueIn(back, key)))
		return values.every((value) => value !== null) ? values.map((value) => value.to) : null
	}
	const check = async (): Promise<Refusal | null> => {
		const file = noteNow(app, ref)
		if (!file) return goneSince(ref.path)
		return plan(await frontmatterOf(app, file)) ? null : changedSince(file.path)
	}
	return guarded(check, async () => {
		// (`check` found it a moment ago.)
		const file = noteNow(app, ref) as TFile
		// (Filled inside `processFrontMatter`, acted on after it; left empty when the note moved under the write.)
		const undone: { redo?: PropertyWrite } = {}
		await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			// Planned again on the note as this write reads it: a sync landing since `check` refuses here.
			const values = plan(frontmatter)
			if (!values) return
			const before = { back: valuesOf(frontmatter, keys), order: Object.keys(frontmatter) }
			keys.forEach((key, i) => {
				if (values[i] === absent) delete frontmatter[key]
				else frontmatter[key] = structuredClone(values[i])
			})
			placeBack(frontmatter, keys.filter((key) => key in frontmatter && !(key in before.back)), order)
			undone.redo = { keys, left: valuesOf(frontmatter, keys), ...before }
		})
		if (!undone.redo) return { kind: 'refused', refusal: changedSince(file.path) }
		return { kind: 'done', redo: putBack(app, { path: file.path, file }, undone.redo) }
	})
}

/**
 * @description Moves each property an undo brought back to where it stood before the write: right after the
 * property it followed then (or first). Only those move, so an order changed since is kept. Without this an
 * undone rename (Convert calendar properties) would move `Start Date` to the end.
 * @param returned - the properties brought back (last in the frontmatter, as just added)
 * @param order - the note's properties before the write, in order
 */
function placeBack(frontmatter: Record<string, unknown>, returned: readonly string[], order: readonly string[]): void {
	const placed = returned.filter((key) => order.includes(key))
	if (!placed.length) return
	const keys = Object.keys(frontmatter).filter((key) => !placed.includes(key))
	for (const key of [...placed].sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
		const follows = order
			.slice(0, order.indexOf(key))
			.reverse()
			.find((other) => keys.includes(other))
		keys.splice(follows === undefined ? 0 : keys.indexOf(follows) + 1, 0, key)
	}
	const values = { ...frontmatter }
	for (const key of Object.keys(values)) delete frontmatter[key]
	for (const key of keys) frontmatter[key] = values[key]
}

/**
 * @description A note's properties as they are on disk now. Read rather than taken from the metadata cache,
 * which can lag a write made a moment ago (an undo pressed right after a drag).
 * @throws when its frontmatter is not YAML, as `processFrontMatter` would
 */
async function frontmatterOf(app: App, file: TFile): Promise<Record<string, unknown>> {
	const info = getFrontMatterInfo(await app.vault.read(file))
	return (info.exists ? parseYaml(info.frontmatter) : null) ?? {}
}

/**
 * @description An undo from its check and its action. The check runs again just before the action, as the
 * vault may have moved since the history (or `undoAll`) asked.
 * @param act - the write, which may still refuse when it can see the note change under it
 */
function guarded(check: () => Promise<Refusal | null>, act: () => Promise<Outcome>): Undo {
	return {
		check,
		run: async () => {
			const refusal = await check()
			return refusal ? { kind: 'refused', refusal } : act()
		}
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
	return { created, written, undo: undoAll([undoPatch, created && !existed ? await undoCreate(app, created) : nothingToUndo]) }
}

/**
 * @description Moves a note to the trash (the person's trash setting decides which), keeping its text for undo.
 * @returns an undo that writes the note back at its path while nothing else is there (`restoreNote`)
 */
export async function trashNote(app: App, file: TFile): Promise<Undo> {
	const path = file.path
	const text = await app.vault.read(file)
	await app.fileManager.trashFile(file)
	return restoreNote(app, path, null, text, file)
}

/**
 * @description The undo of making a note: moves it to the trash while it is still as made, keeping its text so
 * the redo writes it back. Call it right after making the note: its text then is what the undo expects.
 */
export async function undoCreate(app: App, file: TFile): Promise<Undo> {
	return restoreNote(app, file.path, await app.vault.read(file), null)
}

/** @description The text of the note at a path now, or null when there is none. */
export async function noteTextAt(app: App, path: string): Promise<string | null> {
	const file = app.vault.getFileByPath(path)
	return file ? app.vault.read(file) : null
}

/** A write to a whole note: its text before and after (null for no note), for undoing it. */
export interface NoteWrite {
	path: string
	before: string | null
	after: string | null
}

/**
 * @description The undo of writes to whole notes (a handwriting save, one note per day): every note back to its
 * text before, or none of them when any changed since (`restoreNote`, `undoAll`).
 * @param writes - in the order they were made
 */
export function restoreNotes(app: App, writes: readonly NoteWrite[]): Undo {
	return undoAll(writes.map((write) => restoreNote(app, write.path, write.after, write.before)))
}

/**
 * @description The undo (or redo) of a write to a whole note: puts its text back while the note still holds what
 * the write left. A note to have no text goes to the trash; one to come back is made again.
 * @param left - the text the write left (null: it left no note)
 * @param back - the text to put back (null: none)
 * @param gone - the note being brought back, when it was trashed as a `TFile` other writes were recorded
 *   against: the note made again stands in for it (`madeAgain`)
 * @returns an undo whose reversal writes back what this one replaced (the redo)
 */
export function restoreNote(app: App, path: string, left: string | null, back: string | null, gone: TFile | null = null): Undo {
	const check = async (): Promise<Refusal | null> => {
		const file = app.vault.getFileByPath(path)
		if (left === null) return app.vault.getAbstractFileByPath(path) || existingNote(app, path) ? pathTaken(path) : null
		if (!file) return goneSince(path)
		return sameNote(await app.vault.read(file), left) ? null : changedSince(path)
	}
	return guarded(check, async () => {
		const file = app.vault.getFileByPath(path)
		// What this replaces, exactly as it is on disk, for the redo to compare with; and the note it trashes, for
		// the redo to make again in its place.
		let replaced: string | null = null
		let trashed: TFile | null = null
		if (file && back === null) {
			replaced = await app.vault.read(file)
			await app.fileManager.trashFile(file)
			trashed = file
		} else if (file && back !== null && left !== null) {
			// Compared again inside the write, the one place a sync cannot land between the check and it.
			const written: { was?: string } = {}
			await app.vault.process(file, (current) => {
				if (!sameNote(current, left)) return current
				written.was = current
				return back
			})
			if (written.was === undefined) return { kind: 'refused', refusal: changedSince(path) }
			replaced = written.was
		} else if (back !== null) {
			await ensureFolder(app, path.slice(0, Math.max(0, path.lastIndexOf('/'))))
			const made = await app.vault.create(path, back)
			if (gone) madeAgain.set(gone, made)
		}
		return { kind: 'done', redo: restoreNote(app, path, back, replaced, trashed) }
	})
}

/**
 * @description Whether two texts are the same note: the same text, or the same properties (in any order, as
 * undoing a property write puts a property it removed back at the end) above the same body.
 */
function sameNote(a: string, b: string): boolean {
	if (a === b) return true
	const [x, y] = [getFrontMatterInfo(a), getFrontMatterInfo(b)]
	if (!x.exists || !y.exists || a.slice(x.contentStart) !== b.slice(y.contentStart)) return false
	const [p, q] = [propertiesIn(x.frontmatter), propertiesIn(y.frontmatter)]
	return p !== undefined && q !== undefined && sortedJson(p) === sortedJson(q)
}

/** A frontmatter's properties, or undefined when it is not YAML. */
function propertiesIn(yaml: string): unknown {
	try {
		return parseYaml(yaml) ?? {}
	} catch {
		// RECOVER: a frontmatter that is not YAML compares by its text alone, which `sameNote` already did.
		return undefined
	}
}

/** JSON with every object's keys sorted, so key order does not count. */
const sortedJson = (value: unknown): string =>
	JSON.stringify(value, (_, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v))

/**
 * @description Renames a note (links follow, as the person's settings say).
 * @returns an undo that names it back while nothing else has its old name (`renameBack`)
 */
export async function renameNote(app: App, file: TFile, path: string): Promise<Undo> {
	const from = file.path
	await app.fileManager.renameFile(file, path)
	return renameBack(app, { path: file.path, file }, from)
}

/**
 * @description The undo (or redo) of a rename: names the note it renamed back to `to`, while that note is still
 * at the name it gave (`noteNow`: a different note there now is left alone). Its text is not compared:
 * renaming keeps whatever was written in it since.
 * @param renamed - the note renamed, and the name it was given
 * @returns an undo whose reversal renames it again
 */
function renameBack(app: App, renamed: NoteRef, to: string): Undo {
	const check = async (): Promise<Refusal | null> => {
		const file = noteNow(app, renamed)
		// Gone, or renamed again since: the note is not where this rename put it.
		if (file?.path !== renamed.path) return goneSince(renamed.path)
		// The note itself is no obstacle when only capitals change ("gym" back to "Gym").
		const there = app.vault.getAbstractFileByPath(to) ?? existingNote(app, to)
		return there && there !== file ? pathTaken(to) : null
	}
	return guarded(check, async () => {
		// (`check` found it a moment ago.)
		const file = noteNow(app, renamed) as TFile
		await app.fileManager.renameFile(file, to)
		return { kind: 'done', redo: renameBack(app, { path: file.path, file }, renamed.path) }
	})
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
