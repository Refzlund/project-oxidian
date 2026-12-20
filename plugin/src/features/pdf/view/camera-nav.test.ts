import { describe, expect, test } from 'bun:test'
import type { DrawingCamera, DrawingSession } from '../../drawings/session.svelte'
import type { DisplayBox } from '../core/coords'
import { layoutPages } from '../core/layout'
import { actualSize, CameraNav, clampCamera, fitPadding, type CameraNavHost } from './camera-nav'
import type { PdfControls } from './controls.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'
import type { PdfViewMemory } from './view-memory'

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

/**
 * A camera nav as the PDF view has it (not an embed's): what this device remembers (`memory`, kept as `set`
 * changes it) and how it scrolls, over three letter pages in a column.
 */
function viewNav(options: { memory?: PdfViewMemory | null; scrolling?: () => 'center' | 'free' } = {}) {
	const slots = layoutPages(
		Array.from({ length: 3 }, () => ({ w: 612, h: 792 })),
		{ mode: 'column', gap: 16 }
	)
	const opened = {
		arrangement: { slots, matrices: [] },
		geometries: slots.map(() => ({})),
		store: { companion: { annotations: [] } },
		layer: { view: () => {}, worldPoint: () => null, flash: () => {} }
	} as unknown as OpenedPdf
	const moves: DrawingCamera[] = []
	// As the editor does: a camera set is reported back a moment later (its effects run after the task), at
	// the size it was last reported with.
	let lastSize = { width: 0, height: 0 }
	const session = {
		setCamera: (next: DrawingCamera) => {
			moves.push(next)
			queueMicrotask(() => camera.cameraMoved(next, lastSize))
		}
	} as unknown as DrawingSession
	let memory = options.memory ?? null
	/** How many times a glide of the wheel would have been stopped (`jumped`). */
	let jumps = 0
	const camera = new CameraNav({
		opened: () => opened,
		session,
		controls: { page: 1, zoom: 1 } as PdfControls,
		memory: () => memory,
		set: (change) => (memory = { ...(memory ?? { cx: 0, cy: 0, zoom: 1 }), ...change }),
		backgroundEl: () => null,
		scrolling: options.scrolling ?? (() => 'center'),
		opensAsReader: true,
		jumped: () => jumps++
	})
	/** The editor's report of its camera (`cameraMoved`), at a size later moves are reported with too. */
	const report = (at: DrawingCamera, size: { width: number; height: number }) => {
		lastSize = size
		camera.cameraMoved(at, size)
	}
	/** Another PDF loaded in the pane: this device's view of it (null: never shown here). */
	const remember = (next: PdfViewMemory | null) => (memory = next)
	return { camera, moves, opened, slots, memory: () => memory, report, remember, jumps: () => jumps }
}

/** Where the pages' (the column's) left and right edges and top are on screen for a camera. */
const pageEdges = (camera: DrawingCamera) => ({ left: -306 * camera.zoom + camera.x, right: 306 * camera.zoom + camera.x, top: camera.y })

