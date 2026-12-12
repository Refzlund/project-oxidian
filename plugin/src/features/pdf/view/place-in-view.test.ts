import { expect, test } from 'bun:test'
import type { PageGeometry } from '../core/types'
import { arrange } from './canvas-elements'
import { placeAtTop } from './place-in-view'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

test('*Bookmark here* points where the top of the view is on its page, not at one fixed height', () => {
	const { slots, matrices } = arrange([letter, letter], 0, { mode: 'column' }, [])
	const p1 = slots[0].page
	const p2 = slots[1].page
	const middle = p1.x + p1.w / 2
	// 100 pt below page 1's top: user-space height 792 − 100.
	expect(placeAtTop(slots, matrices, { x: middle, y: p1.y + 100 }, 1)).toEqual({ page: 1, y: 692 })
	expect(placeAtTop(slots, matrices, { x: middle, y: p1.y + 500 }, 1)).toEqual({ page: 1, y: 292 })
	// The top of the view on page 2, while page 1 is still "the page in view" (it covers more of the screen).
	expect(placeAtTop(slots, matrices, { x: middle, y: p2.y + 50 }, 1)).toEqual({ page: 2, y: 742 })
	// In the gap between pages: the page in view, at its nearest edge.
	expect(placeAtTop(slots, matrices, { x: middle, y: p1.y + p1.h + 4 }, 2)).toEqual({ page: 2, y: 792 })
})

test('on a page turned a quarter, the height comes from where the view is across the page', () => {
	const turned: PageGeometry = { ...letter, rotate: 90 }
	const { slots, matrices } = arrange([turned], 0, { mode: 'column' }, [])
	const box = slots[0].page
	// Turned clockwise: the page's top edge (y = 792) is on the right of the screen.
	expect(placeAtTop(slots, matrices, { x: box.x + box.w - 10, y: box.y + 20 }, 1)).toEqual({ page: 1, y: 782 })
	expect(placeAtTop(slots, matrices, { x: box.x + 10, y: box.y + 20 }, 1)).toEqual({ page: 1, y: 10 })
})

test('no placed pages: nothing', () => {
	expect(placeAtTop([], [], { x: 0, y: 0 }, 1)).toBeNull()
})
