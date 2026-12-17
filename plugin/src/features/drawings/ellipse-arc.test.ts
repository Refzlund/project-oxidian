import { describe, expect, test } from 'bun:test'
import { arcAngleAt, arcHandles, arcHits, arcOutlinePoint, arcPathD, isArc, withArcEnd } from './ellipse-arc'
import type { BoxElement } from './model'

/** A 100 × 50 ellipse at (0, 0), or as `over` says. */
const ellipse = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 'e', type: 'ellipse', x: 0, y: 0, w: 100, h: 50, ...over })

describe('which ellipses are slices', () => {
	test('only an ellipse with a sweep strictly between 0 and 360', () => {
		expect(isArc(ellipse({ arcSweep: 90 }))).toBe(true)
		expect(isArc(ellipse({ arcSweep: 359.5 }))).toBe(true)
		expect(isArc(ellipse())).toBe(false)
		expect(isArc(ellipse({ arcSweep: 0 }))).toBe(false)
		expect(isArc(ellipse({ arcSweep: 360 }))).toBe(false)
		expect(isArc(ellipse({ type: 'rectangle', arcSweep: 90 }))).toBe(false)
	})
})

describe('the path a slice draws', () => {
	test('a quarter wedge: in from the centre, round clockwise, back (small arc)', () => {
		expect(arcPathD(100, 50, 0, 90, false)).toBe('M50,25 L100,25 A50,25 0 0 1 50,50 Z')
	})

	test('three quarters takes the large arc; an open one is only the curve', () => {
		expect(arcPathD(100, 50, 0, 270, true)).toBe('M100,25 A50,25 0 1 1 50,0')
		expect(arcPathD(100, 50, 0, 270, false)).toBe('M50,25 L100,25 A50,25 0 1 1 50,0 Z')
	})

	test('angles are on the ellipse’s own circle, not the box’s diagonal', () => {
		// 45° on a 100 × 50 ellipse is (50 + 50·cos 45°, 25 + 25·sin 45°), not where a 45° ray meets it.
		expect(arcPathD(100, 50, 45, 90, true)).toBe('M85.355,42.678 A50,25 0 0 1 14.645,42.678')
	})

	test('a full sweep draws the whole ellipse in two halves', () => {
		expect(arcPathD(100, 50, 0, 360, true)).toBe('M100,25 A50,25 0 1 1 0,25 A50,25 0 1 1 100,25 Z')
	})
})

describe('picking a slice', () => {
	// A quarter wedge, bottom-right of the box, turned a quarter clockwise: it now lies bottom-left of the centre.
	const turnedWedge = ellipse({ arcSweep: 90, fill: 'red', angle: 90 })

	test('a turned wedge is picked inside where it now is, not where it was', () => {
		expect(arcHits(turnedWedge, { x: 40, y: 50 })).toBe(true)
		expect(arcHits(turnedWedge, { x: 40, y: 0 })).toBe(false)
		// Unturned, the same point is off the wedge and 10 from its nearest edge.
		expect(arcHits(ellipse({ arcSweep: 90, fill: 'red' }), { x: 40, y: 50 })).toBe(false)
	})

	test("a wedge whose inside doesn't count is picked only near its edges", () => {
		expect(arcHits(turnedWedge, { x: 40, y: 50 }, 6, false)).toBe(false)
		// Its straight edge from the centre to 3 o'clock is now from the centre (50, 25) down to (50, 75).
		expect(arcHits(turnedWedge, { x: 52, y: 60 }, 6, false)).toBe(true)
	})

	test('an open arc is picked only along its curve', () => {
		const arc = ellipse({ arcSweep: 90, arcOpen: true, fill: 'red' })
		expect(arcHits(arc, { x: 50, y: 52 })).toBe(true)
		expect(arcHits(arc, { x: 85.4, y: 44 })).toBe(true)
		// The centre and the inside are not part of it.
		expect(arcHits(arc, { x: 50, y: 25 })).toBe(false)
		expect(arcHits(arc, { x: 70, y: 35 })).toBe(false)
	})

	test("the part cut away isn't picked", () => {
		const wedge = ellipse({ arcSweep: 90, fill: 'red' })
		// Top-left quarter of the ellipse, well inside it.
		expect(arcHits(wedge, { x: 30, y: 15 })).toBe(false)
		expect(arcHits(wedge, { x: 70, y: 35 })).toBe(true)
	})
})

