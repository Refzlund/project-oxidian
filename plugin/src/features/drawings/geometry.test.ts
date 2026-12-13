import { describe, expect, test } from 'bun:test'
import { attachPoint, boundsOf, elementAt, fitTo, hits, outlinedShapeAround, resizeBox, rotate, routeArrow, snapToOthers, squareFrom, turned } from './geometry'
import type { BoxElement, CommentElement, PathElement, StrokeElement } from './model'

const rect = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 50, ...over })

describe('hit testing', () => {
	test('unfilled shapes are picked near their outline, filled or labelled ones inside too', () => {
		expect(hits(rect(), { x: 50, y: 25 })).toBe(false)
		expect(hits(rect(), { x: 2, y: 25 })).toBe(true)
		expect(hits(rect({ fill: 'red' }), { x: 50, y: 25 })).toBe(true)
		expect(hits(rect({ text: 'Label' }), { x: 50, y: 25 })).toBe(true)
		// A text with nothing but a table's rules left is empty.
		expect(hits(rect({ text: '\n\n<!-- oxidian-format\no-1: fill red\n-->' }), { x: 50, y: 25 })).toBe(false)
	})

	test('images are picked anywhere on them', () => {
		expect(hits(rect({ type: 'image', src: 'a.png' }), { x: 50, y: 25 })).toBe(true)
		expect(hits(rect({ type: 'image', src: 'a.png' }), { x: 150, y: 25 })).toBe(false)
		expect(hits(rect({ type: 'icon', icon: 'lucide-star' }), { x: 50, y: 25 })).toBe(true)
		// (An embed draws no outline to pick it by: its whole box is it.)
		expect(hits(rect({ type: 'embed', src: 'Note' }), { x: 50, y: 25 })).toBe(true)
	})

	test('ellipses and diamonds use their real outline', () => {
		const ellipse = rect({ type: 'ellipse', fill: 'blue' })
		expect(hits(ellipse, { x: 50, y: 25 })).toBe(true)
		expect(hits(ellipse, { x: 3, y: 3 }, 1)).toBe(false)
		const diamond = rect({ type: 'diamond', fill: 'blue' })
		expect(hits(diamond, { x: 5, y: 5 }, 1)).toBe(false)
		expect(hits(diamond, { x: 50, y: 25 })).toBe(true)
	})

	test('rotated shapes', () => {
		const tall = rect({ fill: 'red', angle: 90 })
		// Turned a quarter, the 100×50 box covers x 25–75, y −25–75.
		expect(hits(tall, { x: 50, y: -20 })).toBe(true)
		expect(hits(tall, { x: 5, y: 25 }, 1)).toBe(false)
		const b = boundsOf(tall)
		expect(Math.round(b.x)).toBe(25)
		expect(Math.round(b.h)).toBe(100)
	})

	test('lines and strokes by distance', () => {
		const line: PathElement = { id: 'l', type: 'line', x: 0, y: 0, w: 100, h: 0, points: [[0, 0], [100, 0]] }
		expect(hits(line, { x: 50, y: 4 })).toBe(true)
		expect(hits(line, { x: 50, y: 20 })).toBe(false)
		const stroke: StrokeElement = { id: 's', type: 'stroke', x: 10, y: 10, w: 0, h: 0, points: [[0, 0, 0.5]], size: 8 }
		expect(hits(stroke, { x: 12, y: 12 })).toBe(true)
	})

	test("an unfilled shape's empty inside picks it, the topmost one first", () => {
		const outer = rect({ id: 'outer', w: 200, h: 200 })
		const inner = rect({ id: 'inner', x: 50, y: 50, w: 50, h: 50 })
		expect(outlinedShapeAround([outer, inner], { x: 75, y: 75 })?.id).toBe('inner')
		expect(outlinedShapeAround([outer, inner], { x: 150, y: 150 })?.id).toBe('outer')
		expect(outlinedShapeAround([outer], { x: 250, y: 25 })).toBeNull()
	})

	test('by its real outline, and never a frame, text or line', () => {
		const ellipse = rect({ type: 'ellipse' })
		expect(outlinedShapeAround([ellipse], { x: 50, y: 25 })?.id).toBe('r')
		expect(outlinedShapeAround([ellipse], { x: 3, y: 3 })).toBeNull()
		expect(outlinedShapeAround([rect({ type: 'diamond' })], { x: 5, y: 5 })).toBeNull()
		expect(outlinedShapeAround([rect({ type: 'frame' })], { x: 50, y: 25 })).toBeNull()
		expect(outlinedShapeAround([rect({ type: 'text' })], { x: 50, y: 25 })).toBeNull()
	})

	test('the topmost element wins', () => {
		const a = rect({ id: 'a', fill: 'red' })
		const b = rect({ id: 'b', fill: 'blue' })
		expect(elementAt([a, b], { x: 50, y: 25 })?.id).toBe('b')
	})
})

