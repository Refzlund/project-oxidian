import { describe, expect, test } from 'bun:test'
import type { DisplayBox } from './coords'
import { layoutBounds, layoutPages, nearestPage, offstage, type LayoutMode, type LayoutPage, type PageSlot } from './layout'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const modes: LayoutMode[] = ['column', 'spread', 'spread-cover', 'row', 'grid']
const letter: LayoutPage = { w: 612, h: 792 }

/** Whether two boxes are at least `gap` apart along some axis (so they can't overlap). */
const apart = (a: DisplayBox, b: DisplayBox, gap: number) =>
	a.x + a.w + gap <= b.x + 1e-9 || b.x + b.w + gap <= a.x + 1e-9 || a.y + a.h + gap <= b.y + 1e-9 || b.y + b.h + gap <= a.y + 1e-9

const contains = (outer: DisplayBox, inner: DisplayBox) =>
	inner.x >= outer.x - 1e-9 && inner.y >= outer.y - 1e-9 && inner.x + inner.w <= outer.x + outer.w + 1e-9 && inner.y + inner.h <= outer.y + outer.h + 1e-9

describe('layouts', () => {
	test('a column centres pages on one axis and stacks them with the gap', () => {
		const slots = layoutPages([letter, { w: 400, h: 600 }], { mode: 'column', gap: 10 })
		expect(slots[0].page).toEqual({ x: -306, y: 0, w: 612, h: 792 })
		expect(slots[1].page).toEqual({ x: -200, y: 802, w: 400, h: 600 })
		expect(slots[0].extent).toEqual(slots[0].page)
	})

	test('writing outside a page grows its slot and pushes the next page down', () => {
		const slots = layoutPages([{ ...letter, outside: { x: 500, y: 700, w: 200, h: 300 } }, letter], { mode: 'column', gap: 10 })
		expect(slots[0].extent).toEqual({ x: -306, y: 0, w: 700, h: 1000 })
		expect(slots[1].page.y).toBe(1010)
	})

	test('writing above the first page moves the page down, keeping the slot at y = 0', () => {
		const [slot] = layoutPages([{ ...letter, outside: { x: 0, y: -100, w: 50, h: 50 } }], { mode: 'column' })
		expect(slot.extent.y).toBe(0)
		expect(slot.page.y).toBe(100)
	})

	test('room to write adds a margin right of every page', () => {
		const [slot] = layoutPages([letter], { mode: 'row', roomToWrite: 0.5 })
		expect(slot.extent).toEqual({ x: 0, y: 0, w: 918, h: 792 })
		expect(slot.page).toEqual({ x: 0, y: 0, w: 612, h: 792 })
	})

	test('a spread faces pages across the spine at x = 0', () => {
		const slots = layoutPages([letter, letter, letter], { mode: 'spread', gap: 20 })
		expect(slots[0].page.x + slots[0].page.w).toBe(-10)
		expect(slots[1].page.x).toBe(10)
		expect(slots[0].page.y).toBe(slots[1].page.y)
		// The odd page out is a left-hand page on its own row.
		expect(slots[2].page.x + slots[2].page.w).toBe(-10)
		expect(slots[2].page.y).toBe(792 + 20)
	})

	test('spread-cover puts the cover alone on the right, then pairs', () => {
		const slots = layoutPages([letter, letter, letter], { mode: 'spread-cover', gap: 20 })
		expect(slots[0].page.x).toBe(10)
		expect(slots[1].page.x + slots[1].page.w).toBe(-10)
		expect(slots[2].page.x).toBe(10)
		expect(slots[1].page.y).toBe(812)
	})

	test("a left page's margin writing stays between it and the spine", () => {
		const slots = layoutPages([{ ...letter, outside: { x: 600, y: 0, w: 100, h: 50 } }, letter], { mode: 'spread', gap: 20 })
		expect(slots[0].extent.x + slots[0].extent.w).toBe(-10)
		expect(slots[0].page.x + slots[0].page.w).toBe(-98)
	})

	test('a grid lines up its columns', () => {
		const pages = [letter, { w: 300, h: 400 }, letter, { w: 300, h: 400 }, letter, letter, letter]
		const slots = layoutPages(pages, { mode: 'grid', columns: 3, gap: 10 })
		const centre = (s: PageSlot) => s.extent.x + s.extent.w / 2
		expect(centre(slots[0])).toBeCloseTo(centre(slots[3]), 9)
		expect(centre(slots[1])).toBeCloseTo(centre(slots[4]), 9)
		expect(centre(slots[0])).toBeCloseTo(centre(slots[6]), 9)
	})

	test('a row runs left to right with tops aligned', () => {
		const slots = layoutPages([letter, { w: 300, h: 400 }], { mode: 'row', gap: 5 })
		expect(slots[1].page).toEqual({ x: 617, y: 0, w: 300, h: 400 })
	})

	test('no pages, no slots', () => {
		for (const mode of modes) expect(layoutPages([], { mode })).toEqual([])
		expect(layoutBounds([])).toBeNull()
	})

	test('property: slots never overlap and always hold their page and its writing', () => {
		const random = seeded(17)
		for (let round = 0; round < 150; round++) {
			const mode = modes[round % modes.length]
			const gap = Math.round(random() * 40)
			const roomToWrite = [0, 0.5, 1][Math.floor(random() * 3)]
			const pages: LayoutPage[] = Array.from({ length: 1 + Math.floor(random() * 25) }, () => {
				const w = 200 + random() * 800
				const h = 200 + random() * 800
				const outside = random() < 0.5 ? { x: random() * (w + 600) - 300, y: random() * (h + 600) - 300, w: random() * 300, h: random() * 300 } : null
				return { w, h, outside }
			})
			const slots = layoutPages(pages, { mode, gap, roomToWrite, columns: 1 + Math.floor(random() * 5) })
			expect(slots).toHaveLength(pages.length)
			slots.forEach((slot, i) => {
				expect(contains(slot.extent, slot.page)).toBe(true)
				const out = pages[i].outside
				if (out) expect(contains(slot.extent, { x: slot.page.x + out.x, y: slot.page.y + out.y, w: out.w, h: out.h })).toBe(true)
				expect(contains(slot.extent, { x: slot.page.x, y: slot.page.y, w: pages[i].w * (1 + roomToWrite), h: pages[i].h })).toBe(true)
				for (let j = 0; j < i; j++) expect(apart(slot.extent, slots[j].extent, gap)).toBe(true)
			})
		}
	})

	test('1,000 pages lay out quickly', () => {
		const pages = Array.from({ length: 1000 }, (_, i) => ({ w: 612, h: 792, outside: i % 7 ? null : { x: 620, y: 0, w: 100, h: 100 } }))
		const started = performance.now()
		for (const mode of modes) layoutPages(pages, { mode, roomToWrite: 0.5 })
		expect(performance.now() - started).toBeLessThan(200)
	})
})

