/*
	──────────────────────────────
	   Ink from a picture of it
	──────────────────────────────
	A picture snippet (a photographed signature, a stamp) can keep only its ink: the paper becomes transparent
	with a soft edge, and the result is cropped to the ink with a margin. See `Docs/PDFs (design).md` →
	Snippets and signatures.

	How: the picture is made small and its paper is worked out there, everywhere at once: dark things thinner than a
	pen's stroke are closed over (`closed`), which leaves the paper alone with its own light and shade. Each
	pixel is then compared with the paper right there, so a shadow over half the photo goes with the paper.

	→ KEY: this is an aid, never a gate. `extractInk` gives null when it finds nothing worth keeping, and the
	  dialog then keeps the picture as it is (`snippets/SignatureDialog.svelte`).
	→ KEY: a cut-out picture (clear pixels where the paper was) has black under its clear pixels, usually. Alpha is
	  settled first, over white or black, whichever shows its ink (`settled`); read raw, the "paper" is black
	  and nothing is darker (every transparent PNG was refused so until 2026-12-21).
	→ KEY: ink comes out dark. Light ink on dark paper has its lightness turned over, because a snippet goes onto
	  light pages; dark pages turn every ink snippet over again (`drawings/ink-picture.ts`).
	→ NOTE: a table around the paper is left out when it's much darker than the paper and meets the picture's edge
	  along a good stretch. A small dark corner stays, as ink running off the edge would.
*/

import { luma, type RgbaImage } from './perspective'

/** A rectangle in whole pixels, y down. */
export interface PixelRect {
	x: number
	y: number
	width: number
	height: number
}

/** The longest side, in cells, of the small picture the paper is worked out on. */
const mapSide = 200
/** Half the widest stroke closed over, as a share of the picture's longer side. */
const strokeReach = 0.04
/** How much of a picture ink may cover: past it, it's a picture (a photo, a logo), not writing on paper. */
const mostCoverage = 0.4

/** One number per cell of a small picture. */
interface CellMap {
	width: number
	height: number
	/** Red, green and blue, 0–255, cell by cell. */
	channels: [Float32Array, Float32Array, Float32Array]
}

/** The paper under a picture: its colour in every cell, and the cells that aren't paper (the table it lies on). */
interface Paper extends CellMap {
	outside: Uint8Array
}

/** Whether a picture was cut out already: most of its edge is clear. */
export function isCutOut(img: RgbaImage): boolean {
	const { width, height, data } = img
	let clear = 0
	let edge = 0
	for (let y = 0; y < height; y++) {
		// (Inside the first and last rows, only the two ends.)
		const step = y === 0 || y === height - 1 ? 1 : Math.max(1, width - 1)
		for (let x = 0; x < width; x += step) {
			edge++
			if (data[(y * width + x) * 4 + 3] < 128) clear++
		}
	}
	return clear > edge / 2
}

/** The picture with no clear pixels: over white, or over black when what's drawn in it is light (white ink cut out). */
function settled(img: RgbaImage): RgbaImage {
	let alphas = 0
	let light = 0
	for (let i = 0; i < img.data.length; i += 4) {
		alphas += img.data[i + 3]
		light += img.data[i + 3] * luma(img.data, i)
	}
	if (alphas === img.width * img.height * 255) return img

	const under = alphas > 0 && light / alphas > 160 ? 0 : 255
	const data = new Uint8ClampedArray(img.data.length)
	for (let i = 0; i < data.length; i += 4) {
		const a = img.data[i + 3] / 255
		for (let c = 0; c < 3; c++) data[i + c] = img.data[i + c] * a + under * (1 - a)
		data[i + 3] = 255
	}
	return { data, width: img.width, height: img.height }
}

/**
 * Whether the ink is lighter than what it's on: most of the picture is dark, it strays further from its usual
 * lightness towards white than towards black (a dim photo of white paper strays towards black), and what's light in it
 * is thin: no light patch wider than a stroke is left, as paper on a dark table would be.
 */