describe('the handles', () => {
	test('on a wide ellipse, at the parametric angles of its two ends', () => {
		const { from, to } = arcHandles(ellipse({ x: 10, y: 20, w: 200, h: 100, arcFrom: 45, arcSweep: 90 }))
		expect(from.x).toBeCloseTo(180.711, 3)
		expect(from.y).toBeCloseTo(105.355, 3)
		expect(to.x).toBeCloseTo(39.289, 3)
		expect(to.y).toBeCloseTo(105.355, 3)
	})

	test('turned with the ellipse', () => {
		const { from, to } = arcHandles(ellipse({ arcSweep: 90, angle: 90 }))
		expect(from.x).toBeCloseTo(50, 6)
		expect(from.y).toBeCloseTo(75, 6)
		expect(to.x).toBeCloseTo(25, 6)
		expect(to.y).toBeCloseTo(25, 6)
	})

	test('the outline point at any angle', () => {
		const p = arcOutlinePoint(ellipse({ x: 10, y: 20, w: 200, h: 100 }), 180)
		expect(p.x).toBeCloseTo(10, 6)
		expect(p.y).toBeCloseTo(70, 6)
	})

	test("the angle under the pointer undoes the box's aspect and the rotation", () => {
		const wide = ellipse({ x: 10, y: 20, w: 200, h: 100 })
		// The box's corner direction is 45° on the ellipse's circle (a ray's angle there would be 26.57°).
		expect(arcAngleAt(wide, { x: 210, y: 120 })).toBeCloseTo(45, 6)
		expect(arcAngleAt(wide, { x: 110, y: 170 })).toBeCloseTo(90, 6)
		expect(arcAngleAt(wide, { x: 10, y: 70 })).toBeCloseTo(180, 6)
		expect(arcAngleAt(wide, { x: 110, y: 0 })).toBeCloseTo(270, 6)
		// Turned a quarter, 3 o'clock on the ellipse is straight below its centre.
		expect(arcAngleAt(ellipse({ angle: 90 }), { x: 50, y: 75 })).toBeCloseTo(0, 6)
	})
})

describe('dragging an end', () => {
	const quarter = ellipse({ arcFrom: 0, arcSweep: 90 })

	test('the end moves, the start stays', () => {
		expect(withArcEnd(quarter, 'to', 133)).toMatchObject({ arcFrom: 0, arcSweep: 133 })
	})

	test('the start moves, the end stays', () => {
		expect(withArcEnd(quarter, 'from', 20)).toMatchObject({ arcFrom: 20, arcSweep: 70 })
		// Past the end, it wraps round: the slice now goes from 100° all the way round to 90°.
		expect(withArcEnd(quarter, 'from', 100)).toMatchObject({ arcFrom: 100, arcSweep: 350 })
	})

	test('snapping rounds the sweep, the other end staying put', () => {
		expect(withArcEnd(quarter, 'to', 133, 15)).toMatchObject({ arcFrom: 0, arcSweep: 135 })
		// 68° rounds to 75°, so the start goes to 90 − 75 = 15.
		expect(withArcEnd(quarter, 'from', 22, 15)).toMatchObject({ arcFrom: 15, arcSweep: 75 })
	})

	test('ends brought together close it whole, its slice fields dropped', () => {
		const open = { ...quarter, arcOpen: true }
		const whole = withArcEnd(open, 'to', 355, 15)
		expect('arcFrom' in whole || 'arcSweep' in whole || 'arcOpen' in whole).toBe(false)
		expect(whole).toMatchObject({ id: 'e', type: 'ellipse', w: 100, h: 50 })
		// Without snapping, within half a degree either side of the start.
		expect('arcSweep' in withArcEnd(quarter, 'to', 359.8)).toBe(false)
		expect('arcSweep' in withArcEnd(quarter, 'to', 0.3)).toBe(false)
		expect(withArcEnd(quarter, 'to', 359)).toMatchObject({ arcSweep: 359 })
	})

	test('a whole ellipse is cut from 3 o’clock', () => {
		expect(withArcEnd(ellipse(), 'to', 270)).toMatchObject({ arcFrom: 0, arcSweep: 270 })
		expect(withArcEnd(ellipse(), 'from', 90)).toMatchObject({ arcFrom: 90, arcSweep: 270 })
	})

	test('nothing to change, or not an ellipse: the same element', () => {
		expect(withArcEnd(quarter, 'to', 90)).toBe(quarter)
		const whole = ellipse()
		expect(withArcEnd(whole, 'to', 0.1)).toBe(whole)
		const box = ellipse({ type: 'rectangle' })
		expect(withArcEnd(box, 'to', 45)).toBe(box)
	})
})
