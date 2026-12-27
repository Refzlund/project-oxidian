import { expect, test } from 'bun:test'
import { History, relocateHeld } from '../../drawings/edit'
import { takeRemote } from '../../drawings/remote-rebase'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import { emptyCompanion, parseCompanion, serializeCompanion } from '../core/companion'
import type { Companion, InkAnnotation, PageGeometry } from '../core/types'
import { arrange, movedWith, pageMoves } from './canvas-elements'
import { EditorBridge } from './editor-bridge'
import type { OpenedPdf } from './opened-pdf.svelte'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const stroke = (id: string, page: number, x: number, y: number): InkAnnotation => ({ id, type: 'stroke', page, map: 0, x, y, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]] }) as InkAnnotation

/**
 * The editor as far as the bridge sees it: its elements and undo history, `relocate` as `Drawing.svelte` does
 * it, and a commit that records the state before (as the editor's `commit`).
 */
function fakeEditor() {
	const history = new History<DrawingElement[]>()
	const editor = {
		elements: [] as DrawingElement[],
		history,
		given: 0,
		session: null as unknown as DrawingSession
	}
	const session = {
		file: 'Paper.pdf',
		get drawing() {
			return { version: 1, elements: editor.elements }
		},
		set drawing(drawing: { version: number; elements: DrawingElement[] }) {
			// Given the drawing again: the editor clears its history, as `Drawing.svelte` does.
			editor.given++
			editor.elements = drawing.elements
			history.clear()
		},
		// The editor's own relocation, on what it holds (no text being edited here).
		relocate(move: (el: DrawingElement) => DrawingElement) {
			editor.elements = relocateHeld({ elements: editor.elements, editBefore: null }, history, move).elements
		}
	}
	editor.session = session as unknown as DrawingSession
	return editor
}

/** A PDF of `n` letter pages open with a companion holding `annotations`. */
function openedWith(n: number, annotations: InkAnnotation[]) {
	let companion: Companion = { ...emptyCompanion(), annotations }
	const store = {
		exists: true,
		get companion() {
			return companion
		},
		change(edit: (c: Companion) => Companion) {
			companion = edit(companion)
			return true
		}
	}
	const opened = {
		file: { path: 'Paper.pdf' },
		geometries: Array.from({ length: n }, () => letter),
		arrangement: { slots: [], matrices: [] },
		layer: { setLayout() {}, setAnnotations() {} },
		store
	}
	return opened as unknown as OpenedPdf
}

function bridgeFor(editor: ReturnType<typeof fakeEditor>) {
	return new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => ({ rotation: 0, mode: 'column', roomToWrite: 0 }), refused() {} })
}

test('pages move with the elements on them, and nothing else moves', () => {
	const before = arrange([letter, letter], 0, { mode: 'column' }, []).slots
	const after = before.map((slot, i) => (i === 1 ? { ...slot, page: { ...slot.page, y: slot.page.y + 50 } } : slot))
	const moves = pageMoves(before, after)
	expect([...moves]).toEqual([[2, { dx: 0, dy: 50 }]])
	const el = { id: 'a', type: 'rectangle', x: 1, y: 2, w: 3, h: 4 } as DrawingElement
	expect(movedWith(el, 2, moves)).toMatchObject({ x: 1, y: 52 })
	expect(movedWith(el, 1, moves)).toBe(el)
	expect(movedWith(el, undefined, moves)).toBe(el)
})

test('writing below page 1 pushes page 2 down: its ink moves with it and the undo history is kept', () => {
	const onPage2 = stroke('s2', 2, 100, 700)
	const editor = fakeEditor()
	const bridge = bridgeFor(editor)
	const opened = openedWith(2, [onPage2])
	bridge.layout(opened)
	expect(editor.given).toBe(1)
	const page1 = opened.arrangement.slots[0].page
	const page2Top = opened.arrangement.slots[1].page.y
	const [s2] = editor.elements

	// A stroke started just under page 1 and running 60 pt down: page 1's slot grows over page 2's place.
	const drawn = bridge.created(opened, { id: 'n1', type: 'stroke', x: page1.x + 100, y: page1.y + page1.h + 2, w: 20, h: 60, points: [[0, 0, 0.5], [20, 60, 0.5]] } as DrawingElement)
	expect(drawn).toMatchObject({ page: 1 })
	editor.history.push(editor.elements)
	editor.elements = [...editor.elements, drawn]
	bridge.changed(opened, { version: 1, elements: editor.elements })

	const dy = opened.arrangement.slots[1].page.y - page2Top
	expect(dy).toBeGreaterThan(0)
	// Not given the drawing again: moved, history kept.
	expect(editor.given).toBe(1)
	expect(editor.history.canUndo).toBe(true)
	const [movedS2, n1] = editor.elements
	expect(movedS2.y).toBe(s2.y + dy)
	expect(n1).toBe(drawn)
	// Undo brings back the state before the stroke, with page 2's ink where page 2 is now.
	const undone = editor.history.undo(editor.elements)!
	expect(undone).toHaveLength(1)
	expect(undone[0]).toBe(movedS2)

	// A later change elsewhere saves page 2's stroke exactly as it was read (the same stored object).
	editor.elements = [movedS2, { ...n1, stroke: 'red' } as DrawingElement]
	bridge.changed(opened, { version: 1, elements: editor.elements })
	expect(opened.store.companion.annotations.find((a) => a.id === 's2')).toBe(onPage2)
})

