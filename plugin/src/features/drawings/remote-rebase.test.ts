import { describe, expect, test } from 'bun:test'
import { History, moveBy } from './edit'
import type { BoxElement, DrawingElement, StrokeElement } from './model'
import { rebased, remoteChange, takeRemote } from './remote-rebase'

/*
	A change from elsewhere arriving while this person is in the middle of something (`remote-rebase.ts`), played
	out as `Drawing.svelte` does: the gesture's next step is worked out from its (rebased) start, as a drag's is
	on every pointer move, and its end is committed on top of what's shown.
*/

const rect = (id: string, x = 0, y = 0, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x, y, w: 100, h: 50, ...over })
const stroke = (id: string): StrokeElement => ({ id, type: 'stroke', x: 0, y: 0, w: 10, h: 10, points: [[0, 0, 0.5], [10, 10, 0.5]] }) as StrokeElement
const byId = (list: readonly DrawingElement[]) => new Map(list.map((el) => [el.id, el]))
const ids = (list: readonly DrawingElement[]) => list.map((el) => el.id)
const nothingHeld = { pinned: new Set<string>(), editing: null }

describe('a drag in progress when a change arrives from elsewhere', () => {
	const saved = [rect('a'), rect('b', 300)]

	test('carries on, and its end keeps both the drag and the other side’s change', () => {
		// Dragging A 50 to the right; meanwhile someone moves B down and draws C.
		const before = saved
		const shown = moveBy(before, new Set(['a']), 50, 0)
		const incoming = [rect('a'), rect('b', 300, 100), stroke('c')]
		const held = takeRemote({ elements: shown, gestureBefore: before, editBefore: null }, new History(), saved, incoming, { pinned: new Set(['a']), editing: null })

		// What's shown at once: the drag where it was, their change in.
		expect(byId(held.elements).get('a')!.x).toBe(50)
		expect(byId(held.elements).get('b')!.y).toBe(100)
		expect(byId(held.elements).has('c')).toBe(true)

		// The next pointer move, from the gesture's start, and the drop.
		const dropped = moveBy(held.gestureBefore!, new Set(['a']), 60, 0)
		expect(byId(dropped).get('a')!.x).toBe(60)
		expect(byId(dropped).get('b')!.y).toBe(100)
		expect(ids(dropped)).toEqual(['a', 'b', 'c'])
	})

	test('when the other side moved the very shape being dragged, the drag wins', () => {
		const shown = moveBy(saved, new Set(['a']), 50, 0)
		const incoming = [rect('a', 0, 200), rect('b', 300, 100)]
		const held = takeRemote({ elements: shown, gestureBefore: saved, editBefore: null }, new History(), saved, incoming, { pinned: new Set(['a']), editing: null })
		// It doesn't jump mid-drag, and the drag is worked out from where this person picked it up.
		expect(byId(held.elements).get('a')).toMatchObject({ x: 50, y: 0 })
		expect(byId(held.gestureBefore!).get('a')).toMatchObject({ x: 0, y: 0 })
		expect(byId(moveBy(held.gestureBefore!, new Set(['a']), 60, 0)).get('a')).toMatchObject({ x: 60, y: 0 })
		// Their change to the other shape still lands.
		expect(byId(held.gestureBefore!).get('b')!.y).toBe(100)
	})

	test('when the other side deleted the very shape being dragged, the drag brings it back', () => {
		const shown = moveBy(saved, new Set(['a']), 50, 0)
		const held = takeRemote({ elements: shown, gestureBefore: saved, editBefore: null }, new History(), saved, [rect('b', 300)], { pinned: new Set(['a']), editing: null })
		expect(byId(held.elements).get('a')!.x).toBe(50)
		expect(byId(held.gestureBefore!).has('a')).toBe(true)
	})
})

