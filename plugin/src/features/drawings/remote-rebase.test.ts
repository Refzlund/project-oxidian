import { describe, expect, test } from 'bun:test'
import { History, moveBy } from './edit'
import type { BoxElement, DrawingElement, StrokeElement } from './model'
import { mergeDrawings } from './merge'
import { letGo, rebased, remoteChange, sameJson, takeRemote, type RebaseOptions, type RemoteChange } from './remote-rebase'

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

	test('a shape they only bring to the front is there too, for what is in hand and its undo steps from here on', () => {
		const shown = moveBy(saved, new Set(['b']), 50, 0)
		const history = new History<DrawingElement[]>()
		history.push(saved)
		const brought = () => takeRemote({ elements: shown, gestureBefore: saved, editBefore: saved }, history, saved, [saved[1], saved[0]], { pinned: new Set(['b']), editing: null })
		expect(ids(brought().elements)).toEqual(['b', 'a'])
		expect(brought().elements[0]).toBe(shown[1])
		expect(ids(brought().gestureBefore!)).toEqual(['b', 'a'])
		expect(ids(brought().editBefore!)).toEqual(['b', 'a'])
		// (What this person did before is undone to the order it had then.)
		expect(ids(history.undo(shown)!)).toEqual(['a', 'b'])
	})

	test('nothing changed in the elements: everything stays as it is', () => {
		const shown = moveBy(saved, new Set(['a']), 5, 5)
		const held = { elements: shown, gestureBefore: saved, editBefore: null }
		expect(takeRemote(held, new History(), saved, saved.map((el) => ({ ...el })), nothingHeld)).toBe(held)
	})
})

describe('a line taken along by the shape in hand', () => {
	const line = (x: number) => ({ id: 'l', type: 'line', x, y: 25, w: 200, h: 0, points: [[0, 0], [200, 0]], start: { id: 'a' } }) as unknown as DrawingElement

	test('goes as they delete it, before the next move; one they add stays, and one only they changed is theirs', () => {
		const saved = [rect('a'), line(100)]
		const held = { elements: [rect('a', 50), line(150)], gestureBefore: saved, editBefore: null }
		const taken = (incoming: DrawingElement[]) => takeRemote(held, new History(), saved, incoming, { pinned: new Set(['a']), editing: null })
		expect(ids(taken([rect('a'), rect('n')]).elements)).toEqual(['a', 'n'])
		expect(taken([rect('a'), { ...line(100), stroke: 'red' }]).elements).toEqual([rect('a', 50), { ...line(150), stroke: 'red' }])
		// (Deleted along with the shape in hand, which stays.)
		expect(ids(taken([]).elements)).toEqual(['a'])
	})
})

describe('a text only measured here, in other fonts, that they delete', () => {
	const text = (over: Partial<BoxElement> = {}): BoxElement => ({ id: 't', type: 'text', x: 0, y: 0, w: 100, h: 30, text: 'Words', fontSize: 20, autoSize: true, ...over })
	const deleted = (saved: BoxElement, held: BoxElement) => ids(rebased([held], remoteChange([saved], [])!, { order: 'incoming' }))

	test('goes; so does one of a fixed width that is only taller, and an undo step from before its size was saved', () => {
		expect(deleted(text(), text({ w: 140, h: 40 }))).toEqual([])
		expect(deleted(text({ autoSize: undefined }), text({ autoSize: undefined, h: 40 }))).toEqual([])
		expect(ids(rebased([text()], remoteChange([text({ w: 140, h: 40 })], [])!, { order: 'list' }))).toEqual([])
	})

	test('stays where this person changed it: its words, its size, its width by hand', () => {
		expect(deleted(text(), text({ w: 140, text: 'Other words' }))).toEqual(['t'])
		expect(deleted(text(), text({ w: 140, h: 40, fontSize: 28 }))).toEqual(['t'])
		expect(deleted(text(), text({ w: 140, autoSize: undefined }))).toEqual(['t'])
		expect(deleted(text({ autoSize: undefined }), text({ autoSize: undefined, w: 140 }))).toEqual(['t'])
		// (A shape's size is its own.)
		expect(ids(rebased([rect('r', 0, 0, { h: 70 })], remoteChange([rect('r')], [])!, { order: 'incoming' }))).toEqual(['r'])
	})
})

