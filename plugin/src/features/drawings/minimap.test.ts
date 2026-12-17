import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from './model'
import { boxesPath, cameraCentredOn, cameraPannedBy, contentOf, minimapFit, minimapShapes, toMap, toWorld, viewOf } from './minimap'

/** A rectangle (or another box type) at x, y of w × h. */
const box = (id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}) =>
	({ id, type: 'rectangle', x, y, w, h, ...extra }) as DrawingElement

/** A comment's pin at x, y: never a shape. */
const pin = (id: string, x: number, y: number) => ({ id, type: 'comment', x, y, w: 0, h: 0, thread: 't' }) as DrawingElement

const map = { w: 200, h: 140 }

describe('fitting the map', () => {
	test('content holding the view: fitted by its wider side, centred, padding kept', () => {
		// Room 180 × 120: 1000 wide sets 0.18 (500 tall would allow 0.24); 90 tall, centred in 140.
		const fit = minimapFit({ x: 0, y: 0, w: 1000, h: 500 }, { x: 200, y: 100, w: 400, h: 300 }, map, 10)
		expect(fit.scale).toBeCloseTo(0.18)
		expect(fit.offset.x).toBeCloseTo(10)
		expect(fit.offset.y).toBeCloseTo(25)
	})

	test('a view away from the content: both are on the map', () => {
		// Their union is 400 × 100 from the origin: 180 / 400 = 0.45.
		const fit = minimapFit({ x: 0, y: 0, w: 100, h: 100 }, { x: 300, y: 0, w: 100, h: 100 }, map, 10)
		expect(fit.scale).toBeCloseTo(0.45)
		expect(toMap({ x: 0, y: 0 }, fit).x).toBeCloseTo(10)
		expect(toMap({ x: 400, y: 0 }, fit).x).toBeCloseTo(190)
		expect(fit.offset.y).toBeCloseTo((140 - 45) / 2)
	})

	test('an empty drawing fits the view alone', () => {
		const fit = minimapFit(null, { x: -50, y: -50, w: 120, h: 120 }, map, 10)
		expect(fit.scale).toBeCloseTo(1)
		expect(toMap({ x: -50, y: -50 }, fit)).toEqual({ x: 40, y: 10 })
	})

	test('a flat union (a level line) is fitted by its other side, never by an infinite or zero scale', () => {
		const fit = minimapFit({ x: 0, y: 0, w: 360, h: 0 }, { x: 0, y: 0, w: 360, h: 0 }, map, 10)
		expect(fit.scale).toBeCloseTo(0.5)
	})

	test('a point taken to the map and back is where it was', () => {
		const fit = minimapFit({ x: -300, y: 40, w: 900, h: 700 }, { x: 0, y: 0, w: 640, h: 480 }, map, 8)
		const back = toWorld(toMap({ x: 123.5, y: -77 }, fit), fit)
		expect(back.x).toBeCloseTo(123.5)
		expect(back.y).toBeCloseTo(-77)
	})
})

describe('the view and the content', () => {
	test('the view is the editor through the camera', () => {
		expect(viewOf({ x: -200, y: 100, zoom: 2 }, { w: 800, h: 600 })).toEqual({ x: 100, y: -50, w: 400, h: 300 })
	})

	test('the content leaves comment pins out', () => {
		expect(contentOf([box('a', 0, 0, 10, 10), pin('p', 500, 500)])).toEqual({ x: 0, y: 0, w: 10, h: 10 })
		expect(contentOf([pin('p', 500, 500)])).toBeNull()
	})

	test('shapes: each element’s bounds on the map, frames marked, pins left out, at least a pixel across', () => {
		const fit = { scale: 0.1, offset: { x: 5, y: 5 } }
		const shapes = minimapShapes([box('a', 100, 200, 300, 4), box('f', 0, 0, 50, 50, { type: 'frame', name: 'F' }), pin('p', 0, 0)], fit)
		expect(shapes).toEqual([
			{ id: 'a', frame: false, x: 15, y: 25, w: 30, h: 1 },
			{ id: 'f', frame: true, x: 5, y: 5, w: 5, h: 5 }
		])
	})

	test('boxes as one path', () => {
		expect(boxesPath([{ x: 1, y: 2, w: 3.04, h: 4 }, { x: 0, y: 0, w: 1, h: 1 }])).toBe('M1 2h3v4h-3ZM0 0h1v1h-1Z')
	})
})

describe('moving the camera', () => {
	test('centring on a point puts it in the middle of the editor, zoom kept', () => {
		const camera = cameraCentredOn({ x: 100, y: 50 }, { x: 0, y: 0, zoom: 2 }, { w: 800, h: 600 })
		expect(camera).toEqual({ x: 200, y: 200, zoom: 2 })
		// (Through it, the point is at the middle of the screen.)
		expect(100 * camera.zoom + camera.x).toBe(400)
		expect(50 * camera.zoom + camera.y).toBe(300)
	})

	test('panning by views: a quarter of the view right moves the world a quarter of the editor left', () => {
		expect(cameraPannedBy({ x: 10, y: 20, zoom: 3 }, { w: 400, h: 300 }, 0.25, -1)).toEqual({ x: -90, y: 320, zoom: 3 })
	})
})
