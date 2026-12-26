import { describe, expect, test } from 'bun:test'
import { adjustShape, recognizeShape } from './shape-snap'

/*
	Strokes as a hand draws them: along the outline, a point every couple of units, with a little
	wobble (a fixed one, so the tests are the same each run).
*/

const wobble = (i: number, amount: number) => Math.sin(i * 1.7) * amount + Math.sin(i * 0.37) * amount * 0.6

/** Points along the straight pieces between `corners`, about every 2 units, wobbling by `amount`. */
function traced(corners: [number, number][], amount = 0.8): [number, number, number][] {
	const out: [number, number, number][] = []
	let i = 0
	for (let k = 1; k < corners.length; k++) {
		const [ax, ay] = corners[k - 1]
		const [bx, by] = corners[k]
		const length = Math.hypot(bx - ax, by - ay)
		const steps = Math.max(1, Math.round(length / 2))
		for (let s = k === 1 ? 0 : 1; s <= steps; s++) {
			const t = s / steps
			// Across the line.
			const w = wobble(i++, amount)
			out.push([ax + (bx - ax) * t - ((by - ay) / length) * w, ay + (by - ay) * t + ((bx - ax) / length) * w, 0.5])
		}
	}
	return out
}

/** An ellipse traced round, starting at angle `start`. */
function ellipse(cx: number, cy: number, a: number, b: number, turn = 0, amount = 0.8): [number, number, number][] {
	return Array.from({ length: 160 }, (_, i) => {
		const t = (i / 159) * Math.PI * 2
		const r = 1 + wobble(i, amount) / Math.max(a, b)
		const x = a * Math.cos(t) * r
		const y = b * Math.sin(t) * r
		return [cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn), 0.5] as [number, number, number]
	})
}

