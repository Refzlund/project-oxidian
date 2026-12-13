import { describe, expect, test } from 'bun:test'
import type { PageGeometry, UserRect } from '../core/types'
import { contentBounds, cropIsUsable, dragBox, pixelBoxToUser, unionRect, userToPixelBox } from './crop-math'

/** A page whose visible box doesn't start at the origin, so offsets matter. */
const page = (rotate: 0 | 90 | 180 | 270): PageGeometry => ({ mediaBox: [0, 0, 612, 792], cropBox: [36, 72, 576, 756], rotate })

describe('a box drawn on the page as shown, in user space', () => {
	test('unturned: from the visible box’s top-left, y flipped', () => {
		// 2 preview pixels per point: a box 100×50 px at (20, 40) px is 50×25 pt at (10, 20) pt from the top-left.
		expect(pixelBoxToUser(page(0), { x: 20, y: 40, width: 100, height: 50 }, 2)).toEqual([46, 711, 96, 736])
	})

	test('a page shown turned a quarter: the same paper, whichever way it is shown', () => {
		// Turned a quarter clockwise, the page's left edge is shown at the top: the display's top-left is the
		// visible box's bottom-left (36, 72), across is up the page, and down is rightwards along it.
		const rect = pixelBoxToUser(page(90), { x: 0, y: 0, width: 10, height: 20 }, 1)
		expect(rect).toEqual([36, 72, 56, 82])
	})

	test.each([0, 90, 180, 270] as const)('a user box round-trips through the preview at %d°', (rotate) => {
		const rect: UserRect = [100, 200, 300, 500]
		const box = userToPixelBox(page(rotate), rect, 1.5)
		expect(pixelBoxToUser(page(rotate), box, 1.5)).toEqual(rect)
	})

	test('a drag is kept inside the preview, from whichever corner it started', () => {
		expect(dragBox({ x: 50, y: 60 }, { x: 10, y: 5 }, { width: 40, height: 100 })).toEqual({ x: 10, y: 5, width: 30, height: 55 })
		expect(dragBox({ x: -5, y: -5 }, { x: 500, y: 500 }, { width: 40, height: 100 })).toEqual({ x: 0, y: 0, width: 40, height: 100 })
	})

	test('a box smaller than a slipped click isn’t used', () => {
		expect(cropIsUsable([0, 0, 17, 100])).toBe(false)
		expect(cropIsUsable([0, 0, 18, 18])).toBe(true)
	})
})

describe('auto-crop', () => {
	/** A white page `w × h` with dark pixels at the given points. */
	const pixels = (w: number, h: number, dark: [number, number][]) => {
		const data = new Uint8ClampedArray(w * h * 4).fill(255)
		for (const [x, y] of dark) data.set([10, 10, 10, 255], (y * w + x) * 4)
		return data
	}

	test('the content’s bounds plus a margin, kept inside the page', () => {
		expect(contentBounds(pixels(100, 80, [[30, 20], [60, 50]]), 100, 80, 5)).toEqual({ x: 25, y: 15, width: 41, height: 41 })
		expect(contentBounds(pixels(100, 80, [[0, 0]]), 100, 80, 5)).toEqual({ x: 0, y: 0, width: 6, height: 6 })
	})

	test('a blank page has no content to crop to; near-white paper counts as blank', () => {
		const data = pixels(10, 10, [])
		data.fill(250)
		expect(contentBounds(data, 10, 10)).toBeNull()
	})

	test('one box covers every page’s content', () => {
		expect(unionRect([[10, 20, 30, 40], [0, 25, 20, 50]])).toEqual([0, 20, 30, 50])
		expect(unionRect([])).toBeNull()
	})
})
