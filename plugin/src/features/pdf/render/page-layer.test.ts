import { expect, test } from 'bun:test'
import type { PageGeometry } from '../core/types'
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

/** A layer over one page whose own text is `own`, the words recognised on it given by `recognised` as they stand. */
function layerOfScan(own: string[]) {
	const state = { recognised: null as RecognisedText | null, asked: 0, drawings: 0 }
	const item = (str: string) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 0, 0], width: 10, height: 10, fontName: 'f', hasEOL: false })
	const page = {
		view: [0, 0, 612, 792],
		getTextContent: async () => ({ items: own.map(item), styles: {} }),
		// One picture over the whole page: a scan.
		getOperatorList: async () => (state.drawings++, { fnArray: [1], argsArray: [[612, 0, 0, 792, 0, 0]] }),
		commonObjs: { get: () => undefined }
	}
	const theme = { dark: false, background: [255, 255, 255] as [number, number, number], text: [0, 0, 0] as [number, number, number] }
	const layer = new PageLayer({ OPS: {} } as never, { getPage: async () => page } as never, { mode: 'original', theme, keepPictures: false, mobile: false, recognised: async () => (state.asked++, state.recognised) })
	const words = (str: string): RecognisedText => ({ content: { items: [item(str)], styles: {}, recognised: true }, edges: [[0, 5, 10]] })
	return { layer, state, words }
}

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
