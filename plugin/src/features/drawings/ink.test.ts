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
		// Rough is two passes, each an outline and the round tip of the L's corner; clean is one.
		const paths = (brush: 'clean' | 'rough') => inkPath(pts, { size: 4, widthBy: [], brush, seed: 'a' }).match(/M/g)?.length
		expect([paths('clean'), paths('rough')]).toEqual([2, 4])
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

	/** A smooth curve through the given places, as closely spaced points. */
	const drawn = (places: [number, number][]) =>
		places.slice(1).flatMap((c, i) => {
			const [a, b, d] = [places[i - 1] ?? places[i], places[i], places[i + 2] ?? c]
			return Array.from({ length: 60 }, (_, k) => {
				const t = k / 60
				return [0, 1].map((q) => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t * t + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t * t * t))
			})
		})
	/** Letters as small as they're written, in screen pixels: all bends, no corners. */
	const letters: Record<string, number[][]> = {
		// (Where the pen went in a recording of an "o" that came out as a "D", drawn at once from its top left.)
		o: drawn([[5.6, 8], [4.4, 14], [6.4, 20], [11.2, 22.4], [17.6, 19.6], [21.6, 14], [22.4, 8.4], [19.2, 5.2], [12.8, 4], [6.4, 3.6]]),
		e: drawn([[2, 11], [14, 9], [13, 1], [5, 0], [0, 9], [3, 19], [16, 17]]),
		s: drawn([[13, 2], [7, 0], [3, 4], [6, 9], [12, 13], [10, 19], [1, 18]]),
		loops: drawn(Array.from({ length: 16 }, (_, i) => [i * 2.2 + Math.sin(i * 1.57) * 6, 12 + Math.cos(i * 1.57) * 10]))
	}
	/** The points a pen reports along a path, about `gap` px apart (a quick pen's are 6 and more), jittered as digitisers do. */
	const reported = (path: number[][], gap: number) => {
		let seed = 7
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
		const out: number[][] = []
		let [along, next] = [0, 0]
		path.forEach((p, i) => {
			if (i) along += Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1])
			if (along < next && i < path.length - 1) return
			out.push([p[0] + (random() - 0.5) * 0.3, p[1] + (random() - 0.5) * 0.3, 0.4])
			next = along + gap * (0.75 + 0.5 * random())
		})
		return out
	}
	const zoomed = (points: number[][], zoom: number) => points.map(([x, y, w]) => [x / zoom, y / zoom, w])
	/** Quick writing's letter, its points 2 px apart. */
	const handwriting = () => reported(letters.loops, 2)

	test('the ink is where the pen went: small letters, slow and quick, at any zoom', () => {
		for (const [gap, most] of [[1, 1.1], [2, 1.1], [4, 1.6], [6, 2.4]]) {
			for (const [letter, path] of Object.entries(letters)) {
				for (const zoom of [0.25, 1, 4, 8]) {
					const raw = zoomed(reported(path, gap), zoom)
					const line = smoothLine(steadyLine(raw, 1 / zoom), 0.5 / zoom)
					const off = Math.max(...path.filter((_, i) => i % 6 === 0).map((p) => offLine([p[0] / zoom, p[1] / zoom], line) * zoom))
					expect(`${letter}, points ${gap} px apart, at ${zoom}: ${off <= most ? 'right' : `${off.toFixed(2)} px off`}`).toBe(`${letter}, points ${gap} px apart, at ${zoom}: right`)
					// It starts and ends exactly where the pen did.
					expect(line[0].slice(0, 2)).toEqual(raw[0].slice(0, 2))
					expect(line.at(-1)![0]).toBeCloseTo(raw.at(-1)![0], 9)
				}
			}
		}
	})

	test('a round letter never gets a corner, not at any moment while it is drawn', () => {
		for (const letter of ['o', 'loops']) {
			for (const gap of [1, 2, 4, 6]) {
				const raw = reported(letters[letter], gap)
				for (let n = 3; n <= raw.length; n++) {
					const line = steadyLine(raw.slice(0, n), 1)
					expect(line.some((p) => p[3] === 1)).toBe(false)
					// (The way it goes turns little by little: no two of its short steps differ by a sharp turn.)
					for (let i = 1; i < line.length - 1; i++) {
						const [ax, ay, bx, by] = [line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1], line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]]
						if (Math.hypot(ax, ay) < 0.5 || Math.hypot(bx, by) < 0.5) continue
						expect(Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by))).toBeLessThan(1.2)
					}
				}
			}
		}
	})

	test('ink already drawn stays: once the pen is three points and 4 px past, no spot of it moves by half a pixel', () => {
		for (const [gap, most] of [[1, 0.05], [2, 0.05], [4, 0.1], [6, 0.45]]) {
			for (const path of Object.values(letters)) {
				const raw = reported(path, gap)
				const whole = steadyLine(raw, 1)
				for (let n = 4; n < raw.length; n++) {
					const tip = raw[n - 1]
					for (const p of steadyLine(raw.slice(0, n), 1)) if (Math.hypot(p[0] - tip[0], p[1] - tip[1]) > 4) expect(offLine(p, whole)).toBeLessThan(most)
				}
			}
		}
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
		const trembling = Array.from({ length: 200 }, (_, i) => [i * 1.5, i % 2 ? 0.5 : -0.5, 0.5])
		for (const p of steadyLine(trembling, 1).slice(3, -3)) expect(Math.abs(p[1])).toBeLessThan(0.15)
		const squiggle = Array.from({ length: 200 }, (_, i) => [i * 2, Math.sin(i / 4) * 6, 0.5])
		expect(Math.max(...steadyLine(squiggle, 1).map((p) => p[1]))).toBeGreaterThan(5.7)
	})

	test('a corner drawn is a corner: the line turns within a pixel of it', () => {
		const line = steadyLine(drawnL(), 1)
		for (const p of smoothLine(line, 0.5)) expect(offL(p)).toBeLessThan(0.7)
		expect(offLine([0, 100], line)).toBeLessThan(1)
	})

	test('a pen resting in place adds one point, not a knot', () => {
		const line = Array.from({ length: 20 }, (_, i) => [i * 3, 0, 0.5])
		const resting = Array.from({ length: 80 }, (_, i) => [57 + Math.sin(i) * 0.4, Math.cos(i * 1.7) * 0.4, 0.5])
		expect(steadyLine([...line, ...resting], 1).length).toBeLessThanOrEqual(steadyLine(line, 1).length + 1)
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
