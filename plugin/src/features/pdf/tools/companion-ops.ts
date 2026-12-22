/*
	──────────────────────────────
	  Annotations follow the tools
	──────────────────────────────
	What each tool does to the companion note (Docs/PDFs (design).md → PDF tools, "Annotations follow"):
	- a page tool that rewrites the original records a remap, so annotations follow their pages and every
	  device learns the new PDF (`core/remap.ts` `recordRemap`);
	- a tool that writes a new file with the same pages copies the companion onto it, pointed at the new
	  file's bytes;
	- merge and split give each new file the annotations of the pages it took, renumbered.

	→ KEY: a companion copied or carried to another file must name THAT file's SHA-256 in its header.
	  With the original's, the view would take the new file for a PDF that changed and re-place every
	  annotation by its quote.
	→ KEY: an annotation is brought forward to its companion's current numbering before it moves to a new
	  file; one that can't be (its page was deleted) stays behind with the original, never guessed onto
	  another page.
	→ NOTE: pure; the vault side is `vault-io.ts`.
*/

import { isPiece } from '@oxidian/drawing/model'
import { applyRemaps, forwardPage, recordRemap } from '../core/remap'
import { mapSelection, type LinkRemap } from '../core/rewrite'
import { isCommentMark, type Annotation, type Companion, type CompanionHeader, type HighlightAnnotation, type PageNumber, type QuoteAnnotation, type UserRect } from '../core/types'
import type { PageMap } from './map'

export type { PageMap }

/** What a companion's header records about the PDF it goes with. */
export interface PdfFacts {
	/** SHA-256 (hex) of the PDF's bytes. */
	sha256: string
	size: number
	pages: number
}

/** A new, short remap id: unique enough among one PDF's remaps, which number a handful. */
export const newRemapId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12)

/**
 * The companion after a page tool rewrote its PDF in place: the remap recorded with the new PDF, the
 * annotations on deleted pages moved to *Couldn't place*. A tool that keeps every page where it was
 * (crop, rotate) records a remap too, with the pages unchanged, so a device still holding the old PDF
 * knows to wait for the new one rather than re-placing annotations against it.
 *
 * @param map - the page map the tool returned
 * @param pdf - the PDF it wrote
 * @param fromSha256 - SHA-256 of the bytes it replaced: the remap names them, so a device still holding
 *   them reads its PDF as `behind`. Taken from the bytes, never from the note's header, which a note made
 *   by this very rewrite (a crop's first box) doesn't have, and which may name an older PDF.
 */
export function companionAfterRewrite(companion: Companion, map: PageMap, pdf: PdfFacts, fromSha256: string, id = newRemapId()): Companion {
	const replaced: Companion = { ...companion, header: { ...companion.header, sha256: fromSha256 } }
	return recordRemap(replaced, { id, pages: [...map], sha256: pdf.sha256, count: pdf.pages, size: pdf.size })
}

/**
 * Whether an annotation belongs to a comment (its pin, or the highlight a comment on text made): what a file made
 * from OTHER pages (a merge, a split, organise as new: `companionForPages`) leaves behind. Its note is made from
 * nothing, without the original's comments section, so pins carried over would be pins of nothing; the original
 * isn't retired while its note holds threads (`retire.ts`), so nothing is lost.
 */
const ofComment = (a: Annotation) => a.type === 'comment' || isCommentMark(a)

/**
 * The companion for a new file with the same pages (password, compress, page numbers, watermark): the same
 * annotations, comments' pins and highlights included, its header pointing at the new file.
 * → KEY: its note is the original's copied (`writeCompanionFiles`' `fromText`), comments section and all: the same
 *   threads under the same ids, so its pins, under their ids too, anchor them as in the original.
 */
export function companionForCopy(companion: Companion, pdf: PdfFacts): Companion {
	return { ...companion, header: { ...companion.header, sha256: pdf.sha256, size: pdf.size, pages: pdf.pages } }
}

/** One source PDF's companion and where its pages went in a new file. */
export interface CarriedPages {
	companion: Companion
	map: PageMap
}

/** A header for a new file: numbering version 0 and no remaps, since no page tool has run on it yet. */
const freshHeader = (pdf: PdfFacts): CompanionHeader => ({ version: 1, pageMap: 0, remaps: [], sha256: pdf.sha256, size: pdf.size, pages: pdf.pages })

/**
 * The companion of a file made from pages of other PDFs (a merge, or one part of a split): each
 * source's annotations on the pages that came along, renumbered to the new file and counted in its
 * numbering 0. An id that two sources share gets a suffix (`h1-2`), and a reference to it from the same
 * source (a comment's `on`) follows. A moved part of a page comes along only with the page it came from: the new
 * file couldn't draw it without, and its original is whole there.
 *
 * @param sources - in the new file's order; a source with no companion is simply left out
 * @returns the companion, or null when no annotation came along (no note is written for nothing)
 */
