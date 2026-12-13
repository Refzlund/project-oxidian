import { expect, test } from 'bun:test'
import { CARD_GAP, DEFAULT_CARD_HEIGHT, DRAFT, layout, layoutMode, NARROW_WIDTH, PIN_GAP, PIN_SIZE, pinReach, popoverAt } from './layout'

const item = (id: string, y: number, x = -300) => ({ id, at: { x, y } })

test('the mode: pins hosts stay pins; a gutter narrower than 240 px, or on a phone, becomes margin pins', () => {
	expect(layoutMode('pins', 1000, false)).toBe('pins')
	expect(layoutMode('gutter', NARROW_WIDTH, false)).toBe('gutter')
	expect(layoutMode('gutter', NARROW_WIDTH - 1, false)).toBe('margin')
	expect(layoutMode('gutter', 1000, true)).toBe('margin')
})

test('gutter: cards level with their text, overlapping ones pushed down, at x 0 of the column', () => {
	const heights = new Map([['a', 50], ['b', 30]])
	const placed = layout({ mode: 'gutter', items: [item('b', 20), item('a', 0), item('c', 500)], heights, open: null })
	expect(placed).toEqual([
		{ id: 'a', x: 0, y: 0, at: { x: -300, y: 0 } },
		{ id: 'b', x: 0, y: 50 + CARD_GAP, at: { x: -300, y: 20 } },
		{ id: 'c', x: 0, y: 500, at: { x: -300, y: 500 } }
	])
})

test('gutter: an unmeasured card counts the default height', () => {
	const placed = layout({ mode: 'gutter', items: [item('a', 0), item('b', 0)], heights: new Map(), open: null })
	expect(placed[1].y).toBe(DEFAULT_CARD_HEIGHT + CARD_GAP)
})

test('gutter: the open card sits exactly at its text; the cards above move up to make room', () => {
	const heights = new Map([['a', 40], ['b', 200], ['c', 40]])
	const placed = layout({ mode: 'gutter', items: [item('a', 100), item('b', 110), item('c', 120)], heights, open: 'b' })
	const y = Object.fromEntries(placed.map((p) => [p.id, p.y]))
	expect(y.b).toBe(110)
	expect(y.a).toBe(110 - CARD_GAP - 40)
	expect(y.c).toBe(110 + 200 + CARD_GAP)
})

test('gutter: a new thread\'s draft card is placed and opened like any other', () => {
	const placed = layout({ mode: 'gutter', items: [item('a', 100), item(DRAFT, 105)], heights: new Map([['a', 40]]), open: DRAFT })
	expect(placed.find((p) => p.id === DRAFT)!.y).toBe(105)
	expect(placed.find((p) => p.id === 'a')!.y).toBe(105 - CARD_GAP - 40)
})

test('an open id that is not among the items changes nothing', () => {
	const items = [item('a', 0), item('b', 10)]
	expect(layout({ mode: 'gutter', items, heights: new Map(), open: 'gone' })).toEqual(layout({ mode: 'gutter', items, heights: new Map(), open: null }))
})

test('margin: small pins stacked in one column, 24 px apart plus the gap', () => {
	const placed = layout({ mode: 'margin', items: [item('a', 0), item('b', 5), item('c', 10)], heights: new Map([['a', 300]]), open: null })
	expect(placed.map((p) => [p.id, p.x, p.y])).toEqual([
		['a', 0, 0],
		['b', 0, PIN_SIZE + PIN_GAP],
		['c', 0, 2 * (PIN_SIZE + PIN_GAP)]
	])
})

test('pins: each pin on its spot (its tip, the bottom-left corner), never stacked', () => {
	const placed = layout({ mode: 'pins', items: [item('a', 50, 40), item('b', 52, 41)], heights: new Map(), open: 'a' })
	expect(placed).toEqual([
		{ id: 'a', x: 40, y: 50 - PIN_SIZE, at: { x: 40, y: 50 } },
		{ id: 'b', x: 41, y: 52 - PIN_SIZE, at: { x: 41, y: 52 } }
	])
})

const pane = { x: 0, y: 0, w: 800, h: 600 }

