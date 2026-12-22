import { describe, expect, test } from 'bun:test'
import { centerPath, cornersOf, inkPath, smoothLine, speedWidths, steadyLine, widthSourcesOf } from './ink'
import { strokeDrawn, strokeFrom } from './pen'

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

describe('steadying what was drawn', () => {
	/** How far `p` is from a polyline. */
	const offLine = (p: readonly number[], line: readonly (readonly number[])[]) =>
		Math.min(
			...line.slice(1).map((b, i) => {
				const a = line[i]
				const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
				const length2 = dx * dx + dy * dy
				const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0
				return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
			})
		)

	/** Small handwriting, in screen pixels: a row of loops 16 px across with a cusp between each, points ~2 px apart, jittered. */
	const handwriting = () => {
		let seed = 7
		const jitter = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6
		return Array.from({ length: 160 }, (_, i) => [i * 0.5 + Math.sin(i / 4) * 8 + jitter(), Math.abs(Math.cos(i / 8)) * 24 + jitter(), 0.3 + 0.2 * Math.sin(i / 9)])
	}
	const zoomed = (points: number[][], zoom: number) => points.map(([x, y, w]) => [x / zoom, y / zoom, w])

	test('the ink stays under the pen, however far in the drawing is zoomed', () => {
		for (const zoom of [0.25, 1, 4, 8]) {
			const raw = zoomed(handwriting(), zoom)
			const drawn = smoothLine(steadyLine(raw, 1 / zoom), 0.5 / zoom)
			// (Fitting curves within a quarter of a 4-unit pen put it 5 to 7 px off at 400% to 800%.)
			for (const p of raw) expect(offLine(p, drawn) * zoom).toBeLessThan(1.5)
			// It starts and ends exactly where the pen did.
			expect(drawn[0].slice(0, 2)).toEqual(raw[0].slice(0, 2))
			expect(drawn.at(-1)![0]).toBeCloseTo(raw.at(-1)![0], 9)
		}
	})

	test('ink already drawn never moves as the pen goes on: past 17 px behind it, each point is final', () => {
		const zoom = 4
		const raw = zoomed(handwriting(), zoom)
		const whole = steadyLine(raw, 1 / zoom)
		let settled = 0
		for (let n = 3; n < raw.length; n++) {
			const line = steadyLine(raw.slice(0, n), 1 / zoom)
			let behind = 0
			let i = line.length - 1
			while (i > 0 && behind * zoom < 17 + 2 * 4) behind += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]), i--
			if (i <= 0) continue
			settled++
			expect(line.slice(0, i)).toEqual(whole.slice(0, i))
		}
		expect(settled).toBeGreaterThan(100)
	})

	test('lifting the pen changes nothing you could see: the stroke saved is the one shown', () => {
		for (const zoom of [1, 4, 8]) {
			const pixel = 1 / zoom
			const line = steadyLine(zoomed(handwriting(), zoom), pixel)
			const el = strokeDrawn(line, pixel, { size: 4 * pixel, stroke: 'default', pressure: true })
			// (Thinned: a word written small isn't a big note.)
			expect(el.points.length).toBeLessThan(line.length)
			const saved = smoothLine(el.points.map(([x, y, w]) => [x + el.x, y + el.y, w]), 0.5 * pixel)
			for (const p of smoothLine(line, pixel)) expect(offLine(p, saved) * zoom).toBeLessThan(0.4)
		}
	})

	test("a hand's tremble goes; a squiggle is kept", () => {
		const trembling = Array.from({ length: 200 }, (_, i) => [i * 1.5, i % 2 ? 0.6 : -0.6, 0.5])
		for (const p of steadyLine(trembling, 1).slice(3, -3)) expect(Math.abs(p[1])).toBeLessThan(0.1)
		const squiggle = Array.from({ length: 200 }, (_, i) => [i * 2, Math.sin(i / 4) * 6, 0.5])
		expect(Math.max(...steadyLine(squiggle, 1).map((p) => p[1]))).toBeGreaterThan(5.7)
	})

	test('corners stay corners, at the very point drawn', () => {
		const line = steadyLine(drawnL(), 1)
		expect(line.filter((p) => p[3] === 1)).toEqual([[0, 100, 0.5, 1]])
		for (const p of smoothLine(line, 2)) expect(offL(p)).toBeLessThan(0.01)
	})

	test('a pen resting in place adds one point, not a knot', () => {
		const line = Array.from({ length: 20 }, (_, i) => [i * 3, 0, 0.5])
		const resting = Array.from({ length: 80 }, (_, i) => [57 + Math.sin(i) * 0.4, Math.cos(i * 1.7) * 0.4, 0.5])
		expect(steadyLine([...line, ...resting], 1).length).toBeLessThanOrEqual(line.length + 1)
	})

	test('widths are eased and kept along the way; a dot and a dash are still drawn', () => {
		const pts = Array.from({ length: 100 }, (_, i) => [i * 2, Math.sin(i / 10) * 30, i < 50 ? 0.2 : 0.9])
		const line = steadyLine(pts, 1)
		expect(line[0][2]).toBeCloseTo(0.2, 1)
		expect(line[line.length - 1][2]).toBeCloseTo(0.9, 1)
		expect(steadyLine([[5, 5, 0.4], [5.1, 5.1, 0.4]], 1)).toEqual([[5, 5, 0.4], [5.1, 5.1, 0.4]])
		expect(steadyLine([], 1)).toEqual([])
	})

	test('the middle line, open or closed', () => {
		expect(centerPath([[0, 0, 0.5], [10, 0, 0.5]], 4)).toMatch(/^M0,0 L.*10,0$/)
		expect(centerPath([[0, 0, 0.5], [10, 0, 0.5], [10, 10, 0.5]], 4, true)).toMatch(/Z$/)
	})
})
