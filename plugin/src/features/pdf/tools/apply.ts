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
	→ KEY: Apply refuses when the file changed since the tool read it (`replaceInPlace`).
*/

import type { App, TFile } from 'obsidian'
import { companionPathFor } from '../core/companion'
import type { Companion } from '../core/types'
import { companionAfterRewrite, companionForCopy, companionForPages, type PageMap, type PdfFacts } from './companion-ops'
import { followPageChanges, type FollowResult } from './links'
import { isIdentity } from './map'
import { factsOf, moveToTrash, openResult, readCompanion, replaceInPlace, updateCompanion, writeCompanionFor, writeNewFile } from './vault-io'

/** What a page tool wrote, to put in place of the original. */
export interface RewriteOutput {
	bytes: Uint8Array
	/** Each old page's new number (null: deleted). */
	map: PageMap
	/** Pages in the new bytes. */
	pages: number
}

/** How a companion note changes besides its pages (crop keeps boxes; *Remove crop* takes them). */
export type CompanionChange = (companion: Companion | null) => Companion | null

/**
 * Rewrites a PDF in place after a page tool: old version to the trash, new bytes in, companion remapped
 * (only when the PDF has one, unless `companionChange` makes one), links followed when pages moved.
 *
 * @param before - the bytes the tool started from
 * @returns what following the links did, or null when no page moved
 */
export async function applyInPlace(app: App, file: TFile, before: Uint8Array, output: RewriteOutput, companionChange?: CompanionChange): Promise<FollowResult | null> {
	const facts = await factsOf(output.bytes, output.pages)
	await replaceInPlace(app, file, before, output.bytes)
	await updateCompanion(app, file, (companion) => {
		const changed = companionChange ? companionChange(companion) : companion
		return changed && companionAfterRewrite(changed, output.map, facts)
	})
	return isIdentity(output.map) ? null : followPageChanges(app, { pdf: file, remap: output.map })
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
	const file = await writeNewFile(app, pdf.folder, pdf.base, 'pdf', pdf.bytes)
	const facts = await factsOf(pdf.bytes, pdf.pages)
	const carried = await carriedCompanion(app, plan, facts)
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
 * its companion note go to the trash. The notice offers no *Undo link changes*: undoing would point the
 * links back at a file in the trash.
 *
 * @param newFiles - for each of its pages, the vault path of the file it went to
 * @param map - for each of its pages, its page number in that file
 */
export async function retireOriginal(app: App, original: TFile, map: PageMap, newFiles: readonly (string | null)[]): Promise<FollowResult> {
	const followed = await followPageChanges(app, { pdf: original, remap: map, newFiles }, { undo: false })
	const companion = app.vault.getFileByPath(companionPathFor(original.path))
	// The note first: the PDF's own deletion would otherwise ask whether to delete it too.
	if (companion) await moveToTrash(app, companion)
	await moveToTrash(app, original)
	return followed
}
