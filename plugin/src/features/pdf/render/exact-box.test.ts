import { expect, test } from 'bun:test'
import { Window as Page } from 'happy-dom'
import { canvasBox, exactBox, placeExactly } from './exact-box'
import { renderScale, tilesFor } from './visible'

/** The screens it's checked on: whole and fractional display scales, and Obsidian at 110%. */
const ratios = [1, 1.1, 1.25, 1.5, 1.75, 2, 3]

/**
 * Where the browser shows an element with these styles: its laid-out box rounded to whole pixels, then transformed.
 * → GOTCHA: whole pixels of the SCREEN (measured in Chromium at each of `ratios`), not CSS ones: rounding to CSS
 *   pixels here passed boxes that were 1.8 px off on a screen at 125%.
 */
function shownBox(style: { left: string; top: string; width: string; height: string; transform: string }, ratio: number) {
	const [left, top, width, height] = [style.left, style.top, style.width, style.height].map(parseFloat)
	const [x, y, across, down] = [...style.transform.matchAll(/-?[\d.]+(?:e-?\d+)?/g)].map(([n]) => Number(n))
	const [x1, y1, x2, y2] = [left, top, left + width, top + height].map((side) => Math.round(side * ratio) / ratio)
	return { x: x + x1 * across, y: y + y1 * down, w: (x2 - x1) * across, h: (y2 - y1) * down }
}

test('a box is shown at exactly its place and size, though the browser rounds what is laid out to whole pixels of the screen', () => {
	// (The first is the review's; laid out by left, top and width it was half a point off at both ends.)
	for (const box of [{ x: 10.5, y: 10.5, w: 49.9, h: 20.1 }, { x: -297.16, y: 865.42, w: 0.6, h: 1.4 }, { x: 0, y: 0, w: 595.32, h: 841.92 }]) {
		for (const ratio of ratios) {
			const shown = shownBox(exactBox(box, ratio), ratio)
			for (const key of ['x', 'y', 'w', 'h'] as const) expect(shown[key]).toBeCloseTo(box[key], 9)
		}
	}
})

test('a box is hardly scaled, so outlines and corners keep their look, and an empty side stays empty', () => {
	const [, across, down] = /scale\(([\d.]+), ([\d.]+)\)/.exec(exactBox({ x: 1, y: 2, w: 80.4, h: 11.5 }, 1).transform)!.map(Number)
	expect(Math.abs(across - 1)).toBeLessThan(0.05)
	expect(Math.abs(down - 1)).toBeLessThan(0.05)
	expect(exactBox({ x: 3, y: 4, w: 0, h: 9 }, 1)).toMatchObject({ width: '0px', height: '9px', transform: 'translate(3px, 4px) scale(1, 1)' })
})

test('a point drawn on a canvas is shown where a mark at that point is, at every zoom, in every tile', () => {
	const page = { x: 0, y: 0, w: 595.32, h: 841.92 }
	for (let zoom = 0.4; zoom <= 8; zoom += 0.173) {
		for (const ratio of ratios) {
			const scale = renderScale(zoom, ratio, page, 16_777_216)
			const whole = { x: 0, y: 0, w: Math.ceil(page.w * scale), h: Math.ceil(page.h * scale) }
			for (const tile of zoom > 2 ? tilesFor(page, scale, page) : [null]) {
				const pixels = tile ?? whole
				const shown = shownBox(exactBox(canvasBox({ width: pixels.w, height: pixels.h }, tile, scale), ratio), ratio)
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
	expect(exactBox(canvasBox({ width: 3572, height: 5052 }, null, 6), 1)).toMatchObject({ width: '595px', height: '842px' })
})

test('boxes are placed again when the screen’s ratio changes, until none are left', () => {
	// (A window of its own: the one the test files share may be watched already.)
	const view = new Page() as unknown as { document: Document; matchMedia: unknown }
	const doc = view.document
	const asked: string[] = []
	let changed: (() => void) | null = null
	const ratioIs = (ratio: number) => Object.defineProperty(view, 'devicePixelRatio', { configurable: true, value: ratio })
	view.matchMedia = (query: string) => {
		asked.push(query)
		return { addEventListener: (_type: string, listener: () => void) => (changed = listener) }
	}
	/** The ratio changes, and the listener for it (which hears one change) runs. */
	const changeTo = (ratio: number) => {
		ratioIs(ratio)
		const listener = changed
		changed = null
		listener?.()
	}
	ratioIs(1)
	const box = { x: 10.5, y: 10.5, w: 9.8, h: 12.6 }
	const mark = placeExactly(doc.body.appendChild(doc.createElement('div')), box)
	placeExactly(doc.body.appendChild(doc.createElement('div')), box).remove()
	// (One listener for the window, however many boxes.)
	expect([mark.style.width, asked]).toEqual(['10px', ['(resolution: 1dppx)']])
	for (const ratio of [1.25, 1.5]) {
		changeTo(ratio)
		const shown = shownBox(mark.style, ratio)
		for (const key of ['x', 'y', 'w', 'h'] as const) expect(shown[key]).toBeCloseTo(box[key], 9)
	}
	expect(asked).toEqual(['(resolution: 1dppx)', '(resolution: 1.25dppx)', '(resolution: 1.5dppx)'])

	// Its view closed: the next change is the last one heard, until a box is placed again.
	mark.remove()
	changeTo(1)
	expect(changed).toBeNull()
	placeExactly(doc.createElement('div'), box)
	expect(changed).not.toBeNull()
})
