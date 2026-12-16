import { describe, expect, test } from 'bun:test'
import { droppedPages, movedPages, nudgePlace } from './page-moves'

describe('which pages a drag moves', () => {
	test('the selection when the dragged page is in it; that page alone when it isn’t', () => {
		expect(movedPages({ pages: [5, 2, 3], anchor: 2 }, 3)).toEqual([2, 3, 5])
		expect(movedPages({ pages: [2, 3], anchor: 2 }, 7)).toEqual([7])
	})

	test('a drop moves the pages its own data names: pages of this PDF, sorted, each once; nothing else', () => {
		expect(droppedPages([4, 2, 4], 10)).toEqual([2, 4])
		expect(droppedPages([0, 2, 11, 2.5, '3', null], 10)).toEqual([2])
		expect(droppedPages(undefined, 10)).toEqual([])
	})
})

describe('Alt+Up and Alt+Down', () => {
	test('one place earlier: before the page above the first; one later: after the page below the last', () => {
		expect(nudgePlace([3, 4], -1, 10)).toEqual({ page: 2, after: false })
		expect(nudgePlace([3, 4], 1, 10)).toEqual({ page: 5, after: true })
		expect(nudgePlace([8, 9], 1, 10)).toEqual({ page: 10, after: true })
	})

	test('nothing past the first or the last page', () => {
		expect(nudgePlace([1, 2], -1, 10)).toBeUndefined()
		expect(nudgePlace([9, 10], 1, 10)).toBeUndefined()
	})
})