function isLightInk(img: RgbaImage): boolean {
	const counts = new Uint32Array(256)
	for (let i = 0; i < img.data.length; i += 4) counts[Math.round(luma(img.data, i))]++
	const total = img.width * img.height
	const at = (share: number) => {
		let seen = 0
		for (let l = 0; l < 256; l++) if ((seen += counts[l]) > share * total) return l
		return 255
	}
	const usual = at(0.5)
	if (usual >= 128 || at(0.998) - usual <= 1.5 * (usual - at(0.002))) return false

	const { width, height, channels } = shrunk(img)
	const reach = strokeCells(width, height)
	const thinned = spread(spread(channels[1], width, height, reach, Math.min), width, height, reach, Math.max)
	return quantile([...thinned], 0.98) - usual < 0.3 * (at(0.998) - usual)
}

/** The picture with every pixel's lightness turned over and its hue kept: white is black, pale blue dark blue. */
function turnedOver(img: RgbaImage): RgbaImage {
	const data = new Uint8ClampedArray(img.data)
	for (let i = 0; i < data.length; i += 4) {
		const shift = 255 - Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2])
		for (let c = 0; c < 3; c++) data[i + c] += shift
	}
	return { data, width: img.width, height: img.height }
}

/** The picture made small: each cell the average of the pixels it covers. */
function shrunk(img: RgbaImage): CellMap {
	const scale = Math.min(1, mapSide / Math.max(img.width, img.height))
	const width = Math.max(1, Math.round(img.width * scale))
	const height = Math.max(1, Math.round(img.height * scale))
	const channels: CellMap['channels'] = [new Float32Array(width * height), new Float32Array(width * height), new Float32Array(width * height)]
	const counts = new Uint32Array(width * height)
	for (let y = 0; y < img.height; y++) {
		const row = Math.min(height - 1, Math.floor((y * height) / img.height)) * width
		for (let x = 0; x < img.width; x++) {
			const cell = row + Math.min(width - 1, Math.floor((x * width) / img.width))
			const i = (y * img.width + x) * 4
			counts[cell]++
			for (let c = 0; c < 3; c++) channels[c][cell] += img.data[i + c]
		}
	}
	for (const channel of channels) for (let i = 0; i < channel.length; i++) channel[i] /= counts[i]
	return { width, height, channels }
}

/** The largest (or smallest) value within `reach` cells of each, across and down. */
function spread(values: Float32Array, width: number, height: number, reach: number, pick: (a: number, b: number) => number): Float32Array {
	/** One way: `count` lines of `length` cells, `next` apart, starting `line` apart. */
	const along = (from: Float32Array, count: number, line: number, length: number, next: number) => {
		const out = new Float32Array(from.length)
		for (let l = 0; l < count; l++)
			for (let i = 0; i < length; i++) {
				let best = from[l * line + i * next]
				for (let j = Math.max(0, i - reach); j <= Math.min(length - 1, i + reach); j++) best = pick(best, from[l * line + j * next])
				out[l * line + i * next] = best
			}
		return out
	}
	return along(along(values, height, width, width, 1), width, 1, height, width)
}

/** Half the widest stroke, in cells of a small picture. */
const strokeCells = (width: number, height: number) => Math.max(1, Math.round(Math.max(width, height) * strokeReach))

/**
 * Dark things thinner than twice `reach` closed over with what's around them (a morphological closing).
 * The picture is taken to lie on something dark: a thin strip of table along its edge then isn't closed over as a
 * stroke is, while paper up to the edge still closes over what runs off it.
 */
function closed(values: Float32Array, width: number, height: number, reach: number): Float32Array {
	const w = width + 2 * reach
	const h = height + 2 * reach
	const padded = new Float32Array(w * h)
	for (let y = 0; y < height; y++) padded.set(values.subarray(y * width, (y + 1) * width), (y + reach) * w + reach)
	const done = spread(spread(padded, w, h, reach, Math.max), w, h, reach, Math.min)
	const out = new Float32Array(values.length)
	for (let y = 0; y < height; y++) out.set(done.subarray((y + reach) * w + reach, (y + reach) * w + reach + width), y * width)
	return out
}