test('an undo copy of an element moved to another page since moves with the page it is on, not the one it was read with', () => {
	const editor = fakeEditor()
	let options = { rotation: 0, mode: 'column' as 'column' | 'spread', roomToWrite: 0 }
	const bridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => options, refused() {} })
	const opened = openedWith(2, [stroke('s1', 1, 100, 700)])
	bridge.layout(opened)
	const [s1] = editor.elements
	const page2 = opened.arrangement.slots[1].page

	// Dragged from page 1 onto page 2: the copy on the canvas still carries the page it was read with.
	const dragged = { ...s1, x: page2.x + 100, y: page2.y + 50 }
	expect((dragged as { page?: unknown }).page).toBe(1)
	editor.history.push(editor.elements)
	editor.elements = [dragged]
	bridge.changed(opened, { version: 1, elements: editor.elements })
	expect(opened.store.companion.annotations[0].page).toBe(2)
	// Then recoloured: the undo step holds the dragged copy, on page 2.
	editor.history.push(editor.elements)
	editor.elements = [{ ...dragged, stroke: 'red' } as DrawingElement]
	bridge.changed(opened, { version: 1, elements: editor.elements })

	// Two pages side by side: each page moves, page 2 differently from page 1.
	const page1 = { ...opened.arrangement.slots[0].page }
	options = { ...options, mode: 'spread' }
	bridge.layout(opened, false)
	expect(editor.given).toBe(1)
	const moved = opened.arrangement.slots[1].page
	const shift1 = { dx: opened.arrangement.slots[0].page.x - page1.x, dy: opened.arrangement.slots[0].page.y - page1.y }
	expect({ dx: moved.x - page2.x, dy: moved.y - page2.y }).not.toEqual(shift1)

	// Shown and undone alike, the stroke is 100 right of page 2's edge and 50 below its top.
	const offset = (el: DrawingElement) => ({ dx: el.x - moved.x, dy: el.y - moved.y })
	expect(offset(editor.elements[0])).toEqual({ dx: 100, dy: 50 })
	const undone = editor.history.undo(editor.elements)!
	expect(offset(undone[0])).toEqual({ dx: 100, dy: 50 })
})

test('a change of layout moves the elements with their pages too; a turn gives the editor the drawing again', () => {
	const editor = fakeEditor()
	const bridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => options, refused() {} })
	let options = { rotation: 0, mode: 'column' as 'column' | 'spread', roomToWrite: 0 }
	const opened = openedWith(2, [stroke('s2', 2, 100, 700)])
	bridge.layout(opened)
	editor.history.push([])
	const [before] = editor.elements
	options = { ...options, mode: 'spread' }
	bridge.layout(opened, false)
	expect(editor.given).toBe(1)
	expect(editor.history.canUndo).toBe(true)
	const slot = opened.arrangement.slots[1].page
	// Still 100 pt from page 2's left edge, 92 pt below its top (792 − 700).
	expect({ dx: editor.elements[0].x - slot.x, dy: editor.elements[0].y - slot.y }).toEqual({ dx: 100, dy: 92 - before.h })
	options = { ...options, rotation: 90 }
	bridge.layout(opened, false)
	expect(editor.given).toBe(2)
})

