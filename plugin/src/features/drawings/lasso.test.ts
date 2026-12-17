import { describe, expect, test } from 'bun:test'
import type { Point } from './geometry'
import { insidePolygon, lassoSelects, simplifyLasso } from './lasso'
import type { BoxElement, CommentElement, PathElement } from './model'

const pts = (list: [number, number][]): Point[] => list.map(([x, y]) => ({ x, y }))
const shape = (x: number, y: number, over: Partial<BoxElement> = {}): BoxElement => ({ id: 's', type: 'rectangle', x, y, w: 50, h: 50, ...over })
/** A line through these points, its box spanning them, as the editor keeps it. */
function line(points: [number, number][], over: Partial<PathElement> = {}): PathElement {
	const xs = points.map((q) => q[0])
	const ys = points.map((q) => q[1])
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	return { id: 'l', type: 'line', x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points: points.map(([px, py]) => [px - x, py - y] as [number, number]), ...over }
}

// A U: a bar along the top (y 0–100) and two arms down to y 300, the notch between them x 100–200, y 100–300.
const u = pts([[0, 0], [300, 0], [300, 300], [200, 300], [200, 100], [100, 100], [100, 300], [0, 300]])
// A diamond with its tips 100 from (100, 100).
const diamond = pts([[0, 100], [100, 0], [200, 100], [100, 200]])

describe('the lasso', () => {
	test('a shape in a concave lasso’s notch is not selected, one in an arm is', () => {
		const inNotch = shape(120, 150)
		expect(lassoSelects(u, inNotch, 'contain')).toBe(false)
		expect(lassoSelects(u, inNotch, 'touch')).toBe(false)
		const inArm = shape(20, 150)
		expect(lassoSelects(u, inArm, 'contain')).toBe(true)
		expect(lassoSelects(u, inArm, 'touch')).toBe(true)
	})

	test('a shape half in the lasso is touched, not contained', () => {
		// Corners (80, 150) and (80, 200) are in the left arm; (130, …) in the notch.
		const straddling = shape(80, 150)
		expect(lassoSelects(u, straddling, 'touch')).toBe(true)
		expect(lassoSelects(u, straddling, 'contain')).toBe(false)
	})

	test('a line the lasso cuts across is touched through the crossing, though no point of it is inside', () => {
		const across = line([[-50, 50], [350, 50]])
		expect(lassoSelects(u, across, 'touch')).toBe(true)
		expect(lassoSelects(u, across, 'contain')).toBe(false)
		// Down the middle of the notch: no point inside, nothing crossed.
		expect(lassoSelects(u, line([[150, 150], [150, 250]]), 'touch')).toBe(false)
	})

	test('a closed line counts its closing edge; an open one doesn’t', () => {
		// A hook below and right of the U, its only crossing the edge back to its start.
		const hook: [number, number][] = [[250, 320], [350, 320], [350, 250]]
		// Open: (250,320)→(350,320)→(350,250), all below or right of the U, crossing nothing.
		expect(lassoSelects(u, line(hook), 'touch')).toBe(false)
		// Closed: (350, 250) back to (250, 320) cuts the U's right side x 300 at y 285.
		expect(lassoSelects(u, line(hook, { closed: true }), 'touch')).toBe(true)
	})

	test('an ellipse is judged by its outline, not its box’s corners', () => {
		// Radius 60: its outline reaches |dx| + |dy| ≤ 84.9 (inside the diamond); its box corners 120 (outside).
		expect(lassoSelects(diamond, shape(40, 40, { type: 'ellipse', w: 120, h: 120 }), 'contain')).toBe(true)
		// Radius 75: 106.1 at 45°, past the diamond's edge.
		expect(lassoSelects(diamond, shape(25, 25, { type: 'ellipse', w: 150, h: 150 }), 'contain')).toBe(false)
		// A rectangle of the first ellipse's box: its corners stick out.
		expect(lassoSelects(diamond, shape(40, 40, { w: 120, h: 120 }), 'contain')).toBe(false)
	})

	test('a turned shape is judged by its turned corners', () => {
		// 150×20 about (100, 100): flat its corners reach |dx| + |dy| = 75 + 10 = 85 (in); turned 45° a corner
		// reaches 45.96 + 60.1 = 106.1 (out).
		expect(lassoSelects(diamond, shape(25, 90, { w: 150, h: 20 }), 'contain')).toBe(true)
		expect(lassoSelects(diamond, shape(25, 90, { w: 150, h: 20, angle: 45 }), 'contain')).toBe(false)
	})

	test('a lasso drawn wholly inside a big shape does not select it', () => {
		expect(lassoSelects(u, shape(-10, -10, { w: 400, h: 400 }), 'touch')).toBe(false)
	})

	test('frames always need to be wholly inside; pins are never selected', () => {
		const frame = shape(80, 150, { type: 'frame' })
		expect(lassoSelects(u, frame, 'touch')).toBe(false)
		expect(lassoSelects(u, shape(20, 150, { type: 'frame' }), 'touch')).toBe(true)
		const pin: CommentElement = { id: 'pz81q0ad', type: 'comment', x: 50, y: 50, w: 0, h: 0, thread: 'k3a9x2m1' }
		expect(lassoSelects(u, pin, 'touch')).toBe(false)
		expect(lassoSelects(u, pin, 'contain')).toBe(false)
	})

	test('fewer than three points encloses nothing', () => {
		expect(lassoSelects(pts([[0, 0], [300, 300]]), shape(100, 100), 'touch')).toBe(false)
	})
})

describe('inside a polygon, by the even-odd rule', () => {
	test('a loop over itself leaves the overlap out', () => {
		// A square walked twice round: every point inside is crossed an even number of times.
		const twice = pts([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0], [100, 0], [100, 100], [0, 100]])
		expect(insidePolygon(twice, { x: 50, y: 50 })).toBe(false)
		expect(insidePolygon(pts([[0, 0], [100, 0], [100, 100], [0, 100]]), { x: 50, y: 50 })).toBe(true)
		expect(insidePolygon(u, { x: 150, y: 200 })).toBe(false)
		expect(insidePolygon(u, { x: 150, y: 50 })).toBe(true)
	})
})

describe('simplifying the lasso', () => {
	test('drops points closer than the step to the last one kept, leaving its input alone', () => {
		const path = pts([[0, 0], [1, 0], [3, 0], [3, 4], [4, 4], [10, 4]])
		expect(simplifyLasso(path, 3)).toEqual(pts([[0, 0], [3, 0], [3, 4], [10, 4]]))
		expect(path).toHaveLength(6)
		expect(simplifyLasso(path, 0)).toEqual(path)
	})
})
