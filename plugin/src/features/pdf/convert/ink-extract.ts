/*
	──────────────────────────────
	   Ink from a photographed page
	──────────────────────────────
	Image snippets (a photographed signature, a stamp) keep only their ink: the paper becomes transparent
	by lightness with a soft edge, and the result is cropped to the ink with a margin. See
	`Docs/PDFs (design).md` → Snippets and signatures.

	→ NOTE: the paper colour is ONE estimate for the whole photo (the median of its border). A photo with a
	  strong lighting gradient keeps some shadow as faint ink; the scan filters (`perspective.ts`) are the
	  place to even it out first. Upgrade path: estimate the paper per tile.
	→ NOTE: the ink keeps its own RGB; only alpha changes. A half-covered edge pixel therefore keeps a little
	  paper colour, which is invisible on the white pages snippets are placed on.
*/

import { luma, type RgbaImage } from './perspective'

/** An opaque colour, 0–255 per channel. */
export type Rgb = [red: number, green: number, blue: number]

/** A rectangle in whole pixels, y down. */
export interface PixelRect {
	x: number
	y: number
	width: number
	height: number
}

/**
 * @description Estimates the paper colour as the per-channel median of a band around the photo's edge,
 * where a signature photo is almost all paper. The median ignores ink that touches the edge.
 * @param border - the band's thickness as a share of each side (at least one pixel).
 */
export function estimatePaper(img: RgbaImage, border = 0.05): Rgb {
	const bandX = Math.max(1, Math.round(img.width * border))
	const bandY = Math.max(1, Math.round(img.height * border))
	const channels: number[][] = [[], [], []]
	for (let y = 0; y < img.height; y++) {
		for (let x = 0; x < img.width; x++) {
			const inBand = x < bandX || x >= img.width - bandX || y < bandY || y >= img.height - bandY
			if (!inBand) continue
			const i = (y * img.width + x) * 4
			for (let c = 0; c < 3; c++) channels[c].push(img.data[i + c])
		}
	}
	return channels.map(median) as Rgb
}

/** The median of a list of numbers (the lower middle for an even count), 255 for an empty list. */
function median(values: number[]): number {
	if (values.length === 0) return 255
	const sorted = [...values].sort((a, b) => a - b)
	return sorted[(sorted.length - 1) >> 1]
}

/** Tuning for paper removal. */
export interface PaperOptions {
	/** The paper's colour; estimated from the border when missing. */
	paper?: Rgb
	/** Darkness relative to the paper (0–1) below which a pixel is fully transparent: paper grain and shading. */
	clear?: number
	/** Darkness relative to the paper (0–1) from which a pixel is fully opaque ink. Between the two the edge is soft. */
	solid?: number
}

/**
 * @description Makes the paper transparent: each pixel's alpha follows how much darker than the paper it
 * is, with a smooth ramp between `clear` and `solid` so strokes keep anti-aliased edges instead of a
 * jagged cut-out. Any alpha the photo already had is multiplied in.
 * @returns a new image; colour channels are copied unchanged.
 */
export function removePaper(img: RgbaImage, options: PaperOptions = {}): RgbaImage {
	const paper = options.paper ?? estimatePaper(img)
	const clear = options.clear ?? 0.1
	const solid = Math.max(clear + 1e-6, options.solid ?? 0.4)
	const paperLight = Math.max(1, 0.299 * paper[0] + 0.587 * paper[1] + 0.114 * paper[2])

	const out = new Uint8ClampedArray(img.data)
	for (let i = 0; i < out.length; i += 4) {
		const darkness = (paperLight - luma(img.data, i)) / paperLight
		const t = Math.min(1, Math.max(0, (darkness - clear) / (solid - clear)))
		// Smoothstep rather than a straight ramp: the edge fades in without a visible band at either end.
		const alpha = t * t * (3 - 2 * t)
		out[i + 3] = Math.round(alpha * img.data[i + 3])
	}
	return { data: out, width: img.width, height: img.height }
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

/** Tuning for `extractInk`. */
export interface InkOptions extends PaperOptions {
	/** Transparent room kept around the ink, in pixels; 4% of the ink's longer side by default. */
	margin?: number
	/** See `inkBounds`. */
	minAlpha?: number
}

/** The ink cut out of a photo, and where it sat on that photo. */
export interface ExtractedInk {
	image: RgbaImage
	/** The crop's left edge on the original photo, in pixels. */
	x: number
	/** The crop's top edge on the original photo, in pixels. */
	y: number
}

/**
 * @description Turns a photographed signature or stamp into an image snippet: paper removed, cropped to
 * the ink with a margin.
 * @returns null when no ink was found (a blank photo), so the caller can say so instead of saving nothing.
 */
export function extractInk(img: RgbaImage, options: InkOptions = {}): ExtractedInk | null {
	const cleared = removePaper(img, options)
	const bounds = inkBounds(cleared, options.minAlpha)
	if (!bounds) return null

	const margin = Math.max(0, Math.round(options.margin ?? Math.max(bounds.width, bounds.height) * 0.04))
	const x = Math.max(0, bounds.x - margin)
	const y = Math.max(0, bounds.y - margin)
	const right = Math.min(img.width, bounds.x + bounds.width + margin)
	const bottom = Math.min(img.height, bounds.y + bounds.height + margin)
	return { image: cropImage(cleared, { x, y, width: right - x, height: bottom - y }), x, y }
}
