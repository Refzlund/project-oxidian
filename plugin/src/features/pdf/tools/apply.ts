/*
	──────────────────────────────
	   Writing what a tool made
	──────────────────────────────
	The steps every tool ends with, in one place so they happen the same way for all of them
	(Docs/PDFs (design).md → Changing the original, PDF tools):
	- *Apply* in place: old version to the trash, new bytes into the same file, the companion's pages
	  remapped and the remap recorded, links across the vault rewritten;
	- *Save as new PDF*: a new file next to the input, its companion note copied or carried along;
	- for merge and split, optionally the originals retired: links pointed at the new files first, then
	  the originals (and their notes) to the trash.

	→ KEY: links are followed BEFORE an original goes to the trash: they are found through Obsidian's
	  link resolution, which can't resolve a link to a file that is gone.
	→ KEY: a file changed since the tool read it is never overwritten or trashed: Apply refuses
	  (`replaceInPlace`), and a merge or split keeps the original and leaves its links (`retireOriginal`).
	  Callers hold the PDF while they change it (`pdf-lock.ts`), so another page tool can't change it between.
*/

import type { App, TFile } from 'obsidian'
import type { Companion } from '../core/types'
import type { LinkRemap } from '../core/rewrite'
import { companionAfterRewrite, companionForCopy, companionForPages, newRemapId, withSelectionsFollowed, type PageMap, type PdfFacts } from './companion-ops'
import { followPageChanges, type FollowResult, type KeptNotesReady } from './links'
import { isIdentity } from './map'
import { companionFiles, joinUnderWay, NotesBeingJoined, NotesNotHere } from '../store/companion-files'
import { downloadQueued } from '../store/on-demand'
import { moveToTrash } from '../store/vault-trash'
import { factsOf, openResult, readCompanion, replaceInPlace, sha256Hex, unchangedSince, updateCompanion, writeCompanionFor, writeNewFile } from './vault-io'

/** What a page tool wrote, to put in place of the original. */
export interface RewriteOutput {
	bytes: Uint8Array
	/** Each old page's new number (null: deleted). */
	map: PageMap
	/** Pages in the new bytes. */
	pages: number
	/** For a crop that hid or showed text: the text runs it renumbered, which `selection=` counts (`text-runs.ts`). */
	runs?: LinkRemap['runs']
}

/** How a companion note changes besides its pages (crop keeps boxes; *Remove crop* takes them). */
export type CompanionChange = (companion: Companion | null) => Companion | null

/**
 * Rewrites a PDF in place after a page tool: old version to the trash, new bytes in, companion remapped
 * (only when the PDF has one, unless `companionChange` makes one), links and stored selections followed when
 * pages or text runs moved (`linksMove`).
 *
 * @param before - the bytes the tool started from
 * @param kept - the notes sync keeps on demand, dealt with before this was called (`kept-on-demand.ts`)
 * @returns what following the links did, or null when none moved
 */
export async function applyInPlace(app: App, file: TFile, before: Uint8Array, output: RewriteOutput, companionChange?: CompanionChange, kept?: KeptNotesReady): Promise<FollowResult | null> {
	const facts = await factsOf(output.bytes, output.pages)
	const fromSha256 = await sha256Hex(before)
	const id = newRemapId()
	// Its notes whole here before the PDF changes: one sync keeps on demand is downloaded now, or the tool stops
	// with the PDF as it was (`NotesNotHere`), never after rewriting it. So does a join elsewhere half here, whose
	// note this rewrite would cut (`NotesBeingJoined`).
	const { notes } = await readCompanion(app, file.path)
	if (joinUnderWay(notes)) throw new NotesBeingJoined()
	await replaceInPlace(app, file, before, output.bytes)

	// The PDF is the new one from here: its note and links must follow, or the person must hear that they didn't.
	const noteFailed = await retried(() =>
		updateCompanion(app, file, (companion) => {
			// A try that wrote before it failed has recorded this remap already.
			if (companion?.header.remaps.some((remap) => remap.id === id)) return null
			const changed = companionChange ? companionChange(companion) : companion
			// Stored selections first, while the note still counts pages as the PDF did before.
			const selections = changed && output.runs ? withSelectionsFollowed(changed, output.runs) : changed
			return selections && companionAfterRewrite(selections, output.map, facts, fromSha256, id)
		})
	).then(
		() => null,
		(error: unknown) => error
	)
	const followed = linksMove(output) ? await followPageChanges(app, { pdf: file, remap: output.map, ...(output.runs ? { runs: output.runs } : {}) }, { undo: true }, kept) : null
	if (noteFailed) {
		throw new Error(
			`${file.name} was changed (its old version is in the trash), but its annotations note couldn’t be updated, so its annotations may show on the wrong pages. Close any app that holds the note, then put the old version back from the trash if they do.`,
			{ cause: noteFailed }
		)
	}
	return followed
}

/** Whether a rewrite moves links: it renumbered pages, or (a crop) the text runs `selection=` counts. */
export const linksMove = (output: Pick<RewriteOutput, 'map' | 'runs'>) => !isIdentity(output.map) || !!output.runs

/** Waits before each new try of a note's write: a sync client or a virus scanner can hold a file a moment. */
const retryWaits = [250, 1000]

