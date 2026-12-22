import { expect, test } from 'bun:test'
import { longestBar } from '../core/drawn-shapes'
import type { PieceAnnotation } from '../core/pieces'
import type { PageGeometry, UserRect } from '../core/types'
import type { RecognisedText } from '../ocr/text-content'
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
	expect(first.style.transform).toStartWith('translate(10px, 20px)')
	expect(first.style.getPropertyValue('--oxidian-peer-color')).toBe('#ff6633')
	expect(first.getAttribute('aria-label')).toBe('Basia (in hand)')
	// The next frame moves the same boxes; one fewer takes the extra away.
	layer.setPeerMarks(marks(50, 1))
	expect(shown()).toEqual([first])
	expect(first.style.transform).toStartWith('translate(50px, 20px)')
	expect(second.isConnected).toBe(false)
	layer.setPeerMarks([{ ...marks(0)[0], kind: 'highlight' }])
	expect(shown()[0].classList.contains('is-highlight')).toBe(true)
	layer.setPeerMarks([])
	expect(shown()).toEqual([])
	layer.unmount()
})

test('a part of a page moved to another: its words are there, gone from its covered original, and it says which pages’ text changed', async () => {
	const run = (str: string, y: number) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 72, y], width: str.length * 5, height: 10, fontName: 'f', hasEOL: true })
	const pages = [[run('Moved words', 700), run('Others', 600)], [run('Second page', 700)]]
	const page = (index: number) => ({
		view: [0, 0, 612, 792],
		rotate: 0,
		getTextContent: async () => ({ items: pages[index], styles: {} }),
		getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
		commonObjs: { get: () => undefined }
	})
	const layer = new PageLayer({ OPS: {} } as never, { numPages: 2, getPage: async (number: number) => page(number - 1) } as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const words = async (number: number) => (await layer.shownText(number)).items.map((item) => (item as { str: string }).str)
	const own = await layer.textContent(1)
	// (No part moved: the page's own text, the same object.)
	expect(await layer.shownText(1)).toBe(own)

	const part = { id: 'p1', type: 'piece' as const, page: 2, map: 0, x: 72, y: 300, w: 200, h: 20, from: { page: 1, map: 0, rect: [70, 695, 270, 715] as [number, number, number, number] }, paper: '#ffffff' }
	expect(layer.setPieces([part], [part] as never).sort()).toEqual([1, 2])
	expect(await words(1)).toEqual(['', 'Others'])
	expect(await words(2)).toEqual(['Second page', 'Moved words'])
	expect(layer.pagesShowing(1)).toEqual([1, 2])
	expect((await layer.shownEdges(2)).length).toBe(2)
	expect(await layer.textContent(1)).toBe(own)

	// Shown again as nothing changed: no page's text did. Its original showing too: the page it's from has it back.
	expect(layer.setPieces([part], [part] as never)).toEqual([])
	expect(layer.setPieces([{ ...part, original: true }], [part] as never)).toEqual([1])
	expect(await words(1)).toEqual(['Moved words', 'Others'])
	// Deleted (or hidden): the page it was on is as it was too.
	expect(layer.setPieces([], [])).toEqual([2])
	expect(await layer.shownText(2)).toBe(await layer.textContent(2))
})

/** A layer over one page whose own text is `own`, the words recognised on it given by `recognised` as they stand. */
function layerOfScan(own: string[], OPS = {}) {
	const state = { recognised: null as RecognisedText | null, asked: 0, drawings: 0, cleaned: 0, share: 1 }
	const item = (str: string) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 10, height: 10, fontName: 'f', hasEOL: false })
	const page = {
		view: [0, 0, 612, 792],
		getTextContent: async () => ({ items: own.map(item), styles: {} }),
		// One picture over the whole page: a scan.
		getOperatorList: async () => (state.drawings++, { fnArray: [1, 2], argsArray: [[612, 0, 0, 792 * state.share, 0, 0], []] }),
		cleanup: () => (state.cleaned++, true),
		commonObjs: { get: () => undefined }
	}
	const theme = { dark: false, background: [255, 255, 255] as [number, number, number], text: [0, 0, 0] as [number, number, number] }
	const layer = new PageLayer({ OPS } as never, { getPage: async () => page } as never, { mode: 'original', theme, keepPictures: false, mobile: false, recognised: async () => (state.asked++, state.recognised) })
	const words = (str: string): RecognisedText => ({ content: { items: [item(str)], styles: {}, recognised: true }, edges: [[0, 5, 10]] })
	return { layer, state, words }
}

