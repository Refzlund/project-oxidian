/*
	──────────────────────────────
	   What a part was cut through
	──────────────────────────────
	A part moved from a page (`core/pieces.ts`) may be cut through its letters: what it didn't take of them is still
	where they were, beside it. Marked for redaction on the part, words have to go whole, or their tops can be read there.
	`cutThrough` finds what the marks have to take besides, on the page as the redaction engine gets it.

	→ KEY: letters the page has as text are known: each marked one that the part cut is taken whole (`lettersCutOff`).
	→ KEY: letters may also be pictures or drawn shapes (a scan, a page "printed" to a PDF), which nothing says are
	  letters. So where a mark ends at an edge of a part, the page is looked at past that edge, and what's drawn there is
	  taken up to where it ends: the first blank row, or column at a part's side (`pastEdge`). What's text is left out of
	  this: the line above a tightly cut one is not to go too. Except over a picture: there the text may only stand for
	  letters in the picture, and not quite where they are.
	→ KEY: it takes at most a line's height (`farthest`). Something reaching further (a photo, lines too tight or too
	  askew to have a gap) is taken up to there and reported: nobody can tell then what belongs to the marked words.
	→ NOTE: lines of a table or under words are no letters: they don't count as drawn, but go with letters they cross.
*/

import { PDFDocument, type PDFPage } from '@cantoo/pdf-lib'
import { holds, shared, type PieceAnnotation } from '../core/pieces'
import { luminance, parseHex } from '../core/paper'
import type { PageNumber, UserRect } from '../core/types'
import { walkPage } from './content'
import type { RedactionArea } from './redact'
import { markRects } from './redaction-marks'
import type { PagePixels, RenderPage } from './render'

/** Where a part is from, and that page's paper there (`#rrggbb`). */
export type CutFrom = Pick<PieceAnnotation, 'from' | 'paper'>

/** What the marks take besides, and the pages where that couldn't be told (see the file's notes). */
export interface CutThrough {
	areas: RedactionArea[]
	unsure: PageNumber[]
}

/** The furthest past a part's edge that anything counts as cut off by it (points): a line's height. */
export const farthest = 24

/** How far from a part's edge a mark may end and still end at it (points): a hand's drag stops a little short. */
const near = 3

/** The pictures' resolution: the redaction engine's own (`pictureEngine`), so what's blank here is blank in the copy. */
const dpi = 200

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
		const drawn = pastEdges(await renderPage(bytes, number, dpi), letters.sure, sources, [...marked, ...areas])
		found.areas.push(...areas, ...drawn.areas)
		if (drawn.unsure) found.unsure.push(number)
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

/*
	──────────────────────────────
	    Letters that are drawn
	──────────────────────────────
*/

/** Whole pixels of a page's picture: from its left and top, to before its right and bottom. */
interface PixelRect {
	left: number
	top: number
	right: number
	bottom: number
}

/** A page's picture, and which of its pixels say nothing about what was cut: marked themselves, or known letters. */
interface Drawn {
	pixels: PagePixels
	/** Pixels a point. */
	scale: number
	/** 1 for each such pixel. */
	settled: Uint8Array
}

/** The pixels a rectangle on a page touches, and `more` around it. */
function pixelsOf({ pixels, scale }: Pick<Drawn, 'pixels' | 'scale'>, [l, b, r, t]: UserRect, more: number): PixelRect {
	const { box, width, height } = pixels
	return {
		left: Math.max(0, Math.floor((l - box[0]) * scale) - more),
		top: Math.max(0, Math.floor((box[3] - t) * scale) - more),
		right: Math.min(width, Math.ceil((r - box[0]) * scale) + more),
		bottom: Math.min(height, Math.ceil((box[3] - b) * scale) + more)
	}
}

/** What's drawn past the edges of the parts that marks end at, as marks over it; and whether some reaches too far. */
function pastEdges(pixels: PagePixels, letters: readonly Letter[], parts: readonly CutFrom[], marks: readonly RedactionArea[]): { areas: RedactionArea[]; unsure: boolean } {
	const drawn: Drawn = { pixels, scale: pixels.width / (pixels.box[2] - pixels.box[0]), settled: new Uint8Array(pixels.width * pixels.height) }
	const settle = (rect: UserRect, more: number) => {
		const { left, top, right, bottom } = pixelsOf(drawn, rect, more)
		for (let y = top; y < bottom; y++) drawn.settled.fill(1, y * pixels.width + left, y * pixels.width + right)
	}
	// (The engine takes a pixel more than a mark on every side.)
	for (const { rect } of marks) settle(rect, 1)
	// (Slanted letters lean out of their boxes a little.)
	for (const { type } of letters) settle(type, 2)

	let unsure = false
	const areas = marks.flatMap((mark) =>
		parts.flatMap(({ from, paper }) => {
			const past = around(drawn, mark.rect, from.rect, paper)
			unsure ||= past.unsure
			return past.rects.map((rect) => ({ page: mark.page, rect, color: mark.color }))
		})
	)
	return { areas, unsure }
}

