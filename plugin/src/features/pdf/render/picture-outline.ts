/*
	──────────────────────────────
	   A picture's outline, by its pixels
	──────────────────────────────
	In Theme mode, "Keep photos in colour" draws a page's pictures again, unfiltered, over the themed page
	(`page-layer.ts`, `embed/picture.ts`). The pictures' places are only their boxes (`pictures.ts`): the image's
	unit square under its transformation. Inside a box there is often paper: a picture's white background, its
	transparent parts (drawn over white paper), the part a clip path cuts away, or the gaps between the strips
	a picture is cut into. Drawn unfiltered, that paper showed as white blocks around the picture on a dark page.

	PDF.js gives no outline (clip paths and soft masks are applied while it draws, into the one page canvas), so
	the outline is found in the copied pixels: near-white pixels reached from a box's edge, through near-white
	pixels, are paper, and become transparent so the themed page shows there. White INSIDE a picture (a highlight
	in a photo, a white shape it surrounds) isn't reached and keeps its colour.

	→ NOTE: white that reaches a picture's edge (snow, a white sky to the border) is taken for paper too, and takes
	  the theme as the page does: the price of having no real outline.
	→ GOTCHA: pixels are read back from the canvas (`getImageData`), once per drawing of a page's pictures, over
	  the pictures' boxes only.
*/

/** The lowest channel a pixel needs to count as paper (white, or what antialiasing leaves of it). */
export const paperLevel = 235

/** Below this lowest channel a pixel beside the paper is the picture's own; above it, it fades with the paper. */
export const fringeLevel = 192

/**
 * Makes the paper around pictures transparent, in place: near-white pixels reached from the region's edge or
 * from a transparent pixel (outside every picture's box), through near-white pixels (4-neighbours). Pixels left
 * beside the cleared paper fade by how white they are, so a picture's antialiased edge leaves no light rim.
 * @param pixels - RGBA, not premultiplied (`ImageData.data`), `width` × `height`
 * @param cut - the region's sides that are a canvas's edge cutting through pictures (a tile's), not their
 *   boxes' edges: no paper is reached from there, so white running across a tile's edge keeps its colour in
 *   both tiles alike
 * @returns how many pixels were cleared
 */
export function clearPaperAround(pixels: Uint8ClampedArray, width: number, height: number, cut: Partial<Record<Side, boolean>> = {}): number {
	const count = width * height
	const lowest = (i: number) => Math.min(pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2])
	const isPaper = (i: number) => pixels[i * 4 + 3] > 0 && lowest(i) >= paperLevel
	const isClear = (i: number) => pixels[i * 4 + 3] === 0

	// 0 = not reached, 1 = paper cleared here.
	const cleared = new Uint8Array(count)
	const stack = new Int32Array(count)
	let top = 0
	const reach = (i: number) => {
		if (cleared[i] || !isPaper(i)) return
		cleared[i] = 1
		stack[top++] = i
	}

	for (let i = 0; i < count; i++) {
		if (!isPaper(i)) continue
		const x = i % width
		const y = (i - x) / width
		const onEdge = (x === 0 && !cut.left) || (y === 0 && !cut.top) || (x === width - 1 && !cut.right) || (y === height - 1 && !cut.bottom)
		const besideClear = (x > 0 && isClear(i - 1)) || (x < width - 1 && isClear(i + 1)) || (y > 0 && isClear(i - width)) || (y < height - 1 && isClear(i + width))
		if (onEdge || besideClear) reach(i)
	}
	let clearedCount = 0
	while (top > 0) {
		const i = stack[--top]
		clearedCount++
		const x = i % width
		if (x > 0) reach(i - 1)
		if (x < width - 1) reach(i + 1)
		if (i >= width) reach(i - width)
		if (i + width < count) reach(i + width)
	}

	for (let i = 0; i < count; i++) {
		if (cleared[i]) {
			pixels[i * 4 + 3] = 0
			continue
		}
		if (isClear(i)) continue
		const x = i % width
		const besideCleared = (x > 0 && cleared[i - 1]) || (x < width - 1 && cleared[i + 1]) || (i >= width && cleared[i - width]) || (i + width < count && cleared[i + width])
		const level = lowest(i)
		if (!besideCleared || level <= fringeLevel) continue
		pixels[i * 4 + 3] = Math.round((pixels[i * 4 + 3] * (255 - level)) / (255 - fringeLevel))
	}
	return clearedCount
}

/** A side of a region. */
export type Side = 'left' | 'top' | 'right' | 'bottom'

/** A region of a canvas, in its pixels. */
export interface PixelBox {
	x: number
	y: number
	w: number
	h: number
}

/**
 * The whole-pixel box around boxes, inside a canvas; null when they miss it.
 * @param boxes - in the canvas's pixels, any order of corners
 */
export function pixelBoxAround(boxes: readonly PixelBox[], width: number, height: number): PixelBox | null {
	if (!boxes.length) return null
	const left = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x))))
	const top = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y))))
	const right = Math.min(width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.w))))
	const bottom = Math.min(height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.h))))
	return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null
}

/**
 * Clears the paper around the pictures drawn on a canvas (`clearPaperAround`), within the boxes they were
 * clipped to; everything outside the boxes must already be transparent.
 * @param boxes - the pictures' boxes, in the canvas's pixels
 */
export function keepPictureOutlines(context: CanvasRenderingContext2D, boxes: readonly PixelBox[]): void {
	const region = pixelBoxAround(boxes, context.canvas.width, context.canvas.height)
	if (!region) return
	const { width, height } = context.canvas
	// A box reaching past the canvas is cut by it (a tile of a page): that side is no edge of the picture.
	const cut = {
		left: boxes.some((b) => b.x < 0),
		top: boxes.some((b) => b.y < 0),
		right: boxes.some((b) => b.x + b.w > width),
		bottom: boxes.some((b) => b.y + b.h > height)
	}
	const image = context.getImageData(region.x, region.y, region.w, region.h)
	if (clearPaperAround(image.data, region.w, region.h, cut)) context.putImageData(image, region.x, region.y)
}
