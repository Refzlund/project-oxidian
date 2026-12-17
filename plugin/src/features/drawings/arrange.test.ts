import { describe, expect, test } from 'bun:test'
import { alignElements, bringForward, distributeElements, flipElements, isLocked, nextInStack, nextNumbered, numberedCopies, sendBackward, setLocked, stackAt, switchShapeType, unlockedIds } from './arrange'
import { absolutePoints, attachedEnd, boundsOf, center, rotate, unionOf, type Point } from './geometry'
import type { BoxElement, CommentElement, DrawingElement, PathElement, StrokeElement } from './model'

/** A 100 × 50 rectangle at (x, y), or as `over` says. */
const rect = (id: string, x = 0, y = 0, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x, y, w: 100, h: 50, ...over })

/** A straight line through `points`, as the editor keeps it (relative to its box). */
function line(id: string, points: [number, number][], over: Partial<PathElement> = {}): PathElement {
	const xs = points.map((p) => p[0])
	const ys = points.map((p) => p[1])
	const x = Math.min(...xs)
	const y = Math.min(...ys)
	return { id, type: 'arrow', x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, points: points.map(([px, py]) => [px - x, py - y] as [number, number]), ...over }
}

/** A comment pin on the bare canvas. */
const pin = (id: string, x: number, y: number): CommentElement => ({ id, type: 'comment', x, y, w: 0, h: 0, thread: 'k3a9x2m1' })

const ids = (...list: string[]) => new Set(list)
const find = (els: DrawingElement[], id: string) => els.find((el) => el.id === id)!
const order = (els: DrawingElement[]) => els.map((el) => el.id)
const round = (p: Point) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6]

/** A box's corners as drawn: turned about its centre. */
const corners = (el: DrawingElement) =>
	[
		{ x: el.x, y: el.y },
		{ x: el.x + el.w, y: el.y },
		{ x: el.x + el.w, y: el.y + el.h },
		{ x: el.x, y: el.y + el.h }
	].map((p) => rotate(p, center(el), el.angle ?? 0))

/** A line's or stroke's points as drawn: turned about its centre. */
const drawn = (el: DrawingElement) => absolutePoints(el).map((p) => rotate(p, center(el), el.angle ?? 0))

/** Points as a sorted list of rounded pairs: the same shape whatever order its corners come in. */
const asSet = (points: Point[]) => points.map(round).sort((a, b) => a[0] - b[0] || a[1] - b[1])

/** The centre line of the selection's box, as flipping finds it. */
const middleX = (els: DrawingElement[]) => {
	const box = unionOf(els.map(boundsOf))!
	return box.x + box.w / 2
}
const middleY = (els: DrawingElement[]) => {
	const box = unionOf(els.map(boundsOf))!
	return box.y + box.h / 2
}
const acrossX = (x: number) => (p: Point) => ({ x: 2 * x - p.x, y: p.y })
const acrossY = (y: number) => (p: Point) => ({ x: p.x, y: 2 * y - p.y })

