import type { PdfThemeMode } from '../../../settings/settings'
import type { UserRect } from '../core/types'
import type { PageViewport, PdfPage } from './pdfjs-types'
import { pointViewport } from './point-viewport'

/*
	──────────────────────────────
	   A picture's outline, by its pixels
	──────────────────────────────
	In Theme mode, "Keep photos in colour" draws a page's pictures again, unfiltered, over the themed page
	(`page-layer.ts`, `embed/picture.ts`). The pictures' places are only their boxes (`pictures.ts`): the image's
	unit square under its transformation. Inside a box there is often paper: a picture's white background, its
	transparent parts (drawn over white paper), the part a clip path cuts away. Drawn unfiltered, that paper
	showed as white blocks around the picture on a dark page.

	PDF.js gives no outline (clip paths and soft masks are applied while it draws, into the one page canvas), so
	the outline is found in pixels: near-white pixels reached from a box's edge, through near-white pixels, are
	paper. White INSIDE a picture (a highlight in a photo, a white shape it surrounds) isn't reached.

	→ KEY: the paper is found ONCE per page, in a drawing of the pictures' area at its own fixed resolution
	  (`drawPictureMask`), never in the canvases shown: those are tiles above 200%, and a flood run per tile
	  can't see paper reached through the next tile, so tiles disagreed. The mask is then scaled onto each
	  canvas (`drawPicturesOver`), on the GPU, so every tile and zoom cuts the same outline.
	→ KEY: legibility first. Paper is cleared only around pictures with little dark neutral ink (`inkShare`): a
	  chart or screenshot with black labels keeps its white box, as dark ink on a dark page can't be read. Only
	  colour (a photo, a coloured shape) loses the paper around it.
	→ KEY: nothing here runs unless the page is shown in Theme mode with "Keep photos in colour" on
	  (`redrawsPictures`): it's the only mode the redraw shows in, and the mask costs a read-back.
	→ NOTE: white that reaches a picture's edge (snow, a white sky to the border) is taken for paper too, and takes
	  the theme as the page does: the price of having no real outline.
*/

/** The lowest channel a pixel needs to count as paper (white, or what antialiasing leaves of it). */
export const paperLevel = 235

/** Below this lowest channel a pixel beside the paper is the picture's own; above it, it fades with the paper. */
export const fringeLevel = 192

/** Dark neutral ink: luminance below this (0–255)… */
export const inkLuminance = 96
/** …and its channels this close together (a grey, not a colour). */
export const inkSpread = 48
/** The share of a picture's own pixels in dark ink from which its paper is kept, so the ink stays legible. */
export const inkShare = 0.03

/** The most points' worth of pixels a page's picture mask is drawn at, and the most pixels it may hold. */
const maskScale = 2
const maskPixels = 1_000_000
/** Transparent pixels round a mask (`drawPictureMask`). */
const maskMargin = 2

/**
 * Whether a page's pictures are drawn again over it: only in Theme mode with "Keep photos in colour" on. In
 * Original and Sepia the redraw would never show, so it (and the read-back its mask costs) isn't made.
 */
export function redrawsPictures(mode: PdfThemeMode, keepPictures: boolean): boolean {
	return keepPictures && mode === 'theme'
}

/** A region of a canvas, in its pixels. */
export interface PixelBox {
	x: number
	y: number
	w: number
	h: number
}

/** Rec. 709 luminance of a pixel at `i` (an RGBA offset ÷ 4), 0–255. */
const luminanceAt = (pixels: Uint8ClampedArray, i: number) => 0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2]

/**
 * Keeps only the pictures in their boxes, in place (alpha): pixels outside every box become transparent, and
 * the paper around each picture whose ink allows it (`inkShare`) is cleared: near-white pixels reached from the
 * region's edge or from outside the boxes, through near-white pixels (4-neighbours). Pixels left beside cleared
 * paper fade by how white they are, so a picture's antialiased edge leaves no light rim.
 * @param pixels - RGBA, not premultiplied (`ImageData.data`), `width` × `height`, opaque as rendered
 * @param boxes - the pictures' boxes in these pixels; a pixel belongs to one when its centre is inside
 * @returns how many pixels were cleared as paper
 */
