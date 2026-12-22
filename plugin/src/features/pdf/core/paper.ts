/*
	──────────────────────────────
	           The paper
	──────────────────────────────
	What the page looks like underneath: the colour *Clear area* fills with (the middle value of the pixels
	around the rectangle, so a cleared area on a cream scan is cream), whether a colour is dark paper (which
	decides named colours and the highlighter's blend), and whether a page is a scan (no text, one big
	picture), which decides how Theme mode recolours it.
*/

/** An RGBA picture, as a canvas's `ImageData` holds one. */
export interface Pixels {
	data: Uint8ClampedArray
	width: number
	height: number
}

/** A box of pixels: top-left and size. */
export interface PixelBox {
	x: number
	y: number
	w: number
	h: number
}

/** How much of a page's drawing is text and pictures, from its operator list. */
export interface PageOpsSummary {
	/** Text items on the page. */
	textItems: number
	/**
	 * Of those, the ones that are drawn (not render mode 3). An OCR'd scan carries an invisible text layer, and
	 * still looks like a scan; when this is given it is counted instead of `textItems`.
	 */
	visibleTextItems?: number
	/** Each picture's placed size (its painted box clipped to the page), in page units. */
	images: { w: number; h: number }[]
	/** The page's area, in the same units squared. */
	pageArea: number
}

/** The share of the page one picture must cover for the page to count as a scan. */
export const scanCover = 0.9

/** A byte as two hex digits. */
const hex2 = (n: number) => n.toString(16).padStart(2, '0')

/** The middle value of 256 buckets' counts (the mean of the two middle ones for an even total). */
function median(counts: Uint32Array, total: number): number {
	const middle = (rank: number) => {
		let seen = 0
		for (let v = 0; v < 256; v++) {
			seen += counts[v]
			if (seen > rank) return v
		}
		return 255
	}
	return total % 2 ? middle((total - 1) / 2) : Math.round((middle(total / 2 - 1) + middle(total / 2)) / 2)
}

/**
 * The paper's colour from the pixels around a rectangle: the middle value of each channel, so a few dark
 * letters crossing the border don't tint it. Fully transparent pixels (outside the drawn page) are skipped.
 * @param borderPixels - RGBA bytes, four per pixel (see `ringPixels`)
 * @param fallback - the colour when no pixel counts
 * @returns `#rrggbb`
 */
export function paperColour(borderPixels: Uint8ClampedArray, fallback = '#ffffff'): string {
	const counts = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
	let total = 0
	for (let i = 0; i + 3 < borderPixels.length; i += 4) {
		if (borderPixels[i + 3] === 0) continue
		counts[0][borderPixels[i]]++
		counts[1][borderPixels[i + 1]]++
		counts[2][borderPixels[i + 2]]++
		total++
	}
	if (!total) return fallback
	return `#${counts.map((c) => hex2(median(c, total))).join('')}`
}

/**
 * The pixels in a ring just outside a box (clipped to the picture), for `paperColour`.
 * @param box - the cleared area, in the picture's pixels
 * @param thickness - how many pixels wide the ring is
 * @returns RGBA bytes, four per pixel
 */
export function ringPixels(image: Pixels, box: PixelBox, thickness = 2): Uint8ClampedArray {
	const left = Math.floor(box.x)
	const top = Math.floor(box.y)
	const right = Math.ceil(box.x + box.w)
	const bottom = Math.ceil(box.y + box.h)
	const out: number[] = []
	for (let y = Math.max(0, top - thickness); y < Math.min(image.height, bottom + thickness); y++) {
		for (let x = Math.max(0, left - thickness); x < Math.min(image.width, right + thickness); x++) {
			if (x >= left && x < right && y >= top && y < bottom) continue
			const at = (y * image.width + x) * 4
			out.push(image.data[at], image.data[at + 1], image.data[at + 2], image.data[at + 3])
		}
	}
	return Uint8ClampedArray.from(out)
}