/** Runs a write, trying again after `retryWaits` when it fails; the last failure is thrown. */
async function retried(write: () => Promise<void>): Promise<void> {
	for (const wait of retryWaits) {
		try {
			return await write()
		} catch {
			// RECOVER: tried again below; the last try's failure propagates.
			await new Promise((resolve) => setTimeout(resolve, wait))
		}
	}
	return write()
}

/** What goes with a new PDF's companion note. */
export type CompanionPlan =
	/** No note (the input had none, or annotations don't apply). */
	| { kind: 'none' }
	/** The input's note, copied: same pages (password, compress, page numbers, watermark). */
	| { kind: 'copy'; from: TFile }
	/** The annotations of the pages taken from each source, renumbered (organise saved as new, merge, split). */
	| { kind: 'pages'; sources: readonly { file: TFile; map: PageMap }[] }

/** Where a new PDF goes and what it's called. */
export interface NewPdf {
	folder: string
	/** Its name without `.pdf`; a number is added when it's taken. */
	base: string
	bytes: Uint8Array
	pages: number
}

/**
 * Writes a new PDF next to its input, with its companion note, and opens it.
 *
 * @param open - open it in a new tab (one of several split parts opens only the first)
 * @param change - how its companion changes besides what the plan carries (crop keeps the boxes from
 *   before it, so *Remove crop* works on the new file too); may make a note where the plan made none
 * @returns the file made
 */
export async function saveNewPdf(app: App, pdf: NewPdf, plan: CompanionPlan, open = true, change?: CompanionChange): Promise<TFile> {
	// What it carries is read first: a source note that isn't whole here stops the tool before any file is made.
	const facts = await factsOf(pdf.bytes, pdf.pages)
	const carried = await carriedCompanion(app, plan, facts)
	const file = await writeNewFile(app, pdf.folder, pdf.base, 'pdf', pdf.bytes)
	const changed = change ? change(carried.companion) : carried.companion
	if (changed) await writeCompanionFor(app, file, companionForCopy(changed, facts), carried.text)
	if (open) openResult(app, file)
	return file
}

/** What a new PDF's companion note starts as, by its plan: the companion, and the source note's text when it is a copy. */
async function carriedCompanion(app: App, plan: CompanionPlan, facts: PdfFacts): Promise<{ companion: Companion | null; text: string | null }> {
	if (plan.kind === 'none') return { companion: null, text: null }
	if (plan.kind === 'copy') {
		const source = await readCompanion(app, plan.from.path)
		return source.companion ? { companion: companionForCopy(source.companion, facts), text: source.text } : { companion: null, text: null }
	}
	const sources = []
	for (const { file: from, map } of plan.sources) {
		const { companion } = await readCompanion(app, from.path)
		if (companion) sources.push({ companion, map })
	}
	return { companion: companionForPages(sources, facts), text: null }
}

/**
 * Retires an original whose pages all went into new files (merge or split, when the person asked and
 * `retireBlockers` found nothing it would lose): links to it are pointed at the new files, then it and
 * its companion note go to the trash. Links to the whole PDF (no page) move to the file its first page
 * went to. Shows no notice: the merge or split says what it did and what the links did in one
 * (`showFollowNotice`), with no *Undo link changes*, since undoing would point the links back at a file in
 * the trash.
 *
 * @param before - the bytes the merge or split read from it
 * @param newFiles - for each of its pages, the vault path of the file it went to
 * @param map - for each of its pages, its page number in that file
 * @param kept - the notes sync keeps on demand, dealt with before anything was written (`kept-on-demand.ts`)
 * @returns what following the links did (null when they weren't: it changed since it was read), and whether
 *   the original went to the trash: it is kept when it changed since it was read (the new files hold the
 *   version before), when links somewhere couldn't be checked, or when notes kept on demand weren't downloaded
 *   (`FollowResult.unchecked`), since their links would point at a file that is gone
 * @throws NotesNotHere, before anything is done, when a note of it is only sync's placeholder here and can't be
 *   downloaded
 */
export async function retireOriginal(app: App, original: TFile, before: Uint8Array, map: PageMap, newFiles: readonly (string | null)[], kept?: KeptNotesReady): Promise<{ followed: FollowResult | null; retired: boolean }> {
	// Never a note sync keeps on demand: trashed, its placeholder is a real delete on every device. Asked of sync's
	// queue, never of its record alone: just after a move of the PDF the record at the note's new path says "whole".
	const standIns: string[] = []
	for (const note of companionFiles(app.vault, original.path).values()) if (!(await downloadQueued(note.path))) standIns.push(note.name)
	if (standIns.length) throw new NotesNotHere(standIns)
	// Read again now, not trusted from the dialog: a tool or another device may have changed it since, and the new
	// files hold the version before. Its links then stay with it, and so does it.
	if (!(await unchangedSince(app, original, before))) return { followed: null, retired: false }
	const wholeFile = newFiles.find((path): path is string => !!path)
	const followed = await followPageChanges(app, { pdf: original, remap: map, newFiles, ...(wholeFile ? { wholeFile } : {}) }, false, kept)
	if (followed.failed.length || followed.unchecked.length) return { followed, retired: false }
	// The notes first (a big one is in parts): the PDF's own deletion would otherwise ask whether to delete them too.
	for (const note of companionFiles(app.vault, original.path).values()) await moveToTrash(app, note)
	await moveToTrash(app, original)
	return { followed, retired: true }
}
