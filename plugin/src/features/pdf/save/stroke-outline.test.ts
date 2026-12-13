import { expect, test } from 'bun:test'
import type { StrokeElement } from '@oxidian/drawing/model'
import { pathPolygons, strokeOutline } from './stroke-outline'

test('SVG path data as polygons: every coordinate pair, one polygon per M', () => {
	expect(pathPolygons('M1,2 Q3,4 5,6 7,8 9,10Z M0,0 L1,0 L1,1Z')).toEqual([
		[
			[1, 2],
			[3, 4],
			[5, 6],
			[7, 8],
			[9, 10]
		],
		[
			[0, 0],
			[1, 0],
			[1, 1]
		]
	])
	expect(pathPolygons('')).toEqual([])
	expect(pathPolygons('M-1.5,2e-1 Q3,4 5,6Z')).toEqual([
		[
			[-1.5, 0.2],
			[3, 4],
			[5, 6]
		]
	])
})

test('a stroke’s outline is the drawing engine’s ink around its points, in its own frame', () => {
	const stroke = { id: 's', type: 'stroke', x: 500, y: 500, w: 100, h: 10, points: [[0, 5, 0.5], [50, 5, 0.5], [100, 5, 0.5]], size: 6 } as StrokeElement
	const polygons = strokeOutline(stroke)
	expect(polygons).toHaveLength(1)
	const xs = polygons[0].map((p) => p[0])
	const ys = polygons[0].map((p) => p[1])
	// Around the line from (0, 5) to (100, 5), about half the pen to each side; not moved to x/y.
	expect(Math.min(...xs)).toBeLessThan(1)
	expect(Math.max(...xs)).toBeGreaterThan(99)
	expect(Math.min(...ys)).toBeGreaterThan(5 - 6)
	expect(Math.max(...ys)).toBeLessThan(5 + 6)
	expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(3)
})