const corners = (points: number[][]) => points.filter((p) => p[3] === 1)
const angleOf = (a: number[], b: number[]) => (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI

describe('open strokes', () => {
	test('a nearly straight, nearly level line becomes level', () => {
		const shape = recognizeShape(traced([[0, 0], [200, 8]]))!
		expect(shape.kind).toBe('line')
		expect(shape.points.length).toBe(2)
		expect(shape.points[1][1]).toBeCloseTo(0, 5)
	})

	test('a line at an odd angle keeps it', () => {
		const shape = recognizeShape(traced([[0, 0], [200, 60]]))!
		expect(shape.kind).toBe('line')
		expect(angleOf(shape.points[0], shape.points[1])).toBeCloseTo(angleOf([0, 0], [200, 60]), 0)
	})

	test('an L becomes two straight, sharp pieces', () => {
		const shape = recognizeShape(traced([[0, 0], [3, 150], [160, 150]]))!
		expect(shape.kind).toBe('polyline')
		expect(shape.points.length).toBe(3)
		expect(corners(shape.points).length).toBe(3)
		// Upright then level.
		expect(shape.points[1][0]).toBeCloseTo(shape.points[0][0], 5)
		expect(shape.points[2][1]).toBeCloseTo(shape.points[1][1], 5)
	})

	test('a wavy line stays wavy', () => {
		const squiggle = Array.from({ length: 160 }, (_, i) => [i * 2, Math.sin(i / 20) * 30, 0.5])
		expect(recognizeShape(squiggle)).toBeNull()
	})

	test('a dot is too small to be a shape', () => {
		expect(recognizeShape(traced([[0, 0], [4, 2]]))).toBeNull()
		// Handwriting: an "l", an "L" and a square letter are letters, at any zoom; as big again, they're shapes.
		const letters: [number, number][][] = [[[0, 0], [2, 45]], [[0, 0], [0, 40], [28, 40]], [[0, 0], [40, 0], [40, 40], [0, 40], [0, 0]]]
		for (const letter of letters) {
			expect(recognizeShape(traced(letter))).toBeNull()
			expect(recognizeShape(traced(letter), 0.5)).toBeNull()
			expect(recognizeShape(traced(letter.map(([x, y]) => [x * 3, y * 3])))).not.toBeNull()
			// A highlighter doesn't write: held over a short word, it straightens.
			expect(recognizeShape(traced(letter), 1, false)).not.toBeNull()
		}
	})
})

describe('closed strokes', () => {
	test('a square, started at a corner', () => {
		const shape = recognizeShape(traced([[0, 0], [150, 4], [152, 148], [2, 152], [0, 0]]))!
		expect(shape.kind).toBe('square')
		const [a, b, c] = shape.points
		expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(Math.hypot(c[0] - b[0], c[1] - b[1]), 5)
		// Level: within 7° of it.
		expect(a[1]).toBeCloseTo(b[1], 5)
		expect(shape.points[0]).toEqual(shape.points[shape.points.length - 1])
	})

	test('a square started mid-side is found the same', () => {
		expect(recognizeShape(traced([[75, 0], [150, 0], [150, 150], [0, 150], [0, 0], [75, 0]]))!.kind).toBe('square')
	})

	test('a rectangle keeps its proportions; a turned one keeps its turn', () => {
		expect(recognizeShape(traced([[0, 0], [240, 0], [240, 100], [0, 100], [0, 0]]))!.kind).toBe('rectangle')
		const turn = (20 * Math.PI) / 180
		const at = (x: number, y: number): [number, number] => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)]
		const shape = recognizeShape(traced([at(0, 0), at(240, 0), at(240, 100), at(0, 100), at(0, 0)]))!
		expect(shape.kind).toBe('rectangle')
		const sides = [0, 1, 2, 3].map((i) => ((angleOf(shape.points[i], shape.points[i + 1]) % 90) + 90) % 90)
		for (const side of sides) expect(side).toBeCloseTo(20, 0)
	})

	test('a triangle keeps the angles it was drawn with', () => {
		const drawn: [number, number][] = [[0, 0], [200, 0], [60, 120], [0, 0]]
		const shape = recognizeShape(traced(drawn))!
		expect(shape.kind).toBe('triangle')
		expect(corners(shape.points).length).toBe(4)
		const [a, b, c] = shape.points
		expect(angleOf(a, b)).toBeCloseTo(0, 0)
		expect(angleOf(b, c)).toBeCloseTo(angleOf(drawn[1], drawn[2]), 0)
	})

	test('a nearly even triangle becomes even, standing on its base', () => {
		const h = 150 * Math.sin(Math.PI / 3)
		const shape = recognizeShape(traced([[0, 0], [152, 2], [74, h], [0, 0]]))!
		expect(shape.kind).toBe('regular')
		const [a, b, c] = shape.points
		const side = (p: number[], q: number[]) => Math.hypot(q[0] - p[0], q[1] - p[1])
		expect(side(a, b)).toBeCloseTo(side(b, c), 5)
		expect(side(b, c)).toBeCloseTo(side(c, a), 5)
		expect([a, b, c].some((p, i, all) => Math.abs(p[1] - all[(i + 1) % 3][1]) < 1e-6)).toBe(true)
	})

	test('a hexagon becomes regular', () => {
		const hexagon = Array.from({ length: 7 }, (_, i) => [Math.cos((i * Math.PI) / 3) * 100 + (i % 2) * 3, Math.sin((i * Math.PI) / 3) * 100] as [number, number])
		const shape = recognizeShape(traced(hexagon))!
		expect(shape.kind).toBe('regular')
		expect(shape.points.length).toBe(7)
	})

	test('a circle, and an ellipse that keeps its turn', () => {
		const circle = recognizeShape(ellipse(0, 0, 80, 76))!
		expect(circle.kind).toBe('circle')
		expect(corners(circle.points).length).toBe(0)
		for (const p of circle.points) expect(Math.hypot(p[0], p[1])).toBeCloseTo(78, -1)
		const oval = recognizeShape(ellipse(0, 0, 120, 60, Math.PI / 6))!
		expect(oval.kind).toBe('ellipse')
		// Its far end lies along the 30° it was drawn at.
		const far = oval.points.reduce((best, p) => (Math.hypot(p[0], p[1]) > Math.hypot(best[0], best[1]) ? p : best))
		expect(((angleOf([0, 0], far) % 180) + 180) % 180).toBeCloseTo(30, -1)
	})

	test('a nearly level ellipse becomes level', () => {
		const oval = recognizeShape(ellipse(0, 0, 120, 60, Math.PI / 40))!
		const far = oval.points.reduce((best, p) => (Math.hypot(p[0], p[1]) > Math.hypot(best[0], best[1]) ? p : best))
		expect(far[1]).toBeCloseTo(0, 1)
	})

	test('a blob is not forced into a shape', () => {
		const blob = Array.from({ length: 200 }, (_, i) => {
			const t = (i / 199) * Math.PI * 2
			const r = 80 + Math.sin(t * 3) * 25
			return [Math.cos(t) * r, Math.sin(t) * r, 0.5]
		})
		expect(recognizeShape(blob)).toBeNull()
	})
})

