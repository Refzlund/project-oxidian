import { describe, expect, test } from 'bun:test'
import { eraseFromStroke, PalmRejection, pressureOf, simplify, straightened, strokeDrawn, strokeFrom, strokePath, widthFrom } from './pen'

const line = (n: number, y = 0): [number, number, number][] => Array.from({ length: n }, (_, i) => [i * 2, y, 0.5])

describe('strokes', () => {
	test('a straight line keeps only its ends', () => {
		expect(simplify(line(50))).toEqual([
			[0, 0, 0.5],
			[98, 0, 0.5]
		])
	})

	test('pressure changes survive simplifying', () => {
		const points = line(21)
		points[10][2] = 1
		expect(simplify(points).some((p) => p[2] === 1)).toBe(true)
	})

	test('a stroke is stored relative to its box', () => {
		const s = strokeFrom([[10, 10, 0.5], [20, 30, 0.6]], { size: 4, stroke: 'default', pressure: true })
		expect([s.x, s.y, s.w, s.h]).toEqual([10, 10, 10, 20])
		expect(s.points[0]).toEqual([0, 0, 0.5])
		expect(s.pressure).toBe(true)
	})

	test('an outline path is produced', () => {
		expect(strokePath({ id: 's', points: line(10), size: 4 })).toMatch(/^M.*Z$/)
		expect(strokePath({ id: 's', points: [], size: 4 })).toBe('')
	})

	test('corners are kept however straight the line around them', () => {
		// An L of 101 points: thinned out, it would be its two ends and nothing marks the corner.
		const l: [number, number, number, number?][] = [...Array.from({ length: 51 }, (_, i) => [0, i * 2, 0.5]), ...Array.from({ length: 50 }, (_, i) => [(i + 1) * 2, 100, 0.5])] as never
		l[50] = [0, 100, 0.5, 1]
		const kept = simplify(l as never, 5)
		expect(kept.map((p) => [p[0], p[1], p[3]])).toEqual([[0, 0, undefined], [0, 100, 1], [100, 100, undefined]])
	})

	test('a stroke keeps its corners, width sources and look, and so do the pieces erasing leaves', () => {
		const s = strokeFrom([[0, 0, 0.5], [0, 50, 0.5, 1], [50, 50, 0.5]], { size: 4, stroke: 'default', pressure: false, widthBy: [], brush: 'pencil' })
		expect(s.points[1]).toEqual([0, 50, 0.5, 1])
		expect([s.widthBy, s.brush]).toEqual([[], 'pencil'])
		expect(strokeFrom([[0, 0, 0.5], [9, 9, 0.5]], { size: 4, stroke: 'default', pressure: false, brush: 'clean' }).brush).toBeUndefined()
		const pieces = eraseFromStroke(s, { x: 0, y: 10 }, 2)!
		expect(pieces.every((p) => p.widthBy?.length === 0 && p.brush === 'pencil')).toBe(true)
	})
})

