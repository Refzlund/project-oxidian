import type { App, TFile, Vault } from 'obsidian'
import { readCompanionNote, serializeCompanion, writeCompanionNote } from '../core/companion'
import { isEmptyCompanion, joinCompanion, keepsSplit, layoutCompanion, mainPart, partOfPath, partPath, type PartKey } from '../core/companion-parts'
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
*/

/** One of a PDF's notes as read: the file, its text and what it holds. */
export interface CompanionNoteFile {
	file: TFile
	text: string
	companion: Companion
}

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
	return { notes, companion: notes.size ? joinCompanion(new Map([...notes].map(([key, note]) => [key, note.companion]))) : null }
}

/** A stamp that changes whenever any of a PDF's notes does: for caches of what they hold. */
export function companionStamp(files: ReadonlyMap<PartKey, TFile>): string {
	return [...files].map(([key, file]) => `${key}:${file.stat.mtime}:${file.stat.size}`).join('|')
}

/**
 * Writes a companion to a PDF's notes (a tool's write; the live store writes its own): split or joined by
 * size, each note written from its current text so what else it holds stays, a part left empty moved to the
 * trash.
 *
 * @param before - the PDF's notes as read for this change (`readCompanionFiles`); empty for a new PDF
 * @param linkpath - the PDF as the notes' frontmatter links it
 * @param fromText - for a new PDF's main note, the text to start from (a copy keeps its source note's comments)
 */
export async function writeCompanionFiles(
	app: Pick<App, 'vault'>,
	pdfPath: string,
	companion: Companion,
	before: ReadonlyMap<PartKey, CompanionNoteFile>,
	linkpath: string,
	fromText: string | null = null
): Promise<void> {
	const wasSplit = [...before.keys()].some((key) => key !== mainPart)
	const bytes = before.size ? [...before.values()].reduce((sum, note) => sum + note.text.length, 0) : serializeCompanion(companion).length
	const layout = layoutCompanion(companion, keepsSplit(bytes, wasSplit))
	for (const [key, note] of layout) {
		const existing = before.get(key)
		const text = writeCompanionNote(existing?.text ?? (key === mainPart ? fromText : null), note, linkpath)
		if (existing) await app.vault.modify(existing.file, text)
		else if (key === mainPart || !isEmptyCompanion(note)) await app.vault.create(partPath(pdfPath, key), text)
	}
	for (const [key, note] of before) if (key !== mainPart && !layout.has(key)) await moveToTrash(app, note.file)
}