describe('align', () => {
	const a = rect('a', 0, 0)
	const b = rect('b', 200, 100, { w: 50 })
	const els = [a, b]

	test('each edge and centre line of the selection’s box', () => {
		const left = alignElements(els, ids('a', 'b'), 'left')
		expect(find(left, 'a')).toBe(a)
		expect([find(left, 'b').x, find(left, 'b').y]).toEqual([0, 100])

		const right = alignElements(els, ids('a', 'b'), 'right')
		expect(find(right, 'a').x).toBe(150)
		expect(find(right, 'b')).toBe(b)

		const centre = alignElements(els, ids('a', 'b'), 'center')
		expect([find(centre, 'a').x, find(centre, 'b').x]).toEqual([75, 100])

		expect(find(alignElements(els, ids('a', 'b'), 'top'), 'b').y).toBe(0)
		const middle = alignElements(els, ids('a', 'b'), 'middle')
		expect([find(middle, 'a').y, find(middle, 'b').y]).toEqual([50, 50])
		const bottom = alignElements(els, ids('a', 'b'), 'bottom')
		expect([find(bottom, 'a').y, find(bottom, 'b').y]).toEqual([100, 100])
		// (Only the axis aligned on changes.)
		expect(find(bottom, 'a').x).toBe(0)
	})

	test('a group moves as one unit, keeping its own layout', () => {
		const grouped = [rect('a', 0, 0, { groups: ['g'] }), rect('b', 120, 30, { groups: ['g'] }), rect('c', 300, 200)]
		const out = alignElements(grouped, ids('a', 'b', 'c'), 'bottom')
		// The group's box ends at 80, the selection's at 250: both move down 170 (alone, each would end at 250).
		expect([find(out, 'a').y, find(out, 'b').y, find(out, 'c').y]).toEqual([170, 200, 200])
	})

	test('a line attached at both ends stays for re-routing; one attached at one end moves and lets go', () => {
		const shapes = [rect('a', 0, 0), rect('b', 300, 100)]
		const both = line('x', [[100, 25], [300, 125]], { start: { id: 'a' }, end: { id: 'b' } })
		const one = line('y', [[400, 0], [500, 50]], { start: { id: 'a' } })
		const els = [...shapes, both, one]
		const out = alignElements(els, ids('a', 'b', 'x', 'y'), 'left')
		expect(find(out, 'x')).toBe(both)
		const moved = find(out, 'y') as PathElement
		expect(moved.x).toBe(0)
		// (`a` didn't move, so the line moving away from it lets go, as dragging it would.)
		expect(moved.start).toBeUndefined()
		expect(find(out, 'b').x).toBe(0)
	})

	test('a line that moves with the shape it is attached to keeps hold', () => {
		const els = [rect('a', 100, 0, { groups: ['g'] }), line('y', [[150, 50], [150, 150]], { groups: ['g'], start: { id: 'a' } }), rect('c', 0, 300)]
		const out = alignElements(els, ids('a', 'y', 'c'), 'left')
		expect((find(out, 'y') as PathElement).start).toEqual({ id: 'a' })
		expect(find(out, 'y').x).toBe(50)
	})

	test('comment pins never move, and fewer than two units change nothing', () => {
		const els = [rect('a', 0, 0), rect('b', 200, 0), pin('p', 500, 500)]
		const out = alignElements(els, ids('a', 'b', 'p'), 'right')
		expect(find(out, 'p')).toBe(els[2])
		expect(alignElements(els, ids('a', 'p'), 'right')).toBe(els)
		const grouped = [rect('a', 0, 0, { groups: ['g'] }), rect('b', 200, 40, { groups: ['g'] })]
		expect(alignElements(grouped, ids('a', 'b'), 'top')).toBe(grouped)
	})

	test('a frame carries what is in it; something selected with its frame is not placed twice', () => {
		// (The inner shape listed first: placed on its own, it would move before its frame could carry it.)
		const els = [rect('c', 10, 10), rect('f', 0, 0, { type: 'frame', w: 200, h: 200 }), rect('d', 500, 0)]
		const out = alignElements(els, ids('f', 'c', 'd'), 'right')
		expect([find(out, 'f').x, find(out, 'c').x, find(out, 'd').x]).toEqual([400, 410, 500])
	})
})

describe('distribute', () => {
	test('equal gaps between neighbours, the first and last staying put', () => {
		const els = [rect('a', 0, 0), rect('b', 130, 40, { w: 50 }), rect('c', 400, 10)]
		const out = distributeElements(els, ids('a', 'b', 'c'), 'horizontal')
		expect(find(out, 'a')).toBe(els[0])
		expect(find(out, 'c')).toBe(els[2])
		// 300 between a's end and c's start, 50 of it b: gaps of 125.
		expect([find(out, 'b').x, find(out, 'b').y]).toEqual([225, 40])
	})

	test('several between, taken in order of their centres', () => {
		// (Listed out of order: the spread follows where they are, not the list.)
		const els = [rect('d', 500, 0), rect('c', 160, 0, { w: 50 }), rect('a', 0, 0), rect('b', 150, 0, { w: 50 })]
		const out = distributeElements(els, ids('a', 'b', 'c', 'd'), 'horizontal')
		// 400 of room, 100 of it b and c: gaps of 100.
		expect([find(out, 'b').x, find(out, 'c').x]).toEqual([200, 350])
	})

	test('down, with a group as one unit', () => {
		const els = [rect('a', 0, 0), rect('b1', 0, 100, { h: 20, groups: ['g'] }), rect('b2', 50, 130, { h: 20, groups: ['g'] }), rect('c', 0, 400)]
		const out = distributeElements(els, ids('a', 'b1', 'b2', 'c'), 'vertical')
		// a ends at 50, c starts at 400; the group is 50 tall: gaps of 150, so the group starts at 200.
		expect([find(out, 'b1').y, find(out, 'b2').y]).toEqual([200, 230])
	})

	test('fewer than three units change nothing', () => {
		const els = [rect('a', 0, 0), rect('b', 300, 0)]
		expect(distributeElements(els, ids('a', 'b'), 'horizontal')).toBe(els)
	})
})