export function paperOutline(pixels: Uint8ClampedArray, width: number, height: number, boxes: readonly PixelBox[]): number {
	const count = width * height
	const inBoxes = new Uint8Array(count)
	for (const box of boxes) forEachIn(box, width, height, (i) => (inBoxes[i] = 1))
	for (let i = 0; i < count; i++) if (!inBoxes[i]) pixels[i * 4 + 3] = 0

	const cleared = floodPaper(pixels, width, height)
	// Line art's boxes: their paper stays whole, and nothing in them fades with a neighbour's.
	const held = new Uint8Array(count)
	for (const box of boxes) {
		let own = 0
		let ink = 0
		let paper = 0
		forEachIn(box, width, height, (i) => {
			if (cleared[i]) return void paper++
			own++
			const [r, g, b] = [pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]]
			if (luminanceAt(pixels, i) < inkLuminance && Math.max(r, g, b) - Math.min(r, g, b) < inkSpread) ink++
		})
		// Line art: its dark ink needs the paper under it to be read on a dark page.
		if (paper && own && ink / own >= inkShare)
			forEachIn(box, width, height, (i) => {
				cleared[i] = 0
				held[i] = 1
			})
	}

	let clearedCount = 0
	for (let i = 0; i < count; i++) {
		if (cleared[i]) {
			pixels[i * 4 + 3] = 0
			clearedCount++
			continue
		}
		if (pixels[i * 4 + 3] === 0 || held[i]) continue
		const x = i % width
		const besideCleared = (x > 0 && cleared[i - 1]) || (x < width - 1 && cleared[i + 1]) || (i >= width && cleared[i - width]) || (i + width < count && cleared[i + width])
		const level = Math.min(pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2])
		if (!besideCleared || level <= fringeLevel) continue
		pixels[i * 4 + 3] = Math.round((pixels[i * 4 + 3] * (255 - level)) / (255 - fringeLevel))
	}
	return clearedCount
}

/** Calls `visit` with each pixel (index) whose centre is inside a box, within `width` × `height`. */
function forEachIn(box: PixelBox, width: number, height: number, visit: (i: number) => void): void {
	const left = Math.max(0, Math.round(box.x))
	const right = Math.min(width, Math.round(box.x + box.w))
	const top = Math.max(0, Math.round(box.y))
	const bottom = Math.min(height, Math.round(box.y + box.h))
	for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) visit(y * width + x)
}

/**
 * The paper reachable from outside the pictures: near-white pixels on the region's edge or beside a transparent
 * pixel, and the near-white pixels joined to them.
 * @returns 1 for each pixel reached
 */
function floodPaper(pixels: Uint8ClampedArray, width: number, height: number): Uint8Array {
	const count = width * height
	const isClear = (i: number) => pixels[i * 4 + 3] === 0
	const isPaper = (i: number) => !isClear(i) && Math.min(pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]) >= paperLevel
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
		const onEdge = x === 0 || y === 0 || x === width - 1 || y === height - 1
		const besideClear = (x > 0 && isClear(i - 1)) || (x < width - 1 && isClear(i + 1)) || (y > 0 && isClear(i - width)) || (y < height - 1 && isClear(i + width))
		if (onEdge || besideClear) reach(i)
	}
	while (top > 0) {
		const i = stack[--top]
		const x = i % width
		if (x > 0) reach(i - 1)
		if (x < width - 1) reach(i + 1)
		if (i >= width) reach(i - width)
		if (i + width < count) reach(i + width)
	}
	return cleared
}

/**
 * The whole-pixel box around boxes, inside a canvas; null when they miss it.
 * @param boxes - in the canvas's pixels
 */
export function pixelBoxAround(boxes: readonly PixelBox[], width: number, height: number): PixelBox | null {
	if (!boxes.length) return null
	const left = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x))))
	const top = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y))))
	const right = Math.min(width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.w))))
	const bottom = Math.min(height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.h))))
	return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null
}

/** A rectangle in user space as a box in a viewport's pixels. */
export function viewportBox(viewport: Pick<PageViewport, 'convertToViewportRectangle'>, rect: UserRect): PixelBox {
	const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect)
	return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

