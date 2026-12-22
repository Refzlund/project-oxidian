import { luminance, parseHex } from './paper'
import { shared, type PieceAnnotation } from './pieces'
import type { UserRect } from './types'

/*
	──────────────────────────────
	   Letters cut through, by eye
	──────────────────────────────
	A part moved from a page (`pieces.ts`) may be cut through its letters. Where those are pictures or drawn shapes (a
	scan, a page "printed" to a PDF), nothing in the PDF says they're letters. So where a mark for redaction ends at an
	edge of a part, the page is looked at past that edge: what's drawn there is taken as cut off, up to the first blank
	row (or column, at a part's side). Pure: `view/area-marks.ts` asks as a mark is made on a part, `write/cut-through.ts`
	as a copy is written.

	→ KEY: it takes at most a line's height (`farthest`). Something reaching further (a photo, lines too tight or too
	  askew to have a gap) is taken up to there and reported: nobody can tell then what belongs to the marked words.
	→ KEY: words the PDF has as text are left out of this (`settled`): where their letters are is known, and the line
	  above a tightly cut one is not to go too.
	→ NOTE: lines of a table or under words are no letters: they don't count as drawn, but go with letters they cross.
*/

/** Where a part is from, and that page's paper there (`#rrggbb`). */
export type CutFrom = Pick<PieceAnnotation, 'from' | 'paper'>

/** A page, or a piece of one, as drawn: RGBA rows from the top, the page unturned. */
export interface DrawnPage {
	width: number
	height: number
	data: Uint8Array | Uint8ClampedArray
	/** What of the page the pixels cover, in its user space. */
	box: UserRect
}

/** The furthest past a part's edge that anything counts as cut off by it (points): a line's height. */
export const farthest = 24

/** How far from a part's edge a mark may end and still end at it (points): a hand's drag stops a little short. */
const near = 3

/** The resolution to look at a page in: the redaction engine's own (`write/redact.ts` `pictureEngine`), so what's blank here is blank in a copy. */
export const lookDpi = 200

/** Whole pixels of a page as drawn: from its left and top, to before its right and bottom. */
interface PixelRect {
	left: number
	top: number
	right: number
	bottom: number
}

/** A page, and which of its pixels say nothing about what was cut: marked themselves, or known letters. */
interface Drawn {
	pixels: DrawnPage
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

/**
 * What's drawn past the edges of the parts that marks on a page end at (see the file's notes).
 * @param pixels - the page, or as much of it as `farthest` reaches from the marks
 * @param words - where its text certainly is what's seen there (user space)
 * @param parts - the parts taken from this page
 * @param marks - the marks on it
 * @returns for each mark, rectangles over it; and whether something reached too far to tell
 */
export function drawnPast(pixels: DrawnPage, words: readonly UserRect[], parts: readonly CutFrom[], marks: readonly UserRect[]): { past: UserRect[][]; unsure: boolean } {
	const drawn: Drawn = { pixels, scale: pixels.width / (pixels.box[2] - pixels.box[0]), settled: new Uint8Array(pixels.width * pixels.height) }
	const settle = (rect: UserRect, more: number) => {
		const { left, top, right, bottom } = pixelsOf(drawn, rect, more)
		for (let y = top; y < bottom; y++) drawn.settled.fill(1, y * pixels.width + left, y * pixels.width + right)
	}
	// (The engine takes a pixel more than a mark on every side.)
	for (const mark of marks) settle(mark, 1)
	// (Slanted letters lean out of their boxes a little.)
	for (const word of words) settle(word, 2)

	let unsure = false
	// (Copies of a part are cut from the same place.)
	const cuts = parts.filter(({ from }, i) => parts.findIndex((other) => other.from.rect.join() === from.rect.join()) === i)
	const past = marks.map((mark) =>
		cuts.flatMap(({ from, paper }) => {
			const found = around(drawn, mark, from.rect, paper)
			unsure ||= found.unsure
			return found.rects
		})
	)
	return { past, unsure }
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
const drawnFrom = { least: 24, most: 48, noise: 6 }

/** The contrast with the paper from which a row of one colour is something drawn (WCAG; paper is "light" by the same, `pieces.ts`). */
const inkContrast = 1.4

/** The thickest a line of a table or under words is, in points; what's thicker is a band of colour, or a letter. */
const lineWidth = 2

/** How much of a line right across has its one colour (others may cross it), and of a band's row (a big letter's bar isn't one). */
const mostOf = { line: 0.9, band: 0.98 }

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
	/** Where a pixel of it is on the page as drawn. */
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

	/** How much of a row of pixels has one colour that isn't the paper's; 0 when too few of them say anything. */
	const solidity = (all: number[], says: (pixel: number) => boolean) => {
		const pixels = all.filter(says)
		if (pixels.length * 2 < all.length) return 0
		const usual = middleColour(pixels.map(colour))
		return differ(usual, paperColour) ? pixels.filter((pixel) => !differ(colour(pixel), usual)).length / pixels.length : 0
	}
	/** By row, the mark's own first: a line right across, a band of colour (a table's shaded row, say), or neither. */
	const solidRows = thickness(
		Array.from({ length: inner + rows }, (_, i) =>
			solidity(
				Array.from({ length }, (_, along) => at(i - inner, along)),
				// (All of the mark's own do: how thick something is that goes on into it.)
				(pixel) => i < inner || !strip.drawn.settled[pixel]
			)
		),
		scale
	)
	/** By pixel along the edge: whether it's of a line going out from it, right across the strip (or of its soft sides). */
	const isLine = thickness(
		Array.from({ length }, (_, along) =>
			solidity(
				Array.from({ length: inner + rows }, (_, i) => at(i - inner, along)),
				() => true
			)
		),
		scale
	).map((_, i, all) => all.slice(Math.max(0, i - 1), i + 2).includes('line'))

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

/** Which rows of one colour are a line, and which are a band: more of them together than a line is thick. */
function thickness(solidity: readonly number[], scale: number): ('line' | 'band' | null)[] {
	const found = solidity.map((): 'line' | 'band' | null => null)
	for (let start = 0, end = 0; start < solidity.length; start = end + 1) {
		end = start
		while (end < solidity.length && solidity[end] >= mostOf.line) end++
		const thick = end - start > lineWidth * scale
		for (let i = start; i < end; i++) found[i] = !thick ? 'line' : solidity[i] >= mostOf.band ? 'band' : null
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
