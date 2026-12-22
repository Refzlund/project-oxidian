/*
	──────────────────────────────
	   What a part was cut through
	──────────────────────────────
	A part moved from a page (`core/pieces.ts`) may be cut through its letters: what it didn't take of them is still
	where they were, beside it. Marked for redaction on the part, words have to go whole, or their tops can be read there.
	`cutThrough` finds what the marks have to take besides, on the page as the redaction engine gets it.

	→ KEY: letters the page has as text are known: each marked one that the part cut is taken whole (`lettersCutOff`).
	→ KEY: letters may also be pictures or drawn shapes, which only looking at the page finds (`core/drawn-past.ts`), on
	  every page whether it has text or not. Its text is left out of that, except where something is drawn at it: there it
	  may only stand for letters in a picture, or be what they were written over.
	→ KEY: that's a guess, so whether a person has to look at the page is found on its own (`core/cut-edges.ts`).
*/

import { PDFDocument, type PDFPage } from '@cantoo/pdf-lib'
import { hasToBeSeen } from '../core/cut-edges'
import { farthest, lookDpi } from '../core/drawn-page'
import { drawnPast, type CutFrom } from '../core/drawn-past'
import { addPath, certain, grown, touches, type Shapes } from '../core/drawn-shapes'
import { holds } from '../core/pieces'
import type { PageNumber, UserRect } from '../core/types'
import { walkPage } from './content'
import type { RedactionArea } from './redact'
import { markRects } from './redaction-marks'
import type { RenderPage } from './render'

/** What the marks take besides, and the pages a person has to look at (see the file's notes). */
export interface CutThrough {
	areas: RedactionArea[]
	look: PageNumber[]
}

/**
 * What marks for redaction have to take besides, where parts of the pages were cut through what's marked.
 * @param bytes - the PDF as the redaction engine gets it: stripped, open
 * @param parts - the parts moved in it
 * @param marks - what's marked, moved words where the PDF has them
 */
export async function cutThrough(bytes: Uint8Array, parts: readonly CutFrom[], marks: readonly RedactionArea[], renderPage: RenderPage): Promise<CutThrough> {
	const numbers = [...new Set(marks.map((mark) => mark.page))].filter((page) => parts.some(({ from }) => from.page === page))
	const found: CutThrough = { areas: [], look: [] }
	if (!numbers.length) return found

	const pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()
	for (const number of numbers) {
		const page = pages[number - 1]
		if (!page) continue
		const sources = parts.filter(({ from }) => from.page === number)
		const marked = marks.filter((mark) => mark.page === number)
		const { letters, sure, shapes } = seenOn(
			page,
			marked.map(({ rect }) => grown(rect, farthest * 2))
		)
		const cut = lettersCutOff(letters, sources, marked)
		const all = [...marked, ...cut]
		const pixels = await renderPage(bytes, number, lookDpi)
		const words = sure.map(({ type }) => type)
		const { past } = drawnPast(pixels, words, sources, rectsOf(all))
		const besides = [...cut, ...all.flatMap(({ page, color }, i) => past[i].map((rect) => ({ page, rect, color })))]
		found.areas.push(...besides)
		const cuts = sources.map(({ from }) => from.rect)
		const onPage = { known: [...words, ...shapes.plain], drawn: shapes.letters }
		if (hasToBeSeen(pixels, onPage, cuts, rectsOf(marked), rectsOf(besides))) found.look.push(number)
	}
	return found
}

const rectsOf = (areas: readonly RedactionArea[]): UserRect[] => areas.map(({ rect }) => rect)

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

/** What's on a page. */
interface SeenOn {
	/** The letters it has as text. */
	letters: Letter[]
	/** Those near somewhere whose text certainly is what's seen at their place. */
	sure: Letter[]
	/** What else it draws near there. */
	shapes: Shapes
}

/**
 * Reads what's on a page. (Text at a picture or a drawn shape may be what was recognised in it, or what it was written
 * over; text in a font that can't be measured may be anywhere.)
 * @param near - the areas that matter
 */
function seenOn(page: PDFPage, near: readonly UserRect[]): SeenOn {
	const letters: Letter[] = []
	const seen: Letter[] = []
	const all: Shapes = { letters: [], plain: [] }
	const { x, y, width, height } = page.getMediaBox()
	const whole: UserRect = [x, y, x + width, y + height]
	const isNear = (box: UserRect) => near.some((area) => touches(area, box))
	let guessed = false
	walkPage(page, (event) => {
		if (event.kind === 'problem') guessed = true
		else if (event.kind === 'image') all.letters.push(event.box)
		else if (event.kind === 'shading') all.letters.push(event.box ?? whole)
		else if (event.kind === 'path') addPath(all, event.outlines, event)
		if (event.kind !== 'glyph' || event.blank) return
		const [left, bottom, right, top] = event.box
		const letter = { x: (left + right) / 2, y: (bottom + top) / 2, type: event.type }
		letters.push(letter)
		if (!event.invisible && isNear(event.type)) seen.push(letter)
	})
	const shapes: Shapes = { letters: guessed ? [whole] : all.letters.filter(isNear), plain: all.plain.filter(isNear) }
	return { letters, sure: certain(seen, ({ type }) => type, shapes.letters), shapes }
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
