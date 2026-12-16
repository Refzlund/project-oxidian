import { describe, expect, test } from 'bun:test'
import { cameraAt, pagedViewStart, scrollState, viewStartAt } from './scrollbars'

/*
	A 1000-wide, 3000-tall document (a PDF's pages) in a 500 × 1000 editor.
*/

const pages = { x: 0, y: 0, w: 1000, h: 3000 }
const size = { w: 500, h: 1000 }

describe('scrollState', () => {
	test('places the thumb at the share of the content in view', () => {
		const { horizontal, vertical } = scrollState({ x: 0, y: -1000, zoom: 1 }, size, pages)
		expect(vertical).toEqual({ start: 1 / 3, size: 1 / 3, range: [0, 3000], view: [1000, 2000] })
		expect(horizontal).toEqual({ start: 0, size: 0.5, range: [0, 1000], view: [0, 500] })
	})

	test('counts zoom: at 50% the whole width fits and that bar hides', () => {
		const { horizontal, vertical } = scrollState({ x: 0, y: 0, zoom: 0.5 }, size, pages)
		expect(horizontal).toBeNull()
		expect(vertical?.size).toBeCloseTo(2000 / 3000)
	})

	test('hides both bars when the content fits, even off-centre, and with no bounds', () => {
		expect(scrollState({ x: 100, y: 100, zoom: 0.25 }, size, pages)).toEqual({ horizontal: null, vertical: null })
		expect(scrollState({ x: 0, y: 0, zoom: 1 }, size, null)).toEqual({ horizontal: null, vertical: null })
	})

	test('a view panned past the content keeps a thumb at that end', () => {
		const vertical = scrollState({ x: 0, y: -2500, zoom: 1 }, size, pages).vertical!
		expect(vertical.range).toEqual([0, 3500])
		expect(vertical.start + vertical.size).toBeCloseTo(1)
	})
})

describe('dragging and paging', () => {
	const vertical = scrollState({ x: 0, y: -1000, zoom: 1 }, size, pages).vertical!

	test('a thumb moved to the track’s end shows the content’s end, and no further', () => {
		expect(viewStartAt(vertical, 2 / 3)).toBe(2000)
		expect(viewStartAt(vertical, 5)).toBe(2000)
		expect(viewStartAt(vertical, -1)).toBe(0)
	})

	test('a click beside the thumb pages by a screen, stopping at the ends', () => {
		expect(pagedViewStart(vertical, 0.9)).toBe(2000)
		expect(pagedViewStart(vertical, 0.1)).toBe(0)
		const nearEnd = scrollState({ x: 0, y: -1800, zoom: 1 }, size, pages).vertical!
		expect(pagedViewStart(nearEnd, 0.99)).toBe(2000)
	})

	test('moves the camera along one axis, zoom kept', () => {
		expect(cameraAt({ x: 5, y: 7, zoom: 2 }, 'vertical', 100)).toEqual({ x: 5, y: -200, zoom: 2 })
		expect(cameraAt({ x: 5, y: 7, zoom: 2 }, 'horizontal', 100)).toEqual({ x: -200, y: 7, zoom: 2 })
	})
})
