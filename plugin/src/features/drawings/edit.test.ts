import { describe, expect, test } from 'bun:test'
import { bringToFront, copies, frameNamed, fromClipboard, group, History, moveBy, movingIds, relocateHeld, remove, reroute, selectionFor, toClipboard, ungroup, update, type AttachTargets } from './edit'
import { absolutePoints, attachableAt, targetShape, withTargetsBelow } from './geometry'
import { mergeDrawings } from './merge'
import type { BoxElement, Drawing, DrawingElement, PathElement } from './model'

const rect = (id: string, x = 0, y = 0, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x, y, w: 100, h: 50, ...over })
const arrow = (id: string, start?: string, end?: string): PathElement => ({
	id,
	type: 'arrow',
	x: 0,
	y: 0,
	w: 1,
	h: 1,
	points: [[0, 0], [1, 1]],
	...(start ? { start: { id: start } } : {}),
	...(end ? { end: { id: end } } : {})
})

describe('editing', () => {
	test('arrows follow moved shapes; moving an arrow alone lets go', () => {
		const els: DrawingElement[] = [rect('a'), rect('b', 300), arrow('x', 'a', 'b')]
		const moved = moveBy(els, new Set(['b']), 0, 100)
		const x = moved[2] as PathElement
		expect(x.end?.id).toBe('b')
		expect(x.y + x.h).toBeGreaterThan(100)
		const free = moveBy(els, new Set(['x']), 5, 5)[2] as PathElement
		expect(free.start).toBeUndefined()
		expect(free.end).toBeUndefined()
	})

	test('deleting a shape lets go of arrows attached to it', () => {
		const left = remove([rect('a'), arrow('x', 'a')], new Set(['a']))
		expect((left[0] as PathElement).start).toBeUndefined()
	})

	test('frames take what is inside them', () => {
		const frame = rect('f', 0, 0, { type: 'frame', w: 500, h: 500, name: 'Overview' })
		const ids = movingIds([frame, rect('in', 10, 10), rect('out', 600, 0)], new Set(['f']))
		expect([...ids].sort()).toEqual(['f', 'in'])
		expect(frameNamed([frame], ' overview ')?.id).toBe('f')
		expect(frameNamed([frame], 'Missing')).toBeNull()
	})

	test('groups are selected together and undone from the outside', () => {
		const els = group([rect('a'), rect('b'), rect('c')], new Set(['a', 'b']), 'g1')
		expect([...selectionFor(els, els[0])]).toEqual(['a', 'b'])
		expect([...selectionFor(els, els[2])]).toEqual(['c'])
		const back = ungroup(els, new Set(['a']))
		expect(back.every((el) => !el.groups)).toBe(true)
	})

	test('order', () => {
		const els = [rect('a'), rect('b'), rect('c')]
		expect(bringToFront(els, new Set(['a'])).map((e) => e.id)).toEqual(['b', 'c', 'a'])
	})

	test('copies get new ids, keep attachments among themselves and drop others', () => {
		let n = 0
		const random = () => ((n++ * 7) % 36) / 36
		const out = copies([rect('a'), arrow('x', 'a', 'z')], 10, 10, random)
		expect(out[0].id).not.toBe('a')
		const x = out[1] as PathElement
		expect(x.start?.id).toBe(out[0].id)
		expect(x.end).toBeUndefined()
	})

	test('clipboard round trip, and other text is ignored', () => {
		expect(fromClipboard(toClipboard([rect('a')]))?.[0].id).toBe('a')
		expect(fromClipboard('hello')).toBeNull()
		expect(fromClipboard('{"a":1}')).toBeNull()
	})

	test('history', () => {
		const h = new History<number>()
		h.push(1)
		h.push(2)
		expect(h.undo(3)).toBe(2)
		expect(h.undo(2)).toBe(1)
		expect(h.undo(1)).toBeNull()
		expect(h.redo(1)).toBe(2)
		h.push(5)
		expect(h.canRedo).toBe(false)
	})

	test('relocating moves what is shown, every undo and redo step, and the undo step of a text being edited', () => {
		const history = new History<DrawingElement[]>()
		const a = rect('a', 0, 0)
		const b = rect('b', 0, 100)
		history.push([a])
		history.push([a, b])
		const editBefore = [a, b]
		// Everything below y = 50 (b) moves down 10; a stays.
		const move = (el: DrawingElement) => (el.y >= 50 ? { ...el, y: el.y + 10 } : el)
		const held = relocateHeld({ elements: [a, b, rect('c', 0, 200)], editBefore }, history, move)
		expect(held.elements.map((el) => el.y)).toEqual([0, 110, 210])
		expect(held.editBefore?.map((el) => el.y)).toEqual([0, 110])
		expect(history.undo(held.elements)?.map((el) => el.y)).toEqual([0, 110])
		// A step in which nothing moved stays the same object (and so does a missing edit step).
		const untouched = history.undo([])!
		expect(untouched).toEqual([a])
		expect(untouched[0]).toBe(a)
		expect(relocateHeld({ elements: [a], editBefore: null }, new History(), move)).toEqual({ elements: [a], editBefore: null })
		const same = [a]
		expect(relocateHeld({ elements: same, editBefore: same }, new History(), move).editBefore).toBe(same)
	})

	test('history moved with what is under it keeps every step, undo and redo alike', () => {
		const h = new History<number[]>()
		h.push([1])
		h.push([1, 2])
		// Now [1, 2, 3]; one undo makes [1, 2] current and [1, 2, 3] the redo.
		expect(h.undo([1, 2, 3])).toEqual([1, 2])
		h.map((state) => state.map((n) => n * 10))
		expect(h.canUndo && h.canRedo).toBe(true)
		expect(h.redo([10, 20])).toEqual([10, 20, 30])
		expect(h.undo([10, 20, 30])).toEqual([10, 20])
		expect(h.undo([10, 20])).toEqual([10])
		expect(h.undo([10])).toBeNull()
	})
})