/** What of a page's redrawn pictures stays, found once for the page (`drawPictureMask`). */
export interface PictureMask {
	/** Its alpha: 255 for the pictures, 0 for paper and everything outside their boxes. */
	canvas: HTMLCanvasElement
	/** Pixels a point it was drawn at. */
	scale: number
	/** Where it lies in the page's viewport at `scale`, turned as the page is (pixels). */
	region: PixelBox
}

/**
 * Draws the area of a page's pictures once, at a resolution of its own (at most 2 pixels a point and 1 MP), and
 * keeps of it only the pictures (`paperOutline`): the mask every canvas of the page is cut with.
 * @param rotation - the page's turn as shown (PDF.js `rotation`); the canvases it cuts must share it
 * @returns null when the pictures miss the page
 */
export async function drawPictureMask(page: PdfPage, rects: readonly UserRect[], rotation: number | undefined, doc: Document): Promise<PictureMask | null> {
	const unit = pointViewport(page, { scale: 1, rotation })
	const around = pixelBoxAround(rects.map((rect) => viewportBox(unit, rect)), Math.ceil(unit.width), Math.ceil(unit.height))
	if (!around) return null
	const scale = Math.min(maskScale, Math.sqrt(maskPixels / (around.w * around.h)))
	const viewport = pointViewport(page, { scale, rotation })
	const boxes = rects.map((rect) => viewportBox(viewport, rect))
	const inside = pixelBoxAround(boxes, Math.ceil(viewport.width), Math.ceil(viewport.height))
	if (!inside) return null
	// A transparent margin: scaled onto a canvas, the mask must reach past the boxes' antialiased edges, or the
	// pixels it only partly covers keep part of the paper (a faint line around each box).
	const region = { x: inside.x - maskMargin, y: inside.y - maskMargin, w: inside.w + 2 * maskMargin, h: inside.h + 2 * maskMargin }

	const canvas = doc.createElement('canvas')
	canvas.width = region.w
	canvas.height = region.h
	const context = canvas.getContext('2d', { willReadFrequently: true })
	if (!context) throw new Error('No 2D canvas context')
	await page.render({ canvasContext: context, viewport, transform: [1, 0, 0, 1, -region.x, -region.y], background: 'white', intent: 'display' }).promise
	const image = context.getImageData(0, 0, region.w, region.h)
	paperOutline(image.data, region.w, region.h, boxes.map((box) => ({ ...box, x: box.x - region.x, y: box.y - region.y })))
	context.putImageData(image, 0, 0)
	return { canvas, scale, region }
}

/**
 * Where a page's mask lies on one of its canvases.
 * @param scale - the canvas's pixels a point
 * @param dx - where the page's viewport origin is on the canvas (minus a tile's offset)
 */
export function maskPlacement(mask: Pick<PictureMask, 'scale' | 'region'>, scale: number, dx: number, dy: number): PixelBox {
	const k = scale / mask.scale
	return { x: mask.region.x * k + dx, y: mask.region.y * k + dy, w: mask.region.w * k, h: mask.region.h * k }
}

/**
 * Draws a page's pictures again on an empty canvas, from the page drawn on another (`page`, same size): their
 * boxes, then cut to the page's mask, so the paper in their boxes goes. The mask is scaled, so every tile and
 * zoom cuts the same outline.
 * @param boxes - the pictures' boxes on the canvas
 * @param mask - null draws the boxes whole (no mask could be found)
 * @param scale - the canvas's pixels a point
 * @param dx - where the page's viewport origin is on the canvas (minus a tile's offset)
 */
export function drawPicturesOver(context: CanvasRenderingContext2D, page: HTMLCanvasElement, boxes: readonly PixelBox[], mask: PictureMask | null, scale: number, dx: number, dy: number): void {
	context.save()
	context.beginPath()
	for (const box of boxes) context.rect(box.x, box.y, box.w, box.h)
	context.clip()
	context.drawImage(page, 0, 0)
	context.restore()
	if (!mask) return
	// (Out of the clip: the clip's antialiased edge would keep part of the paper on its pixels, a faint line.)
	const at = maskPlacement(mask, scale, dx, dy)
	context.save()
	context.globalCompositeOperation = 'destination-in'
	context.drawImage(mask.canvas, at.x, at.y, at.w, at.h)
	context.restore()
}