describe('sizing a shape after it forms', () => {
	test('a line keeps its start; its end goes where the pen goes, still straight (and levelled)', () => {
		const line = recognizeShape(traced([[0, 0], [200, 4]]))!
		const moved = adjustShape(line, { x: 200, y: 0 }, { x: 100, y: 150 })
		expect(moved[0]).toEqual(line.points[0])
		expect(moved[1].slice(0, 2)).toEqual([100, 150])
		// Nearly upright: upright.
		const upright = adjustShape(line, { x: 200, y: 0 }, { x: 4, y: 150 })
		expect(upright[1][0]).toBeCloseTo(0, 5)
	})

	test('a closed shape grows about its middle as the pen moves out', () => {
		const square = recognizeShape(traced([[0, 0], [150, 0], [150, 150], [0, 150], [0, 0]]))!
		const middle = square.points.slice(0, -1).reduce((c, p) => ({ x: c.x + p[0] / 4, y: c.y + p[1] / 4 }), { x: 0, y: 0 })
		// The pen was at the corner it ended on; it moves twice as far from the middle.
		const grown = adjustShape(square, { x: 0, y: 0 }, { x: middle.x * -1, y: middle.y * -1 })
		const side = (pts: number[][]) => Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])
		expect(side(grown)).toBeCloseTo(side(square.points) * 2, 5)
		const centre = grown.slice(0, -1).reduce((c, p) => ({ x: c.x + p[0] / 4, y: c.y + p[1] / 4 }), { x: 0, y: 0 })
		expect(centre.x).toBeCloseTo(middle.x, 5)
		expect(grown.filter((p) => p[3] === 1).length).toBe(5)
	})

	test('it turns only when meant to: under 5° is left level', () => {
		const square = recognizeShape(traced([[0, 0], [150, 0], [150, 150], [0, 150], [0, 0]]))!
		const nudge = (deg: number) => {
			const a = Math.atan2(-75, -75) + (deg * Math.PI) / 180
			const r = Math.hypot(75, 75)
			return adjustShape(square, { x: 0, y: 0 }, { x: 75 + Math.cos(a) * r, y: 75 + Math.sin(a) * r })
		}
		const level = nudge(3)
		expect(level[0][1]).toBeCloseTo(level[1][1], 5)
		const turned = nudge(30)
		expect(Math.abs(turned[0][1] - turned[1][1])).toBeGreaterThan(10)
	})

	test('an open bent line turns about its start', () => {
		const bent = recognizeShape(traced([[0, 0], [3, 150], [160, 150]]))!
		const end = { x: bent.points[2][0], y: bent.points[2][1] }
		const moved = adjustShape(bent, end, { x: end.x * 0.5, y: end.y * 0.5 })
		expect(moved[0]).toEqual(bent.points[0])
		expect(moved[2][0]).toBeCloseTo(end.x * 0.5, 5)
	})
})
