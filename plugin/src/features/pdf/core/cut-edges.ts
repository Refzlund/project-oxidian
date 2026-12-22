import { channels, endsAt, middle, pixelsOf, scaleOf, stripPast, type DrawnPage, type PixelRect, type Side } from './drawn-page'
import { grown, isLine, touches } from './drawn-shapes'
import type { UserRect } from './types'

/*
	──────────────────────────────
	   Whether a person has to look
	──────────────────────────────
	What a part moved from a page was cut through is found by a guess (`drawn-past.ts`), which can be wrong, and then a
	word marked for redaction can still be read beside the part's old place. So a person is asked to look at the page when
	that might be: when something drawn crosses the edge a mark ends at, or when the guess removed something there, which
	may be another line's. Pure: a copy asks as it's written (`write/cut-through.ts`), the view as a mark is made
	(`view/area-marks.ts`).

	→ KEY: this knows nothing of where the guess thinks letters end: it only looks whether there's ink on both sides of
	  the edge. Keep it so, or a wrong guess silences its own warning. And what nobody can account for counts as a letter.
	→ NOTE: what's surely harmless isn't said: the page's text by itself, the lines and shaded rows a table is drawn
	  with (`drawn-shapes.ts`), and in a picture a thin straight line. A shaded row in a scan can't be told from a letter.
*/

/** How far apart the colours of two pixels are when something is drawn there (0–255): more where the paper is speckled. */
const drawnApart = { least: 12, most: 48, noise: 6 }

/** About how far along an edge the paper has one colour (points). */
const nearby = 18

/** The thickest a line is that's no letter's stroke (points). */
const thickest = 2

/** What's known of a page. */
export interface OnPage {
	/** Where it's certain what's seen: its text by itself, and what's plainly a table's (`drawn-shapes.ts`). */
	known: readonly UserRect[]
	/** Where it draws something that may be letters, over what's known too. */
	drawn: readonly UserRect[]
}

/**
 * Whether a person has to look at the page parts were moved from, because of marks on it that end at their edges.
 * @param pixels - the page, or as much of it as reaches past the marks
 * @param parts - the places parts were taken from
 * @param added - what was marked besides
 */
export function hasToBeSeen(pixels: DrawnPage, { known, drawn }: OnPage, parts: readonly UserRect[], marks: readonly UserRect[], added: readonly UserRect[]): boolean {
	const edges = marks.flatMap((mark) => parts.flatMap((part) => ([0, 1, 2, 3] as const).filter((side) => endsAt(mark, part, side) !== null).map((side) => ({ mark, side }))))
	return edges.some(({ mark, side }) => isCrossed(pixels, { known, drawn }, mark, side)) || added.some((rect) => showsSomething(pixels, rect, marks))
}

/** How far apart two colours on a page have to be to count as two, by how speckled an area of it is. */
function apartIn({ data, width }: DrawnPage, { left, top, right, bottom }: PixelRect): number {
	const wide = Math.max(0, right - left - 1)
	// (By the green, which carries most of the light.)
	const steps = Uint8Array.from({ length: wide * Math.max(0, bottom - top) }, (_, i) => {
		const pixel = (top + Math.floor(i / wide)) * width + left + (i % wide)
		return Math.abs(data[(pixel + 1) * 4 + 1] - data[pixel * 4 + 1])
	})
	return Math.min(drawnApart.most, Math.max(drawnApart.least, middle(steps) * drawnApart.noise))
}

/** Whether anything shows in an area outside the marks. */
function showsSomething(pixels: DrawnPage, area: UserRect, marks: readonly UserRect[]): boolean {
	const { data, width } = pixels
	const box = pixelsOf(pixels, area, 0)
	const apart = apartIn(pixels, box)
	const marked = marks.map((mark) => pixelsOf(pixels, mark, 1))
	let first = -1
	for (let y = box.top; y < box.bottom; y++) {
		for (let x = box.left; x < box.right; x++) {
			if (marked.some(({ left, top, right, bottom }) => x >= left && x < right && y >= top && y < bottom)) continue
			const pixel = y * width + x
			if (first < 0) first = pixel
			if (channels.some((c) => Math.abs(data[pixel * 4 + c] - data[first * 4 + c]) > apart)) return true
		}
	}
	return false
}

