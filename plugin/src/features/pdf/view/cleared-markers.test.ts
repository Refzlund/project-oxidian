import { describe, expect, test } from 'bun:test'
import { gutterColumn } from '../../comments/hosts/pdf-pins'
import type { PageSlot } from '../core/layout'
import type { Annotation } from '../core/types'
import { markerSize, panToShow, placeMarkers, shownCovers, type MarkedArea } from './cleared-markers'
import { layerOfMark } from './view-layers'

/*
	The cleared areas' markers beside the pages (Arthur, 2026-12-16: mark cleared areas "on the outskirt of the
	PDF where comments also are shown", so nobody forgets there's content under them).
*/

/** One letter page at the world's origin, shown at 100% from (100, 0) in an editor 1000 × 800. */
const slots: PageSlot[] = [{ page: { x: 0, y: 0, w: 612, h: 792 }, extent: { x: 0, y: 0, w: 612, h: 792 } }]
const camera = { x: 100, y: 0, zoom: 1 }
const size = { w: 1000, h: 800 }
const area = (id: string, top: number, bottom = top + 40): MarkedArea => ({ id, top, bottom })

describe('placeMarkers', () => {
	test('in a lane between the pages and the comments’ column, on the comments’ side, never over the column', () => {
		for (const side of ['right', 'left'] as const) {
			const pages = side === 'right' ? { ...camera } : { ...camera, x: 300 }
			const column = gutterColumn(slots, pages, size, side)
			const [marker] = placeMarkers([area('a', 100)], column, side, size.h)
			const pageLeft = pages.x
			const pageRight = pages.x + 612
			if (side === 'right') {
				expect(marker.x).toBeGreaterThanOrEqual(pageRight)
				expect(marker.x + markerSize).toBeLessThanOrEqual(column.x)
			} else {
				expect(marker.x).toBeGreaterThanOrEqual(column.x + column.width)
				expect(marker.x + markerSize).toBeLessThanOrEqual(pageLeft)
			}
		}
	})

	test('with no room beside the pages (the comments’ pins at the pane’s edge), still clear of the pins', () => {
		const zoomed = { x: -200, y: 0, zoom: 2 }
		const column = gutterColumn(slots, zoomed, size, 'right')
		const [marker] = placeMarkers([area('a', 100)], column, 'right', size.h)
		expect(marker.x + markerSize).toBeLessThanOrEqual(column.x)
		expect(marker.x).toBeGreaterThanOrEqual(0)
	})

	test('level with its area’s top; areas close together stack, none overlapping; in order down the page', () => {
		const placed = placeMarkers([area('low', 300), area('a', 100), area('b', 105)], { x: 736, width: 252 }, 'right', size.h)
		expect(placed.map((m) => m.id)).toEqual(['a', 'b', 'low'])
		expect(placed[0].y).toBe(100)
		expect(placed[1].y).toBeGreaterThanOrEqual(placed[0].y + markerSize)
		expect(placed[2].y).toBe(300)
	})

	test('an area off screen has none; one half scrolled away keeps its marker in view, at the top of what’s left', () => {
		const placed = placeMarkers([area('above', -200, -100), area('below', 900, 950), area('tall', -300, 400)], { x: 736, width: 252 }, 'right', size.h)
		expect(placed).toEqual([{ id: 'tall', x: 736 - 3 - markerSize, y: 0 }])
	})
})

describe('panToShow (a marker clicked brings its area into view)', () => {
	test('an area already in view: the view stays', () => {
		expect(panToShow({ x: 200, y: 200, w: 100, h: 100 }, size)).toEqual({ dx: 0, dy: 0 })
	})

	test('an area off to a side comes in with room to spare, along that side only', () => {
		expect(panToShow({ x: 1100, y: 200, w: 100, h: 100 }, size)).toEqual({ dx: -(1100 + 100 - (1000 - 48)), dy: 0 })
		expect(panToShow({ x: 200, y: -300, w: 100, h: 100 }, size)).toEqual({ dx: 0, dy: 348 })
	})

	test('an area larger than the view shows its top-left', () => {
		expect(panToShow({ x: -500, y: -500, w: 3000, h: 3000 }, size)).toEqual({ dx: 500, dy: 500 })
	})
})

describe('shownCovers (the display menu’s *Show cleared areas*)', () => {
	const cover = (id: string, extra: Partial<Annotation> = {}) => ({ id, type: 'cover', page: 1, map: 0, rect: [0, 0, 10, 10], paper: '#fff', ...extra }) as Annotation
	const annotations = [cover('a'), cover('gone', { unplaced: 'not-found' }), { id: 'h', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [] } as unknown as Annotation]

	test('cleared areas shown and placed get markers; hidden ones (the layer turned off) none', () => {
		expect(shownCovers(annotations, () => false).map((a) => a.id)).toEqual(['a'])
		const coversHidden = (mark: Annotation) => layerOfMark(mark) === 'covers'
		expect(shownCovers(annotations, coversHidden)).toEqual([])
		// (Hiding highlights leaves the cleared areas' markers.)
		expect(shownCovers(annotations, (mark) => layerOfMark(mark) === 'highlights').map((a) => a.id)).toEqual(['a'])
	})
})
