/*
	──────────────────────────────
	   Does a page show writing?
	──────────────────────────────
	A page without text is a scan, letters drawn as shapes, a photo, a drawing or a blank sheet. Recognising text is
	offered (`view/recognition.svelte.ts`) only where the page SHOWS letters: this looks at a small picture of it for
	marks of a letter's size standing in rows. No word is read; it takes milliseconds, and downloads nothing.

	How: the paper is the picture's commonest lightness; marks that stand out from it are gathered into connected
	shapes; those of a letter's size whose feet stand level with their neighbours' make a row.

	→ KEY: it errs towards writing. A page wrongly left out never offers what the person is trying to do, while one
	  wrongly offered costs them a click on ×.
	→ NOTE: a photo filling the page has no paper (no lightness common enough), so it has no rows.
*/

/** A picture's pixels (`ImageData`'s layout: RGBA). */
export interface Pixels {
	width: number
	height: number
	data: ArrayLike<number>
}

/** A row of marks that look like letters: its box in the picture (pixels), and how many there are. */
export interface LetterRow {
	x0: number
	y0: number
	x1: number
	y1: number
	letters: number
}

/** The scale pictures are looked at (pixels a point): ordinary type is then 8 to 15 pixels tall. */
export const letterScale = 1.5

/** The heights a letter may have, in points: from footnotes' `e` to a title's capitals. */
const shortest = 2.6
const tallest = 48
/** How much a pixel's lightness must differ from the paper's to be ink (of 255). */
const inkContrast = 48
/** The share of the picture its paper takes at least; a photo's commonest lightness takes less. */
const leastPaper = 0.3
/** Marks in a row for it to be writing, and on a page for it to have writing. */
const leastInRow = 4
const leastOnPage = 8

/** A connected shape's box, and its ink. */
interface Shape {
	x0: number
	y0: number
	x1: number
	y1: number
	ink: number
}

/** The picture's ink: 1 where a pixel stands out from the paper; null when it has no paper. */
function inkOf({ width, height, data }: Pixels): Uint8Array | null {
	const count = width * height
	const light = new Uint8Array(count)
	const bins = new Uint32Array(256)
	for (let i = 0; i < count; i++) {
		light[i] = Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2])
		bins[light[i]]++
	}
	// The commonest lightness, with those a little either side (a scan's paper is uneven).
	const near = 10
	let paper = 0
	let most = 0
	let sum = 0
	for (let v = 0; v < 256 + near; v++) {
		if (v < 256) sum += bins[v]
		if (v - 2 * near - 1 >= 0) sum -= bins[v - 2 * near - 1]
		const middle = v - near
		if (middle >= 0 && middle < 256 && sum > most) [most, paper] = [sum, middle]
	}
	if (most < count * leastPaper) return null

	const ink = new Uint8Array(count)
	for (let i = 0; i < count; i++) if (Math.abs(light[i] - paper) > inkContrast) ink[i] = 1
	return ink
}

/** The picture's connected shapes (diagonals touch): each one's box and ink. Clears `ink` as it goes. */
function shapesOf(ink: Uint8Array, width: number, height: number): Shape[] {
	const shapes: Shape[] = []
	const waiting: number[] = []
	for (let start = 0; start < ink.length; start++) {
		if (!ink[start]) continue
		const shape: Shape = { x0: width, y0: height, x1: 0, y1: 0, ink: 0 }
		ink[start] = 0
		waiting.push(start)
		while (waiting.length) {
			const at = waiting.pop()!
			const x = at % width
			const y = (at - x) / width
			shape.ink++
			shape.x0 = Math.min(shape.x0, x)
			shape.y0 = Math.min(shape.y0, y)
			shape.x1 = Math.max(shape.x1, x + 1)
			shape.y1 = Math.max(shape.y1, y + 1)
			for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
				for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
					const next = ny * width + nx
					if (!ink[next]) continue
					ink[next] = 0
					waiting.push(next)
				}
			}
		}
		shapes.push(shape)
	}
	return shapes
}

/**
 * The rows of marks in a picture that look like letters: of a letter's size, near each other, their feet level.
 *
 * @param scale - the picture's pixels a point (`letterScale`)
 * @returns none for a blank page, a photo filling it, ruled lines alone
 */
export function letterRows(picture: Pixels, scale: number): LetterRow[] {
	const ink = inkOf(picture)
	if (!ink) return []
	// (Up to a few letters may touch in a small picture, and a rule is a shape far wider than tall.)
	const letters = shapesOf(ink, picture.width, picture.height).filter((shape) => {
		const w = shape.x1 - shape.x0
		const h = shape.y1 - shape.y0
		return h >= shortest * scale && h <= tallest * scale && w <= h * 8 && shape.ink >= w * h * 0.12
	})

	const rows: (LetterRow & { last: Shape; feet: number[]; height: number })[] = []
	/** The rows a mark further right could still carry on: a page of specks has thousands long left behind. */
	let open = rows
	for (const shape of letters.sort((a, b) => a.x0 - b.x0)) {
		const h = shape.y1 - shape.y0
		// The row it carries on: the nearest one ending just left of it, whose feet it stands level with (a
		// descender hangs below them by up to a third of its height).
		let best: (typeof rows)[number] | null = null
		open = open.filter((row) => shape.x0 - row.last.x1 <= tallest * scale * 2.5)
		for (const row of open) {
			const type = Math.max(row.height, h)
			const gap = shape.x0 - row.last.x1
			const foot = row.feet[row.feet.length >> 1]
			if (gap > type * 2.5 || gap < -type || Math.max(row.height, h) > Math.min(row.height, h) * 2.6) continue
			if (Math.abs(shape.y1 - foot) > Math.max(1.5, type * 0.34)) continue
			if (!best || gap < shape.x0 - best.last.x1) best = row
		}
		if (!best) {
			const row = { x0: shape.x0, y0: shape.y0, x1: shape.x1, y1: shape.y1, letters: 1, last: shape, feet: [shape.y1], height: h }
			rows.push(row)
			open.push(row)
			continue
		}
		best.x1 = Math.max(best.x1, shape.x1)
		best.y0 = Math.min(best.y0, shape.y0)
		best.y1 = Math.max(best.y1, shape.y1)
		best.letters++
		best.last = shape
		best.feet.push(shape.y1)
		best.feet.sort((a, b) => a - b)
		best.height = Math.max(best.height, h)
	}
	return rows
		.filter((row) => {
			if (row.letters < leastInRow) return false
			// (Most letters stand ON the line; specks of a texture stand anywhere near it.)
			const foot = row.feet[row.feet.length >> 1]
			const level = row.feet.filter((y) => Math.abs(y - foot) <= Math.max(1, row.height * 0.1)).length
			return level >= row.letters * 0.6
		})
		.map(({ x0, y0, x1, y1, letters }) => ({ x0, y0, x1, y1, letters }))
}

/** Whether rows are enough to call a page written on, rather than a few marks that happen to stand level. */
export const showsWriting = (rows: readonly LetterRow[]): boolean => rows.reduce((sum, row) => sum + row.letters, 0) >= leastOnPage
