import { expect, test } from 'bun:test'
import type { StrokeElement } from '@oxidian/drawing/model'
import { pathPolygons, strokeOutline, strokeShades } from './stroke-outline'

test('a stroke drawn in layers gives them; a plain or highlighter one gives none', () => {
	const stroke = { id: 's', type: 'stroke', x: 0, y: 0, w: 40, h: 0, points: Array.from({ length: 21 }, (_, i) => [i * 2, 0, i / 20]), size: 4, pressure: true, widthBy: [] } as unknown as StrokeElement
	expect(strokeShades(stroke)).toBeNull()
	expect(strokeShades({ ...stroke, brush: 'pencil', fadeBy: 'pressure', highlighter: true })).toBeNull()
	const reach = (polygons: [number, number][][]) => Math.min(...polygons.flat().map(([x]) => x))
	const fading = strokeShades({ ...stroke, fadeBy: 'pressure' })!
	expect(fading).toHaveLength(10)
	// Each darker layer begins further along, where the pen pressed harder.
	for (let i = 1; i < 10; i++) expect(reach(fading[i].outline)).toBeGreaterThan(reach(fading[i - 1].outline))
	const [edge, middle] = strokeShades({ ...stroke, brush: 'pencil' })!
	expect(edge.opacity).toBeLessThan(0.5)
	expect(middle.opacity).toBeGreaterThan(edge.opacity)
})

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