test('a pop-over goes right of its pin, top level with the pin', () => {
	expect(popoverAt({ x: 100, y: 200 }, { w: 300, h: 200 }, pane)).toEqual({ x: 100 + PIN_SIZE + 8, y: 200 - PIN_SIZE })
})

test('a pop-over with no room on the right goes left, and stays inside the pane', () => {
	expect(popoverAt({ x: 700, y: 200 }, { w: 300, h: 200 }, pane)).toEqual({ x: 700 - 8 - 300, y: 200 - PIN_SIZE })
	expect(popoverAt({ x: 700, y: 590 }, { w: 300, h: 200 }, pane).y).toBe(400)
	expect(popoverAt({ x: 10, y: 10 }, { w: 900, h: 700 }, pane)).toEqual({ x: 0, y: 0 })
})

test('a hovered card stays where it is when the column re-lays out under the pointer; the others make room', () => {
	const items = [item('a', 0), item('b', 10), item('c', 20)]
	const before = layout({ mode: 'gutter', items, heights: new Map([['a', 40], ['b', 40], ['c', 40]]), open: null })
	const b = before.find((p) => p.id === 'b')!
	expect(b.y).toBe(40 + CARD_GAP)

	// `a` is measured taller while the pointer is on `b` (it would push `b` down from under the pointer).
	const heights = new Map([['a', 90], ['b', 40], ['c', 40]])
	expect(layout({ mode: 'gutter', items, heights, open: null }).find((p) => p.id === 'b')!.y).toBe(90 + CARD_GAP)
	const held = layout({ mode: 'gutter', items, heights, open: null, hold: { id: 'b', y: b.y } })
	const y = Object.fromEntries(held.map((p) => [p.id, p.y]))
	expect(y.b).toBe(b.y)
	expect(y.a).toBe(b.y - CARD_GAP - 90)
	expect(y.c).toBe(b.y + 40 + CARD_GAP)
	// Leader lines still point at the text.
	expect(held.find((p) => p.id === 'b')!.at).toEqual({ x: -300, y: 10 })
})

test('a margin pin held under the pointer stays put; an open card still wins (opening is the user\'s own move)', () => {
	const items = [item('a', 0), item('b', 5)]
	expect(layout({ mode: 'margin', items, heights: new Map(), open: null, hold: { id: 'b', y: 60 } }).find((p) => p.id === 'b')!.y).toBe(60)
	expect(layout({ mode: 'margin', items, heights: new Map(), open: 'a', hold: { id: 'b', y: 60 } }).find((p) => p.id === 'b')!.y).toBe(PIN_SIZE + PIN_GAP)
	// A held id that is gone changes nothing.
	expect(layout({ mode: 'margin', items, heights: new Map(), open: null, hold: { id: 'gone', y: 60 } })).toEqual(layout({ mode: 'margin', items, heights: new Map(), open: null }))
})

/** Whether two boxes overlap. */
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
	a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

test('a pop-over never covers its pin while it fits anywhere beside it (a pin in a narrow pane goes below or above)', () => {
	const size = { w: 260, h: 80 }
	for (const bounds of [pane, { x: 0, y: 0, w: 300, h: 600 }, { x: 0, y: 0, w: 280, h: 400 }]) {
		for (let x = 0; x <= bounds.w - PIN_SIZE; x += 7) {
			for (let y = PIN_SIZE; y <= bounds.h; y += 13) {
				for (const replies of [0, 3, 12]) {
					const reach = pinReach(replies)
					const card = { ...popoverAt({ x, y }, size, bounds, 8, reach), ...size }
					expect(overlaps(card, { x, y: y - PIN_SIZE * 1.12, w: reach, h: PIN_SIZE * 1.12 })).toBe(false)
				}
			}
		}
	}
})

test('a pin with replies reaches further right, so the card beside it starts further right', () => {
	expect(pinReach(0)).toBeGreaterThanOrEqual(PIN_SIZE)
	expect(pinReach(3)).toBeGreaterThan(pinReach(0))
	expect(pinReach(12)).toBeGreaterThan(pinReach(3))
	expect(popoverAt({ x: 100, y: 200 }, { w: 300, h: 200 }, pane, 8, pinReach(3)).x).toBe(100 + pinReach(3) + 8)
})
