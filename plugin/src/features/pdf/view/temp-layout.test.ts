import { expect, test } from 'bun:test'
import { layoutPages, nearestPage } from './temp-layout'

const letter = { w: 612, h: 792 }
const wide = { w: 792, h: 612 }

test('a column stacks pages, each centred on the widest', () => {
	const slots = layoutPages([letter, wide, letter], { mode: 'column', gap: 10 })
	expect(slots.map((s) => s.page)).toEqual([
		{ x: 90, y: 0, w: 612, h: 792 },
		{ x: 0, y: 802, w: 792, h: 612 },
		{ x: 90, y: 1424, w: 612, h: 792 }
	])
	expect(slots[0].extent).toEqual(slots[0].page)
})

test('a row puts pages side by side, centred on the tallest', () => {
	const slots = layoutPages([letter, wide], { mode: 'row', gap: 10 })
	expect(slots.map((s) => s.page)).toEqual([
		{ x: 0, y: 0, w: 612, h: 792 },
		{ x: 622, y: 90, w: 792, h: 612 }
	])
})

test("two pages meet in the middle; with the cover alone, it sits on the right as in a book", () => {
	const spread = layoutPages([letter, letter, letter], { mode: 'spread', gap: 10 }).map((s) => [s.page.x, s.page.y])
	expect(spread).toEqual([
		[0, 0],
		[622, 0],
		[0, 802]
	])
	const cover = layoutPages([letter, letter, letter], { mode: 'spread-cover', gap: 10 }).map((s) => [s.page.x, s.page.y])
	expect(cover).toEqual([
		[622, 0],
		[0, 802],
		[622, 802]
	])
})

test('a grid fills rows of the given width', () => {
	const slots = layoutPages([letter, letter, letter, letter], { mode: 'grid', gap: 10, columns: 3 })
	expect(slots.map((s) => [s.page.x, s.page.y])).toEqual([
		[0, 0],
		[622, 0],
		[1244, 0],
		[0, 802]
	])
	expect(layoutPages([], { mode: 'grid' })).toEqual([])
})

test('the nearest page to a point is the one it is in, else the closest', () => {
	const slots = layoutPages([letter, letter, letter], { mode: 'column', gap: 10 })
	expect(nearestPage(slots, { x: 10, y: 900 })).toBe(1)
	expect(nearestPage(slots, { x: 5000, y: 10 })).toBe(0)
	expect(nearestPage(slots, { x: 10, y: 797 })).toBe(0)
	expect(nearestPage([], { x: 0, y: 0 })).toBe(-1)
})