/** What's drawn past each edge of a part that a mark ends at. */
function around(drawn: Drawn, mark: UserRect, part: UserRect, paper: string): { rects: UserRect[]; unsure: boolean } {
	const rects: UserRect[] = []
	let unsure = false
	/** The mark, and what was found above and below it: a letter cut at a corner is past two edges. */
	const whole: UserRect = [...mark]
	for (const side of [1, 3, 0, 2] as const) {
		const past = pastEdge(drawn, whole, part, side, paper)
		unsure ||= past.unsure
		rects.push(...past.rects)
		if (side % 2) for (const rect of past.rects) whole[side] = side === 1 ? Math.min(whole[side], rect[1]) : Math.max(whole[side], rect[3])
	}
	return { rects, unsure }
}

/** How far apart the colours of a row are when something is drawn in it (0–255): more where the paper is noisy (a scan's). */
const drawnFrom = { least: 24, most: 64, noise: 6 }

/** The contrast with the paper from which a row of one colour is something drawn (WCAG; paper is "light" by the same, `core/pieces.ts`). */
const inkContrast = 1.4

/** The thickest a line of a table or under words is, in points; what's thicker is a band of colour, or a letter. */
const lineWidth = 2

/** How much of a line right across has its one colour: other lines may cross it. */
const asGoodAsAll = 0.9

/** The stretches along an edge that are looked at each on their own (points): lines of a page scanned askew have a gap only in each. */
const stretch = 18

/** How many blank rows end what's drawn: one alone may be a gap in a badly printed letter. */
const gap = 2

/**
 * What's drawn past one edge of a part, where a mark ends at it (see the file's notes).
 * @param side - the edge, as its place in a rectangle: 0 left, 1 bottom, 2 right, 3 top
 */
function pastEdge(drawn: Drawn, mark: UserRect, part: UserRect, side: Side, paper: string): { rects: UserRect[]; unsure: boolean } {
	const outwards = side < 2 ? -1 : 1
	const beyond = (mark[side] - part[side]) * outwards
	const inside = (part[side] - mark[(side + 2) % 4]) * outwards
	if (!shared(mark, part) || inside < 1 || beyond < -near || beyond >= farthest) return { rects: [], unsure: false }

	const strip = stripPast(drawn, mark, side, Math.round((farthest - beyond) * drawn.scale))
	const { stretches, unsure } = reach(strip, paper, drawn.scale)
	const { box } = drawn.pixels
	const rects = stretches.map(({ from, to, rows }): UserRect => {
		// (Into the mark too, so no hair's breadth is left between them.)
		const [first, last] = [strip.place(-2, from), strip.place(rows, to)]
		const [left, right] = [Math.min(first.x, last.x), Math.max(first.x, last.x) + 1]
		const [top, bottom] = [Math.min(first.y, last.y), Math.max(first.y, last.y) + 1]
		return [box[0] + left / drawn.scale, box[3] - bottom / drawn.scale, box[0] + right / drawn.scale, box[3] - top / drawn.scale]
	})
	return { rects, unsure }
}

/** An edge of a rectangle, by its place in one. */
type Side = 0 | 1 | 2 | 3

/** The pixels past a mark's edge as rows along it, the nearest first; the mark's own are the rows before 0. */
interface Strip {
	drawn: Drawn
	/** Rows past the edge. */
	rows: number
	/** Rows of the mark's own that are looked at too. */
	inner: number
	/** Pixels in a row. */
	length: number
	/** Whether the page ends where the strip does. */
	toPageEdge: boolean
	/** Where a pixel of it is in the page's picture. */
	place(row: number, along: number): { x: number; y: number }
}

/** The strip past a mark's edge, `depth` pixels deep or up to the page's edge. */
function stripPast(drawn: Drawn, mark: UserRect, side: Side, depth: number): Strip {
	const { width, height } = drawn.pixels
	const { left, top, right, bottom } = pixelsOf(drawn, mark, 1)
	const upright = side % 2 === 1
	const room = [left, height - bottom, width - right, top][side]
	const place = (row: number, along: number) => {
		if (side === 0) return { x: left - 1 - row, y: top + along }
		if (side === 1) return { x: left + along, y: bottom + row }
		if (side === 2) return { x: right + row, y: top + along }
		return { x: left + along, y: top - 1 - row }
	}
	const [length, across] = upright ? [right - left, bottom - top] : [bottom - top, right - left]
	return { drawn, rows: Math.min(depth, room), inner: Math.min(depth, across), length, toPageEdge: room <= depth, place }
}

/** A stretch of a strip, and how many rows of it are drawn on. */
interface Stretch {
	from: number
	/** Its last pixel. */
	to: number
	rows: number
}

/**
 * How far what's drawn at a strip's edge reaches out, a stretch at a time.
 * @returns the stretches with something there, and whether it went on to the strip's end in any
 */
