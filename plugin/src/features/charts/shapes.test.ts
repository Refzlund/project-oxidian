import { describe, expect, test } from 'bun:test'
import { arcCentroid, arcPath, areaPath, linePath, markerPath, pieAngles } from './shapes'

describe('lines and areas', () => {
	test('a line runs through its points', () => {
		expect(linePath([{ x: 0, y: 10 }, { x: 5, y: 0 }])).toBe('M0,10L5,0')
	})

	test('a gap breaks the line into two', () => {
		const d = linePath([{ x: 0, y: 0 }, { x: 1, y: 1 }, null, { x: 3, y: 3 }, { x: 4, y: 4 }])
		expect(d.match(/M/g)?.length).toBe(2)
	})

	test('nothing to draw is an empty path', () => {
		expect(linePath([])).toBe('')
		expect(linePath([null])).toBe('')
		expect(areaPath([])).toBe('')
	})

	test('an area closes between its tops and bottoms', () => {
		expect(areaPath([{ x: 0, y0: 10, y1: 2 }, { x: 4, y0: 10, y1: 6 }])).toBe('M0,2L4,6L4,10L0,10Z')
	})
})

describe('pies', () => {
	test('angles follow the data order and fill the circle', () => {
		const angles = pieAngles([{ index: 2, value: 1 }, { index: 0, value: 3 }])
		expect(angles.map((a) => a.index)).toEqual([2, 0])
		expect(angles[0].startAngle).toBe(0)
		expect(angles[0].endAngle).toBeCloseTo(Math.PI / 2)
		expect(angles[1].endAngle).toBeCloseTo(2 * Math.PI)
	})

	test('a slice has a path and a centroid on its side of the centre', () => {
		const [first] = pieAngles([{ index: 0, value: 1 }, { index: 1, value: 3 }])
		expect(arcPath(first, 0, 50).startsWith('M')).toBe(true)
		const [x, y] = arcCentroid(first, 0, 50)
		// The first quarter is up and to the right of 12 o'clock.
		expect(x).toBeGreaterThan(0)
		expect(y).toBeLessThan(0)
	})
})

describe('markers', () => {
	test('series get different shapes, repeating after seven', () => {
		const shapes = Array.from({ length: 7 }, (_, i) => markerPath(i, 40))
		expect(new Set(shapes).size).toBe(7)
		expect(markerPath(7, 40)).toBe(shapes[0])
	})
})
