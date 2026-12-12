import { describe, expect, test } from 'bun:test'
import { clampSelection, focusSelect, moveFocus, noSelection, select, selectForMenu, type PageSelection } from './selection'

describe('select', () => {
	test('a click selects one page and anchors there', () => {
		expect(select({ pages: [1, 2], anchor: 1 }, 5)).toEqual({ pages: [5], anchor: 5 })
	})

	test('Shift-click selects the run from the anchor, in either direction', () => {
		const from = select(noSelection, 4)
		expect(select(from, 7, { range: true })).toEqual({ pages: [4, 5, 6, 7], anchor: 4 })
		expect(select(from, 2, { range: true })).toEqual({ pages: [2, 3, 4], anchor: 4 })
	})

	test('a second Shift-click redraws the run from the same anchor', () => {
		const first = select(select(noSelection, 4), 8, { range: true })
		expect(select(first, 5, { range: true })).toEqual({ pages: [4, 5], anchor: 4 })
	})

	test('Shift-click with no anchor is a plain click', () => {
		expect(select(noSelection, 3, { range: true })).toEqual({ pages: [3], anchor: 3 })
	})

	test('Ctrl/Cmd-click adds and removes one page, keeping the order sorted', () => {
		const one = select(noSelection, 5)
		const two = select(one, 2, { toggle: true })
		expect(two).toEqual({ pages: [2, 5], anchor: 2 })
		expect(select(two, 5, { toggle: true })).toEqual({ pages: [2], anchor: 5 })
	})

	test('Ctrl/Cmd+Shift-click adds the run to the selection', () => {
		const start: PageSelection = { pages: [1, 9], anchor: 4 }
		expect(select(start, 6, { range: true, toggle: true })).toEqual({ pages: [1, 4, 5, 6, 9], anchor: 4 })
	})
})

describe('focusSelect', () => {
	test('an arrow without Shift moves only the anchor', () => {
		expect(focusSelect({ pages: [2, 3], anchor: 2 }, 5, 6, false)).toEqual({ pages: [2, 3], anchor: 6 })
	})

	test('so Shift+arrow then runs from where the focus went, not from an old click', () => {
		const moved = focusSelect({ pages: [416], anchor: 416 }, 999, 1000, false)
		expect(focusSelect(moved, 1000, 999, true)).toEqual({ pages: [999, 1000], anchor: 1000 })
	})

	test('Shift+arrow with no anchor yet runs from the page the focus left', () => {
		expect(focusSelect(noSelection, 4, 5, true)).toEqual({ pages: [4, 5], anchor: 4 })
	})
})

describe('selectForMenu', () => {
	test('keeps the selection when the page is in it', () => {
		const selection: PageSelection = { pages: [2, 3, 4], anchor: 2 }
		expect(selectForMenu(selection, 3)).toBe(selection)
	})

	test('selects only that page when it is not', () => {
		expect(selectForMenu({ pages: [2, 3], anchor: 2 }, 8)).toEqual({ pages: [8], anchor: 8 })
	})
})

describe('clampSelection', () => {
	test('drops pages past the end, and the anchor with them', () => {
		expect(clampSelection({ pages: [3, 9, 12], anchor: 12 }, 10)).toEqual({ pages: [3, 9], anchor: null })
	})

	test('returns the same object when nothing changed', () => {
		const selection: PageSelection = { pages: [1, 2], anchor: 1 }
		expect(clampSelection(selection, 5)).toBe(selection)
	})
})

describe('moveFocus', () => {
	test('arrows step one page, clamped', () => {
		expect(moveFocus('ArrowDown', 3, 10, 4)).toBe(4)
		expect(moveFocus('ArrowUp', 1, 10, 4)).toBe(1)
		expect(moveFocus('ArrowDown', 10, 10, 4)).toBe(10)
	})

	test('PageUp/PageDown step a screenful, Home/End go to the ends', () => {
		expect(moveFocus('PageDown', 3, 10, 4)).toBe(7)
		expect(moveFocus('PageUp', 3, 10, 4)).toBe(1)
		expect(moveFocus('PageDown', 3, 10, 0)).toBe(4)
		expect(moveFocus('Home', 6, 10, 4)).toBe(1)
		expect(moveFocus('End', 6, 10, 4)).toBe(10)
	})

	test('other keys do not move it', () => {
		expect(moveFocus('Enter', 3, 10, 4)).toBeNull()
		expect(moveFocus('a', 3, 10, 4)).toBeNull()
	})
})