describe('flip', () => {
	test('a turned rectangle is drawn mirrored, turning the other way', () => {
		const els = [rect('r', 0, 0, { angle: 30 }), rect('s', 200, 40)]
		const x = middleX(els)
		const out = flipElements(els, ids('r', 's'), 'horizontal')
		expect(find(out, 'r').angle).toBe(330)
		expect(asSet(corners(find(out, 'r')))).toEqual(asSet(corners(els[0]).map(acrossX(x))))
		expect(asSet(corners(find(out, 's')))).toEqual(asSet(corners(els[1]).map(acrossX(x))))
		// (The selection's box stays where it was.)
		expect(round(center(unionOf(out.map(boundsOf))!))).toEqual(round(center(unionOf(els.map(boundsOf))!)))
	})

	test('top to bottom too, and a turn that comes to none is dropped', () => {
		const els = [rect('r', 0, 0, { angle: 360 - 1e-12 }), rect('s', 0, 200, { angle: 45 })]
		const y = middleY(els)
		const out = flipElements(els, ids('r', 's'), 'vertical')
		expect('angle' in find(out, 'r')).toBe(false)
		expect(find(out, 's').angle).toBe(315)
		expect(asSet(corners(find(out, 's')))).toEqual(asSet(corners(els[1]).map(acrossY(y))))
	})

	test('a turned line: every point drawn where its mirror image was, in order', () => {
		const path = line('l', [[0, 0], [100, 0], [100, 60]], { angle: 40, endHead: 'arrow' })
		const els = [path, rect('s', 300, 0)]
		for (const [axis, across] of [['horizontal', acrossX(middleX(els))], ['vertical', acrossY(middleY(els))]] as const) {
			const out = find(flipElements(els, ids('l', 's'), axis), 'l') as PathElement
			expect(drawn(out).map(round)).toEqual(drawn(path).map(across).map(round))
			expect(out.angle).toBe(320)
			expect(out.endHead).toBe('arrow')
		}
	})

	test('a turned pen stroke: mirrored point for point, widths and corners kept', () => {
		const stroke: StrokeElement = {
			id: 'p',
			type: 'stroke',
			x: 10,
			y: 20,
			w: 80,
			h: 40,
			angle: 25,
			size: 4,
			points: [
				[0, 0, 0.2],
				[80, 10, 0.5, 1],
				[30, 40, 0.9]
			]
		}
		const els = [stroke, rect('s', 200, 0)]
		const out = find(flipElements(els, ids('p', 's'), 'horizontal'), 'p') as StrokeElement
		expect(drawn(out).map(round)).toEqual(drawn(stroke).map(acrossX(middleX(els))).map(round))
		expect(out.points.map((p) => p.slice(2))).toEqual([[0.2], [0.5, 1], [0.9]])
		expect(out.angle).toBe(335)
		expect([out.w, out.h]).toEqual([80, 40])
	})

	test('a line’s fixed places on shapes flipped with it mirror, and still meet the same places', () => {
		const a = rect('a', 0, 0, { angle: 20 })
		const b = rect('b', 300, 100)
		const kept = rect('k', 0, 400)
		const arrow = line('x', [[50, 50], [300, 125]], { start: { id: 'a', at: [0.25, 1] }, end: { id: 'b', at: [0, 0.5] } })
		const toKept = line('y', [[300, 150], [50, 400]], { start: { id: 'b', at: [0.5, 1] }, end: { id: 'k', at: [0.25, 0] } })
		const els = [a, b, kept, arrow, toKept]
		const x = middleX([a, b, arrow, toKept])
		const out = flipElements(els, ids('a', 'b', 'x', 'y'), 'horizontal')
		const flipped = find(out, 'x') as PathElement
		expect(flipped.start).toEqual({ id: 'a', at: [0.75, 1] })
		expect(flipped.end).toEqual({ id: 'b', at: [1, 0.5] })
		// The place on the turned shape, after: where the old place's mirror image is.
		const before = attachedEnd(a, arrow.start!, { x: 0, y: 0 })
		const after = attachedEnd(find(out, 'a'), flipped.start!, { x: 0, y: 0 })
		expect(round(after)).toEqual(round(acrossX(x)(before)))
		// (A shape that didn't flip keeps its place; re-routing pulls the end back to it.)
		expect((find(out, 'y') as PathElement).end).toEqual({ id: 'k', at: [0.25, 0] })
		expect(find(out, 'k')).toBe(kept)
	})

	test('a turned ellipse cut to an arc shows the same part of itself, mirrored', () => {
		const ellipse = rect('e', 0, 0, { type: 'ellipse', w: 200, h: 100, angle: 30, arcFrom: 20, arcSweep: 90 })
		/** The arc's start, middle and end as drawn: degrees clockwise from 3 o'clock, y down, turned with it. */
		const arc = (el: DrawingElement) => {
			const from = el.arcFrom as number
			const sweep = el.arcSweep as number
			const c = center(el)
			return [from, from + sweep / 2, from + sweep].map((deg) => {
				const t = (deg * Math.PI) / 180
				return rotate({ x: c.x + (el.w / 2) * Math.cos(t), y: c.y + (el.h / 2) * Math.sin(t) }, c, el.angle ?? 0)
			})
		}
		const els = [ellipse, rect('s', 400, 0)]
		for (const [axis, across] of [['horizontal', acrossX(middleX(els))], ['vertical', acrossY(middleY(els))]] as const) {
			const out = find(flipElements(els, ids('e', 's'), axis), 'e')
			// Mirrored, the arc runs the other way round: its new start is the old end's image.
			expect(arc(out).map(round)).toEqual(arc(ellipse).map(across).reverse().map(round))
			expect(out.arcSweep).toBe(90)
		}
		expect(find(flipElements(els, ids('e', 's'), 'horizontal'), 'e').arcFrom).toBe(70)
		expect(find(flipElements(els, ids('e', 's'), 'vertical'), 'e').arcFrom).toBe(250)
	})

	test('text and pictures only move: words stay readable, turns kept', () => {
		const els = [rect('t', 0, 0, { type: 'text', text: 'Hello', angle: 30 }), rect('i', 300, 0, { type: 'image', src: 'a.png' })]
		const x = middleX(els)
		const out = flipElements(els, ids('t', 'i'), 'horizontal')
		// (Each box's left edge goes where its right edge's mirror image is; nothing else changes.)
		expect(find(out, 't')).toEqual({ ...els[0], x: 2 * x - 100 })
		expect(find(out, 'i')).toEqual({ ...els[1], x: 2 * x - 400 })
	})

	test('a whole group flips, never a pin', () => {
		const els = [rect('a', 0, 0, { groups: ['g'] }), rect('b', 300, 0, { groups: ['g'] }), pin('p', 10, 10), rect('c', 900, 0)]
		const out = flipElements(els, ids('a', 'p'), 'horizontal')
		expect([find(out, 'a').x, find(out, 'b').x]).toEqual([300, 0])
		expect(find(out, 'p')).toBe(els[2])
		expect(find(out, 'c')).toBe(els[3])
		expect(flipElements(els, ids('p'), 'horizontal')).toBe(els)
	})
})

