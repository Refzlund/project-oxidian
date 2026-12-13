import { describe, expect, test } from 'bun:test'
import { followTargets, movedPin, pinFor, pinsOn, pinSpotAt, pinThreadsMoved, pinWorld, placePins } from './comment-pins'
import { moveBy } from './edit'
import { resizeBox } from './geometry'
import type { BoxElement, CommentElement, DrawingElement, PathElement, StrokeElement } from './model'

/*
	Pins following what they're on (Docs/Comments (design).md → How it's tested: "pins following move, resize
	and rotate, expected values computed from the transform"). The expected points are worked out here from
	the SVG transform the editor draws an element with (`transformOf`: `rotate(angle cx cy)`), as a matrix,
	not with the code under test's own `rotate`.
*/

type Matrix = [number, number, number, number, number, number]

/** SVG's `rotate(angle cx cy)`: translate(cx, cy) · rotate(angle) · translate(-cx, -cy), as [a b c d e f]. */
function svgRotate(angle: number, cx: number, cy: number): Matrix {
	const r = (angle * Math.PI) / 180
	const a = Math.cos(r)
	const b = Math.sin(r)
	const c = -Math.sin(r)
	const d = Math.cos(r)
	return [a, b, c, d, cx - a * cx - c * cy, cy - b * cx - d * cy]
}

/** A point through a matrix: x' = a x + c y + e, y' = b x + d y + f. */
const apply = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => ({ x: a * x + c * y + e, y: b * x + d * y + f })

/** The point at (fx, fy) of a box's unrotated rectangle, drawn as the editor draws the box. */
function drawnPoint(el: BoxElement, fx: number, fy: number) {
	return apply(svgRotate(el.angle ?? 0, el.x + el.w / 2, el.y + el.h / 2), el.x + fx * el.w, el.y + fy * el.h)
}

const rect = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 'r', type: 'rectangle', x: 100, y: 50, w: 200, h: 100, ...over })
const pin = (over: Partial<CommentElement> = {}): CommentElement => ({ id: 'p', type: 'comment', x: 0, y: 0, w: 0, h: 0, thread: 'k3a9x2m1', ...over })
const finder = (...els: DrawingElement[]) => (id: string) => els.find((el) => el.id === id)

const expectPoint = (actual: { x: number; y: number }, expected: { x: number; y: number }) => {
	expect(actual.x).toBeCloseTo(expected.x, 6)
	expect(actual.y).toBeCloseTo(expected.y, 6)
}

describe('a pin on a shape', () => {
	const on = { id: 'r', fx: 0.92, fy: 0.15 }

	test('sits on its point of the shape, unrotated', () => {
		expectPoint(pinWorld(pin({ on }), finder(rect())), { x: 100 + 0.92 * 200, y: 50 + 0.15 * 100 })
	})

	test('follows a move', () => {
		const moved = moveBy([rect()], new Set(['r']), 37, -12)[0] as BoxElement
		expectPoint(pinWorld(pin({ on }), finder(moved)), drawnPoint(moved, 0.92, 0.15))
		expectPoint(pinWorld(pin({ on }), finder(moved)), { x: 137 + 184, y: 38 + 15 })
	})

	test('follows a resize from any handle', () => {
		for (const handle of ['nw', 'se', 'e', 's'] as const) {
			const box = resizeBox(rect(), handle, { x: 20, y: 400 })
			const resized = rect({ ...box })
			expectPoint(pinWorld(pin({ on }), finder(resized)), drawnPoint(resized, 0.92, 0.15))
		}
	})

	test('follows a turn, as the transform the shape is drawn with', () => {
		for (const angle of [90, 33, -120, 180]) {
			const turned = rect({ angle })
			expectPoint(pinWorld(pin({ on }), finder(turned)), drawnPoint(turned, 0.92, 0.15))
		}
		// One worked by hand: the top-right corner of a box centred on (200, 100), turned 90° clockwise.
		expectPoint(pinWorld(pin({ on: { id: 'r', fx: 1, fy: 0 } }), finder(rect({ angle: 90 }))), { x: 250, y: 200 })
	})

	test('follows a turned shape that is then resized and moved', () => {
		const changed = rect({ angle: 45, x: -300, y: 20, w: 50, h: 400 })
		expectPoint(pinWorld(pin({ on }), finder(changed)), drawnPoint(changed, 0.92, 0.15))
	})
})