describe('the view', () => {
	test('a PDF this device hasn’t shown opens at actual size at most, first page’s top at the top, keeping no fit', async () => {
		const wide = { width: 1200, height: 700 }
		const { camera, moves, opened, memory, report } = viewNav()
		camera.shown(opened)
		report({ x: 0, y: 0, zoom: 1 }, wide)
		await settled()
		const first = moves.at(-1)!
		expect(first.zoom).toBe(actualSize)
		expect(pageEdges(first).top).toBe(fitPadding)
		expect((pageEdges(first).left + pageEdges(first).right) / 2).toBeCloseTo(wide.width / 2)
		// Remembered at once, with no fit: a resize leaves the zoom where it opened.
		expect(memory()).toMatchObject({ fit: 'free', zoom: actualSize })
	})

	test('the first view is worked out again for the pages’ real sizes, unless the view was moved meanwhile', async () => {
		const wide = { width: 1200, height: 700 }
		// (Until the sizes are read, every page stands in with the first's.)
		const real = layoutPages(
			[
				{ w: 612, h: 792 },
				{ w: 1584, h: 612 },
				{ w: 612, h: 792 }
			],
			{ mode: 'column', gap: 16 }
		)
		const untouched = viewNav()
		untouched.camera.shown(untouched.opened)
		untouched.report({ x: 0, y: 0, zoom: 1 }, wide)
		await settled()
		expect(untouched.moves.at(-1)!.zoom).toBe(actualSize)
		untouched.opened.arrangement.slots = real
		untouched.camera.pagesPlaced()
		expect(untouched.moves.at(-1)!.zoom).toBeCloseTo((wide.width - 2 * fitPadding) / 1584)
		expect(untouched.memory()?.zoom).toBeCloseTo((wide.width - 2 * fitPadding) / 1584)

		const moved = viewNav()
		moved.camera.shown(moved.opened)
		moved.report({ x: 0, y: 0, zoom: 1 }, wide)
		await settled()
		moved.camera.scrollBy(0, 300)
		await settled()
		moved.opened.arrangement.slots = real
		moved.camera.pagesPlaced()
		expect(moved.moves.at(-1)!.zoom).toBe(actualSize)
	})

	test('in a view too narrow for actual size, the widest page fits across', async () => {
		const { camera, moves, opened, report } = viewNav()
		camera.shown(opened)
		report({ x: 0, y: 0, zoom: 1 }, size)
		await settled()
		expect(moves.at(-1)!.zoom).toBeCloseTo((size.width - 2 * fitPadding) / 612)
	})

	test('one it has shown opens where it was, at the zoom of the fit it keeps', async () => {
		const { camera, report } = viewNav({ memory: { cx: 0, cy: 2000, zoom: 0.5, fit: 'width' } })
		// (The editor has its size from a PDF shown before in this pane.)
		report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		expect(camera.savedView()).toEqual({ cx: 0, cy: 2000, zoom: (size.width - 2 * fitPadding) / 612 })
	})

	test('a resize keeps a fit with the line at the top of the view where it was', async () => {
		const { moves, report } = viewNav({ memory: { cx: 0, cy: 2000, zoom: 0.5, fit: 'width' } })
		report({ x: 400, y: fitPadding - 1500 * 0.5, zoom: 0.5 }, size)
		await settled()
		const fitted = moves.at(-1)!
		expect(fitted.zoom).toBeCloseTo((size.width - 2 * fitPadding) / 612)
		// World line 1500 stays at the top of the view.
		expect((fitPadding - fitted.y) / fitted.zoom).toBeCloseTo(1500)
	})

	test('kept centred, a move past the pages is put back just after; free, it isn’t', async () => {
		const centred = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' } })
		centred.report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		const before = centred.moves.length
		centred.report({ x: 4000, y: -300, zoom: 1 }, size)
		expect(centred.moves.length).toBe(before)
		await settled()
		const kept = centred.moves.at(-1)!
		expect((pageEdges(kept).left + pageEdges(kept).right) / 2).toBeCloseTo(size.width / 2)
		expect(kept.y).toBe(-300)

		const free = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' }, scrolling: () => 'free' })
		free.report({ x: 4000, y: -300, zoom: 1 }, size)
		await settled()
		expect(free.moves).toEqual([])
		expect(free.camera.camera.x).toBe(4000)
	})

	test('chosen centred while past the pages, it comes back at once', async () => {
		let scrolling: 'center' | 'free' = 'free'
		const { camera, moves, report } = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' }, scrolling: () => scrolling })
		report({ x: 4000, y: 9000, zoom: 1 }, size)
		await settled()
		camera.keepOnPages()
		expect(moves).toEqual([])
		scrolling = 'center'
		camera.keepOnPages()
		expect(pageEdges(moves.at(-1)!).top).toBe(fitPadding)
	})

	test('scrolled by screen pixels, as an element is; across only once the pages are wider than the view', async () => {
		const { camera, moves, report } = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' } })
		report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		camera.scrollBy(10, 100)
		expect(moves.at(-1)).toEqual({ x: 390, y: -400, zoom: 1 })
		// (A second scroll before the editor reports the first adds to it.)
		camera.scrollBy(0, 50)
		expect(moves.at(-1)).toEqual({ x: 390, y: -450, zoom: 1 })
		await settled()
		expect(camera.scrollAxes()).toEqual({ x: false, y: true })
		report({ x: 400, y: -300, zoom: 3 }, size)
		expect(camera.scrollAxes()).toEqual({ x: true, y: true })
	})

	test('a link’s place gone to on opening is kept through the editor’s restore, which comes a frame later', async () => {
		const { camera, opened, report } = viewNav({ memory: { cx: 0, cy: 100, zoom: 1, fit: 'free' } })
		report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		camera.shown(opened)
		camera.goToTarget({ page: 3 })
		await settled()
		// Page 3's top (y = 2 × 808) at the top of the view, not the remembered place.
		expect(camera.savedView()?.cy).toBeCloseTo(2 * 808 + (size.height / 2 - fitPadding))
	})

	test('a link on a PDF’s first open, in a pane that has its size, goes there at the first view’s zoom', async () => {
		// (The PDF shown before was at 250%.)
		const { camera, opened, moves, report, remember } = viewNav({ memory: { cx: 0, cy: 0, zoom: 2.5, fit: 'free' } })
		report({ x: 0, y: 0, zoom: 2.5 }, size)
		await settled()
		expect(camera.camera.zoom).toBe(2.5)
		remember(null)
		camera.shown(opened)
		camera.goToTarget({ page: 3 })
		await settled()
		const first = (size.width - 2 * fitPadding) / 612
		expect(moves.at(-1)!.zoom).toBeCloseTo(first)
		expect(camera.camera.zoom).toBeCloseTo(first)
	})

	test('a glide of the wheel goes on through its own steps, and stops for any other move: a scroll, a pan, a page, the editor’s own (a scrollbar)', async () => {
		const { camera, report, jumps } = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' } })
		report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		const before = jumps()
		camera.glideBy(0, 40)
		await settled()
		camera.glideBy(0, 40)
		await settled()
		expect(jumps()).toBe(before)

		// A touchpad, a middle-button pan or auto-scroll.
		camera.scrollBy(0, 10)
		expect(jumps()).toBe(before + 1)
		await settled()
		// A scrollbar's thumb, which moves the editor's camera itself: reported, never asked for here.
		report({ x: 400, y: -2000, zoom: 1 }, size)
		expect(jumps()).toBe(before + 2)
		// A page.
		camera.goTo(2, null)
		expect(jumps()).toBe(before + 3)
	})

	test('a fling’s step carries the pages within the limits, and says which way an edge stopped it; it stops nothing else', async () => {
		const { camera, moves, report, jumps } = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' } })
		report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		const before = jumps()
		// Down the pages, a little across: the pages fit across, so they stay centred and that way stops.
		expect(camera.carryBy(30, -100)).toEqual({ x: true, y: false })
		expect(moves.at(-1)).toEqual({ x: 400, y: -400, zoom: 1 })
		await settled()
		expect(jumps()).toBe(before)
		// Past the first page's top: kept at the top (the fits' room above it), and that way stops too.
		expect(camera.carryBy(0, 5000)).toEqual({ x: false, y: true })
		expect(pageEdges(moves.at(-1)!).top).toBe(fitPadding)
		await settled()
		expect(jumps()).toBe(before)

		// Scrolling freely, nothing stops it.
		const free = viewNav({ memory: { cx: 0, cy: 0, zoom: 1, fit: 'free' }, scrolling: () => 'free' })
		free.report({ x: 400, y: -300, zoom: 1 }, size)
		await settled()
		expect(free.camera.carryBy(30, 5000)).toEqual({ x: false, y: false })
		expect(free.moves.at(-1)).toEqual({ x: 430, y: 4700, zoom: 1 })
	})
})