test('while the pages’ sizes are still being read, a change is taken back, not stored through a stand-in size', () => {
	const editor = fakeEditor()
	const refused: string[] = []
	const bridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => ({ rotation: 0, mode: 'column', roomToWrite: 0 }), refused: (why) => void refused.push(why) })
	const opened = openedWith(2, [])
	bridge.layout(opened)
	opened.measuring = true
	const page2 = opened.arrangement.slots[1].page
	const drawn = bridge.created(opened, { id: 'n1', type: 'stroke', x: page2.x + 10, y: page2.y + 10, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]] } as DrawingElement)
	bridge.changed(opened, { version: 1, elements: [drawn] })
	expect(refused).toEqual(['measuring'])
	expect(opened.store.companion.annotations).toEqual([])
	expect(editor.elements).toEqual([])
	opened.measuring = false
	bridge.changed(opened, { version: 1, elements: [drawn] })
	expect(opened.store.companion.annotations.map((a) => a.id)).toEqual(['n1'])
})

test('a page turned on its own: only its slot changes shape, and its matrix turns', () => {
	const sizes = arrange([letter, letter, letter], [0, 90, 0], { mode: 'column' }, []).slots.map((s) => [s.page.w, s.page.h])
	expect(sizes).toEqual([
		[612, 792],
		[792, 612],
		[612, 792]
	])
	// One turn for every page still reads as before.
	expect(arrange([letter, letter], 90, { mode: 'column' }, []).slots.map((s) => s.page.w)).toEqual([792, 792])
})

test('turning one page upside down keeps every slot, and still turns it: its matrix and the page layer follow', () => {
	const editor = fakeEditor()
	let turns: number[] = [0, 0]
	const bridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => ({ rotation: turns, mode: 'column', roomToWrite: 0 }), refused() {} })
	const opened = openedWith(2, [stroke('s2', 2, 100, 700)])
	const laid: number[][] = []
	;(opened.layer as unknown as { setLayout(slots: unknown, rotations: number[]): void }).setLayout = (_slots, rotations) => laid.push([...rotations])
	bridge.layout(opened)
	const slotsBefore = opened.arrangement.slots.map((s) => ({ ...s.page }))
	const [before] = editor.elements

	turns = [0, 180]
	bridge.layout(opened, false)
	expect(opened.arrangement.slots.map((s) => s.page)).toEqual(slotsBefore)
	expect(opened.turns).toEqual([0, 180])
	expect(opened.rotation).toBeUndefined()
	expect(laid.at(-1)).toEqual([0, 180])
	// The stroke turned with its page: its box, 100 pt in from the left and 82 down from the top (its top edge;
	// its stored top is user y 710), is now 100 in from the right and 82 up from the bottom.
	const slot = opened.arrangement.slots[1].page
	const [after] = editor.elements
	expect({ left: before.x - slot.x, top: before.y - slot.y }).toEqual({ left: 100, top: 82 })
	expect(after).not.toBe(before)
	expect({ right: slot.x + slot.w - (after.x + after.w), bottom: slot.y + slot.h - (after.y + after.h) }).toEqual({ right: 100, bottom: 82 })
})

test('an embed’s pages only: the editor gets their ink alone, and a change on another page keeps its undo history', () => {
	const editor = fakeEditor()
	const bridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => ({ rotation: 0, mode: 'column', roomToWrite: 0, only: [2] }), refused() {} })
	const opened = openedWith(3, [stroke('s1', 1, 100, 100), stroke('s2', 2, 100, 100), stroke('s3', 3, 100, 100)])
	bridge.layout(opened)
	expect(editor.elements.map((el) => el.id)).toEqual(['s2'])
	expect(opened.arrangement.slots.map((slot) => !!slot.hidden)).toEqual([true, false, true])
	editor.history.push(editor.elements)

	// The view (or sync) adds ink on page 3, which the embed doesn't show: the editor is left as it is.
	let companion = opened.store.companion
	companion = { ...companion, annotations: [...companion.annotations, stroke('n3', 3, 300, 300)] }
	;(opened.store as unknown as { change(edit: (c: Companion) => Companion): boolean }).change(() => companion)
	bridge.storeChanged(opened)
	expect(editor.given).toBe(1)
	expect(editor.history.canUndo).toBe(true)
	expect(editor.elements.map((el) => el.id)).toEqual(['s2'])
})