describe('a pin on a line or a stroke', () => {
	const line = (over: Partial<PathElement> = {}): PathElement => ({ id: 'l', type: 'line', x: 10, y: 10, w: 100, h: 100, points: [[0, 0], [100, 0], [100, 100]], ...over })

	test('sits a fraction of the way along it, by length', () => {
		// 200 long: a quarter is halfway along the first leg, three quarters halfway down the second.
		expectPoint(pinWorld(pin({ on: { id: 'l', t: 0.25 } }), finder(line())), { x: 60, y: 10 })
		expectPoint(pinWorld(pin({ on: { id: 'l', t: 0.75 } }), finder(line())), { x: 110, y: 60 })
	})

	test('follows its ends when they move', () => {
		const stretched = line({ points: [[0, 0], [300, 0], [300, 100]] })
		// 400 long now: a quarter is 100 along the first leg.
		expectPoint(pinWorld(pin({ on: { id: 'l', t: 0.25 } }), finder(stretched)), { x: 110, y: 10 })
	})

	test('follows a turn about the line’s box', () => {
		const turned = line({ angle: 90 })
		const local = { x: 60, y: 10 }
		expectPoint(pinWorld(pin({ on: { id: 'l', t: 0.25 } }), finder(turned)), apply(svgRotate(90, 60, 60), local.x, local.y))
	})

	test('on a stroke, the same along its points', () => {
		const stroke: StrokeElement = { id: 's', type: 'stroke', x: 0, y: 0, w: 40, h: 0, size: 4, points: [[0, 0, 0.5], [40, 0, 0.5]] }
		expectPoint(pinWorld(pin({ on: { id: 's', t: 0.5 } }), finder(stroke)), { x: 20, y: 0 })
	})
})

describe('a pin on the canvas, or on something gone', () => {
	test('stays at its own x and y', () => {
		expectPoint(pinWorld(pin({ x: 12, y: 34 }), finder(rect())), { x: 12, y: 34 })
		expectPoint(pinWorld(pin({ x: 12, y: 34, on: { id: 'gone', fx: 0, fy: 0 } }), finder(rect())), { x: 12, y: 34 })
	})
})

describe('where a click puts a pin', () => {
	test('on the topmost element there, at the point clicked, whatever its turn', () => {
		const turned = rect({ angle: 30, fill: 'red' })
		const click = drawnPoint(turned, 0.25, 0.75)
		const spot = pinSpotAt([turned], click)
		expect(spot.on?.id).toBe('r')
		expect(spot.on?.fx).toBeCloseTo(0.25, 4)
		expect(spot.on?.fy).toBeCloseTo(0.75, 4)
		// The pin then sits where the click was.
		expectPoint(pinWorld(pin({ on: spot.on }), finder(turned)), { x: spot.x, y: spot.y })
		expect(spot.x).toBeCloseTo(click.x, 2)
	})

	test('on the one on top where two overlap', () => {
		const under = rect({ id: 'under', fill: 'red' })
		const over = rect({ id: 'over', fill: 'blue', x: 150 })
		expect(pinSpotAt([under, over], { x: 200, y: 100 }).on?.id).toBe('over')
	})

	test('inside an unfilled shape, on that shape (as a click there selects it)', () => {
		expect(pinSpotAt([rect()], { x: 200, y: 100 }).on?.id).toBe('r')
	})

	test('with Alt, or over nothing, on the canvas', () => {
		expect(pinSpotAt([rect({ fill: 'red' })], { x: 200, y: 100 }, true)).toEqual({ x: 200, y: 100 })
		expect(pinSpotAt([rect()], { x: 900, y: 900 })).toEqual({ x: 900, y: 900 })
	})

	test('on a line, as a fraction along it', () => {
		const line: PathElement = { id: 'l', type: 'line', x: 0, y: 0, w: 100, h: 0, points: [[0, 0], [100, 0]] }
		expect(pinSpotAt([line], { x: 30, y: 2 }).on).toEqual({ id: 'l', t: 0.3 })
	})
})