describe('erasing', () => {
	const stroke = strokeFrom(line(51), { size: 2, stroke: 'default', pressure: false })

	test('untouched strokes stay', () => {
		expect(eraseFromStroke(stroke, { x: 50, y: 40 }, 5)).toBeNull()
	})

	/** A piece's line, as absolute [x, y] of its first and last points. */
	const ends = (p: { x: number; y: number; points: number[][] }) => [p.points[0], p.points[p.points.length - 1]].map((q) => [+(p.x + q[0]).toFixed(6), +(p.y + q[1]).toFixed(6)])

	test('erasing the middle of a straight line cuts it in two, just where the circle meets it; the first keeps the id', () => {
		// The simplified stroke is two points, 0 and 100 apart; the eraser passes between them. Radius 3,
		// pen 2: the line is cut 4 either side, so the pieces' round ends just meet the circle.
		const pieces = eraseFromStroke(stroke, { x: 50, y: 0 }, 3)!
		expect(pieces.map(ends)).toEqual([
			[[0, 0], [46, 0]],
			[[54, 0], [100, 0]]
		])
		expect(pieces[0].id).toBe(stroke.id)
		expect(pieces[1].id).not.toBe(stroke.id)
	})

	test("brushing a line's end shaves it back, a little at a time", () => {
		const once = eraseFromStroke(stroke, { x: -2, y: 0 }, 3)!
		expect(once.map(ends)).toEqual([[[2, 0], [100, 0]]])
		const twice = eraseFromStroke(once[0], { x: 1, y: 0 }, 3)!
		expect(twice.map(ends)).toEqual([[[5, 0], [100, 0]]])
	})

	test('a line the circle only passes near is left whole', () => {
		// Reach is radius 3 + half the pen 1: 4.5 away is clear.
		expect(eraseFromStroke(stroke, { x: 50, y: 4.5 }, 3)).toBeNull()
	})

	test('a quick swipe erases everything it passed over, not only where the pointer events landed', () => {
		// From well above the line to well below it in one move: the line is still cut.
		expect(eraseFromStroke(stroke, { x: 50, y: 30 }, 3)).toBeNull()
		const pieces = eraseFromStroke(stroke, { x: 50, y: 30 }, 3, { x: 50, y: -30 })!
		expect(pieces.map(ends)).toEqual([
			[[0, 0], [46, 0]],
			[[54, 0], [100, 0]]
		])
	})

	test('a stroke wholly under the circle goes', () => {
		const short = strokeFrom([[10, 10, 0.5], [11, 10, 0.5]], { size: 1, stroke: 'default', pressure: false })
		expect(eraseFromStroke(short, { x: 10.5, y: 10 }, 3)).toEqual([])
	})

	test('pieces of a thin pen keep their shape (not simplified again)', () => {
		// A calendar day's units: a wiggle 0.3 high is real writing there.
		const wiggle = strokeFrom(Array.from({ length: 21 }, (_, i) => [i, i % 2 ? 0.3 : 0, 0.5] as [number, number, number]), { size: 0.6, stroke: 'default', pressure: false, tolerance: 0.01 })
		const [first] = eraseFromStroke(wiggle, { x: 20, y: 0 }, 1)!
		expect(first.points.length).toBeGreaterThan(15)
	})

	test('pieces keep the stroke’s groups and opacity', () => {
		const grouped = { ...stroke, groups: ['g'], opacity: 0.5 }
		const pieces = eraseFromStroke(grouped, { x: 50, y: 0 }, 3)!
		expect(pieces.every((p) => p.groups?.[0] === 'g' && p.opacity === 0.5)).toBe(true)
	})

	test('pieces keep every other field of the stroke: dashes, fill, flow, look, and fields from newer versions', () => {
		const styled = { ...stroke, strokeStyle: 'dashed' as const, fill: 'blue', flow: 2, strokeWidth: 3, highlighter: true, opacity: 0.35, futureField: { kept: true } }
		const pieces = eraseFromStroke(styled, { x: 50, y: 0 }, 3)!
		expect(pieces).toHaveLength(2)
		for (const piece of pieces) {
			expect(piece).toMatchObject({ strokeStyle: 'dashed', fill: 'blue', flow: 2, strokeWidth: 3, highlighter: true, opacity: 0.35, futureField: { kept: true }, size: 2, stroke: 'default' })
		}
		// Only the id, box and points are the piece's own.
		expect(pieces[1].id).not.toBe(stroke.id)
		expect(pieces[1].x).toBeCloseTo(54, 6)
	})

	test('the width where a stroke is cut is the width between its two points there', () => {
		// Pressure from 0.2 at the left end to 1 at the right: cut 4.6 either side of 50 (radius 3, and the
		// heavy end's ink reaches 0.8 of the 2-wide pen).
		const ramp = strokeFrom([[0, 0, 0.2], [100, 0, 1]], { size: 2, stroke: 'default', pressure: true, widthBy: ['pressure'] })
		const [left, right] = eraseFromStroke(ramp, { x: 50, y: 0 }, 3)!
		const leftEnd = left.points[left.points.length - 1]
		expect(left.x + leftEnd[0]).toBeCloseTo(45.4, 6)
		expect(leftEnd[2]).toBeCloseTo(0.2 + 0.8 * 0.454, 3)
		expect(right.x + right.points[0][0]).toBeCloseTo(54.6, 6)
		expect(right.points[0][2]).toBeCloseTo(0.2 + 0.8 * 0.546, 3)
	})

	test('the eraser reaches ink wider than the pen: a heavy pressure stroke, and a rough brush', () => {
		const heavy = strokeFrom(line(51).map(([x, y]) => [x, y, 1] as [number, number, number]), { size: 2, stroke: 'default', pressure: true, widthBy: ['pressure'] })
		// The ink is 0.8 × 2 = 1.6 either side of its line, so a radius-3 circle 4.5 away sits on it.
		expect(eraseFromStroke(heavy, { x: 50, y: 4.5 }, 3)).not.toBeNull()
		expect(eraseFromStroke(heavy, { x: 50, y: 4.7 }, 3)).toBeNull()
		// The same line at an even width (0.5 of the pen) is clear at 4.5, as before.
		expect(eraseFromStroke(stroke, { x: 50, y: 4.5 }, 3)).toBeNull()
		// A rough stroke's second line strays 0.6 of the pen, and is 0.35 of it to either side: 1.55 from its middle.
		const rough = { ...stroke, brush: 'rough' as const }
		expect(eraseFromStroke(rough, { x: 50, y: 4.5 }, 3)).not.toBeNull()
	})

	test('a turned stroke is erased where it is drawn, even when handed over turned', () => {
		const s = strokeFrom(Array.from({ length: 21 }, (_, i) => [i * 5, 0, 0.5] as [number, number, number]), { size: 4, stroke: 'default', pressure: false })
		const pieces = eraseFromStroke({ ...s, angle: 90 }, { x: 50, y: 0 }, 6)!
		expect(pieces).toHaveLength(2)
		for (const p of pieces) {
			expect(Math.round(p.x)).toBe(50)
			expect(p.angle).toBeUndefined()
		}
	})

	test('erasing through dense points splits around the eraser', () => {
		const wavy = strokeFrom(
			Array.from({ length: 40 }, (_, i) => [i * 5, Math.sin(i) * 20, 0.5] as [number, number, number]),
			{ size: 2, stroke: 'default', pressure: false }
		)
		const mid = { x: wavy.x + wavy.points[Math.floor(wavy.points.length / 2)][0], y: wavy.y + wavy.points[Math.floor(wavy.points.length / 2)][1] }
		const pieces = eraseFromStroke(wavy, mid, 4)!
		expect(pieces.length).toBe(2)
	})

	/** The farthest any point of a stroke's drawn outline is from its line (the line at the stroke's own y = 0). */
	const drawnReach = (s: Parameters<typeof strokePath>[0]) => Math.max(...(strokePath(s).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 1).map(Math.abs))

	test('a brush pen\'s ink swells past an even pen\'s, and a circle touching the swell erases it', () => {
		// Speed widths of 0.5, swelled by `varied` (up to 1.9 times): this id's ink reaches 7.35 from its line,
		// where an even 10-wide pen reaches 5.
		const brush = strokeFrom(line(51), { id: 'id-42', size: 10, stroke: 'default', pressure: false, widthBy: ['speed', 'varied'] })
		const at = { x: 50, y: 8.2 }
		expect(drawnReach(brush) + 1).toBeGreaterThan(at.y)
		expect(eraseFromStroke(brush, at, 1)).not.toBeNull()
	})

	test('a pencil keeps how fine its grain is, and only a stroke with pressure fades', () => {
		const pen = { size: 2, stroke: 'default', fadeBy: 'pressure' as const }
		expect(strokeDrawn(line(51), 0.25, { ...pen, pressure: true, brush: 'pencil' })).toMatchObject({ grain: 0.25, fadeBy: 'pressure' })
		const plain = strokeDrawn(line(51), 0.25, { ...pen, pressure: false })
		expect('grain' in plain).toBe(false)
		expect('fadeBy' in plain).toBe(false)
	})

	test('a rough brush\'s second, wider-wobbling pass is erased where only it reaches', () => {
		// The first pass reaches 0.6 + 0.44 = 1.04 from the line, the second 0.35 + 1.2 = 1.55.
		const rough = { ...strokeFrom(line(51), { id: 'c', size: 2, stroke: 'default', pressure: false }), brush: 'rough' as const }
		const at = { x: 50, y: 4.25 }
		expect(drawnReach(rough) + 3).toBeGreaterThan(at.y)
		expect(3 + 1.04).toBeLessThan(at.y)
		expect(eraseFromStroke(rough, at, 3)).not.toBeNull()
	})

	/**
	 * A stroke whose points count every read, to tell whether the eraser looked at them.
	 * @param angle - its turn, in degrees (0 for none)
	 */
	function watched(angle = 0) {
		const plain = strokeFrom(line(51), { size: 2, stroke: 'default', pressure: true, widthBy: ['pressure'] })
		const reads = { count: 0 }
		const points = new Proxy(plain.points, {
			get(target, key, receiver) {
				reads.count++
				return Reflect.get(target, key, receiver)
			}
		})
		return { stroke: angle ? { ...plain, points, angle } : { ...plain, points }, reads }
	}

	test('a stroke nowhere near the eraser is passed over on its box, without reading its points', () => {
		for (const angle of [0, 30]) {
			const far = watched(angle)
			expect(eraseFromStroke(far.stroke, { x: 500, y: 500 }, 3, { x: 400, y: 420 })).toBeNull()
			expect(far.reads.count).toBe(0)
			// (The same stroke under the eraser is read, and cut: the count sees reads.)
			const near = watched(angle)
			expect(eraseFromStroke(near.stroke, { x: 50, y: 0 }, 3)).not.toBeNull()
			expect(near.reads.count).toBeGreaterThan(0)
		}
	})

	test('a value-driven stroke the eraser touches goes whole; one it misses stays', () => {
		const bound = { ...stroke, bind: { h: '$a * 10' } }
		expect(eraseFromStroke(bound, { x: 50, y: 0 }, 3)).toEqual([])
		expect(eraseFromStroke(bound, { x: 50, y: 40 }, 3)).toBeNull()
	})
})

