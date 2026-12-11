import { describe, expect, test } from 'bun:test'
import { evenSamples, robustSpan, sampleCurve, type CurvePoint, type SampledCurve, type SampleView } from './sampling'

/** A view of `x` × `y` drawn at 500 × 300 px. */
const view = (x: [number, number], y: [number, number]): SampleView => ({ x, y, width: 500, height: 300 })
const explicit = (f: (x: number) => number) => (x: number) => {
	const y = f(x)
	return Number.isFinite(y) ? { x, y } : null
}
/** The pieces of a sampled line between breaks. */
const pieces = (s: SampledCurve) => {
	const out: CurvePoint[][] = [[]]
	for (const p of s) {
		if (p === null) out.push([])
		else out[out.length - 1].push(p)
	}
	return out.filter((piece) => piece.length > 0)
}
/** Whether any drawn segment joins two points on opposite sides of `x`. */
const joinsAcross = (s: SampledCurve, x: number) => s.some((p, i) => p && s[i + 1] && p.x < x && s[i + 1]!.x > x)

describe('sampleCurve', () => {
	test('a straight line needs few points; a bend gets more', () => {
		const line = sampleCurve(explicit((x) => 2 * x + 1), [-5, 5], view([-5, 5], [-10, 12]))
		const curve = sampleCurve(explicit((x) => Math.sin(5 * x)), [-5, 5], view([-5, 5], [-1.2, 1.2]))
		expect(line.every((p) => p !== null)).toBe(true)
		expect(curve.length).toBeGreaterThan(line.length)
		// Every drawn segment of the sine stays within half a pixel of the curve at its middle.
		const sx = 500 / 10
		const sy = 300 / 2.4
		for (let i = 0; i + 1 < curve.length; i++) {
			const a = curve[i]!
			const b = curve[i + 1]!
			const mid = (a.x + b.x) / 2
			const off = Math.abs((Math.sin(5 * mid) - (a.y + b.y) / 2) * sy)
			expect(off).toBeLessThan(1)
			expect(Math.abs(b.x - a.x) * sx).toBeLessThan(20)
		}
	})

	test('1/x breaks at 0 instead of drawing a vertical line', () => {
		// (No sample lands on 0, so only the jump test can find the pole.)
		const s = sampleCurve(explicit((x) => 1 / x), [-4.3, 5], view([-4.3, 5], [-10, 10]))
		expect(joinsAcross(s, 0)).toBe(false)
		expect(pieces(s)).toHaveLength(2)
		// It is followed far up the asymptote: the pieces reach past the view on both sides.
		expect(Math.max(...s.filter((p) => p).map((p) => p!.y))).toBeGreaterThan(10)
		expect(Math.min(...s.filter((p) => p).map((p) => p!.y))).toBeLessThan(-10)
	})

	test('1/x breaks at 0 when a sample lands exactly on it, too', () => {
		const s = sampleCurve((x) => (x === 0 ? null : { x, y: 1 / x }), [-4, 4], view([-4, 4], [-10, 10]), { intervals: 8 })
		expect(joinsAcross(s, 0)).toBe(false)
		expect(pieces(s)).toHaveLength(2)
	})

	test('TAN breaks at each asymptote and nowhere else', () => {
		const s = sampleCurve(explicit(Math.tan), [-5, 5], view([-5, 5], [-6, 6]))
		const poles = [-3 * Math.PI / 2, -Math.PI / 2, Math.PI / 2, 3 * Math.PI / 2]
		for (const pole of poles) expect(joinsAcross(s, pole)).toBe(false)
		expect(pieces(s)).toHaveLength(poles.length + 1)
	})

	test('a steep but continuous curve is not broken', () => {
		const s = sampleCurve(explicit((x) => Math.atan(1000 * x)), [-1, 1], view([-1, 1], [-2, 2]))
		expect(pieces(s)).toHaveLength(1)
	})

	test('a step breaks', () => {
		const s = sampleCurve(explicit((x) => Math.floor(x)), [-2.5, 2.5], view([-2.5, 2.5], [-3, 3]))
		expect(pieces(s)).toHaveLength(6)
		for (const step of [-2, -1, 0, 1, 2]) expect(joinsAcross(s, step)).toBe(false)
	})

	test('a gap (SQRT of a negative) ends the line close to its edge', () => {
		const s = sampleCurve((x) => (x < 1 ? null : { x, y: Math.sqrt(x - 1) }), [-5, 5], view([-5, 5], [-1, 3]))
		const drawn = s.filter((p) => p !== null)
		expect(Math.min(...drawn.map((p) => p!.x))).toBeLessThan(1 + 1e-3)
		expect(s[0]).not.toBeNull()
		expect(s[s.length - 1]).not.toBeNull()
		expect(pieces(s)).toHaveLength(1)
	})

	test('a curve that comes back after a gap draws both parts', () => {
		const s = sampleCurve((x) => (Math.abs(x) < 1 ? null : { x, y: Math.sqrt(x * x - 1) }), [-3, 3], view([-3, 3], [-1, 3]))
		expect(pieces(s)).toHaveLength(2)
	})

	test('parametric curves are judged in both directions: a circle stays round', () => {
		const s = sampleCurve((t) => ({ x: Math.cos(t), y: Math.sin(t) }), [0, 2 * Math.PI], view([-1.5, 1.5], [-1.5, 1.5]))
		expect(pieces(s)).toHaveLength(1)
		for (const p of s) expect(Math.hypot(p!.x, p!.y)).toBeCloseTo(1, 10)
		expect(s[s.length - 1]!.t).toBe(2 * Math.PI)
	})

	test('work is bounded on a curve that wiggles without end', () => {
		let calls = 0
		sampleCurve((x) => (calls++, { x, y: Math.sin(1 / x) }), [-1, 1], view([-1, 1], [-1, 1]), { budget: 5000 })
		expect(calls).toBeLessThan(5100)
	})

	test('an empty or reversed range samples nothing', () => {
		expect(sampleCurve(explicit((x) => x), [1, 1], view([0, 1], [0, 1]))).toEqual([])
		expect(sampleCurve(explicit((x) => x), [2, 1], view([0, 1], [0, 1]))).toEqual([])
	})
})

describe('robustSpan', () => {
	test('keeps everything when nothing runs off', () => {
		expect(robustSpan([1, 2, 3, 4])).toEqual([1, 4])
	})

	test('ignores the few values near a pole', () => {
		const values = evenSamples((x) => ({ x, y: Math.tan(x) }), [-5, 5]).map((p) => p.y)
		const [low, high] = robustSpan(values)
		expect(high).toBeLessThan(40)
		expect(low).toBeGreaterThan(-40)
		expect(high).toBeGreaterThan(3)
	})

	test('is never empty', () => {
		expect(robustSpan([])).toEqual([-1, 1])
		expect(robustSpan([5, 5])).toEqual([4, 6])
	})
})
