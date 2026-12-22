/*
	──────────────────────────────
	   Moved parts, for Markdown
	──────────────────────────────
	*PDF to Markdown* reads the PDF's own pages. Where parts of them were moved (`core/pieces.ts`), the note says what
	the pages show: a moved part's words, pictures and links are where the part is now, and gone from where they were
	unless the original shows too.

	→ KEY: words are taken a letter at a time by the letter's middle, as in the view (`render/piece-text.ts`); a
	  picture is taken whole, by its own middle, being one file in the note.
	→ NOTE: only moved parts are read from the companion here. A cleared area's words stay in the note, as they stay in
	  the PDF, but for those inside a part's source: the part shows none there.
*/

import type { PageImage, PageLink, PageText } from '../convert/markdown'
import { coversOriginal, mappedRect, pieceMatrix, placedPieces, shared, sourceOf, takenFrom } from '../core/pieces'
import type { Annotation, UserRect } from '../core/types'
import { shownRuns, type PlacedRun, type Run } from '../render/piece-text'

/** Whether a rectangle's middle is in another. */
const middleIn = (rect: UserRect, [left, bottom, right, top]: UserRect) => {
	const x = (rect[0] + rect[2]) / 2
	const y = (rect[1] + rect[3]) / 2
	return x >= left && x <= right && y >= bottom && y <= top
}

/** Where a picture is; null for a whole page's, which shows the parts moved on it already. */
const rectOf = ({ x, y, width, height }: PageImage): UserRect | null => (x === undefined || width === undefined || height === undefined ? null : [x, y - height, x + width, y])

/** Runs whose letters' places aren't known: taken as spread evenly. */
const unplaced = <T extends Run>(items: readonly T[]): PlacedRun<T>[] => items.map((run) => ({ run, edges: null }))

/**
 * The pages as they are shown, for `pdfToMarkdown`: the same pages when nothing was moved.
 * @param pages - as read from the PDF (`extractPdf`), every page, in order
 * @param annotations - the companion's
 */
export function withMovedParts(pages: readonly PageText[], annotations: readonly Annotation[]): PageText[] {
	const pieces = placedPieces(annotations).filter((piece) => pages[piece.from.page - 1] && pages[piece.page - 1])
	if (!pieces.length) return [...pages]

	return pages.map((page, index) => {
		const taken = takenFrom(pieces, index + 1)
		const here = pieces
			.filter((piece) => piece.page === index + 1)
			.map((piece) => ({ matrix: pieceMatrix(piece), source: sourceOf(piece, annotations), from: pages[piece.from.page - 1] }))
		if (!taken.length && !here.length) return page

		const items = shownRuns(
			unplaced(page.items),
			taken,
			here.map(({ matrix, source, from }) => ({ matrix, source, runs: unplaced(from.items) }))
		).map(({ run }) => run)
		const stays = (rect: UserRect | null) => !rect || !taken.some((each) => middleIn(rect, each))
		const images: PageImage[] = (page.images ?? []).filter((image) => stays(rectOf(image)))
		const links: PageLink[] = [...(page.links ?? [])]
		for (const { matrix, source, from } of here) {
			for (const image of from.images ?? []) {
				const rect = rectOf(image)
				if (!rect || !middleIn(rect, source.rect) || source.blanks.some((blank) => middleIn(rect, blank.rect))) continue
				const [left, bottom, right, top] = mappedRect(matrix, rect)
				images.push({ name: image.name, x: left, y: top, width: right - left, height: top - bottom })
			}
			for (const link of from.links ?? []) {
				const part = shared(link.rect, source.rect)
				if (part) links.push({ url: link.url, rect: mappedRect(matrix, part) })
			}
		}
		return { items, links, images }
	})
}

/**
 * Whether a picture on a page is shown anywhere, so one that's only in a cleared part of what was moved isn't saved
 * to the vault with nothing embedding it.
 * @param rect - in the page's user space
 */
export function pictureShown(page: number, rect: UserRect, annotations: readonly Annotation[]): boolean {
	const pieces = placedPieces(annotations).filter((piece) => piece.from.page === page && middleIn(rect, piece.from.rect))
	if (!pieces.some(coversOriginal)) return true
	return pieces.some((piece) => !sourceOf(piece, annotations).blanks.some((blank) => middleIn(rect, blank.rect)))
}
