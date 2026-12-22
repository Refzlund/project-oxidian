/*
	──────────────────────────────
	   What a part was cut through
	──────────────────────────────
	What marks for redaction have to take besides in a copy, where parts moved from the pages were cut through what's
	marked (`core/beside-parts.ts`): this reads the pages it's asked of, as the redaction engine gets them.
*/

import { PDFDocument, type PDFPage } from '@cantoo/pdf-lib'
import { besideParts } from '../core/beside-parts'
import { lookDpi } from '../core/drawn-page'
import type { CutFrom } from '../core/drawn-past'
import { addPath, touches, type Shapes } from '../core/drawn-shapes'
import { letterAt, type Letter } from '../core/letters'
import type { PageNumber, UserRect } from '../core/types'
import { walkPage } from './content'
import type { RedactionArea } from './redact'
import type { RenderPage } from './render'

/** What the marks take besides, and the pages a person has to look at. */
export interface CutThrough {
	areas: RedactionArea[]
	look: PageNumber[]
	/** The other pages marked where a part was moved from: nothing was seen to be cut there, which can be wrong too. */
	moved: PageNumber[]
}

/** How near a part's old place a mark is for its page to be named (points): about a line's height. */
const nearPart = 24

/**
 * What marks for redaction have to take besides, where parts of the pages were cut through what's marked.
 * @param bytes - the PDF as the redaction engine gets it: stripped, open
 * @param parts - the parts moved in it
 * @param marks - what's marked, moved words where the PDF has them
 */
export async function cutThrough(bytes: Uint8Array, parts: readonly CutFrom[], marks: readonly RedactionArea[], renderPage: RenderPage): Promise<CutThrough> {
	const numbers = [...new Set(marks.map((mark) => mark.page))].filter((page) => parts.some(({ from }) => from.page === page))
	const found: CutThrough = { areas: [], look: [], moved: [] }
	if (!numbers.length) return found

	const pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()
	for (const number of numbers) {
		const page = pages[number - 1]
		if (!page) continue
		const marked = marks.filter((mark) => mark.page === number)
		const besides = besideParts(
			{ pixels: await renderPage(bytes, number, lookDpi), ...seenOn(page) },
			parts.filter(({ from }) => from.page === number),
			marked.map(({ rect }) => rect)
		)
		found.areas.push(...marked.flatMap(({ page, color }, i) => [...besides.letters[i], ...besides.drawn[i]].map((rect) => ({ page, rect, color }))))
		// (Asked of where the marks and the parts are alone: whatever is misread of the page, it's named.)
		const isNear = marked.some(({ rect }) => parts.some(({ from }) => from.page === number && touches(rect, from.rect, nearPart)))
		if (besides.look) found.look.push(number)
		else if (isNear) found.moved.push(number)
	}
	return found
}

/**
 * The pages that show another part taken from right beside what's marked: what was marked may go on in that one, further
 * than is removed there, as a tall bar code cut in two does.
 * @param parts - the parts in the copy, each with the page it's on
 * @returns their numbers, each once
 */
export function pagesOfPartsBeside(parts: readonly (CutFrom & { page: PageNumber })[], marks: readonly RedactionArea[]): PageNumber[] {
	const isMarkedAll = ({ from }: CutFrom) => marks.some(({ page, rect }) => page === from.page && rect[0] <= from.rect[0] && rect[1] <= from.rect[1] && rect[2] >= from.rect[2] && rect[3] >= from.rect[3])
	const near = (mark: RedactionArea) => parts.filter(({ from }) => from.page === mark.page && touches(mark.rect, from.rect, nearPart))
	const beside = marks.map(near).filter((each) => each.length > 1)
	return [...new Set(beside.flat().filter((part) => !isMarkedAll(part)).map(({ page }) => page))].sort((a, b) => a - b)
}

/**
 * Reads a page's letters, and what else it draws. (Text in a font that can't be measured may be anywhere, and so may what
 * can't be read: all of the page may be letters then.)
 */
function seenOn(page: PDFPage): { letters: Letter[]; shapes: Shapes } {
	const letters: Letter[] = []
	const shapes: Shapes = { letters: [], plain: [] }
	const { x, y, width, height } = page.getMediaBox()
	const whole: UserRect = [x, y, x + width, y + height]
	walkPage(page, (event) => {
		if (event.kind === 'problem') shapes.letters.push(whole)
		else if (event.kind === 'image') shapes.letters.push(event.box)
		else if (event.kind === 'shading') shapes.letters.push(event.box ?? whole)
		else if (event.kind === 'path') addPath(shapes, event.outlines, event)
		else if (event.kind === 'glyph' && !event.blank) letters.push({ ...letterAt(event.unicode, event.type, event.place), unseen: event.invisible })
	})
	return { letters, shapes }
}
