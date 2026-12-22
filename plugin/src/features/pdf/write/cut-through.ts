/*
	──────────────────────────────
	   What a part was cut through
	──────────────────────────────
	A part moved from a page (`core/pieces.ts`) may be cut through its letters: what it didn't take of them is still
	where they were, beside it. Marked for redaction on the part, words have to go whole, or their tops can be read there.
	`cutThrough` finds what the marks have to take besides, on the page as the redaction engine gets it.

	→ KEY: letters the page has as text are known: each marked one that the part cut is taken whole (`lettersCutOff`).
	→ KEY: letters may also be pictures or drawn shapes, which only looking at the page finds (`core/drawn-past.ts`), on
	  every page whether it has text or not. Its text is left out of that, except over a picture: there it may only stand
	  for letters in the picture, and not quite where they are.
*/

import { PDFDocument, type PDFPage } from '@cantoo/pdf-lib'
import { drawnPast, lookDpi, type CutFrom } from '../core/drawn-past'
import { holds } from '../core/pieces'
import type { PageNumber, UserRect } from '../core/types'
import { walkPage } from './content'
import type { RedactionArea } from './redact'
import { markRects } from './redaction-marks'
import type { RenderPage } from './render'

/** What the marks take besides, and the pages where that couldn't be told (see the file's notes). */
export interface CutThrough {
	areas: RedactionArea[]
	unsure: PageNumber[]
}

/**
 * What marks for redaction have to take besides, where parts of the pages were cut through what's marked.
 * @param bytes - the PDF as the redaction engine gets it: stripped, open
 * @param parts - the parts moved in it
 * @param marks - what's marked, moved words where the PDF has them
 */
export async function cutThrough(bytes: Uint8Array, parts: readonly CutFrom[], marks: readonly RedactionArea[], renderPage: RenderPage): Promise<CutThrough> {
	const numbers = [...new Set(marks.map((mark) => mark.page))].filter((page) => parts.some(({ from }) => from.page === page))
	const found: CutThrough = { areas: [], unsure: [] }
	if (!numbers.length) return found

	const pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()
	for (const number of numbers) {
		const page = pages[number - 1]
		if (!page) continue
		const sources = parts.filter(({ from }) => from.page === number)
		const marked = marks.filter((mark) => mark.page === number)
		const letters = lettersOn(page)
		const areas = lettersCutOff(letters.all, sources, marked)
		const all = [...marked, ...areas]
		const { past, unsure } = drawnPast(
			await renderPage(bytes, number, lookDpi),
			letters.sure.map(({ type }) => type),
			sources,
			all.map(({ rect }) => rect)
		)
		found.areas.push(...areas, ...all.flatMap(({ page, color }, i) => past[i].map((rect) => ({ page, rect, color }))))
		if (unsure) found.unsure.push(number)
	}
	return found
}

/*
	──────────────────────────────
	     Letters that are text
	──────────────────────────────
*/

/** A letter on a page: its middle, and the box its type fills (`ContentEvent`). */
interface Letter {
	x: number
	y: number
	type: UserRect
}

/**
 * The letters a page has as text: all of them, and those whose text is certainly what's seen at their place. (Text over
 * or under a picture may be what was recognised in it; text in a font that can't be measured may be anywhere.)
 */
function lettersOn(page: PDFPage): { all: Letter[]; sure: Letter[] } {
	const all: Letter[] = []
	const seen: Letter[] = []
	const pictures: UserRect[] = []
	let guessed = false
	walkPage(page, (event) => {
		if (event.kind === 'problem') guessed = true
		else if (event.kind === 'image') pictures.push(event.box)
		if (event.kind !== 'glyph' || event.blank) return
		const [left, bottom, right, top] = event.box
		const letter = { x: (left + right) / 2, y: (bottom + top) / 2, type: event.type }
		all.push(letter)
		if (!event.invisible) seen.push(letter)
	})
	return { all, sure: guessed ? [] : seen.filter(({ x, y }) => !pictures.some((box) => isIn(box, x, y))) }
}

/** Whether a point is in a rectangle. */
const isIn = ([l, b, r, t]: UserRect, x: number, y: number) => x >= l && x <= r && y >= b && y <= t

/**
 * Marks over each marked letter that a part was cut through, whole. A letter counts by its middle, as everywhere; it's
 * cut when the part doesn't hold its type.
 */
function lettersCutOff(letters: readonly Letter[], parts: readonly CutFrom[], marks: readonly RedactionArea[]): RedactionArea[] {
	const cut = letters.filter(({ x, y, type }) => parts.some(({ from: { rect } }) => isIn(rect, x, y) && !holds(rect, type)))
	return marks.flatMap((mark) => {
		const boxes = cut.filter(({ x, y, type }) => isIn(mark.rect, x, y) && !holds(mark.rect, type)).map(({ type }) => type)
		return markRects(boxes, 0).map((rect) => ({ page: mark.page, rect, color: mark.color }))
	})
}