describe('merging two edited copies', () => {
	const base: Drawing = { version: 1, elements: [rect('a', 10), rect('b', 0, 100)] }

	test('the same number edited on both sides never joins into a third value', () => {
		const ours = { version: 1, elements: [rect('a', 40), rect('b', 0, 100)] }
		const theirs = { version: 1, elements: [rect('a', 25), rect('b', 0, 100)] }
		const m = mergeDrawings(base, ours, theirs)
		expect(m.drawing.elements[0].x).toBe(40)
		expect(m.conflicts).toEqual(['a'])
	})

	test('different fields and different shapes both survive', () => {
		const ours = { version: 1, elements: [rect('a', 40), rect('b', 0, 100)] }
		const theirs = { version: 1, elements: [rect('a', 10, 0, { fill: 'red' }), rect('b', 0, 300)] }
		const m = mergeDrawings(base, ours, theirs)
		expect(m.drawing.elements[0]).toMatchObject({ x: 40, fill: 'red' })
		expect(m.drawing.elements[1].y).toBe(300)
		expect(m.conflicts).toEqual([])
	})

	test('additions on both sides are kept, deletions too unless the other side changed it', () => {
		const ours = { version: 1, elements: [rect('a', 10), rect('n1')] }
		const theirs = { version: 1, elements: [rect('a', 10), rect('b', 0, 200), rect('n2')] }
		const m = mergeDrawings(base, ours, theirs)
		// We deleted b; they moved it: it comes back, and is reported.
		expect(m.drawing.elements.map((e) => e.id).sort()).toEqual(['a', 'b', 'n1', 'n2'])
		expect(m.conflicts).toEqual(['b'])

		const quiet = mergeDrawings(base, { version: 1, elements: [rect('a', 10)] }, base)
		expect(quiet.drawing.elements.map((e) => e.id)).toEqual(['a'])
	})
})

describe("arrows attached to a host's things (a PDF's highlights)", () => {
	// A highlight is no element: the host gives its box (`DrawingHost.attachTargets`), as `targetShape`.
	const highlight = targetShape({ id: 'h1', x: 400, y: 200, w: 120, h: 20 })
	const targets: AttachTargets = (id) => (id === highlight.id ? highlight : undefined)
	/** An arrow from a shape to the highlight, routed as the editor routes it. */
	const drawn = () => reroute([rect('a'), arrow('x', 'a', 'h1')], targets)

	test("an arrow's end stays on the highlight's outline", () => {
		const x = drawn()[1] as PathElement
		expect(x.end).toEqual({ id: 'h1' })
		const end = absolutePoints(x).at(-1)!
		// Just outside the highlight's box (a few px off its top edge, along the way to the shape, which is up
		// and to the left).
		expect(end.x).toBeGreaterThan(highlight.x)
		expect(end.x).toBeLessThan(highlight.x + highlight.w)
		expect(end.y).toBeLessThan(highlight.y)
		expect(end.y).toBeGreaterThan(highlight.y - 4)
	})

	test("without the host's things it's an attachment to nothing, and lets go, as for a deleted shape", () => {
		expect((reroute([rect('a'), arrow('x', 'a', 'h1')])[1] as PathElement).end).toBeUndefined()
	})

	test('it stays attached while other things move, change or go', () => {
		const els = drawn()
		expect((moveBy(els, new Set(['a']), 0, 30, targets)[1] as PathElement).end).toEqual({ id: 'h1' })
		expect((update(els, new Set(['a']), (el) => ({ ...el, stroke: 'red' }), targets)[1] as PathElement).end).toEqual({ id: 'h1' })
		expect((remove([...els, rect('b', 900)], new Set(['b']), targets)[1] as PathElement).end).toEqual({ id: 'h1' })
	})

	test('moving the arrow alone lets go of the highlight, as of a shape', () => {
		const free = moveBy(drawn(), new Set(['x']), 5, 5, targets)[1] as PathElement
		expect(free.start).toBeUndefined()
		expect(free.end).toBeUndefined()
	})

	test("an arrow's end over a highlight finds it, under the shapes", () => {
		const shapes = [rect('a'), rect('over', 400, 190, { w: 40, h: 40 })]
		const over = withTargetsBelow(shapes, [{ id: 'h1', x: 400, y: 200, w: 120, h: 20 }])
		expect(attachableAt(over, { x: 480, y: 210 }, '')?.id).toBe('h1')
		// (Where a shape covers it, the shape is what the end meets.)
		expect(attachableAt(over, { x: 410, y: 210 }, '')?.id).toBe('over')
		// (Without the host's things, it's the shapes alone.)
		expect(withTargetsBelow(shapes, undefined)).toBe(shapes)
	})
})
