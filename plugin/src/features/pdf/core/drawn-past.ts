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
	→ KEY: a part drawn by hand often has a sliver of the next line in it, which isn't what's marked: that line stays. Of
	  text, a letter counts by its middle; here, by how little of it is in the part (`sliver`).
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

/** The longest a letter's bar is likely to be (points). */
const longestBar = 72

/** How much of a line right across has its one colour: others may cross it. */
const asGoodAsAll = 0.9

/** About how long the stretches of an edge are that are looked at each on their own (points): lines scanned askew have a gap only in each. */
const stretch = 18

/** How many blank rows end what's drawn: one alone may be a gap in a badly printed letter. */
const gap = 2

/**
 * What of another line's letters may be in a part (points): so little, this far from anything else in it, and at least
 * twice as much of them outside. (Of the marked line's own, more is in it, or nobody could read them on the part.)
 */
const sliver = { most: 3, apart: 1.5 }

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
	const { data, width, height } = strip.drawn.pixels
	const at = (row: number, along: number) => {
		const { x, y } = strip.place(row, along)
		return y * width + x
	}
	const from = drawnApart(strip, at)
	const paperColour = parseHex(paper)

	const isColour = (pixel: number, colour: readonly number[]) => channels.every((c) => Math.abs(data[pixel * 4 + c] - colour[c]) <= from)

	/** The one colour a row of pixels has, as good as all along, that isn't the paper's; null without one, or when too few say anything. */
	const solid = (all: number[], says: (pixel: number) => boolean): number[] | null => {
		const pixels = all.filter(says)
		if (pixels.length * 2 < all.length) return null
		const usual = channels.map((c) => middle(Uint8Array.from(pixels, (pixel) => data[pixel * 4 + c])))
		if (channels.every((c) => Math.abs(usual[c] - paperColour[c]) <= from)) return null
		return pixels.filter((pixel) => isColour(pixel, usual)).length >= pixels.length * asGoodAsAll ? usual : null
	}
	/** Whether a row's colour goes on past an end of the mark (-1: where it begins, 1: where it ends). */
	const goesPast = (row: number, colour: readonly number[], end: -1 | 1) => {
		const { x, y } = strip.place(row, Math.round(end < 0 ? -near * scale : length - 1 + near * scale))
		return x < 0 || y < 0 || x >= width || y >= height || isColour(y * width + x, colour)
	}
	/** By row, the mark's own first: a line right across, a band of colour (a table's shaded row, say), or neither. */
	const solidRows = thickness(
		Array.from({ length: inner + rows }, (_, i) => {
			const colour = solid(
				Array.from({ length }, (_, along) => at(i - inner, along)),
				// (All of the mark's own do: how thick something is that goes on into it.)
				(pixel) => i < inner || !strip.drawn.settled[pixel]
			)
			// (A line or a band is longer than any letter's bar, or goes on past the mark at both ends.)
			return !!colour && (length > longestBar * scale || (goesPast(i - inner, colour, -1) && goesPast(i - inner, colour, 1)))
		}),
		scale
	)
	/** By pixel along the edge: the one colour of what goes out from it there, right across the strip. */
	const goingOut = Array.from({ length }, (_, along) =>
		solid(
			Array.from({ length: inner + rows }, (_, i) => at(i - inner, along)),
			() => true
		)
	)
	/** The same: whether it's of a line (or of its soft sides), or of a band the mark reaches a little into (a table's next row). */
	const isLine = thickness(
		goingOut.map((colour) => !!colour),
		scale
	).map((_, i, all) => all.slice(Math.max(0, i - 1), i + 2).includes('line'))
	for (const end of [-1, 1] as const) {
		const first = end < 0 ? 0 : length - 1
		const colour = goingOut[first]
		if (!colour || !goesPast(0, colour, end)) continue
		for (let along = first; goingOut[along]; along -= end) isLine[along] = true
	}

	/** Whether nothing is drawn in a row between two pixels: it has one colour, about the paper's or a band's. (The mark's own rows count too, before 0.) */
	const isBlank = (row: number, first: number, last: number): boolean => {
		const least = [255, 255, 255]
		const most = [0, 0, 0]
		for (let along = first; along <= last; along++) {
			const pixel = at(row, along)
			if (isLine[along] || (row >= 0 && strip.drawn.settled[pixel])) continue
			for (const c of channels) {
				least[c] = Math.min(least[c], data[pixel * 4 + c])
				most[c] = Math.max(most[c], data[pixel * 4 + c])
			}
		}
		if (least[0] > most[0]) return true
		return most.every((value, c) => value - least[c] <= from) && (solidRows[inner + row] === 'band' || contrast(least, paper) < inkContrast)
	}

	const count = Math.max(1, Math.round(length / (stretch * scale)))
	const stretches = Array.from({ length: count }, (_, i): Stretch => ({ from: Math.round((i * length) / count), to: Math.round(((i + 1) * length) / count) - 1, rows: 0 }))
	/** The stretches with something that goes on to the strip's end. */
	const endless = new Set<Stretch>()
	/** Takes a stretch up to where it's blank, from a row on. */
	const take = (each: Stretch, start: number) => {
		let blank = 0
		for (let row = start; row < rows && blank < gap; row++) {
			if (solidRows[inner + row] === 'line') continue
			blank = isBlank(row, each.from, each.to) ? blank + 1 : 0
			if (!blank) each.rows = row + 1
		}
		if (blank < gap && !strip.toPageEdge) endless.add(each)
	}
	/** How far something at the edge of a stretch goes back into the mark, up to where that's blank for a while; endless when it never is. */
	const within = (each: Stretch) => {
		let last = 0
		for (let row = -1; row >= -inner && -row - last <= sliver.apart * scale; row--) if (solidRows[inner + row] !== 'line' && !isBlank(row, each.from, each.to)) last = -row
		return inner - last > sliver.apart * scale ? last : Infinity
	}
	for (const each of stretches) {
		take(each, 0)
		const own = within(each)
		// (The mark's own rows are a pixel more than it: `pixelsOf`.)
		if (own <= sliver.most * scale + 1 && own * 2 < each.rows) each.rows = 0
	}

	// A letter wider than a stretch may be hollow in one of them: where it goes on into the next, that is taken from there.
	const isInk = (row: number, along: number) => {
		const pixel = at(row, along)
		return !isLine[along] && !strip.drawn.settled[pixel] && channels.some((c) => Math.abs(data[pixel * 4 + c] - paperColour[c]) > from)
	}
	/** The furthest row, past what's taken of `into`, in which something (no line, or band) goes on into it from the stretch beside it; -1 for none. */
	const goesOn = (beside: Stretch, into: Stretch) => {
		const [here, there] = beside.to < into.from ? [beside.to, into.from] : [beside.from, into.to]
		for (let row = beside.rows - 1; row >= into.rows; row--) if (!solidRows[inner + row] && isInk(row, here) && isInk(row, there)) return row
		return -1
	}
	for (let i = 0; i < stretches.length; i++) {
		const into = stretches[i]
		const row = Math.max(...[stretches[i - 1], stretches[i + 1]].map((beside) => (beside ? goesOn(beside, into) : -1)))
		if (row < 0) continue
		into.rows = row + 1
		take(into, row + 1)
		// (It may go on into the one before it now.)
		i = Math.max(-1, i - 2)
	}

	const found: Stretch[] = []
	for (const each of stretches) {
		if (!each.rows) continue
		const before = found.at(-1)
		// (About as far as in the stretch beside it: one mark over both.)
		if (before?.to === each.from - 1 && Math.abs(before.rows - each.rows) <= lineWidth * scale) Object.assign(before, { to: each.to, rows: Math.max(before.rows, each.rows) })
		else found.push(each)
	}
	return { stretches: found, unsure: stretches.some((each) => each.rows > 0 && endless.has(each)) }
}

