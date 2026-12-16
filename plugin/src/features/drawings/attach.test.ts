import { describe, expect, test } from 'bun:test'
import { copies, reroute } from './edit'
import { absolutePoints, attachableAt, attachedEnd, attachmentAt, routeArrow } from './geometry'
import type { BoxElement, DrawingElement, PathElement } from './model'
import { routeKey, routeLine } from './routing'

/** A 100 × 50 rectangle at (0, 0), or as `over` says. */
const rect = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 50, ...over })

/** A straight line through `points`, as the editor keeps it (relative to its box). */
function line(id: string, points: [number, number][], over: Partial<PathElement> = {}): PathElement {
	const xs = points.map((p) => p[0])
	const ys = points.map((p) => p[1])
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	return { id, type: 'arrow', x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points: points.map(([px, py]) => [px - x, py - y]), ...over }
}

const byIdIn = (list: DrawingElement[]) => (id: string) => list.find((el) => el.id === id)
const ends = (el: PathElement) => {
	const pts = absolutePoints(el)
	return [pts[0], pts[pts.length - 1]].map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100])
}

describe('where on a shape an end attaches', () => {
	test('near a side: that place on it, kept as fractions of the box', () => {
		expect(attachmentAt(rect(), { x: 30, y: -3 }, 4)).toEqual({ id: 'r', at: [0.3, 0] })
		expect(attachmentAt(rect(), { x: 102, y: 20 }, 4)).toEqual({ id: 'r', at: [1, 0.4] })
	})

	test('near the middle of a side, it snaps to the middle; past the snap it stays off it', () => {
		// 3 units from the middle of the top side, within a snap of 4.
		expect(attachmentAt(rect(), { x: 53, y: 1 }, 4)).toEqual({ id: 'r', at: [0.5, 0] })
		// 5 units off: 55%.
		expect(attachmentAt(rect(), { x: 55, y: 1 }, 4)).toEqual({ id: 'r', at: [0.55, 0] })
		// Exactly on the snap's edge still snaps; just past it doesn't.
		expect(attachmentAt(rect(), { x: 54, y: 0 }, 4).at).toEqual([0.5, 0])
		expect(attachmentAt(rect(), { x: 54.5, y: 0 }, 4).at).toEqual([0.545, 0])
	})

	test('deep inside a shape, the end is free (it faces the other end, as before)', () => {
		expect(attachmentAt(rect({ w: 200, h: 200 }), { x: 100, y: 100 }, 4)).toEqual({ id: 'r' })
	})

	test('inside a thin shape (a one-line text), past a snap’s reach of its outline, the end is free too', () => {
		// 14 from the top and bottom of a 28-high text, with a snap of 8: met from where the arrow comes.
		expect(attachmentAt(rect({ type: 'text', w: 200, h: 28 }), { x: 100, y: 14 }, 8)).toEqual({ id: 'r' })
		// Within reach of the bottom: fixed there.
		expect(attachmentAt(rect({ type: 'text', w: 200, h: 28 }), { x: 60, y: 22 }, 8)).toEqual({ id: 'r', at: [0.3, 1] })
	})

	test('ends on an ellipse and a diamond stand off square to their outline', () => {
		const ellipse = rect({ type: 'ellipse', w: 100, h: 60 })
		expect(attachedEnd(ellipse, { id: 'r', at: [1, 0.5] }, { x: 0, y: 0 })).toEqual({ x: 104, y: 30 })
		const diamond = rect({ type: 'diamond', w: 100, h: 100 })
		const p = attachedEnd(diamond, { id: 'r', at: [0.75, 0.25] }, { x: 0, y: 0 })
		expect([Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]).toEqual([77.83, 22.17])
	})

	test('an ellipse snaps to its four extremes; a diamond to its corners and sides’ middles', () => {
		const ellipse = rect({ type: 'ellipse', w: 100, h: 100 })
		expect(attachmentAt(ellipse, { x: 52, y: -1 }, 4)).toEqual({ id: 'r', at: [0.5, 0] })
		const diamond = rect({ type: 'diamond', w: 100, h: 100 })
		expect(attachmentAt(diamond, { x: 99, y: 52 }, 4)).toEqual({ id: 'r', at: [1, 0.5] })
		expect(attachmentAt(diamond, { x: 76, y: 26 }, 4)).toEqual({ id: 'r', at: [0.75, 0.25] })
	})

	test('a fixed place stays where it is on the shape, the shape moved or turned', () => {
		const shape = rect({ x: 200, y: 100 })
		expect(attachedEnd(shape, { id: 'r', at: [0.45, 1] }, { x: 0, y: 0 })).toEqual({ x: 245, y: 154 })
		// Turned half round: the bottom side's 45% is the top side's 55%, seen from outside.
		const p = attachedEnd({ ...shape, angle: 180 }, { id: 'r', at: [0.45, 1] }, { x: 0, y: 0 })
		expect([Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]).toEqual([255, 96])
	})

	test('a file’s malformed `at` is as if there were none', () => {
		const toward = { x: 50, y: -100 }
		const free = attachedEnd(rect(), { id: 'r' }, toward)
		expect(attachedEnd(rect(), { id: 'r', at: ['a', 2] as unknown as [number, number] }, toward)).toEqual(free)
	})
})