/** The value a share of the way up a list, 255 for none. */
function quantile(values: number[], share: number): number {
	if (!values.length) return 255
	values.sort((a, b) => a - b)
	return values[Math.min(values.length - 1, Math.floor(share * values.length))]
}

/** A stretch of cells joined side by side. */
interface Patch {
	cells: number[]
	/** How many of its cells are on the picture's edge. */
	onEdge: number
	/** Their average lightness. */
	light: number
}

/** The cells not `taken` yet, in joined patches. */
function patches(light: Float32Array, width: number, height: number, taken: Uint8Array): Patch[] {
	const seen = new Uint8Array(taken)
	const found: Patch[] = []
	for (let start = 0; start < seen.length; start++) {
		if (seen[start]) continue
		seen[start] = 1
		const patch: Patch = { cells: [start], onEdge: 0, light: 0 }
		for (let k = 0; k < patch.cells.length; k++) {
			const cell = patch.cells[k]
			patch.light += light[cell]
			const around = neighbours(cell, width, height)
			if (around.length < 4) patch.onEdge++
			for (const next of around) {
				if (seen[next]) continue
				seen[next] = 1
				patch.cells.push(next)
			}
		}
		patch.light /= patch.cells.length
		found.push(patch)
	}
	return found
}

/** The cells beside a cell: left, right, above and below. */
function neighbours(cell: number, width: number, height: number): number[] {
	const x = cell % width
	const y = (cell - x) / width
	const out: number[] = []
	if (x > 0) out.push(cell - 1)
	if (x < width - 1) out.push(cell + 1)
	if (y > 0) out.push(cell - width)
	if (y < height - 1) out.push(cell + width)
	return out
}

/**
 * The paper under a picture's ink, cell by cell. The paper is followed from its brightest part to wherever the light
 * changes softly; what's left is a wide mark on it (taken as paper of the usual colour, so the mark is ink), or
 * something beside it (its own paper, so it goes; much darker, it's `outside`).
 */
function paperUnder(img: RgbaImage): Paper {
	const small = shrunk(img)
	const { width, height } = small
	const reach = strokeCells(width, height)
	const channels = small.channels.map((channel) => closed(channel, width, height, reach)) as CellMap['channels']
	const light = channels[0].map((r, i) => 0.299 * r + 0.587 * channels[1][i] + 0.114 * channels[2][i])

	const usual = quantile([...light], 0.9)
	const paper = new Uint8Array(light.length)
	const reached: number[] = []
	light.forEach((l, cell) => {
		if (l < usual * 0.85) return
		paper[cell] = 1
		reached.push(cell)
	})
	// (Never along an edge: the blurred edge of a sheet lying askew runs softly from the paper's lightness to the
	// table's, cell by cell, though it's sharp across.)
	const lowest = spread(light, width, height, 1, Math.min)
	const highest = spread(light, width, height, 1, Math.max)
	for (let k = 0; k < reached.length; k++)
		for (const next of neighbours(reached[k], width, height)) {
			if (paper[next] || light[next] < light[reached[k]] * 0.9 || lowest[next] < highest[next] * 0.7) continue
			paper[next] = 1
			reached.push(next)
		}

	const outside = new Float32Array(light.length)
	const usualColour = channels.map((channel) => quantile(reached.map((cell) => channel[cell]), 0.5))
	const left = patches(light, width, height, paper)
	const beside = left.filter((patch) => patch.onEdge >= 0.4 * Math.min(width, height))
	for (const patch of beside) if (patch.light < usual * 0.6) for (const cell of patch.cells) outside[cell] = 1
	// (A scrap of the table cut off from the rest by a streak of light on it is still the table.)
	const byTable = spread(outside, width, height, Math.ceil(reach / 2), Math.max)
	for (const patch of left) {
		if (beside.includes(patch)) continue
		const scrap = patch.cells.some((cell) => byTable[cell])
		for (const cell of patch.cells) {
			if (scrap) outside[cell] = 1
			else channels.forEach((channel, c) => (channel[cell] = usualColour[c]))
		}
	}

	return {
		width,
		height,
		// (The darker of two papers where they meet, so the line between them isn't ink.)
		channels: channels.map((channel) => spread(channel, width, height, 1, Math.min)) as CellMap['channels'],
		// (And a little more than the table: its edge is blurred, and casts a shadow.)
		outside: Uint8Array.from(spread(outside, width, height, 2, Math.max))
	}
}