describe('one step in z-order', () => {
	test('forward past the next element that overlaps it, skipping those that don’t', () => {
		const els = [rect('a', 0, 0), rect('b', 500, 500), rect('c', 50, 10), rect('d', 900, 0)]
		expect(order(bringForward(els, ids('a')))).toEqual(['b', 'c', 'a', 'd'])
	})

	test('with nothing overlapping, past the next element', () => {
		const els = [rect('a', 0, 0), rect('b', 500, 500), rect('c', 900, 0)]
		expect(order(bringForward(els, ids('a')))).toEqual(['b', 'a', 'c'])
		expect(order(sendBackward(els, ids('c')))).toEqual(['a', 'c', 'b'])
	})

	test('backward past the next element below that overlaps it', () => {
		const els = [rect('d', 900, 0), rect('c', 50, 10), rect('b', 500, 500), rect('a', 0, 0)]
		expect(order(sendBackward(els, ids('a')))).toEqual(['d', 'a', 'c', 'b'])
	})

	test('already on top, or at the bottom: the same array', () => {
		const els = [rect('a', 0, 0), rect('b', 10, 10)]
		expect(bringForward(els, ids('b'))).toBe(els)
		expect(sendBackward(els, ids('a'))).toBe(els)
		expect(bringForward(els, ids())).toBe(els)
	})

	test('the selection keeps its own order', () => {
		// a overlaps only d, b only c: b goes past c, and a may not pass b to reach d.
		const els = [rect('a', 0, 0), rect('b', 300, 0), rect('c', 350, 10), rect('d', 20, 20)]
		expect(order(bringForward(els, ids('a', 'b')))).toEqual(['c', 'a', 'b', 'd'])
	})

	test('a group moves as one, its elements together in their order', () => {
		const els = [rect('g1', 0, 0, { groups: ['g'] }), rect('x', 900, 900), rect('g2', 200, 0, { groups: ['g'] }), rect('y', 10, 10)]
		expect(order(bringForward(els, ids('g1')))).toEqual(['x', 'y', 'g1', 'g2'])
	})

	test('pins are not stepped past', () => {
		const els = [rect('a', 0, 0), pin('p', 10, 10), rect('c', 50, 10)]
		expect(order(bringForward(els, ids('a')))).toEqual(['p', 'c', 'a'])
	})
})

