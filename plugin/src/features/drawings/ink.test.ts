import { describe, expect, test } from 'bun:test'
import { centerPath, cornersOf, fairLine, inkPath, smoothLine, speedWidths, steadied, widthSourcesOf } from './ink'
import { fitCurves } from './curve-fit'
import { strokeFrom } from './pen'

/** An L drawn as the pen gives it: dense points down, then across. */
const drawnL = (): [number, number, number][] => [
	...Array.from({ length: 50 }, (_, i) => [0, i * 2, 0.5] as [number, number, number]),
	...Array.from({ length: 51 }, (_, i) => [i * 2, 100, 0.5] as [number, number, number])
]



/** How far a point is from the L's two legs (down x = 0, then across y = 100). */
const offL = (p: number[]) => Math.min(Math.abs(p[0]) + Math.max(0, p[1] - 100), Math.abs(p[1] - 100) + Math.max(0, -p[0]))

describe('corners', () => {
	test('an L drawn with a sharp turn is still sharp when saved and drawn', () => {
		const raw = drawnL()
		const marks = cornersOf(raw, 6)
		expect(marks.filter(Boolean).length).toBe(1)
		expect(raw[marks.indexOf(true)]).toEqual([0, 100, 0.5])
		const stroke = strokeFrom(raw.map((p, i) => (marks[i] ? [...p, 1] : p)) as never, { size: 4, stroke: 'default', pressure: false })
		// Every point of the drawn line lies on one leg or the other: no curve cutting the corner.
		for (const p of smoothLine(stroke.points, 2)) expect(offL(p)).toBeLessThan(0.01)
	})

	test('strokes saved before corners were marked are still sharp where they turn hard', () => {
		// Three points, as an L was saved: the old drawing cut this corner by tens of units.
		for (const p of smoothLine([[0, 0, 0.5], [0, 100, 0.5], [100, 100, 0.5]], 2)) expect(offL(p)).toBeLessThan(0.01)
	})

	test('gentle curves stay smooth, without bulging past their points', () => {
		const arc = Array.from({ length: 9 }, (_, i) => {
			const a = (i / 8) * Math.PI
			return [Math.cos(a) * 50, Math.sin(a) * 50, 0.5]
		})
		expect(cornersOf(arc, 6).some(Boolean)).toBe(false)
		const line = smoothLine(arc, 1)
		// Between the points the curve keeps to the circle (straight chords would fall 1.9 short of it).
		for (const p of line) expect(Math.abs(Math.hypot(p[0], p[1]) - 50)).toBeLessThan(0.5)
	})

	test('a tight curve is not a corner', () => {
		const circle = Array.from({ length: 120 }, (_, i) => [Math.cos(i / 10) * 30, Math.sin(i / 10) * 30, 0.5])
		expect(cornersOf(circle, 6).some(Boolean)).toBe(false)
		// Smaller than the reach itself: it turns a lot either way, but half as much looked at half as far.
		const small = Array.from({ length: 60 }, (_, i) => [Math.cos(i / 5) * 5, Math.sin(i / 5) * 5, 0.5])
		expect(cornersOf(small, 6).some(Boolean)).toBe(false)
	})
})

