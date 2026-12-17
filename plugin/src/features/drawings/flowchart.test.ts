import { describe, expect, test } from 'bun:test'
import { connectedNeighbour, nextShapeFrom } from './flowchart'
import type { BoxElement, DrawingElement, PathElement } from './model'

const ids = { shape: 'n', arrow: 'r' }
const rect = (id: string, x: number, y: number, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x, y, w: 100, h: 60, ...over })
/** A line attached from `from` to `to` (its points don't matter to who it joins). */
const joins = (id: string, from: string | undefined, to: string | undefined): PathElement => ({
	id,
	type: 'arrow',
	x: 0,
	y: 0,
	w: 10,
	h: 0,
	points: [
		[0, 0],
		[10, 0]
	],
	...(from ? { start: { id: from } } : {}),
	...(to ? { end: { id: to } } : {})
})

describe('the next step of a flowchart', () => {
	test('a copy of the shape and its looks only, 80 beyond it, with an arrow between the facing middles', () => {
		const source = rect('a', 0, 0, {
			stroke: 'red',
			fill: 'blue',
			strokeWidth: 3,
			strokeStyle: 'dashed',
			radius: 8,
			opacity: 0.5,
			text: 'Start',
			groups: ['g1'],
			locked: true,
			linkTo: 'z'
		})
		expect(nextShapeFrom([source], 'a', 'right', ids, {})).toEqual({
			shape: { id: 'n', type: 'rectangle', x: 180, y: 0, w: 100, h: 60, stroke: 'red', fill: 'blue', strokeWidth: 3, strokeStyle: 'dashed', radius: 8, opacity: 0.5 },
			arrow: {
				id: 'r',
				type: 'arrow',
				endHead: 'arrow',
				start: { id: 'a', at: [1, 0.5] },
				end: { id: 'n', at: [0, 0.5] },
				// Each end 4 out from its outline, as attached ends sit.
				x: 104,
				y: 30,
				w: 72,
				h: 0,
				points: [
					[0, 0],
					[72, 0]
				]
			}
		})
	})

	test('each direction places it on that side and attaches the facing sides', () => {
		const ellipse = rect('a', 0, 0, { type: 'ellipse' })
		const up = nextShapeFrom([ellipse], 'a', 'up', ids, {})!
		expect(up.shape).toEqual({ id: 'n', type: 'ellipse', x: 0, y: -140, w: 100, h: 60 })
		expect(up.arrow.start).toEqual({ id: 'a', at: [0.5, 0] })
		expect(up.arrow.end).toEqual({ id: 'n', at: [0.5, 1] })
		// From (50, −4) above the ellipse up to (50, −76) under the new one.
		expect([up.arrow.x, up.arrow.y, up.arrow.w, up.arrow.h]).toEqual([50, -76, 0, 72])
		expect(up.arrow.points).toEqual([
			[0, 72],
			[0, 0]
		])

		const left = nextShapeFrom([ellipse], 'a', 'left', ids, {})!
		expect([left.shape.x, left.shape.y]).toEqual([-180, 0])
		expect(left.arrow.start!.at).toEqual([0, 0.5])
		expect(left.arrow.end!.at).toEqual([1, 0.5])

		const down = nextShapeFrom([ellipse], 'a', 'down', ids, {}, 40)!
		expect([down.shape.x, down.shape.y]).toEqual([0, 100])
		expect(down.arrow.start!.at).toEqual([0.5, 1])
		expect(down.arrow.end!.at).toEqual([0.5, 0])
	})

	test('a taken spot slides the new shape across, one way then the other, a size plus 20 at a time', () => {
		const source = rect('a', 0, 0)
		const onSpot = rect('b', 180, 0)
		// Covers the first slide down (y 80–140).
		const below = rect('c', 200, 100, { w: 50, h: 50 })
		const step = nextShapeFrom([source, onSpot, below], 'a', 'right', ids, {})!
		expect([step.shape.x, step.shape.y]).toEqual([180, -80])
		// The arrow still joins the facing middles: (104, 30) to (176, −50).
		expect([step.arrow.x, step.arrow.y, step.arrow.w, step.arrow.h]).toEqual([104, -50, 72, 80])
		expect(step.arrow.points).toEqual([
			[0, 80],
			[72, 0]
		])
		// Only the spot itself taken: the first slide (down, for a step right) is free.
		expect(nextShapeFrom([source, onSpot], 'a', 'right', ids, {})!.shape.y).toBe(80)
		// A step down slides right first: across by its width plus 20.
		expect(nextShapeFrom([source, rect('b', 0, 140)], 'a', 'down', ids, {})!.shape.x).toBe(120)
	})

	test('frames and lines are not in the way; with every spot taken it takes the first', () => {
		const source = rect('a', 0, 0)
		const frame = rect('f', -50, -50, { type: 'frame', w: 600, h: 400 })
		const line: PathElement = { id: 'l', type: 'line', x: 150, y: 0, w: 200, h: 60, points: [[0, 0], [200, 60]] }
		expect(nextShapeFrom([frame, source, line], 'a', 'right', ids, {})!.shape.y).toBe(0)
		const wall = rect('w', 150, -100000, { w: 1000, h: 200000 })
		expect(nextShapeFrom([source, wall], 'a', 'right', ids, {})!.shape).toMatchObject({ x: 180, y: 0 })
	})

	test('the arrow takes the drawing’s line look, but its own id, type, ends and points', () => {
		const look: Partial<PathElement> = { stroke: 'green', strokeWidth: 2, route: 'elbow', endHead: 'triangle', startHead: 'circle', id: 'other', type: 'line', points: [[9, 9]] }
		const arrow = nextShapeFrom([rect('a', 0, 0)], 'a', 'right', ids, look)!.arrow
		expect(arrow).toMatchObject({ id: 'r', type: 'arrow', stroke: 'green', strokeWidth: 2, route: 'elbow', endHead: 'triangle', startHead: 'circle' })
		expect(arrow.points).toEqual([
			[0, 0],
			[72, 0]
		])
	})

	test('a turned shape steps beside its unturned box, the arrow leaving its turned side', () => {
		const step = nextShapeFrom([rect('a', 0, 0, { angle: 90 })], 'a', 'right', ids, {})!
		expect(step.shape).toEqual({ id: 'n', type: 'rectangle', x: 180, y: 0, w: 100, h: 60 })
		// Its right middle (104, 30) turned 90° about (50, 30): (50, 84), below it.
		const [first, last] = step.arrow.points.map(([x, y]) => [step.arrow.x + x, step.arrow.y + y])
		expect(first[0]).toBeCloseTo(50, 9)
		expect(first[1]).toBeCloseTo(84, 9)
		expect(last[0]).toBeCloseTo(176, 9)
		expect(last[1]).toBeCloseTo(30, 9)
	})

	test('no step from anything but a rectangle, ellipse or diamond', () => {
		expect(nextShapeFrom([rect('t', 0, 0, { type: 'text' })], 't', 'right', ids, {})).toBeNull()
		expect(nextShapeFrom([rect('d', 0, 0, { type: 'diamond' })], 'd', 'right', ids, {})!.shape.type).toBe('diamond')
		expect(nextShapeFrom([], 'gone', 'right', ids, {})).toBeNull()
	})
})