describe('pins after a change', () => {
	const on = { id: 'r', fx: 0.5, fy: 0.5 }

	test('a pin goes with the element it was on, and comes back with undo (the elements before)', () => {
		const before: DrawingElement[] = [rect(), pin({ x: 200, y: 100, on })]
		const after = followTargets([before[1]], before)
		expect(after).toEqual([])
	})

	test('a pin whose element was never there is left alone', () => {
		const lone = pin({ x: 5, y: 5, on: { id: 'elsewhere' } })
		const els = [rect(), lone]
		expect(followTargets(els, els)).toBe(els)
	})

	test('its saved x and y follow the element, for readers that don’t follow `on`', () => {
		const els: DrawingElement[] = [rect(), pin({ x: 200, y: 100, on })]
		const moved = moveBy(els, new Set(['r']), 10, 20)
		const followed = followTargets(moved, els)
		expect(followed[1]).toMatchObject({ x: 210, y: 120 })
		// Nothing to change: the same array.
		expect(followTargets(followed, followed)).toBe(followed)
	})

	test('placed for the editor: tip, element and box; hidden while its element isn’t drawn', () => {
		const els: DrawingElement[] = [rect(), pin({ id: 'p1', on }), pin({ id: 'p2', thread: 'zzzzzzzz', x: 1, y: 2 })]
		const shown = new Map([['r', els[0]]])
		expect(placePins(els, shown)).toEqual([
			{ id: 'p1', thread: 'k3a9x2m1', world: { x: 200, y: 100 }, target: 'r', box: { x: 100, y: 50, w: 200, h: 100 } },
			{ id: 'p2', thread: 'zzzzzzzz', world: { x: 1, y: 2 } }
		])
		expect(placePins(els, new Map())[0]).toMatchObject({ hidden: true })
	})

	test('a dragged pin is pinned again where it’s dropped, keeping its id and thread', () => {
		const placed = pin({ on })
		expect(movedPin(placed, { x: 7, y: 8 })).toEqual(pin({ x: 7, y: 8 }))
		expect(movedPin(placed, { x: 7, y: 8, on: { id: 'q', t: 0.5 } })).toEqual(pin({ x: 7, y: 8, on: { id: 'q', t: 0.5 } }))
		expect(pinFor({ x: 1.234, y: 5, on }, 'tttttttt', 'nnnnnnnn')).toEqual({ id: 'nnnnnnnn', type: 'comment', x: 1.23, y: 5, w: 0, h: 0, thread: 'tttttttt', on })
		expect(pinsOn([rect(), placed, pin({ id: 'x' })], new Set(['r']))).toEqual([placed])
	})
})

describe('the pins an undo or redo moves (what the host’s comments are told)', () => {
	test('the threads whose pins went, and those whose pins came back; other elements and kept pins count for nothing', () => {
		const box: DrawingElement = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }
		const pin = (thread: string): CommentElement => ({ id: `p${thread}`, type: 'comment', x: 0, y: 0, w: 0, h: 0, thread })
		expect(pinThreadsMoved([box, pin('a'), pin('b')], [pin('b'), pin('c')])).toEqual({ gone: ['a'], back: ['c'] })
		expect(pinThreadsMoved([box, pin('a')], [pin('a')])).toEqual({ gone: [], back: [] })
	})
})