describe('what only followed a change made here, that they delete', () => {
	const box = rect('a')
	const pin = { id: 'p', type: 'comment', x: 50, y: 25, w: 0, h: 0, thread: 't', on: { id: 'a', fx: 0.5, fy: 0.5 } } as DrawingElement
	const line = { id: 'l', type: 'line', x: 100, y: 25, w: 200, h: 0, points: [[0, 0], [200, 0]], start: { id: 'a' } } as unknown as DrawingElement
	/** The drawing as saved once the box was dragged, and what undoing that gives after they deleted some. */
	const saved = [rect('a', 0, 40), { ...pin, y: 65 }, { ...line, y: 25, h: 40, points: [[0, 40], [200, 0]] }] as DrawingElement[]
	const undone = (before: DrawingElement[], ...deleted: string[]) => ids(rebased(before, remoteChange(saved, saved.filter((el) => !deleted.includes(el.id)))!, { order: 'list' }))

	test('stays deleted; what was changed here is there again, with the pin on it', () => {
		expect(undone([box, pin, line], 'l')).toEqual(['a', 'p'])
		expect(undone([box, pin, line], 'p')).toEqual(['a', 'l'])
		expect(undone([box, pin, line], 'a', 'p', 'l')).toEqual(['a', 'p'])
		expect(undone([box, pin, { ...line, stroke: 'red' }], 'l')).toEqual(['a', 'p', 'l'])
	})
})

