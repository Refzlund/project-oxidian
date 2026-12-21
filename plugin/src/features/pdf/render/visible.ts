/*
	──────────────────────────────
	     What to draw, and how fine
	──────────────────────────────
	The arithmetic behind keeping a 1,000-page PDF cheap: which pages are near the view, at what resolution
	each is drawn, and which tiles of a zoomed page are on screen. World units are PDF points; the camera maps
	them to the screen as screen = world · zoom + (x, y).
*/

/** A rectangle: left, top, width, height. */
export interface Box {
	x: number
	y: number
	w: number
	h: number
}

/** The drawing editor's camera. */
export interface Camera {
	x: number
	y: number
	zoom: number
}

/** Above this zoom a page is drawn in tiles, so it never holds one huge canvas. */
export const tileAboveZoom = 2

/** A tile's side in device pixels. */
export const tileSize = 1024

/** The world rectangle on screen, grown by `margin` screens on every side. */
export function viewRange(camera: Camera, size: { width: number; height: number }, margin: number): Box {
	const w = size.width / camera.zoom
	const h = size.height / camera.zoom
	return { x: (0 - camera.x) / camera.zoom - w * margin, y: (0 - camera.y) / camera.zoom - h * margin, w: w * (1 + 2 * margin), h: h * (1 + 2 * margin) }
}

/** Whether two rectangles overlap (touching edges don't). */
export function intersects(a: Box, b: Box): boolean {
	return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** The indices of the slots overlapping `range`, in order. */
export function pagesIn(slots: readonly Box[], range: Box): number[] {
	const found: number[] = []
	for (let i = 0; i < slots.length; i++) if (intersects(slots[i], range)) found.push(i)
	return found
}

/** The index of the slot holding a world point; -1 when it's outside every page. */
export function slotAt(slots: readonly Box[], x: number, y: number): number {
	for (let i = 0; i < slots.length; i++) {
		const s = slots[i]
		if (x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h) return i
	}
	return -1
}

/**
 * The page the view is on: the one covering most of the screen; nearest the middle when it shows none.
 * @returns a slot index, or -1 when there are no slots.
 */
export function currentSlot(slots: readonly Box[], camera: Camera, size: { width: number; height: number }): number {
	const screen = viewRange(camera, size, 0)
	let best = -1
	let bestArea = 0
	for (const i of pagesIn(slots, screen)) {
		const s = slots[i]
		const area = (Math.min(s.x + s.w, screen.x + screen.w) - Math.max(s.x, screen.x)) * (Math.min(s.y + s.h, screen.y + screen.h) - Math.max(s.y, screen.y))
		if (area > bestArea) [best, bestArea] = [i, area]
	}
	if (best >= 0) return best
	const cx = screen.x + screen.w / 2
	const cy = screen.y + screen.h / 2
	let nearest = Number.POSITIVE_INFINITY
	for (let i = 0; i < slots.length; i++) {
		const s = slots[i]
		const dx = Math.max(s.x - cx, 0, cx - s.x - s.w)
		const dy = Math.max(s.y - cy, 0, cy - s.y - s.h)
		const distance = dx * dx + dy * dy
		if (distance < nearest) [best, nearest] = [i, distance]
	}
	return best
}

/**
 * Device pixels per world unit for drawing a page: the zoom at the screen's pixel ratio, lowered when an
 * untiled page would hold more than `maxPixels` (memory; phones kill a web view holding too many).
 */
export function renderScale(zoom: number, pixelRatio: number, page: Box, maxPixels: number): number {
	const scale = zoom * pixelRatio
	if (zoom > tileAboveZoom) return scale
	const pixels = page.w * page.h * scale * scale
	return pixels > maxPixels ? Math.sqrt(maxPixels / (page.w * page.h)) : scale
}

/** A tile of a page's bitmap, in device pixels from the page's top-left. */
export interface Tile {
	col: number
	row: number
	x: number
	y: number
	w: number
	h: number
}

/** How far a tile reaches into the next one (device pixels), see `tilesFor`. */
export const tileOverlap = 1

/**
 * The tiles of a page drawn at `scale` that overlap `range` (world). Each reaches a pixel into the next: tiles lie
 * at fractions of screen pixels, and the paper would show through two edges that only touch, as a faint line.
 */
export function tilesFor(page: Box, scale: number, range: Box, size = tileSize): Tile[] {
	const width = Math.ceil(page.w * scale)
	const height = Math.ceil(page.h * scale)
	const left = Math.max(0, (range.x - page.x) * scale)
	const top = Math.max(0, (range.y - page.y) * scale)
	const right = Math.min(width, (range.x + range.w - page.x) * scale)
	const bottom = Math.min(height, (range.y + range.h - page.y) * scale)
	const tiles: Tile[] = []
	if (right <= left || bottom <= top) return tiles
	for (let row = Math.floor(top / size); row * size < bottom; row++) {
		for (let col = Math.floor(left / size); col * size < right; col++) {
			const x = col * size
			const y = row * size
			tiles.push({ col, row, x, y, w: Math.min(size + tileOverlap, width - x), h: Math.min(size + tileOverlap, height - y) })
		}
	}
	return tiles
}

/** The CSS transform putting a page at its slot in the world (a transform, as `page-layer.ts` explains). */
export const slotTransform = (slot: Pick<Box, 'x' | 'y'>) => `translate(${slot.x}px, ${slot.y}px)`

/**
 * The CSS transform putting a canvas laid out at its own pixels (one CSS pixel each, at its page's corner) on
 * its page: pixel (px, py) of a canvas drawn at `scale` lands at exactly ((tile.x + px) / scale, …) points.
 * @param tile - the tile it holds; null for the whole page
 */
export const canvasTransform = (tile: Pick<Tile, 'x' | 'y'> | null, scale: number) => `scale(${1 / scale}) translate(${tile?.x ?? 0}px, ${tile?.y ?? 0}px)`
