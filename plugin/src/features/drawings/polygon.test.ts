import { describe, expect, test } from 'bun:test'
import { hits } from './geometry'
import type { PathElement } from './model'
import { closedPathD, closePath, openPath, polygonHits } from './polygon'

/** A line through absolute `points`, as the editor keeps it (relative to its box). */
function line(points: [number, number][], over: Partial<PathElement> = {}): PathElement {
	const xs = points.map((p) => p[0])
	const ys = points.map((p) => p[1])
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	return { id: 'l', type: 'line', x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points: points.map(([px, py]) => [px - x, py - y]), ...over }
}

/** A closed 100 × 100 square from (0, 0). */
const square = () => line([[0, 0], [100, 0], [100, 100], [0, 100]], { closed: true })

describe('closing a line', () => {
	test('drops a last point drawn back onto the first, and everything that needs ends', () => {
		const open = line([[0, 0], [100, 0], [100, 100], [0.5, 0.5]], {
			type: 'arrow',
			start: { id: 'a' },
			end: { id: 'b', at: [0, 0.5] },
			startHead: 'circle',
			endHead: 'arrow',
			route: 'elbow',
			avoid: true,
			jump: true,
			strokeWidth: 3
		})
		const closed = closePath(open)
		expect(closed.closed).toBe(true)
		expect(closed.points).toEqual([[0, 0], [100, 0], [100, 100]])
		expect([closed.x, closed.y, closed.w, closed.h]).toEqual([0, 0, 100, 100])
		// (`avoid` too: kept, the polygon would be routed round shapes and lose its corner handles.)
		for (const key of ['start', 'end', 'startHead', 'endHead', 'route', 'avoid', 'jump']) expect(key in closed).toBe(false)
		// Its look stays.
		expect(closed.strokeWidth).toBe(3)
		expect(closed.type).toBe('arrow')
	})

	test('a last point more than a unit away is a corner of its own', () => {
		const closed = closePath(line([[10, 10], [110, 10], [60, 90], [12, 10]]))
		expect(closed.points).toEqual([[0, 0], [100, 0], [50, 80], [2, 0]])
		expect([closed.x, closed.y]).toEqual([10, 10])
	})

	test('fewer than three different corners, or closed already: the same line', () => {
		const two = line([[0, 0], [100, 0]])
		expect(closePath(two)).toBe(two)
		// Back onto its start: two corners left.
		const back = line([[0, 0], [100, 0], [0, 0.4]])
		expect(closePath(back)).toBe(back)
		const repeated = line([[0, 0], [100, 0], [100, 0], [0, 0]])
		expect(closePath(repeated)).toBe(repeated)
		const done = square()
		expect(closePath(done)).toBe(done)
	})

	test('opening it again keeps the outline: the first point comes back at the end', () => {
		const open = openPath(square())
		expect('closed' in open).toBe(false)
		expect(open.points).toEqual([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]])
		const already = line([[0, 0], [100, 0]])
		expect(openPath(already)).toBe(already)
	})
})

describe('drawing a polygon', () => {
	test('M to the first point, L to the rest, Z back', () => {
		expect(closedPathD([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBe('M0,0 L10,0 L10,10 Z')
		expect(closedPathD([])).toBe('')
	})
})

describe('picking a polygon', () => {
	test('inside only when filled; near an edge either way', () => {
		expect(polygonHits(square(), { x: 50, y: 50 }, 6, true)).toBe(true)
		expect(polygonHits(square(), { x: 50, y: 50 }, 6, false)).toBe(false)
		expect(polygonHits(square(), { x: 50, y: 3 }, 6, false)).toBe(true)
		expect(polygonHits(square(), { x: 150, y: 50 }, 6, true)).toBe(false)
	})

	test('the closing edge counts, which an open line through the same points lacks', () => {
		expect(polygonHits(square(), { x: 2, y: 50 })).toBe(true)
		const { closed: _closed, ...asLine } = square()
		expect(hits(asLine, { x: 2, y: 50 })).toBe(false)
	})

	test('even-odd: the notch of a C is outside it', () => {
		const c = line([[0, 0], [100, 0], [100, 100], [0, 100], [0, 80], [80, 80], [80, 20], [0, 20]], { closed: true })
		expect(polygonHits(c, { x: 40, y: 50 }, 6, true)).toBe(false)
		expect(polygonHits(c, { x: 90, y: 50 }, 6, true)).toBe(true)
	})

	test('turned about its centre', () => {
		const turned = line([[0, 0], [100, 0], [100, 50], [0, 50]], { closed: true, angle: 90 })
		// Turned a quarter, the 100×50 box covers x 25–75, y −25–75.
		expect(polygonHits(turned, { x: 50, y: -20 }, 1, true)).toBe(true)
		expect(polygonHits(turned, { x: 5, y: 25 }, 1, true)).toBe(false)
		expect(polygonHits({ ...turned, angle: 0 }, { x: 5, y: 25 }, 1, true)).toBe(true)
	})
})