function reach(strip: Strip, paper: string, scale: number): { stretches: Stretch[]; unsure: boolean } {
	const { rows, inner, length } = strip
	const { data, width } = strip.drawn.pixels
	const at = (row: number, along: number) => {
		const { x, y } = strip.place(row, along)
		return y * width + x
	}
	const from = drawnApart(strip, at)
	const colour = (pixel: number) => data.subarray(pixel * 4, pixel * 4 + 3)
	const differ = (a: Colour, b: Colour) => [0, 1, 2].some((c) => Math.abs(a[c] - b[c]) > from)
	const paperColour = parseHex(paper)

	/** Whether pixels, as good as all, have one colour that isn't the paper's. */
	const isSolid = (pixels: number[]) => {
		const usual = middleColour(pixels.map(colour))
		return differ(usual, paperColour) && pixels.filter((pixel) => !differ(colour(pixel), usual)).length >= pixels.length * asGoodAsAll
	}
	const across = (row: number) => Array.from({ length }, (_, along) => at(row, along)).filter((pixel) => !strip.drawn.settled[pixel])
	/** By row, the mark's own first: a line right across, a band of colour (a table's shaded row, say), or neither. */
	const solidRows = thickness(Array.from({ length: inner + rows }, (_, i) => isSolid(across(i - inner))), scale)
	/** By pixel along the edge: whether it's of a line going out from it, right across the strip (or of its soft sides). */
	const isLine = thickness(Array.from({ length }, (_, along) => isSolid(Array.from({ length: inner + rows }, (_, i) => at(i - inner, along)))), scale).map((_, i, all) => all.slice(Math.max(0, i - 1), i + 2).includes('line'))

	/** Whether nothing is drawn in a row between two pixels: it has one colour, about the paper's or a band's. */
	const isBlank = (row: number, first: number, last: number): boolean => {
		const least = [255, 255, 255]
		const most = [0, 0, 0]
		for (let along = first; along <= last; along++) {
			const pixel = at(row, along)
			if (isLine[along] || strip.drawn.settled[pixel]) continue
			for (let c = 0; c < 3; c++) {
				least[c] = Math.min(least[c], data[pixel * 4 + c])
				most[c] = Math.max(most[c], data[pixel * 4 + c])
			}
		}
		if (least[0] > most[0]) return true
		return most.every((value, c) => value - least[c] <= from) && (solidRows[inner + row] === 'band' || contrast(least, paper) < inkContrast)
	}

	const found: Stretch[] = []
	let unsure = false
	const count = Math.max(1, Math.round(length / (stretch * scale)))
	for (let i = 0; i < count; i++) {
		const [first, last] = [Math.round((i * length) / count), Math.round(((i + 1) * length) / count) - 1]
		let drawnTo = 0
		let blank = 0
		for (let row = 0; row < rows && blank < gap; row++) {
			if (solidRows[inner + row] === 'line') continue
			blank = isBlank(row, first, last) ? blank + 1 : 0
			if (!blank) drawnTo = row + 1
		}
		if (!drawnTo) continue
		if (blank < gap && !strip.toPageEdge) unsure = true
		const before = found.at(-1)
		// (About as far as in the stretch beside it: one mark over both.)
		if (before?.to === first - 1 && Math.abs(before.rows - drawnTo) <= lineWidth * scale) Object.assign(before, { to: last, rows: Math.max(before.rows, drawnTo) })
		else found.push({ from: first, to: last, rows: drawnTo })
	}
	return { stretches: found, unsure }
}

/** A colour's channels, 0–255. */
type Colour = ArrayLike<number>

/** The middle value of each channel of some colours. */
const middleColour = (colours: Colour[]): number[] => [0, 1, 2].map((c) => colours.map((each) => each[c]).sort((a, b) => a - b)[colours.length >> 1] ?? 0)

/** Which rows of one colour are a line, and which, more of them together than a line is thick, a band. */
function thickness(solid: readonly boolean[], scale: number): ('line' | 'band' | null)[] {
	const found = solid.map((): 'line' | 'band' | null => null)
	for (let start = solid.indexOf(true); start >= 0; start = solid.indexOf(true, start)) {
		const next = solid.indexOf(false, start)
		const end = next < 0 ? solid.length : next
		found.fill(end - start > lineWidth * scale ? 'band' : 'line', start, end)
		start = end
	}
	return found
}

/** How different two pixels of a strip have to be to count as two colours (`drawnFrom`). */
function drawnApart(strip: Strip, at: (row: number, along: number) => number): number {
	const { data } = strip.drawn.pixels
	const steps: number[] = []
	for (let row = 0; row < strip.rows; row++) for (let along = 1; along < strip.length; along++) steps.push(Math.abs(data[at(row, along) * 4 + 1] - data[at(row, along - 1) * 4 + 1]))
	steps.sort((a, b) => a - b)
	return Math.min(drawnFrom.most, Math.max(drawnFrom.least, (steps[steps.length >> 1] ?? 0) * drawnFrom.noise))
}

/** The contrast (WCAG) between a colour's channels and a paper's colour. */
function contrast(rgb: readonly number[], paper: string): number {
	const [light, dark] = [luminance(`#${rgb.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`), luminance(paper)].sort((a, b) => b - a)
	return (light + 0.05) / (dark + 0.05)
}
