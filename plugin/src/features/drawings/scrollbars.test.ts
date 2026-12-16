import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { cameraAt, minThumbLength, pagedViewStart, scrollState, thumbOf, viewStartAt } from './scrollbars'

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

describe('a long document’s thumb (its share of the range is less than the minimum)', () => {
	// A thousand letter pages at 128%, in an editor 800 px tall: the view is about 0.06% of the range.
	const long = { x: 0, y: 0, w: 612, h: 1000 * 808 }
	const tall = { w: 500, h: 800 }
	const track = 790
	const zoom = 1.28
	const at = (top: number) => scrollState({ x: 0, y: -top * zoom, zoom }, tall, long).vertical!
	const last = long.h - tall.h / zoom

	test('is drawn at the minimum length, along the bar only', () => {
		const axis = at(0)
		expect(axis.size).toBeLessThan(minThumbLength / track)
		expect(thumbOf(axis, track).size * track).toBeCloseTo(minThumbLength)
		// (Long enough already: drawn at its share, as before.)
		const short = scrollState({ x: 0, y: -1000, zoom: 1 }, size, pages).vertical!
		expect(thumbOf(short, 1000)).toEqual({ start: short.start, size: short.size })
	})

	test('stays whole on the track at the range’s end, and starts at the track’s start at its start', () => {
		const end = thumbOf(at(last), track)
		expect(end.start + end.size).toBeCloseTo(1)
		expect((end.start + end.size) * track).toBeLessThanOrEqual(track + 1e-9)
		expect(thumbOf(at(0), track).start).toBe(0)
		// Halfway through the range: halfway along its travel.
		const middle = thumbOf(at(last / 2), track)
		expect(middle.start).toBeCloseTo(0.5 * (1 - middle.size))
	})

	test('dragged, it moves the view through the same scale: its travel is the whole range', () => {
		const axis = at(0)
		const thumb = thumbOf(axis, track)
		expect(viewStartAt(axis, 1 - thumb.size, thumb.size)).toBeCloseTo(last)
		expect(viewStartAt(axis, (1 - thumb.size) / 2, thumb.size)).toBeCloseTo(last / 2)
		// Dragged back to where it is drawn, the view is where it is.
		const middle = at(last / 3)
		const drawn = thumbOf(middle, track)
		expect(viewStartAt(middle, drawn.start, drawn.size)).toBeCloseTo(last / 3)
	})

	test('a click before the thumb as drawn pages back, after it pages on', () => {
		const axis = at(last)
		const thumb = thumbOf(axis, track)
		expect(pagedViewStart(axis, thumb.start - 0.01, thumb.start)).toBeCloseTo(last - tall.h / zoom)
		const middle = at(last / 2)
		const drawn = thumbOf(middle, track)
		expect(pagedViewStart(middle, drawn.start + drawn.size + 0.01, drawn.start)).toBeCloseTo(last / 2 + tall.h / zoom)
	})

	test('before its track is measured, it’s drawn at its share', () => {
		const axis = at(last / 2)
		expect(thumbOf(axis, 0)).toEqual({ start: axis.start, size: axis.size })
	})

	test('on a track shorter than the minimum, it fills it and a drag leaves the view where it is', () => {
		const axis = at(last / 2)
		expect(thumbOf(axis, 12)).toEqual({ start: 0, size: 1 })
		expect(viewStartAt(axis, 0.3, 1)).toBe(axis.view[0])
	})
})

test('the thumb has no minimum width or height in the styles: a minimum across the bar would widen it past the track', async () => {
	const css = await Bun.file(join(import.meta.dir, '../../../styles.css')).text()
	const rules = [...css.matchAll(/([^{}]*\.oxidian-drawing-scroll-thumb[^{}]*)\{([^}]*)\}/g)]
	expect(rules.length).toBeGreaterThan(0)
	for (const [, , body] of rules) expect(body).not.toMatch(/min-(width|height)/)
})