/**
 * Whether every pixel a box touches has one colour: nothing is drawn there, however faint.
 * @param but - boxes whose pixels don't count, where they hold them whole
 */
export function isOneColour(image: Omit<Pixels, 'data'> & { data: ArrayLike<number> }, box: PixelBox, but: readonly PixelBox[] = []): boolean {
	const left = Math.max(0, Math.floor(box.x))
	const right = Math.min(image.width, Math.ceil(box.x + box.w))
	const top = Math.max(0, Math.floor(box.y))
	const bottom = Math.min(image.height, Math.ceil(box.y + box.h))
	let first = -1
	for (let y = top; y < bottom; y++) {
		for (let x = left; x < right; x++) {
			if (but.some((other) => x >= other.x && x + 1 <= other.x + other.w && y >= other.y && y + 1 <= other.y + other.h)) continue
			const at = (y * image.width + x) * 4
			if (first < 0) first = at
			for (let channel = 0; channel < 4; channel++) if (image.data[at + channel] !== image.data[first + channel]) return false
		}
	}
	return true
}

/**
 * What to draw to sample the paper around an area of a page drawn at `scale` pixels a point: the area with a
 * ring `thickness` pixels wide around it, clipped to the page (beyond its edge is no paper), and where the
 * area sits in that region, for `ringPixels`.
 * @param box - the area, in the page's display space (points as shown, top-left origin)
 * @param page - the page's size as shown (points)
 * @returns null when nothing of the region is on the page
 */
export function sampleRegion(box: PixelBox, page: { w: number; h: number }, scale: number, thickness: number): { region: PixelBox; inner: PixelBox } | null {
	const left = Math.max(0, Math.floor(box.x * scale) - thickness)
	const top = Math.max(0, Math.floor(box.y * scale) - thickness)
	const right = Math.min(Math.ceil(page.w * scale), Math.ceil((box.x + box.w) * scale) + thickness)
	const bottom = Math.min(Math.ceil(page.h * scale), Math.ceil((box.y + box.h) * scale) + thickness)
	if (right <= left || bottom <= top) return null
	return {
		region: { x: left, y: top, w: right - left, h: bottom - top },
		inner: { x: box.x * scale - left, y: box.y * scale - top, w: box.w * scale, h: box.h * scale }
	}
}

/**
 * A `#rgb`, `#rrggbb` or `#rrggbbaa` colour's channels, 0–255.
 * @throws RangeError for anything else
 */
export function parseHex(hex: string): [number, number, number] {
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim())
	if (!m) throw new RangeError(`Not a hex colour: ${hex}`)
	const digits = m[1].length === 3 ? [...m[1]].map((d) => d + d).join('') : m[1]
	return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number]
}

/** A colour's relative luminance (WCAG 2), 0 (black) to 1 (white). */
export function luminance(hex: string): number {
	const [r, g, b] = parseHex(hex).map((v) => {
		const c = v / 255
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Whether paper of this colour is dark: whether white ink would stand out on it more than black ink (the
 * luminance where both contrast equally, about 0.179).
 * @throws RangeError when `hex` isn't a hex colour
 */
export function isDarkPaper(hex: string): boolean {
	const l = luminance(hex)
	// Contrast with white, 1.05 / (l + 0.05), beats contrast with black, (l + 0.05) / 0.05.
	return (l + 0.05) ** 2 < 1.05 * 0.05
}

/**
 * Whether a page is a scan: no (visible) text, and one picture covering at least 90% of it. Such pages are
 * recoloured by the GPU filter in Theme mode; text pages by PDF.js's colours.
 */
export function isScannedPage(summary: PageOpsSummary): boolean {
	const text = summary.visibleTextItems ?? summary.textItems
	if (text > 0 || !(summary.pageArea > 0)) return false
	return summary.images.some((image) => image.w * image.h >= scanCover * summary.pageArea)
}