test('a page mostly covered by a picture is known as one, whatever text it has, and what was read to tell is let go', async () => {
	const scan = layerOfScan(['Page 3'], { transform: 1, paintImageXObject: 2 })
	expect(await scan.layer.mostlyPicture(1)).toBe(true)
	expect(scan.state.cleaned).toBe(1)
	// A black and white scan, drawn as a mask; a letter with a picture on its top half.
	expect(await layerOfScan(['Page 3'], { transform: 1, paintImageMaskXObject: 2 }).layer.mostlyPicture(1)).toBe(true)
	const letter = layerOfScan(['Dear Jane'], { transform: 1, paintImageXObject: 2 })
	letter.state.share = 0.5
	expect(await letter.layer.mostlyPicture(1)).toBe(false)
})

test('a page without text gives the words recognised on it, once told they came, with where their characters are', async () => {
	const { layer, state, words } = layerOfScan([])
	expect((await layer.textContent(1)).items).toEqual([])
	state.recognised = words('ab')
	// (Read once: the page isn't asked about again until it's told.)
	expect((await layer.textContent(1)).items).toEqual([])
	expect(state.asked).toBe(1)
	layer.textChanged(1)
	expect(await layer.textContent(1)).toBe(state.recognised.content)
	expect(layer.edgesIfRead(1)).toEqual([[0, 5, 10]])
	expect(await layer.charEdges(1)).toEqual([[0, 5, 10]])
	// The PDF itself still has none.
	expect(await layer.hasOwnText(1)).toBe(false)
})

test('a part moved from a page without text has its words once they’re recognised, where the part is', async () => {
	const { layer, state, words } = layerOfScan([])
	const part = { id: 'p1', type: 'piece' as const, page: 2, map: 0, x: 100, y: 300, w: 20, h: 20, from: { page: 1, map: 0, rect: [-5, -5, 15, 15] as [number, number, number, number] }, paper: '#ffffff' }
	layer.setPieces([part], [part] as never)
	expect((await layer.shownText(1)).items).toEqual([])
	state.recognised = words('ab')
	layer.textChanged(1)
	// (Both pages show it: the one it's gone from, and the one it's on.)
	expect(layer.pagesShowing(1)).toEqual([1, 2])
	expect((await layer.shownText(1)).items).toMatchObject([{ str: '' }])
	const there = await layer.shownText(2)
	expect(there.items.at(-1)).toMatchObject({ str: 'ab', transform: [10, 0, 0, 10, 105, 305] })
	expect(there.recognised).toBe(true)
	expect((await layer.shownEdges(2)).at(-1)).toEqual([0, 5, 10])
})

test('a page with text of its own, however little, is left as it is', async () => {
	const { layer, state, words } = layerOfScan(['7'])
	state.recognised = words('ab')
	expect((await layer.textContent(1)).recognised).toBeUndefined()
	expect([state.asked, await layer.hasOwnText(1)]).toEqual([0, true])
	// White space alone is no text.
	const blank = layerOfScan([' '])
	blank.state.recognised = blank.words('ab')
	expect((await blank.layer.textContent(1)).recognised).toBe(true)
})

