import type { App, TFile, Vault } from 'obsidian'
import { emptyCompanion, holdsOwnText, readCompanionNote, serializeCompanion, writeCompanionNote } from '../core/companion'
import { joinCompanion, keepsSplit, layoutCompanion, mainPart, noteWrites, partOfPath, partPath, type PartKey } from '../core/companion-parts'
import type { Companion } from '../core/types'
import { moveToTrash } from './vault-trash'

/*
	──────────────────────────────
	   A PDF's notes, read and written
	──────────────────────────────
	Everything but the live store reads and writes a PDF's annotations here, so a note split in parts
	(`core/companion-parts.ts`) is read whole and written in parts everywhere: embeds, the annotation painter,
	the page tools, moving and deleting the pair. The store (`companion-store.svelte.ts`) keeps its own
	bookkeeping per note, for merging changes made elsewhere, and lists the notes through `companionFiles`.

	→ KEY: a tool's write is guarded note by note, as one note's `vault.process` was: each note is written only
	  if it still holds the text read for the change (`NoteChangedMeanwhile` otherwise, and the tool reads
	  again: `tools/vault-io.ts` `updateCompanion`), so a save of the open view landing in between is never
	  overwritten.
	→ GOTCHA: a part with no annotations block isn't whole here (sync's on demand turned it back into a
	  placeholder: its properties only). Read, it looks empty; written or trashed, sync takes it for a real
	  change and loses its annotations on every device. A tool refuses such a PDF (`partsNotHere`).
*/

/** One of a PDF's notes as read: the file, its text and what it holds. */
export interface CompanionNoteFile {
	file: TFile
	text: string
	companion: Companion
}

/** A note changed on disk between a tool's read and its write: nothing more was written; read again. */
export class NoteChangedMeanwhile extends Error {}

/**
 * A PDF's notes in the vault: the main note and its parts, by key, the main note first, then the parts by page.
 *
 * @param pdfPath - the PDF's path (its notes are named after it)
 */
export function companionFiles(vault: Pick<Vault, 'getFileByPath' | 'getFiles'>, pdfPath: string): Map<PartKey, TFile> {
	const files = new Map<PartKey, TFile>()
	const main = vault.getFileByPath(partPath(pdfPath, mainPart))
	if (main) files.set(mainPart, main)
	const prefix = `${pdfPath}.annotations `
	const parts: [PartKey, TFile][] = []
	for (const file of vault.getFiles()) {
		if (!file.path.startsWith(prefix)) continue
		const key = partOfPath(pdfPath, file.path)
		if (key) parts.push([key, file])
	}
	for (const [key, file] of parts.sort((a, b) => Number.parseInt(a[0], 10) - Number.parseInt(b[0], 10))) files.set(key, file)
	return files
}

/** When each note was last written (its modification time): which copy of an id found twice is newer. */
export const writtenTimes = (notes: ReadonlyMap<PartKey, { file: TFile }>): Map<PartKey, number> => new Map([...notes].map(([key, note]) => [key, note.file.stat.mtime]))

/**
 * Reads a PDF's notes.
 *
 * @param read - how a note is read: `vault.read`, or `vault.cachedRead` where a slightly older text is fine
 * @returns each note read, and the companion they hold together; null when the PDF has none
 */
export async function readCompanionFiles(
	vault: Pick<Vault, 'getFileByPath' | 'getFiles' | 'read'>,
	pdfPath: string,
	read: (file: TFile) => Promise<string> = (file) => vault.read(file)
): Promise<{ notes: Map<PartKey, CompanionNoteFile>; companion: Companion | null }> {
	const notes = new Map<PartKey, CompanionNoteFile>()
	for (const [key, file] of companionFiles(vault, pdfPath)) {
		const text = await read(file)
		notes.set(key, { file, text, companion: readCompanionNote(text).companion })
	}
	const companions = new Map([...notes].map(([key, note]) => [key, note.companion]))
	return { notes, companion: notes.size ? joinCompanion(companions, writtenTimes(notes)) : null }
}

