import { describe, expect, test } from 'bun:test'
import { containFit, toBox, toDay } from './fit'

describe('handwriting fits its day box evenly', () => {
	test('a tall day in a wide box is scaled by height and centred sideways', () => {
		const fit = containFit([100, 200], 300, 100)
		expect(fit).toEqual({ scale: 0.5, x: 125, y: 0 })
	})

	test('a wide day in a tall box is scaled by width and centred down', () => {
		expect(containFit([100, 50], 50, 100)).toEqual({ scale: 0.5, x: 0, y: 37.5 })
	})

	test('every corner of the day lands inside the box: never clipped', () => {
		for (const [shape, w, h] of [[[100, 243], 52, 60], [[100, 80], 40, 90], [[100, 100], 10, 10]] as const) {
			const fit = containFit(shape, w, h)
			const corner = toBox(fit, shape[0], shape[1])
			expect(corner.x).toBeLessThanOrEqual(w + 1e-9)
			expect(corner.y).toBeLessThanOrEqual(h + 1e-9)
			expect(toBox(fit, 0, 0).x).toBeGreaterThanOrEqual(0)
		}
	})

	test('box and day units round-trip', () => {
		const fit = containFit([100, 140], 64, 70)
		const back = toDay(fit, ...(Object.values(toBox(fit, 33, 120)) as [number, number]))
		expect(back.x).toBeCloseTo(33, 9)
		expect(back.y).toBeCloseTo(120, 9)
	})

	test('an empty box draws nothing instead of dividing by zero', () => {
		expect(containFit([100, 100], 0, 50).scale).toBe(0)
	})
})
