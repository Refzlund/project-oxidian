import { describe, expect, test } from 'bun:test'
import { fitCurves, pointOn } from './curve-fit'

/** How far `p` is from the curves (sampled finely). */
const offCurves = (curves: ReturnType<typeof fitCurves>, p: { x: number; y: number }) =>
	Math.min(...curves.flatMap((c) => Array.from({ length: 1001 }, (_, i) => pointOn(c, i / 1000))).map((q) => Math.hypot(q.x - p.x, q.y - p.y)))

describe('fitting curves', () => {
	test('every point is within the allowance, and a smooth arc takes few curves', () => {
		const arc = Array.from({ length: 120 }, (_, i) => ({ x: Math.cos(i / 40) * 100, y: Math.sin(i / 40) * 100 }))
		const curves = fitCurves(arc, 1)
		// (A cubic follows about a quarter turn of a circle closely; this is nearly half a turn.)
		expect(curves.length).toBeLessThanOrEqual(3)
		for (const p of arc) expect(offCurves(curves, p)).toBeLessThan(1.05)
	})

	test('a tighter allowance takes more curves; the curves join end to end', () => {
		const wave = Array.from({ length: 200 }, (_, i) => ({ x: i * 2, y: Math.sin(i / 10) * 40 }))
		const loose = fitCurves(wave, 8)
		const tight = fitCurves(wave, 0.5)
		expect(tight.length).toBeGreaterThan(loose.length)
		for (let i = 1; i < tight.length; i++) expect(tight[i].p0).toEqual(tight[i - 1].p3)
		expect(tight[0].p0).toEqual(wave[0])
		expect(tight[tight.length - 1].p3).toEqual(wave[wave.length - 1])
		for (const p of wave) expect(offCurves(tight, p)).toBeLessThan(0.55)
	})

	test('two points make one straight curve; one point none', () => {
		expect(fitCurves([{ x: 0, y: 0 }, { x: 9, y: 0 }], 1).length).toBe(1)
		expect(fitCurves([{ x: 0, y: 0 }], 1)).toEqual([])
	})
})