describe('locking', () => {
	test('locks, and unlocks by removing the field', () => {
		const els = [rect('a'), rect('b'), pin('p', 0, 0)]
		const locked = setLocked(els, ids('a', 'p'), true)
		expect(isLocked(find(locked, 'a'))).toBe(true)
		expect(find(locked, 'b')).toBe(els[1])
		expect(find(locked, 'p')).toBe(els[2])
		expect(setLocked(locked, ids('a'), true)).toBe(locked)
		const unlocked = setLocked(locked, ids('a'), false)
		expect('locked' in find(unlocked, 'a')).toBe(false)
		// (A file's `locked: false` goes too.)
		expect('locked' in setLocked([rect('a', 0, 0, { locked: false })], ids('a'), false)[0]).toBe(false)
		expect(setLocked(els, ids('a'), false)).toBe(els)
	})

	test('unlocked ids drop the locked ones, keeping ids not found', () => {
		const els = [rect('a', 0, 0, { locked: true }), rect('b')]
		expect([...unlockedIds(els, ids('a', 'b', 'gone'))]).toEqual(['b', 'gone'])
	})
})

describe('switching shape type', () => {
	test('keeps id, box, label, style and groups; drops what only the old type has', () => {
		const r = rect('r', 5, 6, { radius: 8, sticky: true, text: 'Hi', fill: 'yellow', groups: ['g'], angle: 10 })
		const arrow = line('x', [[0, 0], [50, 50]], { end: { id: 'r' } })
		const els = [r, arrow, rect('t', 0, 0, { type: 'text', text: 'x' })]
		const out = switchShapeType(els, ids('r', 'x', 't'), 'ellipse')
		const { radius: _radius, sticky: _sticky, ...rest } = r
		expect(find(out, 'r')).toEqual({ ...rest, type: 'ellipse' })
		expect(find(out, 'x')).toBe(arrow)
		expect(find(out, 't')).toBe(els[2])
	})

	test('an arc stays only on an ellipse; the same type changes nothing', () => {
		const e = rect('e', 0, 0, { type: 'ellipse', arcFrom: 10, arcSweep: 90, arcOpen: true })
		const diamond = switchShapeType([e], ids('e'), 'diamond')[0]
		expect(diamond.type).toBe('diamond')
		expect(['arcFrom', 'arcSweep', 'arcOpen'].some((key) => key in diamond)).toBe(false)
		const els = [e]
		expect(switchShapeType(els, ids('e'), 'ellipse')).toBe(els)
		const back = switchShapeType([rect('r', 0, 0, { radius: 4 })], ids('r'), 'rectangle')
		expect(back[0].radius).toBe(4)
	})
})

