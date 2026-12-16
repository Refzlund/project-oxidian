import { describe, expect, test } from 'bun:test'
import { selectedByBox, touchedBy } from './marquee'
import type { BoxElement, CommentElement, PathElement, StrokeElement } from './model'

const box = { x: 100, y: 100, w: 100, h: 100 }
const shape = (x: number, y: number, over: Partial<BoxElement> = {}): BoxElement => ({ id: 's', type: 'rectangle', x, y, w: 50, h: 50, ...over })
/** A line through these points, its box spanning them, as the editor keeps it. */
function line(points: [number, number][]): PathElement {
	const xs = points.map((q) => q[0])
	const ys = points.map((q) => q[1])
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	return { id: 'l', type: 'line', x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points: points.map(([px, py]) => [px - x, py - y] as [number, number]) }
}
const stroke = (points: [number, number][], angle?: number): StrokeElement => ({
	id: 'p',
	type: 'stroke',
	x: 0,
	y: 0,
	w: 300,
	h: 300,
	points: points.map(([x, y]) => [x, y, 0.5] as [number, number, number]),
	size: 4,
	...(angle ? { angle } : {})
})

describe('the selection box', () => {
	test('selects shapes and text it only partly covers', () => {
		expect(touchedBy(box, shape(180, 180))).toBe(true)
		expect(touchedBy(box, shape(180, 180, { type: 'text' }))).toBe(true)
		expect(touchedBy(box, shape(120, 120))).toBe(true)
		expect(touchedBy(box, shape(260, 260))).toBe(false)
	})

	test('selects a pen stroke that reaches into it, not one whose box merely overlaps', () => {
		// An L: down the left of the box, then along under it... and one stretch crossing into it.
		expect(touchedBy(box, stroke([[50, 50], [50, 150], [150, 150]]))).toBe(true)
		// Round the box's corner without entering it: its bounding box overlaps, the stroke doesn't.
		expect(touchedBy(box, stroke([[50, 50], [50, 250], [250, 250]]))).toBe(false)
	})

	test('selects a line passing straight through it, though no point of it is inside', () => {
		expect(touchedBy(box, line([[0, 150], [300, 150]]))).toBe(true)
		// A diagonal whose bounding box covers the box, the line itself missing it.
		expect(touchedBy(box, line([[0, 90], [90, 0]]))).toBe(false)
		expect(touchedBy(box, line([[0, 300], [300, 0]]))).toBe(true)
	})

	test('a turned stroke counts where it is drawn', () => {
		// Drawn level through the middle of its 300×300 box (y 150), then turned 90° about its centre: upright at x 150.
		const upright = stroke([[0, 150], [300, 150]], 90)
		expect(touchedBy({ x: 140, y: 0, w: 20, h: 20 }, upright)).toBe(true)
		expect(touchedBy({ x: 0, y: 140, w: 20, h: 20 }, upright)).toBe(false)
	})

	test('frames only when wholly inside (a box dragged within a frame mustn’t pick the frame)', () => {
		expect(touchedBy(box, shape(110, 110, { type: 'frame', w: 20, h: 20 }))).toBe(true)
		expect(touchedBy(box, shape(50, 50, { type: 'frame', w: 300, h: 300 }))).toBe(false)
	})
})

describe('comment pins and the selection box', () => {
	test("a box over a pin doesn't select it, on a shape or on the canvas", () => {
		const pin: CommentElement = { id: 'pz81q0ad', type: 'comment', x: 150, y: 150, w: 0, h: 0, thread: 'k3a9x2m1' }
		expect(touchedBy(box, pin)).toBe(false)
		expect(touchedBy(box, { ...pin, on: { id: 's', fx: 0.5, fy: 0.5 } })).toBe(false)
		// (The shape under it still is.)
		expect(touchedBy(box, shape(130, 130))).toBe(true)
	})
})

describe('the selection box in contain mode', () => {
	test('a line crossing the box is touched but not contained', () => {
		const crossing = line([[0, 150], [300, 150]])
		expect(selectedByBox(box, crossing, 'touch')).toBe(true)
		expect(selectedByBox(box, crossing, 'contain')).toBe(false)
		// Wholly inside: every point of it in the box.
		expect(selectedByBox(box, line([[110, 150], [190, 150]]), 'contain')).toBe(true)
	})

	test('a shape partly covered is touched but not contained; one wholly inside is both', () => {
		expect(selectedByBox(box, shape(180, 180), 'touch')).toBe(true)
		expect(selectedByBox(box, shape(180, 180), 'contain')).toBe(false)
		expect(selectedByBox(box, shape(120, 120), 'contain')).toBe(true)
	})

	test('a turned shape is contained by its turned bounds, not its kept box', () => {
		// 110×20 about (150, 150): flat it runs 95–205 (out); turned 45° it reaches 150 ± 45.96 both ways (in).
		expect(selectedByBox(box, shape(95, 140, { w: 110, h: 20 }), 'contain')).toBe(false)
		expect(selectedByBox(box, shape(95, 140, { w: 110, h: 20, angle: 45 }), 'contain')).toBe(true)
		// 90×90 about (150, 150): flat it fits (105–195); turned 45° its corners reach 150 ± 63.6 (out).
		expect(selectedByBox(box, shape(105, 105, { w: 90, h: 90 }), 'contain')).toBe(true)
		expect(selectedByBox(box, shape(105, 105, { w: 90, h: 90, angle: 45 }), 'contain')).toBe(false)
	})

	test('a turned stroke is contained where it is drawn, not where its points are kept', () => {
		const upright = stroke([[150, 120], [150, 180]], 90)
		// Kept points (150,120)…(150,180) would be inside; turned about (150,150) they lie along y 150, x 120…180.
		expect(selectedByBox({ x: 115, y: 145, w: 70, h: 10 }, upright, 'contain')).toBe(true)
		expect(selectedByBox({ x: 145, y: 115, w: 10, h: 70 }, upright, 'contain')).toBe(false)
	})

	test('frames and pins behave alike in both modes', () => {
		expect(selectedByBox(box, shape(110, 110, { type: 'frame', w: 20, h: 20 }), 'contain')).toBe(true)
		expect(selectedByBox(box, shape(180, 180, { type: 'frame' }), 'touch')).toBe(false)
		const pin: CommentElement = { id: 'pz81q0ad', type: 'comment', x: 150, y: 150, w: 0, h: 0, thread: 'k3a9x2m1' }
		// (A pin has no points: "all of none inside" mustn't select it.)
		expect(selectedByBox(box, pin, 'contain')).toBe(false)
	})
})