describe('thickness', () => {
	test('slow is wide, fast is thin', () => {
		const pts = Array.from({ length: 20 }, (_, i) => [i < 10 ? i : 10 + (i - 10) * 20, 0])
		const times = pts.map((_, i) => i * 10)
		const widths = speedWidths(pts, times, 1)
		expect(widths[8]).toBeGreaterThan(widths[19])
		expect(widths.every((w) => w > 0 && w <= 1)).toBe(true)
	})

	test('strokes saved before there was a choice follow pressure with a pen, speed without; none chosen is even', () => {
		expect(widthSourcesOf({ pressure: true })).toEqual(['pressure'])
		expect(widthSourcesOf({})).toEqual(['speed'])
		expect(widthSourcesOf({ widthBy: [], pressure: true })).toEqual([])
	})

	test('an even stroke ignores its recorded widths; a pressure one follows them', () => {
		const thinThenThick = [[0, 0, 0.1], [100, 0, 0.1], [200, 0, 1], [300, 0, 1]]
		const even = inkPath(thinThenThick, { size: 10, widthBy: [], brush: 'clean', seed: 'a' })
		expect(inkPath([[0, 0, 0.9], [100, 0, 0.9], [200, 0, 0.2], [300, 0, 0.2]], { size: 10, widthBy: [], brush: 'clean', seed: 'a' })).toBe(even)
		expect(inkPath(thinThenThick, { size: 10, widthBy: ['pressure'], brush: 'clean', seed: 'a' })).not.toBe(even)
		// Brush pen alone wanders about an even width, not about the recorded one.
		const brush = (pts: number[][]) => inkPath(pts, { size: 10, widthBy: ['varied'], brush: 'clean', seed: 'a' })
		expect(brush([[0, 0, 0.9], [100, 0, 0.9], [200, 0, 0.2], [300, 0, 0.2]])).toBe(brush(thinThenThick))
	})

	test('each mode and look draws an outline, the same each time for one stroke', () => {
		const pts = drawnL()
		for (const widthBy of [[], ['pressure'], ['speed'], ['varied'], ['pressure', 'speed', 'varied']] as const) {
			for (const brush of ['clean', 'pencil', 'rough'] as const) {
				const d = inkPath(pts, { size: 4, widthBy, brush, seed: 'a' })
				expect(d).toMatch(/^M.*Z$/)
				expect(inkPath(pts, { size: 4, widthBy, brush, seed: 'a' })).toBe(d)
			}
		}
		// The wobble belongs to the stroke: another stroke wobbles differently.
		expect(inkPath(pts, { size: 4, widthBy: ['varied'], brush: 'clean', seed: 'b' })).not.toBe(inkPath(pts, { size: 4, widthBy: ['varied'], brush: 'clean', seed: 'a' }))
		// Rough is two passes.
		expect(inkPath(pts, { size: 4, widthBy: [], brush: 'rough', seed: 'a' }).match(/M/g)?.length).toBe(2)
	})
})

describe('smoothing what was drawn', () => {
	/** A line across with a hand's tremble: up and down by about `amount`, quickly. */
	const trembling = (amount: number) => Array.from({ length: 200 }, (_, i) => [i * 2, Math.sin(i * 1.3) * amount + Math.sin(i * 0.7) * amount * 0.5, 0.5])

	test('a trembling line comes out smooth: a few curves, no zigzag', () => {
		expect(fitCurves(steadied(trembling(1).map(([x, y]) => ({ x, y })), 2.5), 2.5).length).toBeLessThan(4)
		const fair = fairLine(trembling(1), 2.5, 6)
		// Stays within the allowed distance of every drawn point's line.
		for (const p of fair) expect(Math.abs(p[1])).toBeLessThan(2.5 + 1.5)
		// Drawn through, it no longer zigzags: it turns the same way for long stretches.
		const drawn = smoothLine(fair, 2)
		let flips = 0
		for (let i = 2; i < drawn.length; i++) {
			const a = (drawn[i - 1][1] - drawn[i - 2][1]) * (drawn[i][1] - drawn[i - 1][1])
			if (a < -1e-9) flips++
		}
		expect(flips).toBeLessThan(6)
	})

	test('a squiggle bigger than the allowance is kept', () => {
		const squiggle = Array.from({ length: 200 }, (_, i) => [i * 2, Math.sin(i / 8) * 20, 0.5])
		const drawn = smoothLine(fairLine(squiggle, 2.5, 6), 1)
		// Its peaks are still there, within the allowance.
		const top = Math.max(...drawn.map((p) => p[1]))
		expect(top).toBeGreaterThan(20 - 2.5)
		for (const p of squiggle) {
			const nearest = Math.min(...drawn.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])))
			expect(nearest).toBeLessThan(2.5 + 0.5)
		}
	})

	test('corners stay corners, at the very point drawn', () => {
		const raw = drawnL().map((p, i) => (i === 50 ? [...p, 1] : p))
		const fair = fairLine(raw, 2.5, 6)
		expect(fair.filter((p) => p[3] === 1)).toEqual([[0, 100, 0.5, 1]])
		for (const p of smoothLine(fair, 2)) expect(offL(p)).toBeLessThan(0.01)
	})

	test('widths are eased and kept along the way', () => {
		const pts = Array.from({ length: 100 }, (_, i) => [i * 2, Math.sin(i / 10) * 30, i < 50 ? 0.2 : 0.9])
		const fair = fairLine(pts, 2.5, 6)
		expect(fair[0][2]).toBeCloseTo(0.2, 1)
		expect(fair[fair.length - 1][2]).toBeCloseTo(0.9, 1)
	})

	test('the middle line, open or closed', () => {
		expect(centerPath([[0, 0, 0.5], [10, 0, 0.5]], 4)).toMatch(/^M0,0 L.*10,0$/)
		expect(centerPath([[0, 0, 0.5], [10, 0, 0.5], [10, 10, 0.5]], 4, true)).toMatch(/Z$/)
	})
})
