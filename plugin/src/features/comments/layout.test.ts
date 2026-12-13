import { expect, test } from 'bun:test'
import { CARD_GAP, DEFAULT_CARD_HEIGHT, DRAFT, layout, layoutMode, NARROW_WIDTH, PIN_GAP, PIN_SIZE, popoverAt } from './layout'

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
