import { describe, expect, test } from 'bun:test'
import { type HostStep, bringToFront, canvasElements, commentsFromClipboard, copiedElements, copies, copiesWithPins, drawnElements, eraseElements, frameNamed, withoutLocked, fromClipboard, moveSnapping, selectableIds, group, History, moveBy, movingIds, relocateHeld, remove, reroute, selectionFor, TextEditStep, toClipboard, ungroup, update, type AttachTargets } from './edit'
import { asSaved } from '@oxidian/drawing/format'
import { absolutePoints, attachableAt, targetShape, withTargetsBelow } from './geometry'
import { mergeDrawings } from './merge'
import type { BoxElement, CommentElement, Drawing, DrawingElement, PathElement } from './model'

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

	test('an arrow stays as it was saved until what it is on moves', () => {
		// (Shapes at places finer than are written: worked out from the written ones, the arrow would be a hair beside.)
		for (let n = 0; n < 200; n++) {
			const at = 300 + n * 1.3337
			const saved = asSaved(reroute([rect('a', n * 0.7171, 3.3333), rect('b', at, at / 3), arrow('x', 'a', 'b')]))
			expect(reroute(saved)[2]).toBe(saved[2])
			expect(asSaved(reroute(reroute(saved)))).toEqual(saved)
			expect(moveBy(saved, new Set(['b']), 0, 1)[2]).not.toEqual(saved[2])
		}
	})

	test('an arrow follows what it is on, however little that moves beyond a rounding', () => {
		const saved = asSaved(reroute([rect('a'), rect('b', 300), arrow('x', 'a', 'b')]))
		const ends = (elements: readonly DrawingElement[]) => absolutePoints(elements[2] as PathElement)
		const moved = moveBy(saved, new Set(['a', 'b']), 0.2, 0)
		expect(ends(moved)[0].x - ends(saved)[0].x).toBeCloseTo(0.2)
		expect(ends(moved).at(-1)!.x - ends(saved).at(-1)!.x).toBeCloseTo(0.2)
		expect(ends(moveBy(saved, new Set(['a', 'b']), 0, 0.2))[0].y - ends(saved)[0].y).toBeCloseTo(0.2)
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

	// (mutant: pasted as shapes, and from then on nothing of that drawing could be saved)
	test('a copy nested too deep to be written into a drawing is other text; one that is written there is pasted', () => {
		const nested = (steps: number) => toClipboard([rect('a')]).replace('"id":"a"', `"id":"a","more":${'['.repeat(steps)}${']'.repeat(steps)}`)
		expect(fromClipboard(nested(50_000))).toBeNull()
		expect(commentsFromClipboard(nested(50_000).replace('"elements"', '"comments":{"pins":[],"lines":[]},"elements"'))).toBeNull()
		expect(fromClipboard(nested(1000))?.map((el) => el.id)).toEqual(['a'])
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

	test('a host’s steps take their turn among the states: one undo order, and redo in the same order back', () => {
		const h = new History<string>()
		const log: string[] = []
		const step = (name: string): HostStep => ({
			undo: () => (log.push(`undo ${name}`), 'done'),
			redo: () => (log.push(`redo ${name}`), 'done')
		})
		// Ink (a → b), a highlight, ink (b → c).
		h.push('a')
		h.pushStep(step('highlight'))
		h.push('b')
		expect(h.undo('c')).toBe('b')
		// The host's step: the state stays (`current` itself comes back), the host took it back.
		expect(h.undo('b')).toBe('b')
		expect(log).toEqual(['undo highlight'])
		expect(h.undo('b')).toBe('a')
		expect(h.undo('a')).toBeNull()
		expect(h.redo('a')).toBe('b')
		expect(h.redo('b')).toBe('b')
		expect(h.redo('b')).toBe('c')
		expect(log).toEqual(['undo highlight', 'redo highlight'])
		expect(h.canRedo).toBe(false)
	})

	test('a host’s step that can’t be taken back any more is dropped, and the undo goes on to the one before', () => {
		const h = new History<string>()
		let gone = false
		h.push('a')
		h.pushStep({ undo: () => (gone ? 'stale' : 'done'), redo: () => (gone ? 'stale' : 'done') })
		gone = true
		expect(h.undo('b')).toBe('a')
		expect(h.canUndo).toBe(false)
		// Redo comes back to the state, past the dropped step.
		expect(h.redo('a')).toBe('b')
		expect(h.canRedo).toBe(false)
	})

	test('a host’s step refused for now stays: nothing is undone, and the next undo tries it again', () => {
		const h = new History<string>()
		let refusing = true
		const log: string[] = []
		h.push('a')
		h.pushStep({ undo: () => (refusing ? 'refused' : (log.push('undo'), 'done')), redo: () => (refusing ? 'refused' : (log.push('redo'), 'done')) })
		expect(h.undo('b')).toBeNull()
		expect(h.canUndo).toBe(true)
		refusing = false
		expect(h.undo('b')).toBe('b')
		refusing = true
		expect(h.redo('b')).toBeNull()
		expect(h.canRedo).toBe(true)
		refusing = false
		expect(h.redo('b')).toBe('b')
		expect(log).toEqual(['undo', 'redo'])
		// (And the state before it was never reached while it was refused.)
		expect(h.undo('b')).toBe('b')
		expect(h.undo('b')).toBe('a')
	})

	describe('a host’s step joined to the change before it (the elements and a PDF’s cleared areas deleted together)', () => {
		/** A history: ink a → b → c, then a host's step joined to the last change; its calls logged. */
		const joinedAfterInk = (outcome: () => 'done' | 'stale' | 'refused' = () => 'done') => {
			const h = new History<string>()
			const log: string[] = []
			h.push('a')
			h.push('b')
			h.pushStep({ undo: () => (log.push('undo areas'), outcome()), redo: () => (log.push('redo areas'), outcome()) }, true)
			return { h, log }
		}

		test('one undo takes both back, one redo does both again, and the change before stays its own step', () => {
			const { h, log } = joinedAfterInk()
			expect(h.undo('c')).toBe('b')
			expect(log).toEqual(['undo areas'])
			expect(h.redo('b')).toBe('c')
			expect(log).toEqual(['undo areas', 'redo areas'])
			expect(h.canRedo).toBe(false)
			expect(h.undo('c')).toBe('b')
			expect(h.undo('b')).toBe('a')
			expect(log).toEqual(['undo areas', 'redo areas', 'undo areas'])
		})

		test('found stale, the step is dropped and the change it was joined to still goes back', () => {
			const { h, log } = joinedAfterInk(() => 'stale')
			expect(h.undo('c')).toBe('b')
			expect(log).toEqual(['undo areas'])
			// (Redo does the ink alone: the step is gone.)
			expect(h.redo('b')).toBe('c')
			expect(log).toEqual(['undo areas'])
		})

		test('refused for now, it holds both: nothing is undone, and the next undo tries both again', () => {
			let refusing = true
			const { h } = joinedAfterInk(() => (refusing ? 'refused' : 'done'))
			expect(h.undo('c')).toBeNull()
			refusing = false
			expect(h.undo('c')).toBe('b')
		})

		test('not joined, a host’s step is a step of its own (as before)', () => {
			const h = new History<string>()
			h.push('a')
			h.pushStep({ undo: () => 'done', redo: () => 'done' })
			expect(h.undo('b')).toBe('b')
			expect(h.undo('b')).toBe('a')
		})
	})

	test('a host’s step clears what was left to redo, as a change does; moving the states leaves it alone', () => {
		const h = new History<number[]>()
		h.push([1])
		expect(h.undo([1, 2])).toEqual([1])
		h.pushStep({ undo: () => 'done', redo: () => 'done' })
		expect(h.canRedo).toBe(false)
		// [1] became [1, 3].
		h.push([1])
		h.map((state) => state.map((n) => n * 10))
		expect(h.undo([10, 30])).toEqual([10])
		const current = [10]
		expect(h.undo(current)).toBe(current)
		expect(h.undo(current)).toBeNull()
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

	test('a change that gives nothing deletes the element, and an arrow on it lets go', () => {
		const changed = update([rect('a'), rect('b'), arrow('x', 'a', 'b')], new Set(['a', 'b']), (el) => (el.id === 'a' ? null : { ...el, stroke: 'red' }))
		expect(changed.map((el) => el.id)).toEqual(['b', 'x'])
		expect(changed[0].stroke).toBe('red')
		expect([(changed[1] as PathElement).start, (changed[1] as PathElement).end]).toEqual([undefined, { id: 'b' }])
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

describe('comment pins among the elements', () => {
	const pin = (id: string, over: Partial<CommentElement> = {}): CommentElement => ({ id, type: 'comment', x: 92, y: 7.5, w: 0, h: 0, thread: 'k3a9x2m1', ...over })

	test('the canvas works with every element but pins, in their order', () => {
		const elements = [rect('a'), pin('p1'), arrow('l'), pin('p2', { on: { id: 'a' } })]
		expect(canvasElements(elements).map((el) => el.id)).toEqual(['a', 'l'])
	})

	test('clicking a group holding a pin selects its shapes, not the pin; a pin itself selects nothing', () => {
		const elements = [rect('a', 0, 0, { groups: ['g'] }), pin('p', { groups: ['g'] }), rect('b', 200, 0, { groups: ['g'] })]
		expect([...selectionFor(elements, elements[0])]).toEqual(['a', 'b'])
		expect([...selectionFor(elements, elements[1])]).toEqual([])
	})

	test('grouping leaves a pin among the ids out, and doesn’t group a single shape with a pin', () => {
		const elements = [rect('a'), pin('p'), rect('b', 200, 0)]
		const grouped = group(elements, new Set(['a', 'p', 'b']), 'g')
		expect(grouped.map((el) => el.groups ?? [])).toEqual([['g'], [], ['g']])
		expect(group(elements, new Set(['a', 'p']), 'g')).toEqual(elements)
	})

	test('copies (paste, duplicate) leave pins out, keeping the shapes they were on', () => {
		const made = copies([rect('a', 0, 0, { groups: ['g'] }), pin('p', { on: { id: 'a', fx: 0.5, fy: 0.5 }, groups: ['g'] }), rect('b', 200, 0, { groups: ['g'] })], 20, 20)
		expect(made.map((el) => el.type)).toEqual(['rectangle', 'rectangle'])
		expect(made.map((el) => el.x)).toEqual([20, 220])
		// (The two copies are still a group of their own.)
		expect(made[0].groups).toEqual(made[1].groups)
	})

	test('the clipboard’s own form holds no pins', () => {
		expect(fromClipboard(toClipboard([rect('a'), pin('p')]))?.map((el) => el.id)).toEqual(['a'])
	})
})

describe('copying pins with their threads (U6)', () => {
	const pin = (id: string, over: Partial<CommentElement> = {}): CommentElement => ({ id, type: 'comment', x: 50, y: 25, w: 0, h: 0, thread: 'k3a9x2m1', ...over })
	/** Ids from a counter, so each test reads the same ones. */
	const counter = () => {
		let n = 0
		return () => ((n++ * 7) % 36) / 36
	}

	test('a duplicate copies the pin on a copied shape under a new pin id and a new thread, onto the copy', () => {
		const source = [rect('a'), rect('b', 200)]
		const pins = [pin('p1', { on: { id: 'a', fx: 0.5, fy: 0.5 } }), pin('p2', { thread: 'elsewhr1', on: { id: 'z', fx: 0, fy: 0 } })]
		const out = copiesWithPins([...source, ...pins], 20, 20, { random: counter() })
		// The shapes' copies first, in the order given (a duplicate maps `elements[i]` to the i-th shape).
		expect(out.elements.slice(0, 2).map((el) => el.type)).toEqual(['rectangle', 'rectangle'])
		expect(out.elements.slice(0, 2).map((el) => el.x)).toEqual([20, 220])
		// The pin on `a` only (the one on a shape not copied stays behind).
		const copied = out.elements.slice(2) as CommentElement[]
		expect(copied).toHaveLength(1)
		expect(copied[0].id).not.toBe('p1')
		expect(copied[0].on).toEqual({ id: out.elements[0].id, fx: 0.5, fy: 0.5 })
		expect(copied[0].thread).toBe(out.threads.get('k3a9x2m1')!)
		expect(copied[0].thread).not.toBe('k3a9x2m1')
		expect(copied[0].thread).toMatch(/^[a-z0-9]{8}$/)
		expect([...out.kept]).toEqual([])
		// Every id is new and different.
		const ids = out.elements.map((el) => el.id)
		expect(new Set([...ids, 'a', 'b', 'p1']).size).toBe(ids.length + 3)
	})

	test('two pins of one thread on copied shapes share its one copy', () => {
		const out = copiesWithPins([rect('a'), pin('p1', { on: { id: 'a' } }), pin('p2', { on: { id: 'a' } })], 0, 0, { random: counter() })
		const threads = (out.elements.slice(1) as CommentElement[]).map((p) => p.thread)
		expect(threads[0]).toBe(threads[1])
		expect(out.threads.size).toBe(1)
	})

	test('a cut’s first paste keeps the pin’s and thread’s ids, while the shape still gets a new one', () => {
		const out = copiesWithPins([rect('a'), pin('p1', { on: { id: 'a' } })], 0, 0, { keep: () => true, random: counter() })
		const moved = out.elements[1] as CommentElement
		expect(moved.id).toBe('p1')
		expect(moved.thread).toBe('k3a9x2m1')
		expect(moved.on?.id).toBe(out.elements[0].id)
		expect(out.elements[0].id).not.toBe('a')
		expect([...out.kept]).toEqual(['k3a9x2m1'])
		expect(out.threads.size).toBe(0)
	})

	test('copies() alone still leaves pins out (pastes into another place without comments)', () => {
		expect(copies([rect('a'), pin('p1', { on: { id: 'a' } })]).map((el) => el.type)).toEqual(['rectangle'])
	})

	test('a frame carries the pins on the canvas inside it, and a group the canvas pins it holds', () => {
		const frame = rect('f', 0, 0, { type: 'frame', w: 500, h: 500 })
		expect([...movingIds([frame, pin('in', { x: 10, y: 10 }), pin('out', { x: 900, y: 0 })], new Set(['f']))].sort()).toEqual(['f', 'in'])
		const grouped = [rect('a', 0, 0, { groups: ['g'] }), pin('held', { groups: ['g'] }), pin('other', { groups: ['h'] })]
		expect([...movingIds(grouped, new Set(['a']))].sort()).toEqual(['a', 'held'])
	})

	test('the clipboard carries pins and lines beside the shapes, which still paste without them', () => {
		const comments = { pins: [pin('p1', { on: { id: 'a' } })], lines: ['{"id":"k3a9x2m1"}'], cut: { token: 't', from: 'Sketch.md' } }
		const text = toClipboard([rect('a'), comments.pins[0]], comments)
		expect(fromClipboard(text)?.map((el) => el.id)).toEqual(['a'])
		expect(commentsFromClipboard(text)).toEqual(comments)
		expect(commentsFromClipboard(toClipboard([rect('a')]))).toBeNull()
		expect(commentsFromClipboard('not json')).toBeNull()
	})
})

describe("the editor's pin filters, each in one tested place (Drawing.svelte calls these)", () => {
	const pin = (id: string, over: Partial<CommentElement> = {}): CommentElement => ({ id, type: 'comment', x: 50, y: 25, w: 0, h: 0, thread: 'k3a9x2m1', ...over })
	const same = (els: DrawingElement[]) => els

	test('what is drawn holds no pin, through values, layout and routing', () => {
		const els: DrawingElement[] = [rect('a'), pin('p', { bind: { x: '1' } }), arrow('l', 'a')]
		const seen: string[][] = []
		const drawn = drawnElements(els, {
			bind: (el) => ({ ...el, x: 9 }),
			layout: (out) => (seen.push(out.map((el) => el.id)), out),
			route: (out) => (seen.push(out.map((el) => el.id)), out)
		})
		expect(drawn.map((el) => el.id)).toEqual(['a', 'l'])
		// (No step is ever handed a pin.)
		expect(seen).toEqual([['a', 'l'], ['a', 'l']])
		expect(drawnElements([pin('p')], { layout: same, route: same })).toEqual([])
	})

	test('what the host hides (a PDF’s ink turned off) is not drawn, and routing never sees it', () => {
		const els: DrawingElement[] = [rect('a'), rect('b', 300), arrow('l', 'a', 'b')]
		const routed: string[][] = []
		const drawn = drawnElements(els, { layout: same, hides: (el) => el.id === 'b', route: (out) => (routed.push(out.map((el) => el.id)), out) })
		expect(drawn.map((el) => el.id)).toEqual(['a', 'l'])
		expect(routed).toEqual([['a', 'l']])
		// (Without the host's test, everything but pins is drawn, as before it.)
		expect(drawnElements(els, { layout: same, route: same }).map((el) => el.id)).toEqual(['a', 'b', 'l'])
	})

	test('Select all selects every element but pins', () => {
		expect([...selectableIds([rect('a'), pin('p'), arrow('l')])]).toEqual(['a', 'l'])
	})

	test('a selection never keeps a locked element; the same set when none is locked', () => {
		const els: DrawingElement[] = [rect('a'), { ...rect('k', 200), locked: true }]
		const both = new Set(['a', 'k'])
		expect([...withoutLocked(both, els)]).toEqual(['a'])
		const one = new Set(['a'])
		expect(withoutLocked(one, els)).toBe(one)
	})

	test('Select all and the eraser leave locked elements alone (mutant: locked ignored)', () => {
		const els: DrawingElement[] = [rect('a'), { ...rect('k', 200), locked: true }]
		expect([...selectableIds(els)]).toEqual(['a'])
		const offered: string[] = []
		eraseElements(els, (el) => (offered.push(el.id), []))
		expect(offered).toEqual(['a'])
	})

	test('a copy takes the selected elements, never a pin even when its id is asked for', () => {
		expect(copiedElements([rect('a'), pin('p'), rect('b')], new Set(['a', 'p'])).map((el) => el.id)).toEqual(['a'])
	})

	test('a move snaps neither a carried pin nor to a pin standing still', () => {
		const { moving, others } = moveSnapping([rect('a'), pin('carried', { x: 1000, y: 1000 }), rect('b', 300), pin('still', { x: -500, y: -500 })], new Set(['a', 'carried']))
		expect(moving.map((el) => el.id)).toEqual(['a'])
		expect(others).toEqual([{ x: 300, y: 0, w: 100, h: 50 }])
	})

	test('a move doesn’t line up with a line that comes along with what moves', () => {
		const lines = [arrow('from', 'a', 'b'), arrow('to', 'b', 'a'), arrow('other', 'b')]
		expect(moveSnapping([rect('a'), rect('b', 300), ...lines], new Set(['a'])).others).toEqual([{ x: 300, y: 0, w: 100, h: 50 }, { x: 0, y: 0, w: 1, h: 1 }])
	})

	test('a move lines up with the bends and the loose end of a line on what moves', () => {
		const bent = { ...arrow('bent', 'a', 'b'), x: 100, y: 20, points: [[0, 0], [60, 80], [200, 0]] } as DrawingElement
		const loose = { ...arrow('loose', 'a', 'b'), end: undefined, x: 100, y: 20, points: [[0, 0], [90, 170]] } as DrawingElement
		expect(moveSnapping([rect('a'), bent, loose], new Set(['a'])).others).toEqual([{ x: 160, y: 100, w: 0, h: 0 }, { x: 190, y: 190, w: 0, h: 0 }])
	})

	test('the eraser never takes a pin, even one under it', () => {
		const els: DrawingElement[] = [rect('a'), pin('p'), rect('b')]
		const offered: string[] = []
		const left = eraseElements(els, (el) => (offered.push(el.id), []))
		expect(offered).toEqual(['a', 'b'])
		expect(left?.map((el) => el.id)).toEqual(['p'])
		// Nothing erased: null, so the editor changes nothing.
		expect(eraseElements(els, () => null)).toBeNull()
	})
})

describe('the undo step of a text being edited (TextEditStep)', () => {
	/** The text box placed in these tests. */
	const box = (text = '', stroke = 'default'): BoxElement => ({ id: 'box', type: 'text', x: 0, y: 0, w: 240, h: 30, text, stroke })

	/**
	 * A drawing editor's text editing, its steps wired as `Drawing.svelte` wires them (`remember`, `commit`,
	 * `undo`, `redo`, `hostRecordStep`, `placeText`, `finishEditing`), over a real history.
	 */
	function editor(start: DrawingElement[] = [rect('a')]) {
		const history = new History<DrawingElement[]>()
		const step = new TextEditStep(history)
		let elements = start
		let editing: string | null = null
		let typed = ''
		/** What the host's steps did, in order: `+n` done, `-n` undone. */
		const host: string[] = []
		let hosts = 0
		const ed = {
			history,
			host,
			get elements() {
				return elements
			},
			/** The Text tool's click (`placeText`). */
			place() {
				const before = elements
				elements = [...elements, box()]
				editing = 'box'
				typed = ''
				step.begin('box', before, true)
			},
			/** A click on an existing text (`startEditing`). */
			edit(id: string) {
				editing = id
				typed = (elements.find((el) => el.id === id)?.text as string | undefined) ?? ''
				step.begin(id, elements)
			},
			type(text: string) {
				typed = text
			},
			commit(next: DrawingElement[]) {
				step.change(editing, elements, next)
				elements = next
			},
			/** A colour picked for the text being edited (`setStyle`: what's selected is that text). */
			restyle(stroke: string) {
				ed.commit(elements.map((el) => (el.id === editing ? { ...el, stroke } : el)))
			},
			/** A change to something else. */
			moveA() {
				ed.commit(elements.map((el) => (el.id === 'a' ? { ...el, x: el.x + 10 } : el)))
			},
			/** A host's change (`hostRecordStep`). */
			hostStep() {
				const n = ++hosts
				host.push(`+${n}`)
				step.settle(editing)
				history.pushStep({
					undo: () => (host.push(`-${n}`), 'done'),
					redo: () => (host.push(`+${n}`), 'done')
				})
			},
			/** Escape or a click away (`finishEditing`). */
			finish() {
				const id = editing
				if (!id) return
				editing = null
				const el = elements.find((x) => x.id === id)!
				const text = typed.trim()
				const emptied = el.type === 'text' && !text
				const end = step.end(id, emptied ? 'emptied' : (el.text ?? '') === text ? 'same' : 'changed')
				elements = emptied ? elements.filter((x) => x.id !== id) : elements.map((x) => (x.id === id ? { ...x, text } : x))
				if (end.vanished || end.untouched) return
				if (end.step) step.record(editing, end.step)
			},
			undo() {
				if (editing && step.placing(editing)) {
					const id = editing
					ed.finish()
					if (!elements.some((x) => x.id === id)) return
				}
				const previous = history.undo(elements)
				if (previous) elements = previous
			},
			redo() {
				step.settle(editing)
				const next = history.redo(elements)
				if (next) elements = next
			},
			/** The ids and texts shown, as `id:text:stroke`. */
			shown: () => elements.map((el) => `${el.id}:${el.text ?? ''}:${el.stroke ?? ''}`)
		}
		return ed
	}

	test('typed: one step, the drawing without the box', () => {
		const ed = editor()
		ed.place()
		ed.type('mass')
		ed.finish()
		expect(ed.shown()).toEqual(['a::', 'box:mass:default'])
		ed.undo()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.history.canUndo).toBe(false)
		ed.redo()
		expect(ed.shown()).toEqual(['a::', 'box:mass:default'])
	})

	test('left empty: gone with no step, and what was to redo is kept', () => {
		const ed = editor()
		ed.moveA()
		ed.undo()
		ed.place()
		ed.finish()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.history.canUndo).toBe(false)
		expect(ed.history.canRedo).toBe(true)
	})

	test('a colour picked while typing, then left empty: still no step at all, redo kept', () => {
		const ed = editor()
		ed.moveA()
		ed.undo()
		ed.place()
		ed.restyle('red')
		expect(ed.shown()).toEqual(['a::', 'box::red'])
		ed.finish()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.history.canUndo).toBe(false)
		expect(ed.history.canRedo).toBe(true)
	})

	test('a colour picked while typing, then text: one step that takes the box away and brings it back coloured', () => {
		const ed = editor()
		ed.place()
		ed.restyle('red')
		ed.type('mass')
		ed.finish()
		ed.undo()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.history.canUndo).toBe(false)
		ed.redo()
		expect(ed.shown()).toEqual(['a::', 'box:mass:red'])
	})

	test('a change to something else while typing takes the box’s step first, in order', () => {
		const ed = editor()
		ed.place()
		ed.moveA()
		ed.type('mass')
		ed.finish()
		ed.undo()
		expect(ed.shown()).toEqual(['a::', 'box::default'])
		ed.undo()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.history.canUndo).toBe(false)
	})

	test("a host's step while typing, then text: the box's step goes first, so undo takes the host's back first", () => {
		const ed = editor()
		ed.place()
		ed.hostStep()
		ed.type('mass')
		ed.finish()
		ed.undo()
		expect(ed.host).toEqual(['+1', '-1'])
		expect(ed.shown()).toEqual(['a::', 'box:mass:default'])
		ed.undo()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.history.canUndo).toBe(false)
	})

	test("a host's step while typing, then left empty: the box's step taken for it is dropped again", () => {
		const ed = editor()
		ed.place()
		ed.hostStep()
		ed.finish()
		expect(ed.shown()).toEqual(['a::'])
		ed.undo()
		expect(ed.host).toEqual(['+1', '-1'])
		expect(ed.history.canUndo).toBe(false)
	})

	test('undo while an empty box is open takes the box away and nothing else', () => {
		const ed = editor()
		ed.moveA()
		ed.place()
		ed.undo()
		expect(ed.shown()).toEqual(['a::'])
		expect(ed.elements[0].x).toBe(10)
		expect(ed.history.canRedo).toBe(false)
		ed.undo()
		expect(ed.elements[0].x).toBe(0)
	})

	test('undo while a typed box is open takes it away; redo brings it back with its text', () => {
		const ed = editor()
		ed.place()
		ed.type('mass')
		ed.undo()
		expect(ed.shown()).toEqual(['a::'])
		ed.redo()
		expect(ed.shown()).toEqual(['a::', 'box:mass:default'])
	})

	test("an existing text: a host's step meanwhile doesn't take the edit's step, which is still the edit's own", () => {
		const ed = editor([rect('a'), box('old')])
		ed.edit('box')
		ed.hostStep()
		ed.type('new')
		ed.finish()
		ed.undo()
		expect(ed.shown()).toEqual(['a::', 'box:old:default'])
		expect(ed.host).toEqual(['+1'])
		ed.undo()
		expect(ed.host).toEqual(['+1', '-1'])
	})

	test('an existing text left as it was: no step, and untouched (nothing to save)', () => {
		const history = new History<DrawingElement[]>()
		const step = new TextEditStep(history)
		step.begin('box', [box('old')])
		expect(step.end('box', 'same')).toEqual({ step: null, vanished: false, untouched: true })
		expect(history.canUndo).toBe(false)
	})

	test("an existing text emptied is removed with a step (it isn't one placed now)", () => {
		const ed = editor([rect('a'), box('old')])
		ed.edit('box')
		ed.type('')
		ed.finish()
		expect(ed.shown()).toEqual(['a::'])
		ed.undo()
		expect(ed.shown()).toEqual(['a::', 'box:old:default'])
	})
})

describe('History.drop', () => {
	test('takes out that very step from under later ones, leaving redo; an equal one is not it', () => {
		const h = new History<string[]>()
		const a = ['a']
		h.push(a)
		h.push(['b'])
		expect(h.drop(['a'])).toBe(false)
		expect(h.drop(a)).toBe(true)
		expect(h.undo(['c'])).toEqual(['b'])
		expect(h.undo(['b'])).toBeNull()
		expect(h.canRedo).toBe(true)
	})
})