test('a page shown when its words come gets a text layer of them in place of its empty one', async () => {
	const { doc } = await import('../../../testing/obsidian-dom')
	const { state, words } = layerOfScan([])
	const cancelled: string[] = []
	/** PDF.js's text layer, reduced to a span a run. */
	class TextLayer {
		textDivs: HTMLElement[] = []
		#text: string
		constructor({ textContentSource, container }: { textContentSource: { items: { str: string }[] }; container: HTMLElement }) {
			this.#text = textContentSource.items.map((item) => item.str).join('|')
			for (const { str } of textContentSource.items) this.textDivs.push(container.createSpan({ text: str }))
		}
		async render() {}
		cancel() {
			cancelled.push(this.#text)
		}
	}
	const page = {
		view: [0, 0, 612, 792],
		rotate: 0,
		getViewport: () => ({ width: 612, height: 792, rawDims: { pageWidth: 612, pageHeight: 792, pageX: 0, pageY: 0 } }),
		getAnnotations: async () => [],
		getTextContent: async () => ({ items: [], styles: {} }),
		getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
		// (Its canvas is never done: only its text is looked at.)
		render: () => ({ promise: new Promise(() => {}), cancel: () => {} })
	}
	const theme = { dark: false, background: [255, 255, 255] as [number, number, number], text: [0, 0, 0] as [number, number, number] }
	const layer = new PageLayer({ OPS: {}, TextLayer } as never, { getPage: async () => page } as never, { mode: 'original', theme, keepPictures: false, mobile: false, recognised: async () => state.recognised })
	// (The layer's timers are the window's; put back at the end, as the test files share the process.)
	const globals = globalThis as unknown as { window?: unknown }
	const before = globals.window
	globals.window = doc.defaultView
	const host = doc.createElement('div')
	doc.body.appendChild(host)
	layer.mount(host)
	layer.setLayout([{ x: 0, y: 0, w: 612, h: 792 }], [0], [letter])
	layer.view({ x: 0, y: 0, zoom: 1 }, { width: 800, height: 600 })
	const layers = () => [...host.querySelectorAll('.oxidian-pdf-text')].map((el) => el.textContent)
	await Bun.sleep(5)
	expect(layers()).toEqual([''])
	state.recognised = words('ab')
	layer.textChanged(1)
	await Bun.sleep(5)
	expect([layers(), cancelled]).toEqual([['ab'], ['']])
	expect(host.querySelector('.oxidian-pdf-text [data-idx="0"]')?.textContent).toBe('ab')
	// Twice in a row, before the first is made: one layer, of the last.
	state.recognised = words('cd')
	layer.textChanged(1)
	layer.textChanged(1)
	await Bun.sleep(5)
	expect(layers()).toEqual(['cd'])
	layer.unmount()
	host.remove()
	globals.window = before
})

/** The size an element is shown at on its page (points): as laid out, times its own scale. */
function shownSize(el: HTMLElement): { w: number; h: number } {
	const [, across, down] = /scale\(([\d.]+), ([\d.]+)\)/.exec(el.style.transform)!.map(Number)
	return { w: parseFloat(el.style.width) * across, h: parseFloat(el.style.height) * down }
}

/**
 * A mounted layer with one page, 595.32 × 841.92 pt at (-297.66, 7.92), whose canvases draw nothing: `renders` lists
 * the scale of each render asked for, `finish` ends the ones waiting.
 * @param slow - renders wait for `finish` (else each is done at once)
 * @param unit - the page's `/UserUnit`, which PDF.js multiplies its viewports by
 */
async function drawingLayer({ slow = false, unit = 1 } = {}) {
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
		userUnit: unit,
		getViewport: ({ scale }: { scale: number }) => ({ width: 595.32 * scale * unit, height: 841.92 * scale * unit, scale: scale * unit }),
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
			const settled = () => canvases().length > 0 && canvases().every((c) => Math.abs(shownSize(c).w * zoom - c.width) < 0.01)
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

test('a page and the canvases drawn on it are placed by transforms, at exactly the size their pixels make', async () => {
	const { layer, host, drawn, close } = await drawingLayer()
	try {
		const [whole] = await drawn(0.9)
		// 595.32 × 841.92 pt at 90% is 535.79 × 757.73 px: the canvas is whole pixels, and shown as them.
		expect([whole.width, whole.height]).toEqual([536, 758])
		expect(shownSize(whole).w * 0.9).toBeCloseTo(536, 6)
		expect(shownSize(whole).h * 0.9).toBeCloseTo(758, 6)
		const shown = host.querySelector<HTMLElement>('.oxidian-pdf-page')!
		expect([shown.style.transform, shown.style.left, shown.style.top]).toEqual(['translate(-297.66px, 7.92px)', '', ''])

		const tiles = await drawn(2.2)
		expect(tiles.some((c) => c.style.transform.startsWith(`translate(${1024 / 2.2}px, 0px)`))).toBe(true)

		// Moved to another place in the layout, it goes there the same way.
		layer.setLayout([{ x: 0.5, y: 0.25, w: 595.32, h: 841.92 }], [0], [letter])
		expect(shown.style.transform).toBe('translate(0.5px, 0.25px)')
	} finally {
		close()
	}
})

test('a page with a /UserUnit is drawn at its size in points, whole and in tiles, and so is its thumbnail', async () => {
	const { layer, renders, drawn, close } = await drawingLayer({ unit: 2 })
	try {
		const [whole] = await drawn(0.9)
		expect([whole.width, whole.height, renders]).toEqual([536, 758, [0.9]])
		const tiles = await drawn(2.2)
		expect(Math.max(...tiles.map((c) => c.width))).toBe(1025)
		expect(new Set(renders.slice(1))).toEqual(new Set([2.2]))

		// The thumbnail's marks are placed in points: they're scaled by what its page is, not by half that.
		const scales: number[] = []
		const canvas = whole.ownerDocument.createElement('canvas')
		const context = { canvas, drawImage() {}, scale: (by: number) => scales.push(by), save() {}, restore() {}, beginPath() {} }
		canvas.getContext = (() => context) as never
		await layer.renderThumbnail(1, canvas, 59.532, [])
		expect([canvas.width, renders.at(-1)!.toFixed(6), scales[0].toFixed(6)]).toEqual([60, '0.100000', '0.100000'])
	} finally {
		close()
	}
})

test('highlights, cleared areas, redaction marks and find matches are shown at exactly their place and size', async () => {
	const { layer, host, drawn, close } = await drawingLayer()
	try {
		await drawn(1)
		// User space of a 612 × 792 page, y up: shown from (10.5, 100.3), 49.9 × 20.1.
		const rect = [10.5, 792 - 120.4, 60.4, 792 - 100.3]
		const quote = { exact: 'a', prefix: '', suffix: '' }
		layer.setAnnotations([
			{ id: 'h', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [rect], quote },
			{ id: 'c', type: 'cover', page: 1, map: 0, rect, paper: '#ffffff' },
			{ id: 'r', type: 'redaction', page: 1, map: 0, rects: [rect] }
		] as never)
		layer.setMarks([{ page: 1, rects: [rect] as never, current: true }])
		for (const cls of ['highlight', 'cover', 'redaction', 'mark']) {
			const el = host.querySelector<HTMLElement>(`.oxidian-pdf-${cls}`)!
			const [x, y] = /translate\(([\d.]+)px, ([\d.]+)px\)/.exec(el.style.transform)!.slice(1).map(Number)
			const { w, h } = shownSize(el)
			expect([cls, ...[x, y, w, h].map((n) => n.toFixed(6))]).toEqual([cls, '10.500000', '100.300000', '49.900000', '20.100000'])
			// Laid out at whole points: there's nothing for the browser to round.
			expect([el.style.left, el.style.top, el.style.width, el.style.height]).toEqual(['0px', '0px', '50px', '20px'])
		}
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

test('a page’s highlights and find marks are drawn in another element over it too, and follow it; nothing else of the page is', async () => {
	const { layer, host, drawn, close } = await drawingLayer()
	try {
		await drawn(1)
		const over = host.ownerDocument.createElement('div')
		const shown = () => [...over.querySelectorAll('.oxidian-pdf-highlight, .oxidian-pdf-mark, .oxidian-pdf-cover, .oxidian-pdf-redaction')].map((el) => el.className.split(' ')[0])
		const rect = [10, 600, 60, 620]
		const highlight = { id: 'h', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [rect], quote: { exact: 'a', prefix: '', suffix: '' } }
		layer.setAnnotations([highlight, { id: 'c', type: 'cover', page: 1, map: 0, rect, paper: '#ffffff' }, { id: 'r', type: 'redaction', page: 1, map: 0, rects: [rect] }] as never)
		const stop = layer.marksOver(1, over)
		expect(shown()).toEqual(['oxidian-pdf-highlight'])
		expect(over.className).toBe('oxidian-on-paper theme-light')
		layer.setMarks([{ page: 1, rects: [rect] as never, current: true }, { page: 2, rects: [rect] as never, current: false }])
		expect(shown()).toEqual(['oxidian-pdf-highlight', 'oxidian-pdf-mark'])
		layer.setSelected('h')
		expect(over.querySelector('.oxidian-pdf-highlight.is-selected')).not.toBeNull()
		layer.setAnnotations([])
		expect(shown()).toEqual(['oxidian-pdf-mark'])
		stop()
		layer.setAnnotations([highlight] as never)
		expect(shown()).toEqual(['oxidian-pdf-mark'])
	} finally {
		close()
	}
})

test('a page is drawn around an area as a redacted copy has it: unturned, up to its edges, and the box says what of it that is', async () => {
	const { doc } = await import('../../../testing/obsidian-dom')
	const proto = Object.getPrototypeOf(doc.createElement('canvas')) as HTMLCanvasElement
	const ownContext = proto.getContext
	proto.getContext = (() => ({ getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) })) as never
	const asked: { scale: number; rotation?: number; transform?: number[] }[] = []
	const page = {
		rotate: 90,
		userUnit: 2,
		view: [10, 20, 622, 812],
		getViewport: ({ scale, rotation }: { scale: number; rotation?: number }) => ({ scale, rotation }),
		render: ({ viewport, transform }: { viewport: { scale: number; rotation?: number }; transform: number[] }) => {
			asked.push({ ...viewport, transform })
			return { promise: Promise.resolve(), cancel() {} }
		}
	}
	const layer = new PageLayer({ OPS: {} } as never, { getPage: async () => page } as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	try {
		expect(await layer.drawnAround(1, [100, 400, 200, 410], 36)).toBeNull()
		layer.mount(doc.createElement('div'))
		const scale = 200 / 72
		const drawn = (await layer.drawnAround(1, [100, 400, 200, 410], 36))!
		// (The page's own points: PDF.js counts its unit in, the pages here don't.)
		expect(asked).toEqual([{ scale: scale / 2, rotation: 0, transform: [1, 0, 0, 1, -150, -1016] }])
		expect([drawn.width, drawn.height]).toEqual([478, 229])
		for (const [i, edge] of [64, 364, 236, 446].entries()) expect(Math.abs(drawn.box[i] - edge)).toBeLessThan(1 / scale)
		expect((drawn.box[2] - drawn.box[0]) * scale).toBeCloseTo(drawn.width)
		// At the page's corner there's no more of it.
		const corner = (await layer.drawnAround(1, [10, 790, 60, 812], 36))!
		expect([corner.box[0], corner.box[3]]).toEqual([10, 812])
	} finally {
		layer.unmount()
		proto.getContext = ownContext
	}
})

test('a place on a page shows nothing of its own when no words are there, seen or not, and one colour is drawn there', async () => {
	const { doc } = await import('../../../testing/obsidian-dom')
	const proto = Object.getPrototypeOf(doc.createElement('canvas')) as HTMLCanvasElement
	const ownContext = proto.getContext
	/** What the page draws, as far around the area as it's looked at: a spot at 10 points into it from its left and top, or nothing. */
	let inked = false
	const spot = Math.round(((longestBar + 10) * 200) / 72)
	proto.getContext = (() => ({ getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255).fill(inked ? 200 : 255, (spot * width + spot) * 4, (spot * width + spot + 1) * 4) }) })) as never
	const page = {
		rotate: 0,
		view: [0, 0, 612, 792],
		// (Words that don't show, as text recognition leaves on a scan, are words all the same.)
		getTextContent: async () => ({ items: [{ str: 'unseen', dir: 'ltr', transform: [10, 0, 0, 10, 100, 700], width: 30, height: 10, fontName: 'f', hasEOL: false }], styles: {} }),
		getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
		getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale }),
		render: () => ({ promise: Promise.resolve(), cancel() {} }),
		commonObjs: { get: () => undefined }
	}
	const layer = new PageLayer({ OPS: {} } as never, { getPage: async () => page } as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const host = doc.createElement('div')
	try {
		layer.mount(host)
		layer.setLayout([{ x: 0, y: 0, w: 612, h: 792 }], [0], [letter])
		expect(await layer.ownShown(1, [100, 400, 200, 440])).toEqual([])
		expect(await layer.ownShown(1, [110, 695, 200, 715])).toEqual([[110, 695, 200, 715]])
		inked = true
		expect(await layer.ownShown(1, [100, 400, 200, 440])).toEqual([[100, 400, 200, 440]])
		// Moved elsewhere, they're there no more: the words, and what's drawn.
		const moved = (rect: UserRect) => ({ id: 'p1', type: 'piece', page: 1, map: 0, x: 300, y: 50, w: rect[2] - rect[0], h: rect[3] - rect[1], from: { page: 1, map: 0, rect }, paper: '#ffffff' }) as PieceAnnotation
		layer.setPieces([moved([90, 390, 210, 450])], [])
		expect(await layer.ownShown(1, [100, 400, 200, 440])).toEqual([])
		// (Something shows beside the gap: that side of it is the page's.)
		layer.setPieces([moved([90, 390, 106, 450])], [])
		expect(await layer.ownShown(1, [100, 400, 200, 440])).toEqual([[106, 400, 200, 440]])
		inked = false
		layer.setPieces([moved([90, 690, 210, 720])], [])
		expect(await layer.ownShown(1, [110, 695, 200, 715])).toEqual([])
		layer.setPieces([{ ...moved([90, 690, 210, 720]), original: true }], [])
		expect(await layer.ownShown(1, [110, 695, 200, 715])).toEqual([[110, 695, 200, 715]])
		// (Cut through a word whose middle is outside the gap, all of it is still the page's.)
		layer.setPieces([moved([90, 690, 101.5, 720])], [])
		expect(await layer.ownShown(1, [95, 695, 200, 715])).toEqual([[95, 695, 200, 715]])
	} finally {
		layer.unmount()
		proto.getContext = ownContext
	}
})