test('pages turned on their own and an embed’s pages only: the shown page turns, the hidden ones stay hidden', () => {
	const editor = fakeEditor()
	const bridge = new EditorBridge({ session: editor.session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => ({ rotation: [0, 90, 0], mode: 'column', roomToWrite: 0, only: [2] }), refused() {} })
	const opened = openedWith(3, [stroke('s1', 1, 100, 100), stroke('s2', 2, 100, 100), stroke('s3', 3, 100, 100)])
	bridge.layout(opened)
	expect(opened.arrangement.slots.map((slot) => !!slot.hidden)).toEqual([true, false, true])
	expect(opened.turns).toEqual([0, 90, 0])
	const shown = opened.arrangement.slots[1].page
	expect([shown.w, shown.h]).toEqual([792, 612])
	expect(editor.elements.map((el) => el.id)).toEqual(['s2'])
})

test('the editor’s lock and link on an element reach the note in its page’s user space, and come back the same', () => {
	const onPage1 = stroke('s1', 1, 100, 700)
	const editor = fakeEditor()
	const bridge = bridgeFor(editor)
	const opened = openedWith(1, [onPage1])
	bridge.layout(opened)
	const [shown] = editor.elements
	// Locked and linked in the editor (its right-click menu, Ctrl/Cmd+Shift+L, the palette's Link).
	editor.elements = [{ ...shown, locked: true, linkTo: 'h1' } as DrawingElement]
	bridge.changed(opened, { version: 1, elements: editor.elements })
	expect(opened.store.companion.annotations[0]).toEqual({ ...onPage1, locked: true, linkTo: 'h1' } as InkAnnotation)
	// Shown again from the note: the editor gets them back.
	bridge.show(opened)
	expect(editor.elements[0]).toMatchObject({ locked: true, linkTo: 'h1' })
})

test('a part of a page pasted (or brought back by undo) after the pages were organised is from where that page is now; from a page since deleted, it goes', () => {
	const editor = fakeEditor()
	const bridge = bridgeFor(editor)
	const opened = openedWith(2, [stroke('s', 1, 100, 100)])
	// Pages 1 and 2 changed places, and page 3 went.
	opened.store.change((c) => ({ ...c, header: { ...c.header, pageMap: 1, remaps: [{ id: 'r', from: 0, to: 1, pages: [2, 1, null], sha256: 'x' }] }, annotations: c.annotations.map((a) => ({ ...a, map: 1 })) }))
	bridge.arrange(opened)
	bridge.show(opened)
	const copied = (id: string, page: number) => ({ id, type: 'piece', x: 100, y: 200, w: 50, h: 20, page: 1, map: 1, from: { page, map: 0, rect: [0, 0, 50, 20] }, paper: '#ffffff' }) as unknown as DrawingElement
	const given = editor.given
	editor.elements = [...editor.elements, copied('kept', 1), copied('gone', 3)]
	bridge.changed(opened, { version: 1, elements: editor.elements } as never)
	expect(opened.store.companion.annotations.map((a) => [a.id, (a as { from?: unknown }).from])).toEqual([
		['s', undefined],
		['kept', { page: 2, map: 1, rect: [0, 0, 50, 20] }]
	])
	// (The editor is told: what it can't have is taken back.)
	expect(editor.given).toBe(given + 1)
	expect(editor.elements.map((el) => el.id)).toEqual(['s', 'kept'])
})

test('ink brought to the front elsewhere: the editor takes the new order, so its next change doesn’t put the old one back', () => {
	const editor = fakeEditor()
	const bridge = bridgeFor(editor)
	const [s1, s2] = [stroke('s1', 1, 100, 700), stroke('s2', 1, 200, 700)]
	const opened = openedWith(1, [s1, s2])
	bridge.layout(opened)
	opened.store.change((c) => ({ ...c, annotations: [s2, s1] }))
	bridge.storeChanged(opened)
	expect(editor.elements.map((el) => el.id)).toEqual(['s2', 's1'])

	// Read again from disk (new objects, nothing changed): not given the drawing again.
	const given = editor.given
	opened.store.change((c) => ({ ...c, annotations: [{ ...s2 }, { ...s1 }] }))
	bridge.storeChanged(opened)
	expect(editor.given).toBe(given)

	editor.elements = [...editor.elements, bridge.created(opened, { id: 'n', type: 'stroke', x: 5, y: 5, w: 1, h: 1, points: [[0, 0, 0.5]] } as DrawingElement)]
	bridge.changed(opened, { version: 1, elements: editor.elements })
	expect(opened.store.companion.annotations.map((a) => a.id)).toEqual(['s2', 's1', 'n'])
})