/** For one side of a picture: each pixel's two nearest cells and how far it is between them. */
function between(pixels: number, cells: number): { a: Uint16Array; b: Uint16Array; t: Float32Array } {
	const a = new Uint16Array(pixels)
	const b = new Uint16Array(pixels)
	const t = new Float32Array(pixels)
	for (let p = 0; p < pixels; p++) {
		const at = Math.min(cells - 1, Math.max(0, ((p + 0.5) * cells) / pixels - 0.5))
		a[p] = Math.floor(at)
		b[p] = Math.min(cells - 1, a[p] + 1)
		t[p] = at - a[p]
	}
	return { a, b, t }
}

/** How the ink is told from the paper. */
export interface InkOptions {
	/** How faint a mark still counts as ink, 0 (only the darkest) to 1 (everything, darkened too); 0.5 by default. */
	strength?: number
	/** Transparent room kept around the ink, in pixels; 4% of the ink's longer side by default. */
	margin?: number
}

/** The ink cut out of a picture, and where it sat on it. */
export interface ExtractedInk {
	image: RgbaImage
	/** The crop's left edge on the picture, in pixels. */
	x: number
	/** The crop's top edge on the picture, in pixels. */
	y: number
}

/**
 * @description Makes the paper transparent: each pixel's alpha follows how much darker than the paper under it it is,
 * and its colour is the ink's alone (the paper's share taken out), so nothing pale surrounds it on a dark page.
 * @returns a new image of the same size, its ink dark
 */
export function removePaper(picture: RgbaImage, strength = 0.5): RgbaImage {
	const flat = settled(picture)
	const img = isLightInk(flat) ? turnedOver(flat) : flat
	const paper = paperUnder(img)
	const { width, height } = img
	const across = between(width, paper.width)
	const down = between(height, paper.height)

	// Pass one: how dark each pixel is against its paper (0–1, by the channel that shows it most: red ink is
	// as light as grey paper by lightness alone), and the paper's colour there.
	const darkness = new Float32Array(width * height)
	const under = new Uint8ClampedArray(width * height * 3)
	for (let y = 0; y < height; y++) {
		const top = down.a[y] * paper.width
		const bottom = down.b[y] * paper.width
		const v = down.t[y]
		for (let x = 0; x < width; x++) {
			const p = y * width + x
			const u = across.t[x]
			const left = across.a[x]
			const right = across.b[x]
			let most = 0
			for (let c = 0; c < 3; c++) {
				const cells = paper.channels[c]
				const colour = (cells[top + left] * (1 - u) + cells[top + right] * u) * (1 - v) + (cells[bottom + left] * (1 - u) + cells[bottom + right] * u) * v
				under[p * 3 + c] = colour
				const dark = 1 - img.data[p * 4 + c] / Math.max(1, colour)
				if (dark > most) most = dark
			}
			darkness[p] = paper.outside[(v < 0.5 ? top : bottom) + (u < 0.5 ? left : right)] ? 0 : most
		}
	}

	// `clear`: paper grain and shading. `solid`: ink through and through, by this ink's own darkness, so a pencil's
	// line is as whole as a marker's.
	const clear = 0.1 * 4 ** (1 - 2 * strength)
	const solid = Math.max(clear * 1.5, clear + (0.8 * inkDarkness(darkness, clear) - clear) * Math.min(1, 1.5 - strength))
	const deepen = 1 - Math.max(0, strength - 0.5)

	const data = new Uint8ClampedArray(img.data.length)
	for (let p = 0; p < darkness.length; p++) {
		const alpha = Math.min(1, (darkness[p] - clear) / (solid - clear))
		if (alpha <= 0) continue
		for (let c = 0; c < 3; c++) data[p * 4 + c] = ((img.data[p * 4 + c] - (1 - alpha) * under[p * 3 + c]) / alpha) * deepen
		data[p * 4 + 3] = Math.round(alpha * 255)
	}
	return { data, width, height }
}

