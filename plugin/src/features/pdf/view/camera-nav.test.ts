import { describe, expect, test } from 'bun:test'
import type { DrawingCamera, DrawingSession } from '../../drawings/session.svelte'
import type { DisplayBox } from '../core/coords'
import { layoutPages } from '../core/layout'
import { CameraNav, clampCamera, fitPadding, type CameraNavHost } from './camera-nav'
import type { PdfControls } from './controls.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'

const size = { width: 800, height: 400 }

/** Lets a move the camera makes just after a report happen (`cameraMoved` never moves it while it runs). */
const settled = () => Bun.sleep(0)

/** The world point at the middle of the view, for a camera. */
const middle = (camera: DrawingCamera) => ({ x: (size.width / 2 - camera.x) / camera.zoom, y: (size.height / 2 - camera.y) / camera.zoom })

/**
 * A camera nav over letter pages in a column (three, or `pages`), recording where it puts the camera.
 * @param only - the pages shown, as an embed edited in place shows them (`LayoutOptions.only`)
 */
function nav(extra: Pick<CameraNavHost, 'bounds' | 'focus'>, layout: { pages?: number; only?: number[] } = {}) {
	const slots = layoutPages(
		Array.from({ length: layout.pages ?? 3 }, () => ({ w: 612, h: 792 })),
		{ mode: 'column', gap: 16, only: layout.only }
	)
	const opened = { arrangement: { slots, matrices: [] }, layer: { view: () => {} } } as unknown as OpenedPdf
	const moves: DrawingCamera[] = []
	const session = { setCamera: (camera: DrawingCamera) => moves.push(camera) } as unknown as DrawingSession
	const controls = { page: layout.only?.[0] ?? 2, zoom: 1 } as PdfControls
	const camera = new CameraNav({
		opened: () => opened,
		session,
		controls,
		memory: () => ({ cx: 0, cy: 0, zoom: 1, fit: 'width' }),
		set: () => {},
		backgroundEl: () => null,
		...extra
	})
	return { camera, moves, slots }
}

describe('clampCamera', () => {
	const bounds: DisplayBox = { x: 0, y: 0, w: 100, h: 200 }

	test('a view whose middle is over the bounds stays', () => {
		expect(clampCamera({ x: size.width / 2 - 50, y: size.height / 2 - 100, zoom: 1 }, size, bounds)).toBeNull()
	})

	test('a view gone past them comes back to their edge, at the same zoom', () => {
		const kept = clampCamera({ x: -5000, y: 3000, zoom: 2 }, size, bounds)!
		expect(kept.zoom).toBe(2)
		expect(middle(kept)).toEqual({ x: 100, y: 0 })
	})
})

describe('an embed edited in place', () => {
	test('its region is what the fit frames, whole and centred', async () => {
		const region: DisplayBox = { x: -100, y: 900, w: 200, h: 50 }
		const { camera, moves } = nav({ focus: () => region })
		camera.cameraMoved({ x: 0, y: 0, zoom: 1 }, size)
		expect(moves).toEqual([])
		await settled()
		const fitted = moves.at(-1)!
		expect(fitted.zoom).toBeCloseTo(Math.min((size.width - 2 * fitPadding) / 200, (size.height - 2 * fitPadding) / 50))
		expect(middle(fitted).x).toBeCloseTo(0)
		expect(middle(fitted).y).toBeCloseTo(925)
	})

	test('without a region, the fit is the page in view’s width', async () => {
		const { camera, moves, slots } = nav({})
		camera.cameraMoved({ x: 0, y: 0, zoom: 1 }, size)
		await settled()
		const fitted = moves.at(-1)!
		expect(fitted.zoom).toBeCloseTo((size.width - 2 * fitPadding) / slots[1].page.w)
	})

	test('its pages fit the width as if the PDF had no others (the hidden ones are no part of the row)', async () => {
		const { camera, moves, slots } = nav({}, { pages: 10, only: [3] })
		camera.cameraMoved({ x: 0, y: 0, zoom: 1 }, size)
		await settled()
		const fitted = moves.at(-1)!
		expect(fitted.zoom).toBeCloseTo((size.width - 2 * fitPadding) / 612)
		expect(middle(fitted).x).toBeCloseTo(slots[2].page.x + 306)
	})

	test('moving the view past its pages puts it back, and nothing else happens with that move', async () => {
		const bounds: DisplayBox = { x: -306, y: 808, w: 612, h: 792 }
		const { camera, moves } = nav({ bounds: () => bounds })
		camera.cameraMoved({ x: 0, y: 0, zoom: 1 }, size)
		await settled()
		const before = moves.length
		camera.cameraMoved({ x: 90_000, y: -90_000, zoom: 1 }, size)
		expect(moves.length).toBe(before)
		await settled()
		expect(moves.length).toBe(before + 1)
		expect(middle(moves.at(-1)!)).toEqual({ x: -306, y: 1600 })
		// (The camera it keeps is the last one it was told of, not the one past the pages.)
		expect(camera.camera.x).not.toBe(90_000)
	})
})

test('a camera put back on the edge is not moved again, however its numbers round', () => {
	const bounds: DisplayBox = { x: -306, y: 0, w: 612, h: 4024 }
	for (const zoom of [0.1, 0.3, 0.7, 1.1, 3.3]) {
		const kept = clampCamera({ x: 99_999, y: -12_345, zoom }, { width: 602, height: 388 }, bounds)!
		expect([zoom, clampCamera(kept, { width: 602, height: 388 }, bounds)]).toEqual([zoom, null])
	}
	// The one seen in Obsidian: the middle at x = 306.0000000001 at 10%.
	expect(clampCamera({ x: 270.4, y: 24, zoom: 0.1 }, { width: 602, height: 388 }, bounds)).toBeNull()
})