describe('numbering duplicates', () => {
	test('the last number goes one up, its zero padding kept', () => {
		expect(nextNumbered('Step 1')).toBe('Step 2')
		expect(nextNumbered('A-09')).toBe('A-10')
		expect(nextNumbered('v1.9')).toBe('v1.10')
		expect(nextNumbered('Step 99')).toBe('Step 100')
		expect(nextNumbered('0099')).toBe('0100')
		expect(nextNumbered('no number')).toBe('no number')
		// (The last number is the year: accepted.)
		expect(nextNumbered('Q4 2025')).toBe('Q4 2026')
		expect(nextNumbered('id 12345678901234567890')).toBe('id 12345678901234567891')
	})

	test('numbers inside maths, code, value references and web addresses are left alone', () => {
		expect(nextNumbered('Area 1 $r^2$')).toBe('Area 2 $r^2$')
		expect(nextNumbered('See 4 `x2`')).toBe('See 5 `x2`')
		expect(nextNumbered('Row 7 {{Budget:A1}}')).toBe('Row 8 {{Budget:A1}}')
		expect(nextNumbered('Page 1 https://x.com/p/2')).toBe('Page 2 https://x.com/p/2')
	})

	test('formatting marks, links and the rules section are not numbers', () => {
		expect(nextNumbered('<o-1>Step 3</o-1>')).toBe('<o-1>Step 4</o-1>')
		expect(nextNumbered('Part 5 of [[Note 2]]')).toBe('Part 6 of [[Note 2]]')
		expect(nextNumbered('[[Note 2]]')).toBe('[[Note 2]]')
		expect(nextNumbered('See 3 [here](https://x.org/7)')).toBe('See 4 [here](https://x.org/7)')
		const rules = '\n\n<!-- oxidian-format\no-12: bold\n-->\n'
		expect(nextNumbered(`Item 7${rules}`)).toBe(`Item 8${rules}`)
	})

	test('copies: texts and frame names numbered on, quotes left as they are', () => {
		const els = [rect('a', 0, 0, { text: 'Step 1' }), rect('f', 0, 0, { type: 'frame', name: 'Slide 3' }), rect('q', 0, 0, { type: 'quote', text: 'p. 3', link: '[[P.pdf]]' }), rect('n', 0, 0, { text: 'None' })]
		const out = numberedCopies(els)
		expect(out[0].text).toBe('Step 2')
		expect(out[1].name).toBe('Slide 4')
		expect(out[2]).toBe(els[2])
		expect(out[3]).toBe(els[3])
	})
})

describe('the stack under the pointer', () => {
	const els = [rect('bottom', 0, 0, { fill: 'red' }), rect('locked', 0, 0, { fill: 'red', locked: true }), rect('middle', 10, 10, { fill: 'red' }), pin('p', 20, 20), rect('top', 0, 0, { fill: 'red' }), rect('away', 500, 500, { fill: 'red' })]
	const stack = stackAt(els, { x: 20, y: 20 })

	test('every pickable element there, top first, without pins or locked ones', () => {
		expect(order(stack)).toEqual(['top', 'middle', 'bottom'])
	})

	test('Alt-click steps down from the topmost selected, wrapping round', () => {
		expect(nextInStack(stack, ids())?.id).toBe('top')
		expect(nextInStack(stack, ids('top'))?.id).toBe('middle')
		expect(nextInStack(stack, ids('middle'))?.id).toBe('bottom')
		expect(nextInStack(stack, ids('bottom'))?.id).toBe('top')
		expect(nextInStack(stack, ids('away'))?.id).toBe('top')
		expect(nextInStack([], ids())).toBeNull()
	})

	test('past what is already selected, so a group under the pointer is not stepped round for ever', () => {
		expect(nextInStack(stack, ids('top', 'middle'))?.id).toBe('bottom')
		expect(nextInStack(stack, ids('top', 'middle', 'bottom'))?.id).toBe('middle')
	})
})