/** How dark this picture's ink is, 0–1: its darker marks', leaving out the darkest few (dust, a hole punched). */
function inkDarkness(darkness: Float32Array, clear: number): number {
	const counts = new Uint32Array(101)
	let total = 0
	for (const d of darkness) {
		if (d <= clear) continue
		counts[Math.round(d * 100)]++
		total++
	}
	let seen = 0
	for (let d = 100; d >= 0; d--) if (total && (seen += counts[d]) >= total * 0.2) return d / 100
	return 1
}

/**
 * @description The smallest rectangle holding every pixel at least `minAlpha` opaque.
 * @param minAlpha - the alpha (0–255) below which a pixel doesn't count, so a faint speck of dust doesn't stretch the bounds.
 * @returns null when nothing is that opaque.
 */
export function inkBounds(img: RgbaImage, minAlpha = 64): PixelRect | null {
	let left = img.width
	let top = img.height
	let right = -1
	let bottom = -1
	for (let y = 0; y < img.height; y++) {
		for (let x = 0; x < img.width; x++) {
			if (img.data[(y * img.width + x) * 4 + 3] < minAlpha) continue
			if (x < left) left = x
			if (x > right) right = x
			if (y < top) top = y
			if (y > bottom) bottom = y
		}
	}
	if (right < 0) return null
	return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/**
 * @description Copies a rectangle out of an image; the part of the rectangle outside the image is clipped away.
 * @returns a new image of at most the rectangle's size (an empty one when they don't overlap).
 */
export function cropImage(img: RgbaImage, rect: PixelRect): RgbaImage {
	const x0 = Math.max(0, Math.floor(rect.x))
	const y0 = Math.max(0, Math.floor(rect.y))
	const x1 = Math.min(img.width, Math.floor(rect.x + rect.width))
	const y1 = Math.min(img.height, Math.floor(rect.y + rect.height))
	const width = Math.max(0, x1 - x0)
	const height = Math.max(0, y1 - y0)
	const out = new Uint8ClampedArray(width * height * 4)
	for (let y = 0; y < height; y++) {
		const from = ((y0 + y) * img.width + x0) * 4
		out.set(img.data.subarray(from, from + width * 4), y * width * 4)
	}
	return { data: out, width, height }
}

/**
 * @description Turns a picture of a signature or stamp into ink alone: paper removed, cropped to the ink with a margin.
 * @returns null when no ink stands out from a paper (a blank page, a photo of something else): keep the picture as it is
 */
export function extractInk(img: RgbaImage, options: InkOptions = {}): ExtractedInk | null {
	const cleared = removePaper(img, options.strength)
	const bounds = inkBounds(cleared)
	if (!bounds) return null
	let covered = 0
	for (let i = 3; i < cleared.data.length; i += 4) if (cleared.data[i] >= 128) covered++
	if (covered > mostCoverage * img.width * img.height) return null

	const margin = Math.max(0, Math.round(options.margin ?? Math.max(bounds.width, bounds.height) * 0.04))
	const x = Math.max(0, bounds.x - margin)
	const y = Math.max(0, bounds.y - margin)
	const right = Math.min(img.width, bounds.x + bounds.width + margin)
	const bottom = Math.min(img.height, bounds.y + bounds.height + margin)
	return { image: cropImage(cleared, { x, y, width: right - x, height: bottom - y }), x, y }
}
