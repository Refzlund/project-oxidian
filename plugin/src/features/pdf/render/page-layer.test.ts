import { expect, test } from 'bun:test'
import type { PageGeometry } from '../core/types'
import { PageLayer } from './page-layer'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A layer with one page placed at (100, 200), never mounted: only its geometry is asked. */
function layerWith(geometry: PageGeometry, viewTurn = 0): PageLayer {
	const layer = new PageLayer({} as never, {} as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const turned = (geometry.rotate + viewTurn) % 180 !== 0
	layer.setLayout([{ x: 100, y: 200, w: turned ? 792 : 612, h: turned ? 612 : 792 }], [viewTurn], [geometry])
	return layer
}

test('a height on an upright page is a place down it; with no left given, the left edge', () => {
	expect(layerWith(letter).worldPoint(1, null, 692)).toEqual({ x: 100, y: 300 })
	expect(layerWith(letter).worldPoint(1, 72, 692)).toEqual({ x: 172, y: 300 })
})

test('on a page turned a quarter, a height alone keeps the page’s top in view instead of its bottom or a corner', () => {
	// /Rotate 90: user heights run left to right on screen; the shown top comes from the user x, which isn't given.
	for (const turn of [{ rotate: 90 as const, view: 0 }, { rotate: 0 as const, view: 90 }, { rotate: 270 as const, view: 0 }]) {
		const point = layerWith({ ...letter, rotate: turn.rotate }, turn.view).worldPoint(1, null, 692)!
		expect({ turn, y: point.y }).toEqual({ turn, y: 200 })
		expect(point.x).not.toBe(100)
	}
	// With both given, the matrix places the point exactly.
	const both = layerWith({ ...letter, rotate: 90 }).worldPoint(1, 72, 692)!
	expect(both).toEqual({ x: 100 + 692, y: 200 + 72 })
})

test("every page's paper is given with its place, as the same array until the pages move", () => {
	const layer = layerWith(letter)
	const areas = layer.paperAreas()
	expect(areas).toEqual([{ x: 100, y: 200, w: 612, h: 792, paper: 'light' }])
	// The same array while nothing changed: the editor indexes it once (`drawings/paper-split.ts`).
	expect(layer.paperAreas()).toBe(areas)
	layer.setLayout([{ x: 0, y: 0, w: 612, h: 792 }, { x: 0, y: 812, w: 612, h: 792 }], [0, 0], [letter, letter])
	expect(layer.paperAreas().map((a) => [a.y, a.paper])).toEqual([[0, 'light'], [812, 'light']])
})

test("in Theme mode in a dark theme the pages' paper is dark, and in Sepia sepia", () => {
	const theme = { dark: true, background: [30, 30, 30] as [number, number, number], text: [220, 220, 220] as [number, number, number] }
	for (const [mode, paper] of [['theme', 'dark'], ['sepia', 'sepia'], ['original', 'light']] as const) {
		const layer = new PageLayer({} as never, {} as never, { mode, theme, keepPictures: false, mobile: false })
		layer.setLayout([{ x: 0, y: 0, w: 612, h: 792 }], [0], [letter])
		expect(layer.paperAreas()[0].paper).toBe(paper)
	}
})

test("a page's text is read with its glyph boxes: its characters are placed from them, the boxes dropped, its drawing never read", async () => {
	const asked: unknown[] = []
	const page = {
		getTextContent: async (options?: unknown) => {
			asked.push(options)
			return { items: [{ str: 'ab', dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 10, height: 10, fontName: 'f', hasEOL: false, chars: [{ c: 'a', r: [0, -2.5, 5, 7.5] }, { c: 'b', r: [5, -2.5, 10, 7.5] }] }], styles: {} }
		},
		getOperatorList: async () => {
			throw new Error('the drawing was read')
		},
		commonObjs: { get: () => undefined }
	}
	const layer = new PageLayer({ OPS: {} } as never, { getPage: async () => page } as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const content = await layer.textContent(1)
	expect(asked).toEqual([{ includeChars: true }])
	expect(content.items.some((item) => 'chars' in item)).toBe(false)
	expect(layer.edgesIfRead(1)).toEqual([[0, 5, 10]])
	expect(await layer.charEdges(1)).toEqual([[0, 5, 10]])
})

test('others’ tools in hand are drawn in their colour, the same boxes moved on each frame, and taken away', async () => {
	const { doc } = await import('../../../testing/obsidian-dom')
	const layer = new PageLayer({} as never, {} as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const host = doc.createElement('div')
	layer.mount(host)
	const marks = (x: number, n = 1) => [{ color: '#ff6633', name: 'Basia', kind: 'cover', boxes: Array.from({ length: n }, (_, i) => ({ x: x + i, y: 20, w: 30, h: 40 })) }]
	const shown = () => [...host.querySelectorAll<HTMLElement>('.oxidian-pdf-peer-mark')]
	layer.setPeerMarks(marks(10, 2))
	const [first, second] = shown()
	expect(first.style.left).toBe('10px')
	expect(first.style.getPropertyValue('--oxidian-peer-color')).toBe('#ff6633')
	expect(first.getAttribute('aria-label')).toBe('Basia (in hand)')
	// The next frame moves the same boxes; one fewer takes the extra away.
	layer.setPeerMarks(marks(50, 1))
	expect(shown()).toEqual([first])
	expect(first.style.left).toBe('50px')
	expect(second.isConnected).toBe(false)
	layer.setPeerMarks([{ ...marks(0)[0], kind: 'highlight' }])
	expect(shown()[0].classList.contains('is-highlight')).toBe(true)
	layer.setPeerMarks([])
	expect(shown()).toEqual([])
	layer.unmount()
})

/**
 * A mounted layer with one page, 595.32 × 841.92 pt at (-297.66, 7.92), whose canvases draw nothing: `renders` lists
 * the scale of each render asked for, `finish` ends the ones waiting.
 * @param slow - renders wait for `finish` (else each is done at once)
 */
async function drawingLayer({ slow = false } = {}) {
	const { doc } = await import('../../../testing/obsidian-dom')
	const proto = Object.getPrototypeOf(doc.createElement('canvas')) as HTMLCanvasElement
	const ownContext = proto.getContext
	const outside = globalThis as { window?: unknown }
	const ownWindow = outside.window
	const renders: number[] = []
	const waiting: (() => void)[] = []
	outside.window ??= globalThis
	proto.getContext = (() => ({})) as never
	const page = {
		rotate: 0,
		getViewport: ({ scale }: { scale: number }) => ({ width: 595.32 * scale, height: 841.92 * scale, scale }),
		render: ({ viewport }: { viewport: { scale: number } }) => {
			renders.push(viewport.scale)
			return { promise: slow ? new Promise<void>((done) => waiting.push(done)) : Promise.resolve(), cancel() {} }
		},
		// (Its links never come, so its text layer isn't made.)
		getAnnotations: () => new Promise(() => {})
	}
	const layer = new PageLayer({ OPS: {} } as never, { getPage: async () => page } as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const host = doc.createElement('div')
	const canvases = () => [...host.querySelectorAll<HTMLCanvasElement>('.oxidian-pdf-canvas')]
	const zoomTo = (zoom: number) => layer.view({ x: 10.3, y: 20.7, zoom }, { width: 800, height: 600 })
	layer.setLayout([{ x: -297.66, y: 7.92, w: 595.32, h: 841.92 }], [0], [letter])
	layer.mount(host)
	return {
		layer,
		host,
		renders,
		zoomTo,
		finish: () => waiting.splice(0).forEach((done) => done()),
		/** Zooms, waits for the drawing at that zoom alone to show, and returns its canvases. */
		async drawn(zoom: number) {
			zoomTo(zoom)
			const settled = () => canvases().length > 0 && canvases().every((c) => c.style.transform.startsWith(`scale(${1 / zoom})`))
			for (let i = 0; i < 200 && !settled(); i++) await Bun.sleep(10)
			expect(settled()).toBe(true)
			return canvases()
		},
		close() {
			layer.unmount()
			proto.getContext = ownContext
			if (ownWindow === undefined) delete outside.window
		}
	}
}

test('a page and the canvases drawn on it are placed by transforms at their own pixels, never stretched or moved by left and top', async () => {
	const { layer, host, drawn, close } = await drawingLayer()
	try {
		const [whole] = await drawn(0.9)
		// 595.32 × 841.92 pt at 90% is 535.79 × 757.73 px: the canvas is whole pixels, and shown as them.
		expect([whole.width, whole.height]).toEqual([536, 758])
		expect([whole.style.width, whole.style.height, whole.style.left, whole.style.top]).toEqual(['536px', '758px', '', ''])
		expect(whole.style.transform).toBe(`scale(${1 / 0.9}) translate(0px, 0px)`)
		const shown = host.querySelector<HTMLElement>('.oxidian-pdf-page')!
		expect([shown.style.transform, shown.style.left, shown.style.top]).toEqual(['translate(-297.66px, 7.92px)', '', ''])

		const tiles = await drawn(2.2)
		expect(tiles.map((c) => c.style.transform)).toContain(`scale(${1 / 2.2}) translate(1024px, 0px)`)
		for (const tile of tiles) expect([tile.style.width, tile.style.height]).toEqual([`${tile.width}px`, `${tile.height}px`])

		// Moved to another place in the layout, it goes there the same way.
		layer.setLayout([{ x: 0.5, y: 0.25, w: 595.32, h: 841.92 }], [0], [letter])
		expect(shown.style.transform).toBe('translate(0.5px, 0.25px)')
	} finally {
		close()
	}
})

test('while the view is still zooming, a drawing that ends starts no other', async () => {
	const { renders, zoomTo, finish, close } = await drawingLayer({ slow: true })
	try {
		zoomTo(0.9)
		for (let i = 0; i < 100 && !renders.length; i++) await Bun.sleep(10)
		expect(renders).toHaveLength(1)
		// A pinch: a step each frame, the first drawing ending in the middle of it.
		for (let step = 1; step <= 10; step++) {
			zoomTo(0.9 + step / 100)
			if (step === 3) finish()
			await Bun.sleep(16)
		}
		expect(renders).toHaveLength(1)
		// Still again: drawn once, at the zoom it ended on.
		for (let i = 0; i < 100 && renders.length < 2; i++) await Bun.sleep(10)
		expect(renders).toEqual([0.9, 1])
	} finally {
		finish()
		close()
	}
})