describe('palm rejection', () => {
	test('touch draws until a pen is used, then only pans', () => {
		const palm = new PalmRejection()
		expect(palm.down(1, 'touch')).toBe('tool')
		expect(palm.down(2, 'pen')).toBe('tool')
		expect(palm.down(3, 'touch')).toBe('ignore')
		palm.up(2)
		expect(palm.down(4, 'touch')).toBe('pan')
		expect(palm.down(5, 'mouse')).toBe('tool')
	})

	test('turned off, touch keeps drawing', () => {
		const palm = new PalmRejection(false)
		palm.down(1, 'pen')
		palm.up(1)
		expect(palm.down(2, 'touch')).toBe('tool')
	})

	test('pressure only counts from pens', () => {
		expect(pressureOf({ pointerType: 'mouse', pressure: 0.5 })).toBeNull()
		expect(pressureOf({ pointerType: 'pen', pressure: 0 })).toBeNull()
		expect(pressureOf({ pointerType: 'pen', pressure: 0.7 })).toBe(0.7)
	})
})

describe('the width of the next point', () => {
	test("a pen that reports no pressure for a moment keeps its width; a stroke without pressure is even", () => {
		expect(widthFrom(0.3, 0.2)).toBe(0.3)
		expect(widthFrom(null, 0.2)).toBe(0.2)
		expect(widthFrom(0.3, null)).toBe(0.5)
	})

	test('a stroke that swells steadily keeps only its ends; a swell in its middle is kept', () => {
		expect(simplify([[0, 0, 0.1], [2, 0, 0.18], [10, 0, 0.5]], 0.05, 0.04)).toHaveLength(2)
		expect(simplify([[0, 0, 0.3], [5, 0, 0.4], [10, 0, 0.3]], 0.05, 0.04)).toHaveLength(3)
	})
})

describe('turned strokes', () => {
	test('straightened: the turn goes into the points, the ink stays put', () => {
		const s = strokeFrom([[0, 0, 0.5], [50, 0, 0.5], [100, 0, 0.5]], { size: 4, stroke: 'default', pressure: false })
		const flat = straightened({ ...s, angle: 90 })
		expect(flat.angle).toBeUndefined()
		// Turned a quarter about (50, 0): from (50, -50) to (50, 50).
		expect(Math.round(flat.x)).toBe(50)
		expect(Math.round(flat.y)).toBe(-50)
		expect(Math.round(flat.h)).toBe(100)
	})

	test('erasing the middle of a turned stroke leaves two pieces where it was drawn', () => {
		const s = strokeFrom(Array.from({ length: 21 }, (_, i) => [i * 5, 0, 0.5] as [number, number, number]), { size: 4, stroke: 'default', pressure: false })
		const pieces = eraseFromStroke(straightened({ ...s, angle: 90 }), { x: 50, y: 0 }, 6)
		expect(pieces?.length).toBe(2)
		for (const p of pieces!) expect(Math.round(p.x)).toBe(50)
	})
})