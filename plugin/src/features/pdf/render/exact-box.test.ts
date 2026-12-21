import { expect, test } from 'bun:test'
import { canvasBox, exactBox } from './exact-box'
import { renderScale, tilesFor } from './visible'

/** Where the browser shows an element with these styles: its laid-out box rounded to whole pixels, then transformed. */
function shownBox(style: { left: string; top: string; width: string; height: string; transform: string }) {
	const [left, top, width, height] = [style.left, style.top, style.width, style.height].map(parseFloat)
	const [x, y, across, down] = [...style.transform.matchAll(/-?[\d.]+(?:e-?\d+)?/g)].map(([n]) => Number(n))
	const [x1, y1, x2, y2] = [left, top, left + width, top + height].map(Math.round)
	return { x: x + x1 * across, y: y + y1 * down, w: (x2 - x1) * across, h: (y2 - y1) * down }
}

test('a box is shown at exactly its place and size, though the browser rounds what is laid out to whole points', () => {
	// (The first is the review's; laid out by left, top and width it was half a point off at both ends.)
	for (const box of [{ x: 10.5, y: 10.5, w: 49.9, h: 20.1 }, { x: -297.16, y: 865.42, w: 0.6, h: 1.4 }, { x: 0, y: 0, w: 595.32, h: 841.92 }]) {
		const shown = shownBox(exactBox(box))
		for (const key of ['x', 'y', 'w', 'h'] as const) expect(shown[key]).toBeCloseTo(box[key], 9)
	}
})

test('a box is hardly scaled, so outlines and corners keep their look, and an empty side stays empty', () => {
	const [, across, down] = /scale\(([\d.]+), ([\d.]+)\)/.exec(exactBox({ x: 1, y: 2, w: 80.4, h: 11.5 }).transform)!.map(Number)
	expect(Math.abs(across - 1)).toBeLessThan(0.05)
	expect(Math.abs(down - 1)).toBeLessThan(0.05)
	expect(exactBox({ x: 3, y: 4, w: 0, h: 9 })).toMatchObject({ width: '0px', height: '9px', transform: 'translate(3px, 4px) scale(1, 1)' })
})

test('a point drawn on a canvas is shown where a mark at that point is, at every zoom, in every tile', () => {
	const page = { x: 0, y: 0, w: 595.32, h: 841.92 }
	for (let zoom = 0.4; zoom <= 8; zoom += 0.173) {
		for (const ratio of [1, 1.25, 1.5, 3]) {
			const scale = renderScale(zoom, ratio, page, 16_777_216)
			const whole = { x: 0, y: 0, w: Math.ceil(page.w * scale), h: Math.ceil(page.h * scale) }
			for (const tile of zoom > 2 ? tilesFor(page, scale, page) : [null]) {
				const pixels = tile ?? whole
				const shown = shownBox(exactBox(canvasBox({ width: pixels.w, height: pixels.h }, tile, scale)))
				// PDF.js draws point p at pixel p · scale: both ends of the canvas, off by a thousandth of a pixel at most.
				expect(Math.abs(shown.x * scale - pixels.x)).toBeLessThan(0.001)
				expect(Math.abs(shown.y * scale - pixels.y)).toBeLessThan(0.001)
				expect(Math.abs((shown.x + shown.w) * scale - (pixels.x + pixels.w))).toBeLessThan(0.001)
				expect(Math.abs((shown.y + shown.h) * scale - (pixels.y + pixels.h))).toBeLessThan(0.001)
			}
		}
	}
})

test('a canvas is laid out no larger than its page, however finely it was drawn (Safari sizes the page filter by it)', () => {
	expect(exactBox(canvasBox({ width: 3572, height: 5052 }, null, 6))).toMatchObject({ width: '595px', height: '842px' })
})