export function companionForPages(sources: readonly CarriedPages[], pdf: PdfFacts): Companion | null {
	const annotations: Annotation[] = []
	const taken = new Set<string>()
	let crops: Record<string, UserRect> | undefined
	for (const { companion, map } of sources) {
		const renamed = new Map<string, string>()
		const carried: Annotation[] = []
		for (const annotation of companion.annotations) {
			if (ofComment(annotation)) continue
			const current = applyRemaps(annotation, companion.header.remaps, companion.header.pageMap)
			if (current.status !== 'placed') continue
			const page = map[current.annotation.page - 1]
			if (page === null || page === undefined) continue
			const from = isPiece(current.annotation) ? current.annotation.from : null
			const source = from && map[from.page - 1]
			if (from && !source) continue
			let id = current.annotation.id
			if (taken.has(id)) {
				let n = 2
				while (taken.has(`${current.annotation.id}-${n}`)) n++
				id = `${current.annotation.id}-${n}`
				renamed.set(current.annotation.id, id)
			}
			taken.add(id)
			carried.push({ ...current.annotation, id, page, map: 0, ...(from ? { from: { ...from, page: source, map: 0 } } : {}) } as Annotation)
		}
		for (const annotation of carried) {
			const on = annotation.on as { id?: unknown } | undefined
			if (on && typeof on.id === 'string' && renamed.has(on.id)) annotations.push({ ...annotation, on: { ...on, id: renamed.get(on.id) } } as Annotation)
			else annotations.push(annotation)
		}
		for (const [page, rect] of Object.entries(companion.header.crops ?? {})) {
			const moved = map[Number(page) - 1]
			if (moved) (crops ??= {})[String(moved)] = rect
		}
	}
	if (!annotations.length && !crops) return null
	const header = freshHeader(pdf)
	if (crops) header.crops = crops
	return { header, annotations, unplaced: [], broken: [] }
}

/**
 * The companion after a crop: each page's box from before the crop kept for *Remove crop*. A page
 * cropped twice keeps the box from before the FIRST crop, since that is the one *Remove crop* restores.
 *
 * @param previous - each cropped page's box before this crop (`cropPages`' `previous`)
 */
export function withCropsKept(companion: Companion, previous: Readonly<Record<PageNumber, UserRect>>): Companion {
	const crops: Record<string, UserRect> = {}
	for (const [page, rect] of Object.entries(previous)) crops[page] = rect
	return { ...companion, header: { ...companion.header, crops: { ...crops, ...companion.header.crops } } }
}

/**
 * Highlights' and quotes' stored selections (`selection=` numbers, which *PDF to Markdown* writes into its
 * links) followed through the text runs a crop renumbered (`text-runs.ts`). One whose text the crop hid loses
 * its selection, so no link made from it later marks other text; its quads and quote stay, and still place it.
 *
 * @param runs - by page in the companion's numbering now, each run's new index (`LinkRemap.runs`)
 */
export function withSelectionsFollowed(companion: Companion, runs: LinkRemap['runs']): Companion {
	if (!runs) return companion
	const { remaps, pageMap } = companion.header
	const annotations = companion.annotations.map((annotation): Annotation => {
		const selection = annotation.type === 'highlight' || annotation.type === 'quote' ? (annotation as HighlightAnnotation | QuoteAnnotation).selection : undefined
		if (!selection) return annotation
		const { page, status } = forwardPage(annotation.page, annotation.map, remaps, pageMap)
		const map = status === 'placed' ? runs[page - 1] : undefined
		const after = map && mapSelection(selection, map)
		if (!after) return annotation
		if (after !== 'lost') return { ...annotation, selection: after }
		const { selection: _lost, ...rest } = annotation
		return rest as Annotation
	})
	return { ...companion, annotations }
}

/**
 * The boxes *Remove crop* restores for some pages, and the companion without them.
 *
 * @param pages - the pages to restore; every kept page when not given
 * @returns the boxes to restore (empty when none of the pages was cropped) and the companion after
 */
export function takeCrops(companion: Companion, pages?: readonly PageNumber[]): { restore: Record<PageNumber, UserRect>; companion: Companion } {
	const kept = { ...companion.header.crops }
	const restore: Record<PageNumber, UserRect> = {}
	for (const key of Object.keys(kept)) {
		if (pages && !pages.includes(Number(key))) continue
		restore[Number(key)] = kept[key]
		delete kept[key]
	}
	const header = { ...companion.header }
	if (Object.keys(kept).length) header.crops = kept
	else delete header.crops
	return { restore, companion: { ...companion, header } }
}