/** A stamp that changes whenever any of a PDF's notes does: for caches of what they hold. */
export function companionStamp(files: ReadonlyMap<PartKey, TFile>): string {
	return [...files].map(([key, file]) => `${key}:${file.stat.mtime}:${file.stat.size}`).join('|')
}

/** Whether a note's text is one this reader can take at its word: a part always has its annotations block. */
export const wholeHere = (key: PartKey, text: string): boolean => key === mainPart || readCompanionNote(text).block !== null

/** The parts among a PDF's notes as read that aren't whole here (`wholeHere`), by file name. */
export const partsNotHere = (notes: ReadonlyMap<PartKey, CompanionNoteFile>): string[] =>
	[...notes].filter(([key, note]) => !wholeHere(key, note.text)).map(([, note]) => note.file.name)

/**
 * Writes a companion to a PDF's notes (a tool's write; the live store writes its own): split or joined by
 * size, in the order that never leaves an annotation in no note (`noteWrites`), each note only if it still
 * holds the text read (see the file's notes). A part left empty goes to the trash, or, holding text of its
 * own, keeps it with its annotations block emptied.
 *
 * @param before - the PDF's notes as read for this change (`readCompanionFiles`); empty for a new PDF
 * @param linkpath - the PDF as the notes' frontmatter links it
 * @param fromText - for a new PDF's main note, the text to start from (a copy keeps its source note's comments)
 * @throws NoteChangedMeanwhile when a note changed since `before` was read (what was written stays: every
 *   annotation is still in some note); Error when a part isn't whole here
 */
export async function writeCompanionFiles(
	app: Pick<App, 'vault'>,
	pdfPath: string,
	companion: Companion,
	before: ReadonlyMap<PartKey, CompanionNoteFile>,
	linkpath: string,
	fromText: string | null = null
): Promise<void> {
	const notHere = partsNotHere(before)
	if (notHere.length) throw new Error(`${notHere.join(', ')} isn’t whole on this device yet (sync may hold it on demand), so the annotations weren’t changed. Open the PDF to download its notes, then try again.`)
	const wasSplit = [...before.keys()].some((key) => key !== mainPart)
	const bytes = before.size ? [...before.values()].reduce((sum, note) => sum + note.text.length, 0) : serializeCompanion(companion).length
	const layout = layoutCompanion(companion, keepsSplit(bytes, wasSplit))
	const texts = new Map([...before].map(([key, note]) => [key, note.text]))
	const held = new Map([...before].map(([key, note]) => [key, note.companion]))

	for (const { key, companion: note } of noteWrites(held, layout)) {
		const existing = before.get(key)
		if (!existing) {
			const path = partPath(pdfPath, key)
			if (app.vault.getFileByPath(path)) throw new NoteChangedMeanwhile(`${path} was made while the annotations were being written`)
			await app.vault.create(path, writeCompanionNote(key === mainPart ? fromText : null, note, linkpath))
			continue
		}
		const read = texts.get(key)
		const written = await app.vault.process(existing.file, (current) => {
			if (current !== read) throw new NoteChangedMeanwhile(`${existing.file.path} changed while the annotations were being written`)
			return writeCompanionNote(current, note, linkpath)
		})
		texts.set(key, written)
	}

	for (const [key, note] of before) {
		if (key === mainPart || layout.has(key)) continue
		const current = await app.vault.read(note.file)
		// Changed meanwhile: left as it is (whoever changed it holds what it says).
		if (current !== texts.get(key)) continue
		const emptied = writeCompanionNote(current, { ...emptyCompanion(), header: note.companion.header }, linkpath)
		if (!holdsOwnText(emptied)) await moveToTrash(app, note.file)
		else await app.vault.process(note.file, (now) => (now === current ? emptied : now))
	}
}