describe('other gestures and texts in hand', () => {
	const saved = [rect('a'), rect('b', 300)]

	test('a shape being drawn (not saved yet) stays, beside what was added elsewhere', () => {
		const drawing = rect('new', 500, 500, { w: 30, h: 20 })
		const shown = [...saved, drawing]
		const held = takeRemote({ elements: shown, gestureBefore: saved, editBefore: null }, new History(), saved, [...saved, stroke('c')], { pinned: new Set(['new']), editing: null })
		expect(ids(held.elements).sort()).toEqual(['a', 'b', 'c', 'new'])
		// (Its start has no such shape: undoing it, or a click too short, takes it away again.)
		expect(ids(held.gestureBefore!).sort()).toEqual(['a', 'b', 'c'])
	})

	test('a stroke being drawn ends on top of what arrived meanwhile', () => {
		// (A stroke in progress isn't among the elements until the pen lifts: it's added to what's shown then.)
		const held = takeRemote({ elements: saved, gestureBefore: null, editBefore: null }, new History(), saved, [rect('a', 0, 40), rect('b', 300), stroke('c')], nothingHeld)
		const committed = [...held.elements, stroke('mine')]
		expect(ids(committed)).toEqual(['a', 'b', 'c', 'mine'])
		expect(byId(committed).get('a')!.y).toBe(40)
	})

	test('a text being typed in stays when the other side deletes its shape, and takes their other changes', () => {
		const held = takeRemote({ elements: saved, gestureBefore: null, editBefore: saved }, new History(), saved, [rect('b', 300, 0, { stroke: 'red' })], { pinned: new Set(), editing: 'a' })
		expect(byId(held.elements).has('a')).toBe(true)
		expect(byId(held.elements).get('b')!.stroke).toBe('red')
		// (Its undo step, which isn't being typed in, follows the deletion.)
		expect(byId(held.editBefore!).has('a')).toBe(false)
	})

	test('a shape the other side deleted, untouched here, goes', () => {
		const held = takeRemote({ elements: [...saved, rect('new')], gestureBefore: null, editBefore: null }, new History(), saved, [rect('b', 300)], nothingHeld)
		expect(ids(held.elements)).toEqual(['b', 'new'])
	})

	test('a gesture that has changed nothing yet still shows its start, so it ends without a save', () => {
		// (`Drawing.svelte` saves a resize, turn or point drag only when what's shown is no longer its start.)
		const held = takeRemote({ elements: saved, gestureBefore: saved, editBefore: null }, new History(), saved, [...saved, stroke('c')], { pinned: new Set(['a']), editing: null })
		expect(held.elements).toBe(held.gestureBefore!)
		expect(ids(held.elements)).toEqual(['a', 'b', 'c'])
	})

	test('nothing changed in the elements: everything stays as it is', () => {
		const shown = moveBy(saved, new Set(['a']), 5, 5)
		const held = { elements: shown, gestureBefore: saved, editBefore: null }
		expect(takeRemote(held, new History(), saved, saved.map((el) => ({ ...el })), nothingHeld)).toBe(held)
	})
})

describe('undo across a change from elsewhere', () => {
	test('takes back this person’s step and keeps the other side’s work', () => {
		// This person added B (one undo step: before it, only A); then someone drew C and recoloured A.
		const history = new History<DrawingElement[]>()
		history.push([rect('a')])
		const saved = [rect('a'), rect('b', 300)]
		takeRemote({ elements: saved, gestureBefore: null, editBefore: null }, history, saved, [rect('a', 0, 0, { stroke: 'red' }), rect('b', 300), stroke('c')], nothingHeld)
		const undone = history.undo(saved)!
		expect(ids(undone)).toEqual(['a', 'c'])
		expect(byId(undone).get('a')!.stroke).toBe('red')
	})

	test('a step from before this person made a shape the other side then changed gets it: their change wins over undoing it', () => {
		const change = remoteChange([rect('a'), rect('b')], [rect('a'), rect('b', 0, 30)])!
		expect(ids(rebased([rect('a')], change, { order: 'list' }))).toEqual(['a', 'b'])
	})

	test('a step holding nothing the other side deleted stays the very same list', () => {
		const step = [rect('a')]
		expect(rebased(step, remoteChange([rect('a'), rect('b')], [rect('a')])!, { order: 'list' })).toBe(step)
	})

	test('an undo step keeps its own order; what is shown takes the other side’s', () => {
		const step = [rect('a'), rect('b')]
		const change = remoteChange(step, [rect('b'), rect('a', 10)])!
		expect(ids(rebased(step, change, { order: 'list' }))).toEqual(['a', 'b'])
		expect(ids(rebased(step, change, { order: 'incoming' }))).toEqual(['b', 'a'])
	})

	test('a field this person changed since the step stays theirs; the other side’s other fields land', () => {
		// The step has A as it was before this person turned it red; the other side then moved A.
		const step = [rect('a')]
		const saved = [rect('a', 0, 0, { stroke: 'red' })]
		const change = remoteChange(saved, [rect('a', 0, 80, { stroke: 'red' })])!
		expect(rebased(step, change, { order: 'list' })[0]).toMatchObject({ y: 80 })
		expect(rebased(step, change, { order: 'list' })[0].stroke).toBeUndefined()
	})
})