test('ink changed elsewhere is shown as it is now; and what didn’t change goes with its page where the editor can’t move it', () => {
	const editor = fakeEditor()
	const bridge = bridgeFor(editor)
	const opened = openedWith(2, [stroke('s1', 1, 100, 700), stroke('s2', 2, 100, 700)])
	bridge.layout(opened)
	const [s1, s2] = editor.elements
	opened.store.change((c) => ({ ...c, annotations: c.annotations.map((a) => (a.id === 's1' ? ({ ...a, x: 130 } as InkAnnotation) : a)) }))
	bridge.storeChanged(opened)
	expect(editor.elements.map((el) => el.x)).toEqual([s1.x + 30, s2.x])
	expect(editor.elements[1]).toBe(s2)

	// Below page 1, with no editor that moves what it holds.
	const top = opened.arrangement.slots[1].page.y
	editor.session.relocate = null
	opened.store.change((c) => ({ ...c, annotations: [...c.annotations, stroke('below', 1, 200, -70)] }))
	bridge.storeChanged(opened)
	const now = opened.arrangement.slots[1].page.y
	expect(now).toBeGreaterThan(top)
	expect(editor.elements[1]).toMatchObject({ id: 's2', y: s2.y + now - top })
})

test('with a drag in this person’s hand no page moves, until it is let go', () => {
	const editor = fakeEditor()
	const bridge = bridgeFor(editor)
	const opened = openedWith(2, [stroke('s1', 1, 100, 700), stroke('s2', 2, 100, 700)])
	bridge.layout(opened)
	const [, s2] = editor.elements
	const top = opened.arrangement.slots[1].page.y
	const arrives = (id: string, y: number) => {
		opened.store.change((c) => ({ ...c, annotations: [...c.annotations, stroke(id, 1, 200, y)] }))
		bridge.storeChanged(opened)
	}
	let letGo = () => {}
	editor.session.afterHold = (then) => {
		letGo = then
		return true
	}
	arrives('below', -70)
	arrives('further', -170)
	expect(editor.elements.map((el) => el.id)).toEqual(['s1', 's2', 'below', 'further'])
	expect(editor.elements[1]).toBe(s2)
	expect(opened.arrangement.slots[1].page.y).toBe(top)
	letGo()
	const now = opened.arrangement.slots[1].page.y
	expect(now).toBeGreaterThan(top)
	expect(editor.elements[1]).toMatchObject({ id: 's2', y: s2.y + now - top })

	// Closed meanwhile: its pages are placed no more.
	arrives('last', -400)
	bridge.forget()
	letGo()
	expect(opened.arrangement.slots[1].page.y).toBe(now)
})

test('undo takes back a stroke drawn here though ink of somebody else arrived since', () => {
	const editor = fakeEditor()
	// (Given a drawing changed elsewhere, the editor plays the change onto what it holds, as `Drawing.svelte` does.)
	const given: DrawingElement[][] = []
	const session = { file: 'Paper.pdf', set drawing(drawing: { elements: DrawingElement[] }) { given.push(drawing.elements) } } as unknown as DrawingSession
	const bridge = new EditorBridge({ session, pagesChanged() {}, coversChanged() {}, layoutOptions: () => ({ rotation: 0, mode: 'column', roomToWrite: 0 }), refused() {} })
	const opened = openedWith(1, [stroke('s1', 1, 100, 700)])
	bridge.layout(opened)
	const [s1] = given.at(-1)!
	const page = opened.arrangement.slots[0].page
	const mine = bridge.created(opened, { id: 'mine', type: 'stroke', x: page.x + 50.1234, y: page.y + 60.4567, w: 20.7071, h: 7.0321, points: [[0, 0, 0.537], [20.7071, 7.0321, 0.612]] } as DrawingElement)
	editor.history.push([s1])
	bridge.changed(opened, { version: 1, elements: [s1, mine] })

	// The note as it is read again, with a stroke of theirs.
	const note = parseCompanion(serializeCompanion(opened.store.companion))
	opened.store.change((companion) => ({ ...companion, annotations: [...note.annotations, stroke('theirs', 1, 200, 300)] }), opened)
	bridge.storeChanged(opened)
	const held = takeRemote({ elements: [s1, mine], gestureBefore: null, editBefore: null }, editor.history, [s1, mine], given.at(-1)!, { pinned: new Set(), editing: null })
	expect(held.elements.map((el) => el.id)).toEqual(['s1', 'mine', 'theirs'])
	expect(editor.history.undo(held.elements)!.map((el) => el.id)).toEqual(['s1', 'theirs'])
})