describe('arrows', () => {
	test('attach to the outline, facing the other end', () => {
		const p = attachPoint(rect(), { x: 300, y: 25 }, 0)
		expect(p).toEqual({ x: 100, y: 25 })
		const e = attachPoint(rect({ type: 'ellipse', w: 100, h: 100 }), { x: 50, y: -300 }, 0)
		expect(Math.round(e.y)).toBe(0)
	})

	test('attached arrows follow their shapes', () => {
		const a = rect({ id: 'a' })
		const b = rect({ id: 'b', x: 300 })
		const arrow: PathElement = { id: 'x', type: 'arrow', x: 0, y: 0, w: 1, h: 1, points: [[0, 0], [1, 1]], start: { id: 'a' }, end: { id: 'b' } }
		const lookup = (id: string) => (id === 'a' ? a : id === 'b' ? b : undefined)
		const routed = routeArrow(arrow, lookup)
		expect(routed.x).toBe(104)
		expect(routed.w).toBe(300 - 4 - 104)
		expect(routed.points[0][1]).toBe(0)
	})
})

describe('resizing', () => {
	test('dragging a corner moves only that corner', () => {
		expect(resizeBox({ x: 0, y: 0, w: 100, h: 50 }, 'se', { x: 150, y: 80 })).toEqual({ x: 0, y: 0, w: 150, h: 80 })
		expect(resizeBox({ x: 0, y: 0, w: 100, h: 50 }, 'nw', { x: -10, y: -10 })).toEqual({ x: -10, y: -10, w: 110, h: 60 })
	})

	test('keeping proportions', () => {
		const r = resizeBox({ x: 0, y: 0, w: 100, h: 50 }, 'se', { x: 200, y: 60 }, true)
		expect(r.w / r.h).toBeCloseTo(2)
		expect(r.w).toBe(200)
	})

	test('a rotated box keeps its fixed corner on screen', () => {
		const box = { x: 0, y: 0, w: 100, h: 50, angle: 30 }
		const fixed = rotate({ x: 0, y: 0 }, { x: 50, y: 25 }, 30)
		const r = resizeBox(box, 'se', rotate({ x: 150, y: 70 }, { x: 50, y: 25 }, 30))
		const after = rotate({ x: r.x, y: r.y }, { x: r.x + r.w / 2, y: r.y + r.h / 2 }, 30)
		expect(after.x).toBeCloseTo(fixed.x)
		expect(after.y).toBeCloseTo(fixed.y)
	})

	test('lines and strokes scale their points', () => {
		const line: PathElement = { id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]] }
		expect(fitTo(line, { x: 0, y: 0, w: 20, h: 40 }).points).toEqual([[0, 0], [20, 40]])
	})
})

test('snapping lines up edges and centres', () => {
	const s = snapToOthers({ x: 103, y: 0, w: 50, h: 50 }, [{ x: 0, y: 200, w: 100, h: 10 }], 5)
	expect(s.dx).toBe(-3)
	expect(s.guides).toEqual([{ x: 100 }])
})

describe('turning', () => {
	test('turned strokes are hit where they are drawn', () => {
		// A horizontal stroke 0�100 at y 0, turned a quarter about its centre (50, 0): now vertical at x 50.
		const stroke: StrokeElement = { id: 's', type: 'stroke', x: 0, y: 0, w: 100, h: 0, angle: 90, points: [[0, 0, 0.5], [100, 0, 0.5]], size: 4 }
		expect(hits(stroke, { x: 50, y: 40 })).toBe(true)
		expect(hits(stroke, { x: 90, y: 0 })).toBe(false)
	})

	test('shapes and strokes turn about a shared centre, keeping an angle', () => {
		const r = turned(rect({ x: 100, y: 0, w: 20, h: 10 }), { x: 0, y: 0 }, 90)
		// The centre (110, 5) turns to (-5, 110).
		expect(Math.round(r.x + r.w / 2)).toBe(-5)
		expect(Math.round(r.y + r.h / 2)).toBe(110)
		expect(r.angle).toBe(90)
		expect(turned(rect({ angle: 270 }), { x: 50, y: 25 }, 90).angle).toBe(0)
	})

	test('lines turn their points', () => {
		const line: PathElement = { id: 'l', type: 'line', x: 0, y: 0, w: 100, h: 0, points: [[0, 0], [100, 0]] }
		const t = turned(line, { x: 0, y: 0 }, 90)
		expect(t.angle).toBeUndefined()
		expect(Math.round(t.w)).toBe(0)
		expect(Math.round(t.h)).toBe(100)
	})
})
describe('icons dragged out', () => {
	test('a square as wide as the larger move, on the side the drag went', () => {
		expect(squareFrom({ x: 10, y: 10 }, { x: 40, y: 20 })).toEqual({ x: 10, y: 10, w: 30, h: 30 })
		expect(squareFrom({ x: 10, y: 10 }, { x: 0, y: -30 })).toEqual({ x: -30, y: -30, w: 40, h: 40 })
		expect(squareFrom({ x: 10, y: 10 }, { x: 10, y: 10 })).toEqual({ x: 10, y: 10, w: 0, h: 0 })
	})
})

describe('comment pins fitted to a box', () => {
	test('a pin, which has no size and no points, only moves to the corner', () => {
		const pin: CommentElement = { id: 'pz81q0ad', type: 'comment', x: 10, y: 20, w: 0, h: 0, thread: 'k3a9x2m1', on: { id: 'r', fx: 0.5, fy: 0.5 } }
		expect(fitTo(pin, { x: 40, y: 60, w: 200, h: 100 })).toEqual({ ...pin, x: 40, y: 60 })
	})
})