/** Red, green and blue, by their place in a pixel. */
const channels = [0, 1, 2] as const

/** The middle one of some values (which this puts in order). */
const middle = (values: Uint8Array): number => values.sort()[values.length >> 1] ?? 0

/** Which rows of one colour are a line, and which, more of them together than a line is thick, a band. */
function thickness(solid: readonly boolean[], scale: number): ('line' | 'band' | null)[] {
	const found = solid.map((): 'line' | 'band' | null => null)
	for (let start = 0, end = 0; start < solid.length; start = end + 1) {
		end = start
		while (solid[end]) end++
		found.fill(end - start > lineWidth * scale ? 'band' : 'line', start, end)
	}
	return found
}

/** How different two pixels of a strip have to be to count as two colours (`drawnFrom`). */
function drawnApart(strip: Strip, at: (row: number, along: number) => number): number {
	const { data } = strip.drawn.pixels
	const wide = Math.max(0, strip.length - 1)
	// (By the green, which carries most of the light.)
	const steps = Uint8Array.from({ length: strip.rows * wide }, (_, i) => {
		const [row, along] = [Math.floor(i / wide), i % wide]
		return Math.abs(data[at(row, along + 1) * 4 + 1] - data[at(row, along) * 4 + 1])
	})
	return Math.min(drawnFrom.most, Math.max(drawnFrom.least, middle(steps) * drawnFrom.noise))
}

/** The contrast (WCAG) between a colour's channels and a paper's colour. */
function contrast(rgb: readonly number[], paper: string): number {
	const [light, dark] = [luminance(`#${rgb.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`), luminance(paper)].sort((a, b) => b - a)
	return (light + 0.05) / (dark + 0.05)
}
