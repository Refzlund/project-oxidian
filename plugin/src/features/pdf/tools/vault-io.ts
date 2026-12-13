/*
	──────────────────────────────
	     Tool results in the vault
	──────────────────────────────
	How the tools read PDFs and write what they made: new files next to their input under a free name,
	in-place rewrites with the old version in the trash, and the companion note carried along
	(Docs/PDFs (design).md → PDF tools, Changing the original).

	→ KEY: an in-place rewrite keeps the PDF's own file (`modifyBinary`): panes showing it reload, and
	  nothing reads it as a deletion (which would ask whether to delete its companion note). The OLD bytes
	  go to the trash as a file of the same name, staged in the config folder so no vault event or sync
	  sees a stray copy.
	→ KEY: the old version is always recoverable. Obsidian's "delete permanently" trash setting is for
	  files a person deletes; a tool replacing a file's contents puts the old ones in the vault's `.trash`
	  folder then, rather than destroying them.
	→ GOTCHA: the companion note is written straight to the vault. A PDF view holding the same companion
	  must re-read it on `modify`, or its next save would write the old annotations back.
*/

import { normalizePath, TFile, type App } from 'obsidian'
import { companionPathFor, readCompanionNote, writeCompanionNote } from '../core/companion'
import { mainPart, type PartKey } from '../core/companion-parts'
import { lostToPlaceholder, NoteChangedMeanwhile, NotesNotHere, readCompanionFiles, writeCompanionFiles, type CompanionNoteFile } from '../store/companion-files'
import { trashOption } from '../store/vault-trash'
import type { Companion } from '../core/types'
import { availablePath, pathParts } from './naming'
import type { PdfFacts } from './companion-ops'

/** A file's bytes. */
export const readBytes = async (app: App, file: TFile) => new Uint8Array(await app.vault.readBinary(file))

/** Bytes as the `ArrayBuffer` Obsidian's writers take: a copy of exactly these bytes, not their whole buffer. */
const bufferOf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer

/** SHA-256 of bytes, as lower-case hex: how companion notes name the PDF they belong to. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bufferOf(bytes)))
	return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** What a companion header records about a PDF's bytes. */
export async function factsOf(bytes: Uint8Array, pages: number): Promise<PdfFacts> {
	return { sha256: await sha256Hex(bytes), size: bytes.length, pages }
}

/**
 * Whether a vault path is taken, as the disk sees it: Windows and macOS treat `Paper.pdf` and
 * `paper.pdf` as one file, so a name differing only in case is taken too.
 */
export function pathTaken(app: App, path: string): boolean {
	if (app.vault.getAbstractFileByPath(path)) return true
	const lower = path.toLowerCase()
	return app.vault.getAllLoadedFiles().some((file) => file.path.toLowerCase() === lower)
}

/**
 * The first free path for a new file in a folder (`Paper (compressed) 1.pdf` when the first is taken).
 * A PDF's name is taken too while a companion note for it is left over (its PDF deleted or renamed
 * outside Obsidian): the new PDF would otherwise pick up that note's annotations and comments.
 */
export function freePath(app: App, folder: string, base: string, extension: string): string {
	const isPdf = extension.toLowerCase() === 'pdf'
	return availablePath(folder, base, extension, (path) => pathTaken(app, path) || (isPdf && pathTaken(app, companionPathFor(path))))
}

/** Makes a folder (and its parents) when it doesn't exist. */
export async function ensureFolder(app: App, folder: string): Promise<void> {
	if (!folder || app.vault.getAbstractFileByPath(folder)) return
	await ensureFolder(app, pathParts(folder).folder)
	await app.vault.createFolder(folder)
}

/**
 * Writes a new file under a free name.
 *
 * @param base - the wanted name without extension; a number is added when it's taken
 * @returns the file made
 */
export async function writeNewFile(app: App, folder: string, base: string, extension: string, bytes: Uint8Array): Promise<TFile> {
	await ensureFolder(app, folder)
	return app.vault.createBinary(freePath(app, folder, base, extension), bufferOf(bytes))
}

/**
 * Puts a file's old bytes in the trash as a file of its name: the system trash when Obsidian uses it
 * (falling back to the vault's `.trash`, as Obsidian does where there is none), the vault's `.trash`
 * otherwise.
 */
export async function trashOldVersion(app: App, file: TFile, bytes: Uint8Array): Promise<void> {
	const { adapter } = app.vault
	const staging = normalizePath(`${app.vault.configDir}/oxidian-pdf-replaced`)
	if (!(await adapter.exists(staging))) await adapter.mkdir(staging)
	const staged = `${staging}/${file.name}`
	// A copy left by a run that failed half-way would otherwise block this one.
	if (await adapter.exists(staged)) await adapter.remove(staged)
	await adapter.writeBinary(staged, bufferOf(bytes))
	if (trashOption(app) === 'system' && (await adapter.trashSystem(staged))) return
	await adapter.trashLocal(staged)
}

/** Whether two byte runs are the same. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i])
}

/** Whether a file still holds the bytes a tool read from it: no edit, other tool or sync has changed it since. */
export async function unchangedSince(app: App, file: TFile, before: Uint8Array): Promise<boolean> {
	return sameBytes(await readBytes(app, file), before)
}

