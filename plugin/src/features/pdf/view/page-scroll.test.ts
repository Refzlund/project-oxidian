import { describe, expect, test } from 'bun:test'
import type { DrawingCamera } from '../../drawings/session.svelte'
import type { DisplayBox } from '../core/coords'
import { layoutPages } from '../core/layout'
import { centredCamera, pagesBox, readerStart, scrollAxes, scrollRange } from './page-scroll'

/** Letter pages (612 × 792 points) in a column, 16 points apart (centred on x = 0): 3 by default. */
const column = (pages = 3, only?: number[]) => layoutPages(Array.from({ length: pages }, () => ({ w: 612, h: 792 })), { mode: 'column', gap: 16, only })

const view = { width: 1000, height: 600 }
const padding = 24
const limits = { min: 0.1, max: 8 }
const pages = pagesBox(column())!

/** Where the pages' edges are on screen for a camera. */
function edges(camera: DrawingCamera, box: DisplayBox = pages) {
	return { left: box.x * camera.zoom + camera.x, right: (box.x + box.w) * camera.zoom + camera.x, top: box.y * camera.zoom + camera.y, bottom: (box.y + box.h) * camera.zoom + camera.y }
}

/** The camera that puts a world point at a screen point, at a zoom. */
const cameraWith = (zoom: number, world: { x: number; y: number }, screen: { x: number; y: number }): DrawingCamera => ({ zoom, x: screen.x - world.x * zoom, y: screen.y - world.y * zoom })

describe('pagesBox', () => {
	test('the shown pages only', () => {
		expect(pages).toEqual({ x: -306, y: 0, w: 612, h: 3 * 792 + 2 * 16 })
		// (An embed's pages: the others are far off, and no part of it.)
		expect(pagesBox(column(10, [3]))!.h).toBe(792)
		expect(pagesBox([])).toBeNull()
	})
})

describe('centredCamera', () => {
	test('pages narrower than the view stay centred across, however far it was panned sideways', () => {
		for (const x of [-4000, 0, 4000]) {
			const kept = centredCamera({ x, y: -500, zoom: 1 }, view, pages, padding)!
			const { left, right } = edges(kept)
			expect((left + right) / 2).toBeCloseTo(view.width / 2)
			expect(kept.zoom).toBe(1)
			// (Only across: up and down it was within the limits.)
			expect(kept.y).toBe(-500)
		}
	})

	test('pages wider than the view pan only as far as their edges, with the room kept', () => {
		const zoom = 3
		const pastLeft = centredCamera(cameraWith(zoom, { x: -306, y: 300 }, { x: 400, y: 300 }), view, pages, padding)!
		expect(edges(pastLeft).left).toBeCloseTo(padding)
		const pastRight = centredCamera(cameraWith(zoom, { x: 306, y: 300 }, { x: 100, y: 300 }), view, pages, padding)!
		expect(edges(pastRight).right).toBeCloseTo(view.width - padding)
		// Within them it's left where it is.
		expect(centredCamera(cameraWith(zoom, { x: 0, y: 300 }, { x: 500, y: 300 }), view, pages, padding)).toBeNull()
	})

	test('not past the first page’s top or the last page’s bottom', () => {
		const above = centredCamera(cameraWith(1, { x: 0, y: 0 }, { x: 500, y: 400 }), view, pages, padding)!
		expect(edges(above).top).toBeCloseTo(padding)
		const below = centredCamera(cameraWith(1, { x: 0, y: pages.h }, { x: 500, y: 100 }), view, pages, padding)!
		expect(edges(below).bottom).toBeCloseTo(view.height - padding)
		expect(centredCamera(cameraWith(1, { x: 0, y: 1000 }, { x: 500, y: 300 }), view, pages, padding)).toBeNull()
	})

	test('pages that fit the view are centred both ways', () => {
		const kept = centredCamera({ x: 0, y: 0, zoom: 0.1 }, view, pages, padding)!
		const { left, right, top, bottom } = edges(kept)
		expect((left + right) / 2).toBeCloseTo(view.width / 2)
		expect((top + bottom) / 2).toBeCloseTo(view.height / 2)
	})

	test('right at the edge of fitting, the two rules agree (no jump as the zoom passes it)', () => {
		// The pages exactly as tall as the view less the room: centred, and at the limit, are the same camera.
		const zoom = (view.height - 2 * padding) / pages.h
		const centred = centredCamera({ x: 0, y: 9999, zoom }, view, pages, padding)!
		const limited = centredCamera({ x: 0, y: 9999, zoom: zoom * (1 + 1e-9) }, view, pages, padding)!
		expect(edges(centred).top).toBeCloseTo(padding)
		expect(edges(limited).top).toBeCloseTo(padding)
	})

	test('a camera put back is not moved again, however its numbers round', () => {
		for (const zoom of [0.37, 1, 1.333, 2.9, 7.77]) {
			const kept = centredCamera({ x: 12345.678, y: 9876.54321, zoom }, view, pages, padding)!
			expect(centredCamera(kept, view, pages, padding)).toBeNull()
		}
	})
})