/** Whether something drawn goes on past a mark's edge, that isn't only a thin straight line. */
function isCrossed(pixels: DrawnPage, { known, drawn }: OnPage, mark: UserRect, side: Side): boolean {
	const { data, width, box } = pixels
	const scale = scaleOf(pixels)
	const strip = stripPast(pixels, mark, side, Math.max(pixels.width, pixels.height))
	// (Where the page ends, so does what's on it.)
	if (strip.rows < 2) return false
	const at = (row: number, along: number) => {
		const { x, y } = strip.place(row, along)
		return y * width + x
	}

	/** Where along the edge something drawn may be letters: anywhere it isn't known. (All a little larger than they say: edges are soft.) */
	const [certainly, maybe] = [known, drawn].map((places) => places.map((place) => grown(place, 1)).filter((place) => touches(place, mark)))
	const mayBeLetter = Array.from({ length: strip.length }, (_, along) => {
		const { x, y } = strip.place(0, along)
		const [across, up] = [box[0] + (x + 0.5) / scale, box[3] - (y + 0.5) / scale]
		const isIn = (place: UserRect) => touches(place, [across, up, across, up])
		return maybe.some(isIn) || !certainly.some(isIn)
	})
	if (!mayBeLetter.includes(true)) return false

	const apart = apartIn(pixels, pixelsOf(pixels, mark, 8))
	const colourOf = (pixel: number) => channels.map((c) => data[pixel * 4 + c])
	const difference = (a: readonly number[], b: readonly number[]) => Math.max(...channels.map((c) => Math.abs(a[c] - b[c])))
	/** The colour each row mostly has, a place at a time: every few pixels, the paper is the same there. */
	const step = 8
	const usual = new Map<string, number[]>()
	const usualIn = (row: number, place: number) => {
		const within = Math.min(strip.rows - 1, Math.max(-strip.inner, row))
		const key = `${within} ${place}`
		const around = Math.round(nearby * scale)
		const [first, end] = [Math.max(0, place * step - around), Math.min(strip.length, (place + 1) * step + around)]
		const colour = usual.get(key) ?? channels.map((c) => middle(Uint8Array.from({ length: end - first }, (_, k) => data[at(within, first + k) * 4 + c])))
		usual.set(key, colour)
		return colour
	}
	const placeOf = (along: number) => Math.floor(along / step)
	/** The first row from one on that isn't in a line lying along the edge there: what crosses the edge in it can't be seen. */
	const thin = Math.ceil(thickest * scale) + 1
	const rowFrom = (start: number, onwards: 1 | -1, place: number) => {
		let row = start
		while (Math.abs(row - start) <= thin && [-thin, thin].every((away) => difference(usualIn(row, place), usualIn(row + away, place)) > apart)) row += onwards
		return row
	}
	/** How different a pixel is from the colour its row mostly has there; nothing off the page. */
	const inkAt = (row: number, along: number) => (along < 0 || along >= strip.length || row >= strip.rows ? 0 : difference(colourOf(at(row, along)), usualIn(row, placeOf(along))))
	/** The rows the ink has to be in on both sides of the edge, at a place: the last one the mark takes, and the first it leaves. */
	const rows = Array.from({ length: placeOf(strip.length - 1) + 1 }, (_, place) => ({ last: rowFrom(-1, -1, place), first: rowFrom(0, 1, place) }))
	const isInk = (along: number) => mayBeLetter[along] && inkAt(rows[placeOf(along)].first, along) > apart

	for (let start = 0, end = 0; start < strip.length; start = end + 1) {
		end = start
		while (end < strip.length && isInk(end)) end++
		if (end === start) continue
		const centre = (start + end - 1) >> 1
		const { last, first } = rows[placeOf(centre)]
		// (Slanted, it goes on beside where it was; and a row further, or nobody could read it.)
		const goesOn = (row: number, room: number) => Array.from({ length: end - start + room * 2 }, (_, k) => start - room + k).some((along) => inkAt(row, along) > apart)
		if (!goesOn(last, first - last) || !goesOn(first + 1, 1)) continue

		// A line's middle has one colour far in and out; what crosses it is no thicker than another line.
		const colour = colourOf(at(first, centre))
		const howFar = (from: number, onwards: 1 | -1, to: number) => {
			let same = from
			for (let row = from; row !== to && Math.abs(row - same) <= thickest * scale; row += onwards) if (difference(colourOf(at(row, centre)), colour) < inkAt(first, centre) / 2) same = row
			return Math.abs(same)
		}
		const length = howFar(first, 1, strip.rows) + howFar(last, -1, strip.rows - (side % 2 ? pixels.height : width) - 1)
		// (Its sides are soft: a pixel of them isn't counted.)
		const thick = (end - start - 1) / scale
		if (thick > thickest || !isLine(length / scale, thick)) return true
	}
	return false
}