describe('letGo', () => {
	const a = rect('a')
	const b = rect('b')
	const now = [{ ...a, x: 90 }]

	test('what was left as it was is as the others have it by now, or gone', () => {
		const before = [a, b]
		const end = letGo({ elements: before, before }, new Set([a.id, b.id]), now)
		expect(end.elements).toEqual(now)
		expect(end.before).toBe(end.elements)
	})

	test('what was changed stays where they deleted it, and so does its undo step', () => {
		const before = [a, b]
		const elements = [a, { ...b, y: 77 }] as DrawingElement[]
		expect(letGo({ elements, before }, new Set([a.id, b.id]), now)).toEqual({ elements: [now[0], elements[1]], before: [now[0], b] } as never)
		// (Gone from here too, as erased: undo has nothing to put back.)
		expect(letGo({ elements: [a], before }, new Set([a.id, b.id]), now)).toEqual({ elements: now, before: now })
	})

	test('what both changed has both, and undo takes back only what was done here', () => {
		const theirs = { ...a, x: 300, y: 40, w: 20, stroke: 'red' }
		const end = (mine: Partial<BoxElement>) => letGo({ elements: [{ ...a, ...mine }], before: [a] }, new Set([a.id]), [theirs])
		// (Where it is and how large it is, whoever has it in hand says as a whole.)
		expect(end({ x: 50 })).toEqual({ elements: [{ ...a, x: 50, stroke: 'red' }], before: [theirs] })
		expect(end({ w: 150 })).toEqual({ elements: [{ ...a, w: 150, stroke: 'red' }], before: [theirs] })
		expect(end({ arcSweep: 90 })).toEqual({ elements: [{ ...theirs, arcSweep: 90 }], before: [theirs] })
	})

	test('where it is and its shape are one side’s as a whole: how it is turned, its crop, a line’s bends and ends', () => {
		const end = (was: DrawingElement, mine: object, theirs: object) => letGo({ elements: [{ ...was, ...mine } as DrawingElement], before: [was] }, new Set([was.id]), [{ ...was, stroke: 'red', ...theirs } as DrawingElement]).elements
		expect(end(a, { x: 50 }, { angle: 30, y: 9 })).toEqual([{ ...a, x: 50, stroke: 'red' }])
		expect(end({ ...a, angle: 10 }, { x: 50 }, { angle: 30 })).toEqual([{ ...a, angle: 10, x: 50, stroke: 'red' }])
		expect(end({ ...a, crop: [0, 0, 1, 1] }, { x: 50 }, { crop: [0, 0, 0.5, 1] })).toEqual([{ ...a, crop: [0, 0, 1, 1], x: 50, stroke: 'red' }])
		const line = { id: 'l', type: 'line', x: 0, y: 0, w: 90, h: 0, points: [[0, 0], [90, 0]], start: { id: 'a' }, end: { id: 'b' } } as unknown as DrawingElement
		expect(end(line, { x: 50 }, { h: 30, points: [[0, 0], [40, 30], [90, 0]] })).toEqual([{ ...line, x: 50, stroke: 'red' } as DrawingElement])
		const mine = { w: 70, points: [[0, 0], [70, 0]] }
		expect(end(line, mine, { x: 40, start: { id: 'c' } })).toEqual([{ ...line, ...mine, stroke: 'red' } as DrawingElement])
		expect(end(line, mine, { x: 40, end: { id: 'c' } })).toEqual([{ ...line, ...mine, stroke: 'red' } as DrawingElement])
	})

	test('a text’s size goes with its words, whoever has it in hand; a width set by hand stays', () => {
		const words = { ...rect('t'), type: 'text', text: 'Words', fontSize: 20, autoSize: true } as BoxElement
		const { autoSize: _, ...fixed } = words
		const end = (was: BoxElement, mine: Partial<BoxElement>, theirs: Partial<BoxElement>) => letGo({ elements: [{ ...was, ...mine }], before: [was] }, new Set(['t']), [{ ...was, ...theirs }]).elements
		const retyped = { text: 'Many more words\nand more', w: 300, h: 90 }
		expect(end(words, { x: 50 }, retyped)).toEqual([{ ...words, ...retyped, x: 50 }])
		expect(end(fixed, { x: 50 }, { text: retyped.text, h: 90 })).toEqual([{ ...fixed, x: 50, text: retyped.text, h: 90 }])
		expect(end(words, { x: 50 }, { fontSize: 40, w: 200, h: 80 })).toEqual([{ ...words, x: 50, fontSize: 40, w: 200, h: 80 }])
		// (Resized here, which ends its being sized to its words, or there.)
		expect(end(words, { w: 60, h: 80, autoSize: undefined }, retyped)).toEqual([{ ...fixed, w: 60, h: 90, text: retyped.text }])
		expect(end(fixed, { x: 50 }, { x: 10, w: 60, h: 80 })).toEqual([{ ...fixed, x: 50, w: 60, h: 80 }])
		// (Only measured otherwise here: that is no size of anybody's, but it is what is shown.)
		expect(end(words, { x: 50, w: 140 }, retyped)).toEqual([{ ...words, ...retyped, x: 50 }])
		expect(end(words, { x: 50, w: 140 }, { stroke: 'red' })).toEqual([{ ...words, x: 50, w: 140, stroke: 'red' }])
	})

	test('a text left as it was keeps the size it was measured at here, unless they changed its words', () => {
		const text = { ...rect('t'), type: 'text', text: 'Words', autoSize: true } as BoxElement
		const [before, elements] = [[text], [{ ...text, w: 140 }]]
		const end = (theirs: BoxElement) => letGo({ elements, before }, new Set(['t']), [theirs]).elements
		expect(end({ ...text, x: 90 })).toEqual([{ ...text, x: 90, w: 140 }])
		expect(end({ ...text, w: 200, text: 'More words' })).toEqual([{ ...text, w: 200, text: 'More words' }])
		expect(letGo({ elements, before }, new Set(['t']), []).elements).toEqual([])
	})

	test('dragged there and back, a hair off where it was: left as it was', () => {
		expect(letGo({ elements: [{ ...a, x: a.x + 1e-9 }], before: [a] }, new Set([a.id]), now).elements).toEqual(now)
	})

	test('a line on what was left as it was is where they have it, and nothing is left of the gesture; one moved by hand stays', () => {
		const line = (over: object = {}) => ({ id: 'l', type: 'line', x: 100, y: 25, w: 200, h: 0, points: [[0, 0], [200, 0]], start: { id: 'a' }, ...over }) as unknown as DrawingElement
		const before = [a, line()]
		const end = letGo({ elements: [{ ...a }, line({ x: 90, w: 210, points: [[0, 0], [210, 0]] })], before }, new Set(['a']), now)
		expect(end.elements).toEqual([now[0], line()])
		expect(end.elements).toBe(end.before)
		const mine = line({ w: 260, points: [[0, 0], [260, 0]] })
		expect(letGo({ elements: [a, mine], before }, new Set(['a']), now)).toEqual({ elements: [now[0], mine], before: [now[0], line()] } as never)
	})

	test('a text left as it was, measured otherwise here as they colour it: nothing is left of the gesture', () => {
		const text = { ...rect('t'), type: 'text', text: 'Words', autoSize: true } as BoxElement
		const end = letGo({ elements: [{ ...text, w: 140 }], before: [text] }, new Set(['t']), [{ ...text, stroke: 'red' }])
		expect(end.elements).toEqual([{ ...text, w: 140, stroke: 'red' }])
		expect(end.elements).toBe(end.before)
	})

	test('what they didn’t change meanwhile is the very same', () => {
		const held = { elements: [a, { ...b, x: 5 }] as DrawingElement[], before: [a, b] }
		const end = letGo(held, new Set([a.id]), now)
		expect(end.elements[1]).toBe(held.elements[1])
		expect(end.before[1]).toBe(b)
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

/*
	The cheap ways a change is worked out and taken through undo steps (`sameJson`, `inListOrder`) against the
	way they replaced: writing both elements as JSON, and `rebased` as it was before, with a lookup of the whole
	list for every step (copied here from the commit that replaced it, so it can't drift with the code it grades).
*/

/** `rebased` before undo steps were taken through without a lookup: the oracle. */
function rebasedBefore(list: readonly DrawingElement[], change: RemoteChange, options: RebaseOptions): DrawingElement[] {
	const same = (a: DrawingElement, b: DrawingElement) => a === b || JSON.stringify(a) === JSON.stringify(b)
	if (!change.arrives && !list.some((el) => change.touched.has(el.id))) return list as DrawingElement[]
	const pinned = options.pinned ?? new Set<string>()
	const kept = options.kept ?? new Set<string>()
	const listById = new Map(list.map((el) => [el.id, el]))
	const decide = (id: string): DrawingElement | null => {
		const o = listById.get(id) ?? null
		if (pinned.has(id) || !change.touched.has(id)) return o
		const b = change.saved.get(id)
		const t = change.incoming.get(id)
		if (!b) return o ?? t ?? null
		if (!t) return o && (kept.has(id) || !same(o, b)) ? o : null
		if (!o) return t
		if (same(o, b)) return t
		return mergeDrawings({ version: 1, elements: [b] }, { version: 1, elements: [o] }, { version: 1, elements: [t] }).drawing.elements[0] ?? o
	}
	const [primary, secondary] = options.order === 'incoming' ? [change.order, list] : [list, change.order]
	const result: DrawingElement[] = []
	const seen = new Set<string>()
	for (const el of primary) {
		if (seen.has(el.id)) continue
		seen.add(el.id)
		const out = decide(el.id)
		if (out) result.push(out)
	}
	secondary.forEach((el, index) => {
		if (seen.has(el.id)) return
		seen.add(el.id)
		const out = decide(el.id)
		if (!out) return
		let at = -1
		for (let i = index - 1; i >= 0 && at === -1; i--) {
			const before = secondary[i].id
			at = result.findIndex((x) => x.id === before)
		}
		result.splice(at + 1, 0, out)
	})
	return result
}

/** A seeded random number in [0, 1) (mulberry32), so a failing case can be run again. */
function seeded(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** A list changed at random: some elements moved or recoloured, some taken out, some added, some swapped in order. */
function shuffled(list: readonly DrawingElement[], random: () => number, prefix: string): DrawingElement[] {
	const out: DrawingElement[] = []
	for (const el of list) {
		const roll = random()
		if (roll < 0.1) continue
		if (roll < 0.2) out.push({ ...el, x: el.x + 1 })
		else if (roll < 0.25) out.push({ ...el, stroke: 'red' } as DrawingElement)
		else out.push(el)
		if (random() < 0.08) out.push(rect(`${prefix}${out.length}-${Math.floor(random() * 1e6)}`, random() * 100))
	}
	for (let i = 0; i + 1 < out.length; i++) if (random() < 0.05) [out[i], out[i + 1]] = [out[i + 1], out[i]]
	return out
}

describe('taking undo steps through a change, cheaply', () => {
	test('gives what the lookup of the whole list gave, for random steps and changes', () => {
		for (let seed = 1; seed <= 300; seed++) {
			const random = seeded(seed)
			const saved = Array.from({ length: 30 }, (_, i) => rect(`e${i}`, i * 10))
			// A step from before this person's last changes, and a change from elsewhere on what they saved.
			const step = shuffled(saved, random, 'mine')
			const incoming = shuffled(saved, random, 'theirs')
			const change = remoteChange(saved, incoming)
			if (!change) continue
			const pinned = random() < 0.3 ? new Set([saved[Math.floor(random() * 30)].id]) : undefined
			for (const order of ['list', 'incoming'] as const) {
				const options = { order, pinned }
				expect({ seed, order, ids: ids(rebased(step, change, options)) }).toEqual({ seed, order, ids: ids(rebasedBefore(step, change, options)) })
				expect(rebased(step, change, options)).toEqual(rebasedBefore(step, change, options))
			}
		}
	})

	test('a step holding an id twice is taken through as before (the first place, each id once)', () => {
		const step = [rect('a'), rect('b'), rect('a', 5)]
		const change = remoteChange([rect('a'), rect('b')], [rect('a'), rect('b'), rect('c')])!
		expect(rebased(step, change, { order: 'list' })).toEqual(rebasedBefore(step, change, { order: 'list' }))
	})

	test('builds no lookup per undo step: the work of a change stays the same with 200 steps as with none', () => {
		const saved = Array.from({ length: 2000 }, (_, i) => rect(`e${i}`, i))
		const steps = (count: number) => {
			const history = new History<DrawingElement[]>()
			for (let s = 0; s < count; s++) history.push(saved.map((el, i) => (i === s ? { ...el, y: 1 } : el)))
			return history
		}
		/** How many `Map`s taking one change in builds (each a lookup of a whole list). */
		const mapsBuilt = (history: History<DrawingElement[]>) => {
			// (Taken through one change first: a step is checked for repeated ids once, the first time.)
			takeRemote({ elements: saved, gestureBefore: null, editBefore: null }, history, saved, [...saved.map((el): DrawingElement => ({ ...el })), stroke('first')], nothingHeld)
			const incoming = [...saved, stroke('first'), stroke('second')]
			const real = globalThis.Map
			let built = 0
			globalThis.Map = class extends real<unknown, unknown> {
				constructor(entries?: Iterable<readonly [unknown, unknown]> | null) {
					super(entries)
					built++
				}
			} as MapConstructor
			try {
				takeRemote({ elements: incoming, gestureBefore: null, editBefore: null }, history, [...saved, stroke('first')], incoming, nothingHeld)
			} finally {
				globalThis.Map = real
			}
			return built
		}
		expect(mapsBuilt(steps(200))).toBe(mapsBuilt(steps(0)))
	})

	test('a change is found without writing any element as JSON', () => {
		const saved = Array.from({ length: 200 }, (_, i) => rect(`e${i}`, i))
		const incoming = saved.map((el) => ({ ...el }))
		incoming[7] = rect('e7', 7, 40)
		const real = JSON.stringify
		let written = 0
		JSON.stringify = ((...args: Parameters<typeof real>) => {
			written++
			return real(...args)
		}) as typeof JSON.stringify
		let change: RemoteChange | null
		try {
			change = remoteChange(saved, incoming)
		} finally {
			JSON.stringify = real
		}
		expect([...change!.touched]).toEqual(['e7'])
		expect(written).toBe(0)
	})
})

describe('sameJson: whether two values write the same JSON', () => {
	const cases: [unknown, unknown][] = [
		[{ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }],
		[{ a: 1, b: 2 }, { b: 2, a: 1 }],
		[{ a: 1, b: undefined }, { a: 1 }],
		[{ a: 1, f: () => 1 }, { a: 1 }],
		[{ a: undefined, b: 1 }, { b: 1, c: undefined }],
		[[1, undefined], [1, null]],
		[[1, () => 1], [1, null]],
		[{ a: NaN }, { a: null }],
		[{ a: Infinity }, { a: -Infinity }],
		[{ a: 0 }, { a: -0 }],
		[{ a: 1 }, { a: '1' }],
		[{ a: null }, { a: undefined }],
		[{ a: [] }, { a: {} }],
		[{ a: [1, 2] }, { a: [1, 2, 3] }],
		[{ a: { b: { c: [1, [2, 3]] } } }, { a: { b: { c: [1, [2, 4]] } } }],
		[{ a: new Date(0) }, { a: '1970-01-01T00:00:00.000Z' }],
		[{ a: true }, { a: 1 }],
		[{ a: new Number(1) }, { a: 1 }],
		[{ a: new Map([[1, 2]]) }, { a: {} }],
		[{ a: 'x' }, { a: 'x' }],
		[{ points: [[0, 0, 0.5], [1, 1, 0.5]] }, { points: [[0, 0, 0.5], [1, 1, 0.5]] }],
		[{ points: [[0, 0, 0.5], [1, 1, 0.5]] }, { points: [[0, 0, 0.5], [1, 1, 0.25]] }]
	]
	for (const [a, b] of cases) {
		const expected = JSON.stringify(a) === JSON.stringify(b)
		test(`${JSON.stringify(a)} vs ${JSON.stringify(b)}: ${expected ? 'same' : 'different'}`, () => {
			expect(sameJson(a, b)).toBe(expected)
			expect(sameJson(b, a)).toBe(expected)
		})
	}
})
