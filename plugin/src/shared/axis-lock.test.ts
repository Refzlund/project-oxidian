import { describe, expect, test } from 'bun:test'
import { gridAlong, keepToRay, nearestRay, rayLine, rayRadius, rayRelease, slideAlong, steadyRay, type Ray } from './axis-lock'

/** A point this far out at this angle (degrees, down the screen as y grows). */
const out = (degrees: number, distance = 100) => ({ x: distance * Math.cos((degrees * Math.PI) / 180), y: distance * Math.sin((degrees * Math.PI) / 180) })
const zero = { x: 0, y: 0 }
const across: Ray = { x: 1, y: 0 }
const half = Math.SQRT1_2

describe('the eight rays', () => {
	test('the nearest one, exactly straight on the axes; none without travel', () => {
		expect(nearestRay(10, 3)).toEqual({ x: 1, y: 0 })
		expect(nearestRay(-1, -50)).toEqual({ x: 0, y: -1 })
		const diagonal = nearestRay(-9, 10)!
		expect(diagonal.x).toBeCloseTo(-half, 12)
		expect(diagonal.y).toBeCloseTo(half, 12)
		expect(nearestRay(0, 0)).toBeNull()
	})

	test('one held stays a little past halfway to the next, then gives way', () => {
		const past = (degrees: number) => steadyRay(out(degrees).x, out(degrees).y, across, 1)
		// (Halfway is 22.5°, where the nearest is already the diagonal.)
		expect(nearestRay(out(27).x, out(27).y)).not.toEqual(across)
		expect(past(27)).toBe(across)
		expect(past(-28)).toBe(across)
		expect(past(29)!.y).toBeCloseTo(half, 12)
		expect(past(180)!.x).toBe(-1)
	})

	test('near the start the one held stays whatever the direction, and a trembling hand past it changes nothing', () => {
		expect(steadyRay(0, 5, across, 12)).toBe(across)
		expect(steadyRay(0, 13, across, 12)).toEqual({ x: 0, y: 1 })
		// (The two numbers go together: a pixel's tremor at `rayRadius` turns the pointer less than `rayRelease`.)
		expect(Math.atan(1.2 / rayRadius)).toBeLessThan(rayRelease)
	})
})

describe('a point kept to a ray', () => {
	test('lands on it, from where the drag began; Shift let go, it is the pointer again and the ray is dropped', () => {
		const kept = keepToRay({ x: 10, y: 20 }, { x: 110, y: 27 }, true, null, 1)
		expect(kept).toEqual({ at: { x: 110, y: 20 }, ray: across })
		const free = keepToRay({ x: 10, y: 20 }, { x: 110, y: 27 }, false, kept.ray, 1)
		expect(free).toEqual({ at: { x: 110, y: 27 }, ray: null })
	})

	test('a diagonal moves both ways alike', () => {
		const { at } = keepToRay(zero, { x: 60, y: 40 }, true, null, 1)
		expect(at.x).toBeCloseTo(50, 9)
		expect(at.y).toBeCloseTo(50, 9)
	})

	test('how near the start counts as near is on screen, so it follows the zoom', () => {
		expect(keepToRay(zero, { x: 0, y: 10 }, true, across, 1).ray).toBe(across)
		expect(keepToRay(zero, { x: 0, y: 10 }, true, across, 4).ray).toEqual({ x: 0, y: 1 })
	})
})

describe('snapping along the ray', () => {
	test('across, only a snap across is met: the other would leave the ray', () => {
		expect(slideAlong(4, 3, across)).toEqual({ dx: 4, dy: 0, meetsX: true, meetsY: false })
		expect(slideAlong(null, 3, across)).toEqual({ dx: 0, dy: 0, meetsX: false, meetsY: false })
	})

	test('on a diagonal the nearer snap is met, the other way following; both when one slide meets both', () => {
		const diagonal = { x: half, y: half }
		const nearer = slideAlong(5, -2, diagonal)
		expect(nearer.meetsX).toBe(false)
		expect(nearer.meetsY).toBe(true)
		expect(nearer.dx).toBeCloseTo(-2, 9)
		expect(nearer.dy).toBeCloseTo(-2, 9)
		expect(slideAlong(3, 3, diagonal)).toMatchObject({ meetsX: true, meetsY: true })
		// (No snap on an axis is not a snap of 0.)
		expect(slideAlong(5, null, diagonal).dx).toBeCloseTo(5, 9)
	})

	test('onto the grid along the ray, staying on it', () => {
		expect(gridAlong({ x: 47, y: 13 }, across, 20)).toEqual({ x: 40, y: 13 })
		expect(gridAlong({ x: 13, y: 47 }, { x: 0, y: -1 }, 20)).toEqual({ x: 13, y: 40 })
		// (From 3, 5 down the diagonal: x lands on the grid, y keeps the ray.)
		expect(gridAlong({ x: 33, y: 35 }, { x: half, y: half }, 20)).toEqual({ x: 40, y: 42 })
		expect(gridAlong({ x: 47, y: 13 }, across, 0)).toEqual({ x: 47, y: 13 })
	})
})

test('the guide crosses the view, however far away the drag began', () => {
	const line = rayLine({ x: 100000, y: 30 }, across, { w: 800, h: 600 })
	expect(line.y1).toBe(30)
	expect(line.y2).toBe(30)
	expect(Math.min(line.x1, line.x2)).toBeLessThan(0)
	expect(Math.max(line.x1, line.x2)).toBeGreaterThan(800)
	expect(Math.abs(line.x2 - line.x1)).toBeLessThan(4000)
})
