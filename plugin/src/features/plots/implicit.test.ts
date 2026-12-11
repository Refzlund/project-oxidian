import { describe, expect, test } from 'bun:test'
import { contourSegments, gridSize, joinSegments, maxGridCells, regionArea, regionShapes, sampleGrid, type PlaneFunction } from './implicit'

const circle: PlaneFunction = (x, y) => x * x + y * y - 4
const view = [-4, 4] as const

describe('contourSegments', () => {
	test('a circle: every segment end lies on it, all the way round', () => {
		const grid = sampleGrid(circle, view, view, 160, 160)
		const segments = contourSegments(circle, grid)
		expect(segments.length).toBeGreaterThan(100)
		for (const [a, b] of segments) {
			expect(Math.hypot(a.x, a.y)).toBeCloseTo(2, 2)
			expect(Math.hypot(b.x, b.y)).toBeCloseTo(2, 2)
		}
		const length = segments.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0)
		expect(length).toBeCloseTo(4 * Math.PI, 1)
	})

	test('a line ($y = 2*$x + 1) is drawn exactly', () => {
		const line: PlaneFunction = (x, y) => y - (2 * x + 1)
		const segments = contourSegments(line, sampleGrid(line, view, view, 41, 37))
		for (const [a, b] of segments) {
			expect(a.y).toBeCloseTo(2 * a.x + 1, 9)
			expect(b.y).toBeCloseTo(2 * b.x + 1, 9)
		}
		expect(segments.length).toBeGreaterThan(10)
	})

	test("a pole's sign change is no curve: TAN($x) = $y draws nothing along x = π/2", () => {
		const tan: PlaneFunction = (x, y) => Math.tan(x) - y
		const segments = contourSegments(tan, sampleGrid(tan, [0.5, 2.5], [-3, 3], 50, 60))
		// Segments near the asymptote are steep but end on the curve; none spans it.
		for (const [a, b] of segments) {
			expect(Math.min(a.x, b.x) < Math.PI / 2 && Math.max(a.x, b.x) > Math.PI / 2).toBe(false)
			expect(Math.abs(Math.tan(a.x) - a.y)).toBeLessThan(0.5)
		}
	})

	test('cells without a value are left out', () => {
		const half: PlaneFunction = (x, y) => (x < 0 ? null : circle(x, y))
		const segments = contourSegments(half, sampleGrid(half, view, view, 80, 80))
		for (const [a] of segments) expect(a.x).toBeGreaterThanOrEqual(0)
	})
})

describe('regionShapes', () => {
	test("a disc's area: π·2² of the 8 × 8 shown, 19.6 %", () => {
		const region = regionShapes(sampleGrid(circle, view, view, 160, 160), '<=')
		expect(regionArea(region) / 64).toBeCloseTo((Math.PI * 4) / 64, 3)
		expect(region.rects.length).toBeGreaterThan(0)
	})

	test('the outside of a disc, and a half-plane under a line', () => {
		expect(regionArea(regionShapes(sampleGrid(circle, view, view, 160, 160), '>')) / 64).toBeCloseTo(1 - (Math.PI * 4) / 64, 3)
		// y < x on [-4, 4]²: exactly half.
		const below: PlaneFunction = (x, y) => y - x
		expect(regionArea(regionShapes(sampleGrid(below, view, view, 33, 21), '<')) / 64).toBeCloseTo(0.5, 9)
	})
})

describe('gridSize', () => {
	test('about a cell per 3 px, within the budget shared by every curve', () => {
		expect(gridSize(600, 300, 1)).toEqual({ cols: 200, rows: 100 })
		const shared = gridSize(1200, 900, 4)
		expect(shared.cols * shared.rows * 4).toBeLessThanOrEqual(maxGridCells)
	})
})

describe('joinSegments', () => {
	test("a circle's segments join into one closed line", () => {
		const lines = joinSegments(contourSegments(circle, sampleGrid(circle, view, view, 64, 64)))
		expect(lines).toHaveLength(1)
		const line = lines[0]
		expect(line[0].x).toBeCloseTo(line[line.length - 1].x, 9)
		expect(line[0].y).toBeCloseTo(line[line.length - 1].y, 9)
	})

	test('two separate curves stay two lines', () => {
		const two: PlaneFunction = (x, y) => (x * x - 4) * 1 + 0 * y
		expect(joinSegments(contourSegments(two, sampleGrid(two, view, view, 30, 30)))).toHaveLength(2)
	})
})

describe('saddles', () => {
	test("a saddle cell joins each hyperbola branch's own crossings, never across", () => {
		// $x*$y = 0.01: the middle cell of a 3 × 3 grid has corners +, −, +, − and a negative centre.
		const hyperbola: PlaneFunction = (x, y) => x * y - 0.01
		const segments = contourSegments(hyperbola, sampleGrid(hyperbola, [-1, 1], [-1, 1], 3, 3))
		expect(segments.length).toBeGreaterThan(0)
		for (const [a, b] of segments) expect(Math.sign(a.x)).toBe(Math.sign(b.x))
	})
})
