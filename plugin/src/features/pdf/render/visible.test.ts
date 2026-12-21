import { expect, test } from 'bun:test'
import { canvasTransform, currentSlot, pagesIn, renderScale, slotAt, slotTransform, tilesFor, viewRange, type Box, type Camera } from './visible'

/** A column of letter pages, 16 pt apart. */
const column = (count: number): Box[] => Array.from({ length: count }, (_, i) => ({ x: 0, y: i * 808, w: 612, h: 792 }))
const size = { width: 800, height: 600 }

test('the range is the screen in world units, grown by a screen on every side', () => {
	expect(viewRange({ x: 0, y: 0, zoom: 1 }, size, 0)).toEqual({ x: 0, y: 0, w: 800, h: 600 })
	// Zoomed to 200% and scrolled 1000 px down: the screen shows 400 × 300 world units from y 500.
	expect(viewRange({ x: 0, y: -1000, zoom: 2 }, size, 1)).toEqual({ x: -400, y: 200, w: 1200, h: 900 })
})

test('only pages near the view are drawn, even in a 1,000-page PDF', () => {
	const slots = column(1000)
	const camera = { x: 0, y: -500 * 808, zoom: 1 }
	expect(pagesIn(slots, viewRange(camera, size, 1))).toEqual([499, 500, 501])
	expect(currentSlot(slots, camera, size)).toBe(500)
	expect(slotAt(slots, 10, 500 * 808 + 10)).toBe(500)
	// The gap between pages is no page.
	expect(slotAt(slots, 10, 800)).toBe(-1)
})

test('the current page is the one filling most of the screen, else the nearest', () => {
	const slots = column(3)
	// Page 1's lower 200 units and page 2's upper 384 are on screen.
	expect(currentSlot(slots, { x: 0, y: -592, zoom: 1 }, size)).toBe(1)
	// Far right of everything: the nearest page.
	expect(currentSlot(slots, { x: -5000, y: -1700, zoom: 1 }, size)).toBe(2)
	expect(currentSlot([], { x: 0, y: 0, zoom: 1 }, size)).toBe(-1)
})

test("pages are drawn at the zoom times the pixel ratio, lowered to the pixel budget until they're tiled", () => {
	const page = { x: 0, y: 0, w: 612, h: 792 }
	expect(renderScale(1, 2, page, 16_777_216)).toBe(2)
	// 1.5 × 2 = 3 px per pt would be 4.4 M px; a phone's 2 M budget lowers it.
	const lowered = renderScale(1.5, 2, page, 2_000_000)
	expect(lowered).toBeLessThan(3)
	expect(Math.round(page.w * page.h * lowered * lowered)).toBe(2_000_000)
	// Tiled pages are drawn at full resolution: only their visible tiles exist.
	expect(renderScale(4, 2, page, 2_000_000)).toBe(8)
})

test('a zoomed page is drawn only in the tiles on screen', () => {
	const page = { x: 0, y: 0, w: 612, h: 792 }
	// At 8 px per pt the page is 4896 × 6336 px: 5 × 7 tiles, but the view shows only its top-left corner.
	const tiles = tilesFor(page, 8, { x: 0, y: 0, w: 150, h: 100 })
	expect(tiles.map((t) => [t.col, t.row])).toEqual([
		[0, 0],
		[1, 0]
	])
	// The last column and row are cut to the page.
	const corner = tilesFor(page, 8, { x: 600, y: 780, w: 50, h: 50 })
	expect(corner).toEqual([{ col: 4, row: 6, x: 4096, y: 6144, w: 800, h: 192 }])
	expect(tilesFor(page, 8, { x: 700, y: 0, w: 50, h: 50 })).toEqual([])
})

test('a tile reaches a pixel into the next, so the paper never shows between them, but not past the page', () => {
	const page = { x: 0, y: 0, w: 612, h: 792 }
	const [first, second] = tilesFor(page, 2.0625, { x: 0, y: 0, w: 612, h: 100 })
	expect([first.x, first.w, second.x, second.w]).toEqual([0, 1025, 1024, Math.ceil(612 * 2.0625) - 1024])
})

/** Where a CSS `translate(…) scale(…)` list puts a point. */
function transformed(css: string, x: number, y: number): { x: number; y: number } {
	for (const [, name, args] of [...css.matchAll(/(\w+)\(([^)]*)\)/g)].reverse()) {
		const [a, b = a] = args.split(',').map(parseFloat)
		if (name === 'scale') [x, y] = [x * a, y * b]
		else [x, y] = [x + a, y + b]
	}
	return { x, y }
}

test('a point drawn on a canvas is shown where a mark at that point is, at every zoom, in every tile', () => {
	const slot = { x: -297.66, y: 857.92, w: 595.32, h: 841.92 }
	for (let zoom = 0.4; zoom <= 5.4; zoom += 0.173) {
		for (const ratio of [1, 1.25, 1.5, 3]) {
			const camera: Camera = { x: 600.37, y: -1000.61 * zoom, zoom }
			const scale = renderScale(zoom, ratio, slot, 16_777_216)
			const tiles = zoom > 2 ? tilesFor(slot, scale, slot) : [null]
			for (const tile of tiles) {
				// A corner and the far end of what the canvas holds, as pixels of it.
				for (const [px, py] of [[0, 0], [tile?.w ?? slot.w * scale, tile?.h ?? slot.h * scale]]) {
					const onPage = transformed(canvasTransform(tile, scale), px, py)
					const world = transformed(slotTransform(slot), onPage.x, onPage.y)
					// The mark: the page's point under that pixel (PDF.js draws point p at pixel p · scale), by the camera.
					const point = { x: ((tile?.x ?? 0) + px) / scale, y: ((tile?.y ?? 0) + py) / scale }
					expect((world.x - slot.x - point.x) * camera.zoom * ratio).toBeCloseTo(0, 6)
					expect((world.y - slot.y - point.y) * camera.zoom * ratio).toBeCloseTo(0, 6)
				}
			}
		}
	}
})