describe('moving along a flowchart', () => {
	// `c` centred (50, 50); the rest by their centres.
	const c = rect('c', 0, 20, { h: 60 })
	const elements: DrawingElement[] = [
		c,
		// Right, 300 away, by an arrow from c.
		rect('r', 300, 20),
		// Right, 600 away, by a line into c (joined the other way round).
		rect('rr', 600, 20),
		// Down, 300 away.
		rect('d', 0, 320),
		// Down-right at 45°, 424 away: inside both cones.
		rect('diag', 300, 320),
		// Down and a little left (−100, 300): 71.6° off the left, so not that way.
		rect('steep', -100, 320),
		// Nearest of all, to the right, but joined to nothing.
		rect('u', 150, 20),
		joins('a1', 'c', 'r'),
		joins('a2', 'rr', 'c'),
		joins('a3', 'c', 'd'),
		joins('a4', 'diag', 'c'),
		joins('a5', 'c', 'steep'),
		// Attached at one end only, or to itself: joins nothing.
		joins('a6', 'c', undefined),
		joins('a7', 'c', 'c')
	]

	test('picks the nearest joined shape that way, ignoring unjoined ones', () => {
		expect(connectedNeighbour(elements, 'c', 'right')).toBe('r')
		expect(connectedNeighbour(elements, 'c', 'down')).toBe('d')
		expect(connectedNeighbour(elements, 'r', 'left')).toBe('c')
		expect(connectedNeighbour(elements, 'rr', 'left')).toBe('c')
	})

	test('only within 60° of the direction', () => {
		expect(connectedNeighbour(elements, 'c', 'left')).toBeNull()
		expect(connectedNeighbour(elements, 'c', 'up')).toBeNull()
		// Without the nearer ones, the diagonal is still that way, both right and down.
		const fewer = elements.filter((el) => !['a1', 'a2', 'a3', 'a5'].includes(el.id))
		expect(connectedNeighbour(fewer, 'c', 'right')).toBe('diag')
		expect(connectedNeighbour(fewer, 'c', 'down')).toBe('diag')
	})

	test('nothing from a shape that isn’t there', () => {
		expect(connectedNeighbour(elements, 'gone', 'right')).toBeNull()
	})
})
