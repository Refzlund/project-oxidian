import { describe, expect, test } from 'bun:test'
import { contourSegments, gridSize, joinSegments, segmentsExtent, maxGridCells, regionArea, regionShapes, sampleGrid, type PlaneFunction } from './implicit'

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

describe('plateaus: a field that is exactly 0 over an area', () => {
	test('MAX($x, 0) <= 0 shades the half where it is 0, and < shades nothing', () => {
		const g: PlaneFunction = (x) => Math.max(x, 0)
		const grid = sampleGrid(g, view, view, 80, 80)
		expect(regionArea(regionShapes(grid, '<='))).toBeCloseTo(32, 9)
		expect(regionArea(regionShapes(grid, '<'))).toBe(0)
	})

	test('$x <= $x shades everything; $x < $x nothing', () => {
		const same: PlaneFunction = (x) => x - x
		const grid = sampleGrid(same, view, view, 20, 20)
		expect(regionArea(regionShapes(grid, '<='))).toBeCloseTo(64, 9)
		expect(regionArea(regionShapes(grid, '>'))).toBe(0)
	})

	test('FLOOR($x) >= FLOOR($y) shades more than >', () => {
		const floors: PlaneFunction = (x, y) => Math.floor(x) - Math.floor(y)
		const grid = sampleGrid(floors, view, view, 64, 64)
		expect(regionArea(regionShapes(grid, '>='))).toBeGreaterThan(regionArea(regionShapes(grid, '>')) + 4)
	})
})

describe('crossings inside a cell', () => {
	test('every sign change of a smooth field is found, even where the curve bends within a cell', () => {
		const wave: PlaneFunction = (x, y) => Math.sin(3 * x) * Math.cos(3 * y) - 0.2
		// (At this grid the straight-line crossing misses the 0.5 check on 140 edges, which halving recovers.)
		const grid = sampleGrid(wave, [-10, 10], [-10, 10], 133, 100)
		// Expected from the grid alone: a cell with two sign changes on its edges holds one segment, four hold two.
		let expected = 0
		const at = (i: number, j: number) => {
			const v = grid.values[j * (grid.cols + 1) + i]
			return v === 0 ? Number.MIN_VALUE : v
		}
		for (let j = 0; j < grid.rows; j++) {
			for (let i = 0; i < grid.cols; i++) {
				const corners = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]
				const changes = corners.filter((v, k) => v > 0 !== corners[(k + 1) % 4] > 0).length
				expected += changes / 2
			}
		}
		expect(contourSegments(wave, grid)).toHaveLength(expected)
	})

	test('no segment has length 0, as at a corner that alone touches 0', () => {
		// -($x^2 + $y^2) is 0 only at the origin, a grid corner: each cell around it would cut it off with a point.
		const peak: PlaneFunction = (x, y) => -(x * x + y * y)
		expect(contourSegments(peak, sampleGrid(peak, view, view, 16, 16))).toEqual([])
	})
})

describe('a saddle, shaded and drawn alike', () => {
	// One cell, corners +, −, +, − with a negative centre: the negative corners are joined through it.
	const hyperbola: PlaneFunction = (x, y) => x * y - 0.01
	const cell = sampleGrid(hyperbola, [-1 / 3, 1 / 3], [-1 / 3, 1 / 3], 1, 1)

	test('the inside joined through the middle is one shape; the other side is two corners', () => {
		expect(regionShapes(cell, '<').polygons).toHaveLength(1)
		expect(regionShapes(cell, '>').polygons).toHaveLength(2)
	})

	test("the edge cuts off the two corners that aren't joined", () => {
		const segments = contourSegments(hyperbola, cell)
		expect(segments).toHaveLength(2)
		// Each segment stays in one quadrant: it cuts off a positive corner (bottom left or top right).
		for (const [a, b] of segments) expect(Math.sign(a.x)).toBe(Math.sign(b.x))
	})
})

describe('many segments', () => {
	test("the lines' extent is found without spreading every point into one call (which overflows past ~500,000)", () => {
		const segments = Array.from({ length: 600_000 }, (_, k) => [{ x: k, y: 0 }, { x: -k, y: 1 }] as const)
		expect(segmentsExtent(segments)).toBe(599_999)
	})
})