describe('readerStart', () => {
	const actual = 96 / 72

	test('actual size when the widest page fits across, the first page’s top at the top, centred across', () => {
		const camera = readerStart(column(), view, padding, actual, limits)!
		expect(camera.zoom).toBe(actual)
		expect(camera.y).toBe(padding)
		const { left, right } = edges(camera)
		expect((left + right) / 2).toBeCloseTo(view.width / 2)
	})

	test('smaller when it doesn’t: the widest page fits across, with the room either side', () => {
		const narrow = { width: 500, height: 800 }
		const slots = layoutPages(
			[
				{ w: 612, h: 792 },
				{ w: 900, h: 600 },
				{ w: 612, h: 792 }
			],
			{ mode: 'column', gap: 16 }
		)
		const camera = readerStart(slots, narrow, padding, actual, limits)!
		expect(camera.zoom).toBeCloseTo((500 - 2 * padding) / 900)
		const box = pagesBox(slots)!
		expect(edges(camera, box).left).toBeCloseTo(padding)
		expect(edges(camera, box).right).toBeCloseTo(500 - padding)
		expect(camera.y).toBeCloseTo(padding - slots[0].page.y * camera.zoom)
	})

	test('pages side by side fit across together: a spread’s pair, a row’s pages', () => {
		const letters = (n: number) => Array.from({ length: n }, () => ({ w: 612, h: 792 }))
		const spread = readerStart(layoutPages(letters(4), { mode: 'spread', gap: 16 }), view, padding, actual, limits)!
		expect(spread.zoom).toBeCloseTo((view.width - 2 * padding) / (2 * 612 + 16))
		const row = readerStart(layoutPages(letters(4), { mode: 'row', gap: 16 }), view, padding, actual, limits)!
		expect(row.zoom).toBeCloseTo((view.width - 2 * padding) / (4 * 612 + 3 * 16))
	})

	test('too many to fit even at the smallest zoom (one row of a long PDF): page 1 at the left, not off screen', () => {
		const row = layoutPages(
			Array.from({ length: 100 }, () => ({ w: 612, h: 792 })),
			{ mode: 'row', gap: 16 }
		)
		const start = readerStart(row, view, padding, actual, limits)!
		expect(start.zoom).toBe(limits.min)
		expect(row[0].page.x * start.zoom + start.x).toBeCloseTo(padding)
		// (The limits leave it there across; up and down they centre the row, which fits.)
		expect(centredCamera(start, view, pagesBox(row)!, padding)?.x).toBe(start.x)
	})

	test('nothing before the pages are placed or the view has a size', () => {
		expect(readerStart([], view, padding, actual, limits)).toBeNull()
		expect(readerStart(column(), { width: 0, height: 0 }, padding, actual, limits)).toBeNull()
	})
})

describe('scrollAxes', () => {
	test('across only when the pages can move across', () => {
		expect(scrollAxes('center', pages, 1, view.width, padding)).toEqual({ x: false, y: true })
		expect(scrollAxes('center', pages, 3, view.width, padding)).toEqual({ x: true, y: true })
		expect(scrollAxes('free', pages, 1, view.width, padding)).toEqual({ x: true, y: true })
	})
})

describe('scrollRange', () => {
	test('the pages with the room the limits keep, so a thumb at an end is where scrolling stops', () => {
		const zoom = 2
		const range = scrollRange(pages, zoom, padding)
		// A view starting at the range's top shows the first page's top the room below it, as the limits allow.
		const camera = { zoom, x: 0, y: 0 - range.y * zoom }
		expect(edges(camera).top).toBeCloseTo(padding)
		expect(centredCamera(camera, view, pages, padding)?.y ?? camera.y).toBeCloseTo(camera.y)
		// Across, it fits the view exactly when the pages are kept centred.
		const fitting = (view.width - 2 * padding) / pages.w
		expect(scrollRange(pages, fitting, padding).w * fitting).toBeCloseTo(view.width)
	})
})