describe('arrows on other lines', () => {
	const base = line('base', [
		[0, 0],
		[200, 0]
	])

	test('an end over a line attaches along it, snapping to its middle', () => {
		expect(attachmentAt(base, { x: 60, y: 2 }, 4)).toEqual({ id: 'base', along: 0.3 })
		expect(attachmentAt(base, { x: 103, y: -2 }, 4)).toEqual({ id: 'base', along: 0.5 })
	})

	test('a line counts away from its ends only, and never one attached to the line being drawn', () => {
		expect(attachableAt([base], { x: 100, y: 1 }, 'new')?.id).toBe('base')
		// Near its tip (where it usually meets a shape), the shape below is what's meant.
		expect(attachableAt([rect({ x: 195, y: -20, w: 40, h: 40 }), base], { x: 198, y: 0 }, 'new')?.id).toBe('r')
		const onNew = { ...base, end: { id: 'new' } }
		expect(attachableAt([onNew], { x: 100, y: 1 }, 'new')).toBeNull()
	})

	test('an arrow on a line follows it when that line moves, through a chain', () => {
		const branch = line('branch', [
			[100, 100],
			[100, 0]
		], { end: { id: 'base', along: 0.5 } })
		const twig = line('twig', [
			[0, 100],
			[100, 50]
		], { end: { id: 'branch', along: 0.5 } })
		const moved = { ...base, y: 40 }
		const out = reroute([moved, branch, twig])
		expect(ends(out[1] as PathElement)).toEqual([
			[100, 100],
			[100, 40]
		])
		// The twig meets the branch's middle as it now is: (100, 70).
		expect(ends(out[2] as PathElement)[1]).toEqual([100, 70])
	})

	test('two lines on each other settle rather than loop for ever', () => {
		const a = line('a', [
			[0, 0],
			[100, 0]
		], { end: { id: 'b', along: 0.5 } })
		const b = line('b', [
			[50, -50],
			[50, 50]
		], { end: { id: 'a', along: 0.5 } })
		// Edit after edit, neither pulls the other in: the ends hung on each other stay where they are.
		let out = reroute([a, b]) as PathElement[]
		for (let i = 0; i < 5; i++) out = reroute(out) as PathElement[]
		expect(out.map((el) => Math.hypot(el.w, el.h))).toEqual([100, 100])
		// …and keep their attachments.
		expect(out[0].end).toEqual({ id: 'b', along: 0.5 })
	})

	test('on an elbow line, the end sits on the line as drawn, not on its straight chord', () => {
		const shapes = [rect({ id: 's', x: 0, y: 0, w: 40, h: 40 }), rect({ id: 't', x: 200, y: 200, w: 40, h: 40 })]
		const elbow = line('e', [
			[40, 20],
			[200, 220]
		], { route: 'elbow', start: { id: 's' }, end: { id: 't' } })
		const arrow = line('x', [
			[300, 0],
			[120, 120]
		], { end: { id: 'e', along: 0.5 } })
		const out = reroute([...shapes, elbow, arrow])
		const drawn = routeLine(out[2] as PathElement, out, byIdIn(out)).points
		const tip = absolutePoints(out[3] as PathElement).at(-1)!
		const onIt = drawn.some((p, i) => i > 0 && Math.abs((drawn[i - 1].x - tip.x) * (p.y - tip.y) - (drawn[i - 1].y - tip.y) * (p.x - tip.x)) < 1e-6 && Math.min(drawn[i - 1].x, p.x) - 1e-6 <= tip.x && tip.x <= Math.max(drawn[i - 1].x, p.x) + 1e-6 && Math.min(drawn[i - 1].y, p.y) - 1e-6 <= tip.y && tip.y <= Math.max(drawn[i - 1].y, p.y) + 1e-6)
		expect(onIt).toBe(true)
	})
})

describe('routing with fixed places', () => {
	test('a right-angled route leaves a fixed end straight out of its side, a long side included', () => {
		const a = rect({ id: 'a', x: 0, y: 0, w: 200, h: 50 })
		const b = rect({ id: 'b', x: 400, y: -200, w: 100, h: 50 })
		const arrow = routeArrow(line('x', [
			[0, 0],
			[1, 1]
		], { route: 'elbow', start: { id: 'a', at: [0.2, 0] }, end: { id: 'b' } }), byIdIn([a, b]))
		const drawn = routeLine(arrow, [a, b, arrow], byIdIn([a, b])).points
		expect(drawn[0]).toEqual({ x: 40, y: -4 })
		// Up out of the top, not sideways along it.
		expect(drawn[1].x).toBe(40)
		expect(drawn[1].y).toBeLessThan(-4)
	})

	test('where on its shape an end is fixed is part of what its route depends on', () => {
		const a = rect({ id: 'a' })
		const one = line('x', [
			[0, 0],
			[300, 0]
		], { route: 'elbow', start: { id: 'a', at: [1, 0.4] } })
		const two = { ...one, start: { id: 'a', at: [1, 0.6] as [number, number] } }
		expect(routeKey(one, [a, one], byIdIn([a]))).not.toBe(routeKey(two, [a, two], byIdIn([a])))
	})

	test('the other end faces a fixed end, not the shape’s centre', () => {
		const a = rect({ id: 'a', x: 0, y: 0, w: 100, h: 100 })
		const b = rect({ id: 'b', x: 300, y: 0, w: 100, h: 100 })
		const arrow = line('x', [
			[0, 0],
			[1, 1]
		], { start: { id: 'a' }, end: { id: 'b', at: [0, 0.2] } })
		const out = routeArrow(arrow, byIdIn([a, b]))
		expect(ends(out)[1]).toEqual([296, 20])
	})

	test('copies keep where on their shapes their ends were', () => {
		const made = copies([rect({ id: 'a' }), line('x', [
			[0, 0],
			[50, 100]
		], { start: { id: 'a', at: [0.3, 1] } })], 0, 0, () => 0.5)
		const arrow = made.find((el) => el.type === 'arrow') as PathElement
		expect(arrow.start?.at).toEqual([0.3, 1])
		expect(arrow.start?.id).not.toBe('a')
	})
})
