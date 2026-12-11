import { describe, expect, test } from 'bun:test'
import { estimateLabelSize, labelAtOf, labelMaxWidth, labelRect, nearestAlong, pointAlong } from './line-label'
import type { PathElement } from './model'

/** An L: 100 right, then 100 down (200 long). */
const ell = [
	{ x: 0, y: 0 },
	{ x: 100, y: 0 },
	{ x: 100, y: 100 }
]
const path = (over: Partial<PathElement> = {}): PathElement => ({ id: 'L', type: 'line', x: 0, y: 0, w: 100, h: 100, points: [[0, 0], [100, 100]], ...over })

describe('labels on lines', () => {
	test('a label sits in the middle by length, round bends', () => {
		expect(pointAlong(ell, 0.5)).toEqual({ x: 100, y: 0 })
		expect(pointAlong(ell, 0.25)).toEqual({ x: 50, y: 0 })
		expect(pointAlong(ell, 0.75)).toEqual({ x: 100, y: 50 })
		expect(pointAlong(ell, 0)).toEqual({ x: 0, y: 0 })
		expect(pointAlong(ell, 1)).toEqual({ x: 100, y: 100 })
	})

	test('where a label goes: the middle unless set, and kept on the line', () => {
		expect(labelAtOf(path())).toBe(0.5)
		expect(labelAtOf(path({ labelAt: 0.2 }))).toBe(0.2)
		expect(labelAtOf(path({ labelAt: 3 }))).toBe(1)
		expect(labelAtOf(path({ labelAt: Number.NaN }))).toBe(0.5)
	})

	test('the nearest place along a line to a point, as a fraction of its length', () => {
		// Beside the first stretch, a quarter of the way.
		expect(nearestAlong(ell, { x: 50, y: -20 })).toBe(0.25)
		// Beside the second, three quarters.
		expect(nearestAlong(ell, { x: 130, y: 50 })).toBe(0.75)
		// Past the end, the end.
		expect(nearestAlong(ell, { x: 100, y: 400 })).toBe(1)
		// And back: a point placed there is where it was asked for.
		expect(pointAlong(ell, nearestAlong(ell, { x: 100, y: 30 }))).toEqual({ x: 100, y: 30 })
	})

	test("a label's box is centred on its place, with room round it", () => {
		expect(labelRect({ x: 50, y: 50 }, { w: 40, h: 20 }, 4)).toEqual({ x: 26, y: 36, w: 48, h: 28 })
	})

	test('before measuring, a guess grows with the text and wraps at the widest a label gets', () => {
		const short = estimateLabelSize('yes', 16)
		const long = estimateLabelSize('a longer label', 16)
		expect(long.w).toBeGreaterThan(short.w)
		expect(long.h).toBe(short.h)
		const huge = estimateLabelSize('x'.repeat(200), 16)
		expect(huge.w).toBeLessThanOrEqual(labelMaxWidth)
		expect(huge.h).toBeGreaterThan(short.h)
		expect(estimateLabelSize('one\ntwo', 16).h).toBe(short.h * 2)
	})
})