/**
 * Rewrites a PDF in place: the old version to the trash first (so a failure leaves the file as it
 * was), then the new bytes into the same file. Refuses when the file changed since the tool read it (an
 * edit, a sync from another device): the new bytes were made from the old ones, so writing them would
 * throw that change away.
 *
 * @param before - the bytes the tool started from (what goes to the trash)
 * @throws when the file's bytes are no longer `before`
 */
export async function replaceInPlace(app: App, file: TFile, before: Uint8Array, after: Uint8Array): Promise<void> {
	if (!(await unchangedSince(app, file, before))) {
		throw new Error(`${file.name} changed since this tool opened it, so nothing was written. Start again from the PDF as it is now: open the tool again, or choose Discard in the sidebar’s Organise pages.`)
	}
	await trashOldVersion(app, file, before)
	await app.vault.modifyBinary(file, bufferOf(after))
}

/**
 * A PDF's companion note, read: the main note (null when there is none yet) and its text, the companion all its
 * notes hold together (a big one is in parts, `core/companion-parts.ts`), and each note as read.
 */
export interface CompanionFile {
	file: TFile | null
	text: string | null
	companion: Companion | null
	notes: Map<PartKey, CompanionNoteFile>
}

/** Reads a PDF's companion note, with its parts when it has any. */
export async function readCompanion(app: App, pdfPath: string): Promise<CompanionFile> {
	const { notes, companion } = await readCompanionFiles(app.vault, pdfPath)
	const main = notes.get(mainPart)
	return { file: main?.file ?? null, text: main?.text ?? null, companion, notes }
}

/** The PDF as its companion's frontmatter names it: a link from the companion's own folder. */
const linkFor = (app: App, pdf: TFile) => app.metadataCache.fileToLinktext(pdf, companionPathFor(pdf.path), false)

/** How many times a change to a note in parts is read and made again when a note changed meanwhile. */
const companionTries = 4

/**
 * Changes a PDF's companion note through `change`, which gets the companion as it is now, or null when
 * the PDF has no note yet. Returning null leaves the note as it is (and makes none); returning a
 * companion writes it, making the note when needed (crop does, to keep what *Remove crop* restores).
 *
 * → KEY: a note in parts is written note by note, each only if unchanged since it was read: a note changed
 *   meanwhile (the open view saved) stops the write, and the notes are read again and the change made again on
 *   what they hold now. `change` must then see its own change half-made: a page tool's remap is recorded in
 *   the main note, written last, and applies to each annotation by its own numbering (`recordRemap`).
 * @throws when the notes keep changing; NotesNotHere when a note isn't whole on this device (sync on demand)
 */
export async function updateCompanion(app: App, pdf: TFile, change: (companion: Companion | null) => Companion | null): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		const { notes, companion } = await readCompanionFiles(app.vault, pdf.path)
		const main = notes.get(mainPart)
		if (main && notes.size === 1) {
			// One note: changed as it is read, in one step. Never into sync's placeholder of it, cleared since the
			// read (the store's save checks the same): what was written would land in a block nobody reads.
			await app.vault.process(main.file, (text) => {
				if (lostToPlaceholder(main.text, text)) throw new NotesNotHere([main.file.name])
				const next = change(readCompanionNote(text).companion)
				return next ? writeCompanionNote(text, next, linkFor(app, pdf)) : text
			})
			return
		}
		const next = change(companion)
		if (!next) return
		try {
			await writeCompanionFiles(app, pdf.path, next, notes, linkFor(app, pdf))
			return
		} catch (error) {
			// RECOVER: read again and made again, below; past the last try it propagates.
			if (!(error instanceof NoteChangedMeanwhile) || attempt >= companionTries) throw error
		}
	}
}

/**
 * Writes the companion note of a NEW PDF a tool made. When `fromText` is given (a copy with the same
 * pages), the source note's text is the starting point, so everything else in it comes along, comment
 * threads included; otherwise a fresh note is written.
 */
export async function writeCompanionFor(app: App, pdf: TFile, companion: Companion, fromText: string | null = null): Promise<void> {
	const { notes } = await readCompanionFiles(app.vault, pdf.path)
	await writeCompanionFiles(app, pdf.path, companion, notes, linkFor(app, pdf), fromText)
}

/**
 * Opens a file in a new tab, as tools open what they made. Not awaited by the tools: the file is saved
 * already, and a view that takes long to open (a 1,000-page PDF) mustn't hold the dialog open.
 */
export function openResult(app: App, file: TFile): void {
	app.workspace
		.getLeaf('tab')
		.openFile(file)
		.catch((error: unknown) => console.error(`[Oxidian] PDF tools: ${file.name} was saved but couldn’t be opened`, error))
}

/** A PDF's folder ('' at the vault's root) and base name, where its tool outputs go. */
export const besideOf = (file: TFile) => ({ folder: file.parent?.path === '/' ? '' : (file.parent?.path ?? ''), base: file.basename })

/** Whether something is a PDF file in the vault. */
export const isPdfFile = (file: unknown): file is TFile => file instanceof TFile && file.extension.toLowerCase() === 'pdf'