describe('nearestPage', () => {
	const slots = layoutPages([letter, { ...letter, outside: { x: 650, y: 0, w: 300, h: 200 } }, letter], { mode: 'column', gap: 20 })

	test('a point on a page is that page', () => {
		expect(nearestPage(slots, { x: 0, y: 100 })).toBe(0)
		expect(nearestPage(slots, { x: 0, y: 900 })).toBe(1)
	})

	test("a point in a page's outside writing belongs to it", () => {
		expect(nearestPage(slots, { x: 600, y: slots[1].page.y + 50 })).toBe(1)
	})

	test('a point beside the pages goes to the nearest slot', () => {
		expect(nearestPage(slots, { x: -2000, y: 10 })).toBe(0)
		expect(nearestPage(slots, { x: 0, y: 1e6 })).toBe(2)
		// In the gap between pages 1 and 2, nearer page 2.
		expect(nearestPage(slots, { x: 0, y: 792 + 15 })).toBe(1)
	})

	test('no slots', () => {
		expect(nearestPage([], { x: 0, y: 0 })).toBe(-1)
	})
})

test('layoutBounds holds every slot', () => {
	const slots = layoutPages([letter, letter, letter], { mode: 'spread', gap: 20 })
	const bounds = layoutBounds(slots)!
	for (const slot of slots) expect(contains(bounds, slot.extent)).toBe(true)
	expect(bounds.x).toBe(-622)
})

describe('only some pages shown (an embed edited in place)', () => {
	const small: LayoutPage = { w: 400, h: 600 }
	const pages = [letter, small, letter, small, letter]

	test('the shown pages are laid out as if they were the only ones, in the order given', () => {
		const slots = layoutPages(pages, { mode: 'column', gap: 10, only: [4, 2] })
		const alone = layoutPages([small, small], { mode: 'column', gap: 10 })
		expect(slots[3]).toEqual(alone[0])
		expect(slots[1]).toEqual(alone[1])
		expect(slots[3].hidden).toBeUndefined()
	})

	test('the others are hidden, far right of and below the shown pages (sharing no row with them), and never overlap', () => {
		const slots = layoutPages(pages, { mode: 'column', gap: 10, only: [2, 3] })
		const shownRight = Math.max(slots[1].extent.x + slots[1].extent.w, slots[2].extent.x + slots[2].extent.w)
		const shownBottom = Math.max(slots[1].extent.y + slots[1].extent.h, slots[2].extent.y + slots[2].extent.h)
		for (const i of [0, 3, 4]) {
			expect(slots[i].hidden).toBe(true)
			expect(slots[i].extent.x).toBeGreaterThanOrEqual(shownRight + offstage - 1e-6)
			expect(slots[i].extent.y).toBeGreaterThanOrEqual(shownBottom + offstage - 1e-6)
			expect(slots[i].page.w).toBe(pages[i].w)
		}
		for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) expect(apart(slots[i].extent, slots[j].extent, 10)).toBe(true)
	})

	test('a page that is not in the PDF, or named twice, is ignored; none at all shows every page', () => {
		const every = layoutPages(pages, { mode: 'column' })
		expect(layoutPages(pages, { mode: 'column', only: [] })).toEqual(every)
		expect(layoutPages(pages, { mode: 'column', only: [9, 0, 2.5] })).toEqual(every)
		expect(layoutPages(pages, { mode: 'column', only: [1, 2, 3, 4, 5] })).toEqual(every)
		const twice = layoutPages(pages, { mode: 'column', only: [3, 3, 9] })
		expect(twice[2]).toEqual(layoutPages([letter], { mode: 'column' })[0])
		expect(twice.filter((slot) => slot.hidden)).toHaveLength(4)
	})

	test('every page shown in another order: nothing is hidden', () => {
		const slots = layoutPages([letter, small], { mode: 'column', gap: 10, only: [2, 1] })
		expect(slots[1].page.y).toBe(0)
		expect(slots[0].page.y).toBe(610)
		expect(slots.some((slot) => slot.hidden)).toBe(false)
	})

	test('a hidden page is never the page a point belongs to', () => {
		const slots = layoutPages(pages, { mode: 'column', only: [3] })
		expect(nearestPage(slots, { x: slots[0].page.x + 10, y: slots[0].page.y + 10 })).toBe(2)
		expect(nearestPage(slots, { x: 1e7, y: 0 })).toBe(2)
	})
})
