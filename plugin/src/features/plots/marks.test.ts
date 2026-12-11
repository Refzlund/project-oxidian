import { describe, expect, test } from 'bun:test'
import { findExtremes, findIntersections, findZeros, plotMarks } from './marks'

describe('findZeros', () => {
	test('x^2 - 2 is zero at ±√2', () => {
		const zeros = findZeros((x) => x * x - 2, [-5, 5])
		expect(zeros).toHaveLength(2)
		expect(zeros[0]).toBeCloseTo(-1.41421356, 8)
		expect(zeros[1]).toBeCloseTo(1.41421356, 8)
	})

	test('a pole changes sign but is not a zero', () => {
		expect(findZeros((x) => (x === 0 ? null : 1 / x), [-5, 5])).toEqual([])
		const tanZeros = findZeros(Math.tan, [-5, 5])
		expect(tanZeros.map((z) => Math.round(z * 1e6) / 1e6)).toEqual([-Math.PI, 0, Math.PI].map((z) => Math.round(z * 1e6) / 1e6))
	})

	test('a zero on a sample counts once', () => {
		expect(findZeros((x) => x, [-1, 1])).toEqual([0])
	})
})

describe('findExtremes', () => {
	test('the maximum and minimum of a cubic', () => {
		const extremes = findExtremes((x) => x ** 3 - 3 * x, [-3, 3])
		expect(extremes.map((e) => e.kind)).toEqual(['maximum', 'minimum'])
		expect(extremes[0].x).toBeCloseTo(-1, 6)
		expect(extremes[0].y).toBeCloseTo(2, 10)
		expect(extremes[1].x).toBeCloseTo(1, 6)
		expect(extremes[1].y).toBeCloseTo(-2, 10)
	})

	test('a pole is not a maximum', () => {
		expect(findExtremes((x) => 1 / (x - 0.00031) ** 2, [-1, 1])).toEqual([])
	})

	test('the ends of the range are not extremes', () => {
		expect(findExtremes((x) => x, [-1, 1])).toEqual([])
	})
})

describe('findIntersections', () => {
	test('where a line crosses a parabola', () => {
		const points = findIntersections((x) => x * x, (x) => x + 2, [-5, 5])
		expect(points.map((p) => p.x)).toEqual([expect.closeTo(-1, 8), expect.closeTo(2, 8)])
		expect(points[1].y).toBeCloseTo(4, 8)
	})
})

describe('plotMarks', () => {
	test('marks zeros (touching ones too), extremes and intersections on y = … curves only', () => {
		const marks = plotMarks([(x) => x * x - 2, null, (x) => (x - 1) ** 2], ['zeros', 'extremes', 'intersections'], [-5, 5])
		const zeros = marks.filter((m) => m.kind === 'zero')
		expect(zeros.map((m) => [m.curve, Math.round(m.x * 1e6) / 1e6])).toEqual([
			[0, -1.414214],
			[0, 1.414214],
			[2, 1]
		])
		expect(marks.filter((m) => m.kind === 'minimum').map((m) => m.curve)).toEqual([0, 2])
		const crossings = marks.filter((m) => m.kind === 'intersection')
		expect(crossings).toHaveLength(1)
		expect(crossings[0]).toMatchObject({ curve: 0, other: 2, x: expect.closeTo(1.5, 8), y: expect.closeTo(0.25, 8) })
	})

	test('nothing asked, nothing marked', () => {
		expect(plotMarks([(x) => x], [], [-1, 1])).toEqual([])
	})
})

describe('stretches where a curve is 0', () => {
	test('a curve that is 0 throughout has no zero marks', () => {
		expect(findZeros(() => 0, [-5, 5])).toEqual([])
		expect(plotMarks([() => 0], ['zeros', 'extremes'], [-5, 5])).toEqual([])
	})

	test('FLOOR is 0 on [0, 1): no marks there', () => {
		expect(findZeros(Math.floor, [-2.5, 2.5])).toEqual([])
	})

	test('two curves that coincide have no crossings', () => {
		const f = (x: number) => Math.sin(x)
		expect(plotMarks([f, (x) => Math.sin(x)], ['intersections'], [-5, 5])).toEqual([])
	})

	test('a lone zero sample still counts', () => {
		expect(findZeros((x) => x * x * x, [-1, 1])).toEqual([0])
	})
})

describe('the numeric guards', () => {
	test("a pole's peak is not a maximum (off the scan's grid)", () => {
		expect(findExtremes((x) => 1 / (x - 0.123) ** 2, [-5, 5])).toEqual([])
		// TAN^2: only the real minima at multiples of π, none at its poles.
		const extremes = findExtremes((x) => Math.tan(x) ** 2, [-5, 5])
		expect(extremes.map((e) => e.kind)).toEqual(['minimum', 'minimum', 'minimum'])
		for (const e of extremes) expect(Math.abs(e.y)).toBeLessThan(1e-9)
	})

	test('a touching zero (no sign change, off the grid) is marked', () => {
		const zeros = plotMarks([(x) => (x - 0.123) ** 2], ['zeros'], [-5, 5])
		expect(zeros).toHaveLength(1)
		expect(zeros[0].x).toBeCloseTo(0.123, 6)
	})
})

describe('bounded work', () => {
	test('zeros on the first 8 curves, crossings among the first 6', () => {
		// Lines of different slopes: every pair crosses (at x = -(j + k)), each line crosses 0 once.
		const curves = Array.from({ length: 12 }, (_, k) => (x: number) => (k + 1) * x + (k + 1) ** 2)
		const marks = plotMarks(curves, ['zeros', 'intersections'], [-40, 40])
		expect(new Set(marks.filter((m) => m.kind === 'zero').map((m) => m.curve))).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7]))
		const crossings = marks.filter((m) => m.kind === 'intersection')
		expect(crossings).toHaveLength(15)
		expect(Math.max(...crossings.map((m) => m.other!))).toBe(5)
	})
})
