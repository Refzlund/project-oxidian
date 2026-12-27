import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import type OxidianPlugin from '../../../main'
import { doc, installDomGlobals } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { sheetLoading, type Result } from '../../variables/expression'
import { VariablesService } from '../../variables/service'
import { companionPathFor, emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import { FakeFile, fakeApp } from './fake-app'

/*
	The pictures of a PDF's pages say what its text boxes and shape labels show, as a print and a copy do: *PDF to images*
	with annotations, from the companion note in the vault to the files written, and a tool's preview. Obsidian's app, the
	PDF's pages and the canvas are stood in for: a canvas keeps the words of what is drawn on it, and is encoded as them.
*/

/** The notices shown. */
const notices: string[] = []
/** The PDF the tools open. */
let opened: unknown
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Platform: { isMobile: false },
	TFile: FakeFile,
	Notice: class {
		constructor(message: unknown) {
			notices.push(String(message))
		}
	},
	loadPdfJs: async () => ({ version: '5.3.34', OPS: {}, getDocument: () => ({ promise: Promise.resolve(opened) }) })
}))
const { imagesAction } = await import('./actions')
const { openPreview, registerAnnotationPainter, renderPage } = await import('./pdfjs-pages')
const { annotationPainter } = await import('./painter')

/** A canvas holding the words drawn on it. */
function wordsCanvas() {
	const words: string[] = []
	const canvas = { width: 0, height: 0, ownerDocument: doc, words, toBlob: (done: (blob: Blob) => void) => done(new Blob([words.join('\n')])), getContext: () => context }
	const context = { canvas, fillRect() {}, save() {}, restore() {}, drawImage: (picture: { words: string[] }) => void words.push(...picture.words) }
	return canvas
}
/** The markup behind each address made for a picture. */
const markup = new Map<string, Blob>()
/** A picture, loaded as the lines of text in its SVG. */
class Picture {
	src = ''
	words: string[] = []
	async decode() {
		const svg = await markup.get(this.src)!.text()
		this.words = [...svg.matchAll(/<tspan[^>]*?(?:\/>|>([^<]*)<\/tspan>)/g)].map((m) => m[1] ?? '')
	}
}

const globals = globalThis as Record<string, unknown>
const before = { window: globals.window, Image: globals.Image, XMLSerializer: globals.XMLSerializer }
const urls = [spyOn(URL, 'createObjectURL').mockImplementation((blob) => (markup.set(`blob:${markup.size}`, blob as Blob), `blob:${markup.size - 1}`)), spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})]
beforeAll(() => {
	installDomGlobals()
	const { createEl } = globals as { createEl: (tag: string, options?: object) => unknown }
	Object.assign(globals, {
		window: { setTimeout, clearTimeout },
		Image: Picture,
		XMLSerializer: (doc.defaultView as unknown as { XMLSerializer: unknown }).XMLSerializer,
		createEl: (tag: string, options?: object) => (tag === 'canvas' ? wordsCanvas() : createEl(tag, options))
	})
})
afterAll(() => {
	for (const [name, value] of Object.entries(before)) {
		if (value === undefined) delete globals[name]
		else globals[name] = value
	}
	installDomGlobals()
	for (const url of urls) url.mockRestore()
	mock.module('obsidian', () => obsidianStandIns)
})
beforeEach(() => void (notices.length = 0))
/** Takes the last vault's painter away. */
let unregister = () => {}
afterEach(() => unregister())

/** A text box; each further down its page than the last by its `y` (which counts up from the page's foot). */
const box = (id: string, text: string, y = 500, page = 1, more: object = {}) => ({ id, type: 'text', page, map: 0, x: 72, y, w: 200, h: 20, text, ...more }) as unknown as Annotation

/** A vault with `Paper.pdf` of three pages holding these annotations, and the painter registered as the plugin does. */
function vault(annotations: Annotation[]) {
	const listeners = new Map<string, Set<() => void>>()
	const refs = new Map<object, () => void>()
	const workspaceEvents = {
		on(name: string, listener: () => void) {
			const heard = listeners.get(name) ?? new Set()
			listeners.set(name, heard.add(listener))
			const ref = {}
			refs.set(ref, () => heard.delete(listener))
			return ref
		},
		offref: (ref: object) => refs.get(ref)?.()
	}
	const companionPath = companionPathFor('Paper.pdf')
	const v = fakeApp({ 'Paper.pdf': new Uint8Array(1), 'Budget.md': '', [companionPath]: writeCompanionNote('---\nauthor: Ada\n---\n', { ...emptyCompanion(), annotations }, 'Paper.pdf') })
	const properties: Record<string, object> = { 'Budget.md': { variables: { total: 1250 } }, [companionPath]: { author: 'Ada' } }
	Object.assign(v.app.workspace, workspaceEvents)
	Object.assign(v.app.metadataCache, { on: () => ({}), offref() {}, getFileCache: (file: { path: string }) => ({ frontmatter: properties[file.path] }), getFirstLinkpathDest: (name: string) => v.app.vault.getFileByPath(`${name}.md`) })
	const show = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' }
	const plugin = { app: v.app, settings: { data: { variables: show, math: show }, onChange: () => () => {} } } as unknown as OxidianPlugin
	const service = new VariablesService(v.app as never)
	unregister = registerAnnotationPainter(annotationPainter(plugin, service))

	const page = (pageNumber: number) => ({
		pageNumber,
		rotate: 0,
		view: [0, 0, 612, 792],
		getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale, rotation: 0, convertToPdfPoint: (x: number, y: number) => [x / scale, 792 - y / scale] }),
		render: () => ({ promise: Promise.resolve() }),
		cleanup() {}
	})
	opened = { numPages: 3, getPage: async (n: number) => page(n), destroy: async () => {} }
	const file = v.file('Paper.pdf')
	return {
		v,
		service,
		properties,
		/** Values that weren't ready have arrived. */
		arrive() {
			service.invalidate()
			for (const heard of listeners.get('oxidian:values-arrived') ?? []) heard()
		},
		/** How many listeners wait for values. */
		listening: () => listeners.get('oxidian:values-arrived')?.size ?? 0,
		/** *PDF to images* with annotations: the words in each picture written, by page. */
		async pictures(...pages: number[]): Promise<string[][]> {
			const files = await imagesAction(v.app as never, { file, bytes: new Uint8Array(1), pages: 3 } as never, { pages, format: 'png', dpi: 72, annotations: true }, () => {})
			return files.map(({ path }) => new TextDecoder().decode(v.bytesOf(path)!).split('\n'))
		},
		/** The words in a tool's preview of a page. */
		async preview(page = 1): Promise<string[]> {
			const { doc } = await openPreview(new Uint8Array(1))
			return ((await renderPage(doc, page, { scale: 1, annotations: true, path: 'Paper.pdf' })).canvas as unknown as { words: string[] }).words
		}
	}
}

const typed = [box('a', 'By **{{author}}**', 700), box('b', 'Price: {{$price}} kr', 600), box('c', '6 * 7 =', 500), box('d', 'Total {{Budget$total}}', 400), box('set', '**$price = 40**', 700, 1), box('far', 'Also {{$price}}', 500, 3)]
const shown = ['By Ada', 'Price: 40 kr', '6 * 7 = 42', 'Total 1250', '$price = 40']

describe('text boxes and shape labels in the pictures of pages', () => {
	test('*PDF to images* writes their values, also one given on another page', async () => {
		const { pictures } = vault(typed)
		expect(await pictures(1, 3)).toEqual([shown, ['Also 40']])
	})

	test('a tool’s preview shows them too, and says nothing', async () => {
		const { preview } = vault(typed)
		expect(await preview(1)).toEqual(shown)
		expect(await preview(3)).toEqual(['Also 40'])
		expect(notices).toEqual([])
	})

	/** Lays texts out as a browser does while `work` runs: a letter 8 wide, lines 28 apart, broken after spaces and hyphens (soft ones too) and in a word too long. */
	async function laidOut(height: number, work: () => Promise<void>) {
		const { HTMLElement, Range } = doc.defaultView!
		const lineAt = (range: Range) => {
			const box = range.startContainer.parentElement!
			// (In its overlay it may be turned: its letters' heights say nothing of its lines there.)
			if (box.closest('svg')) throw new Error('Measured inside the overlay')
			const fits = box.classList.contains('is-auto') ? Infinity : Number.parseFloat(box.style.width) / 8
			let line = 0
			let used = 0
			let at = 0
			for (const word of box.textContent!.split(/(?<=[\s\u00ad-])/)) {
				if (used + word.trimEnd().length > fits) [line, used] = [line + 1, 0]
				for (const letter of word) {
					if (used >= fits && letter !== ' ') [line, used] = [line + 1, 0]
					if (at++ === range.startOffset) return line
					used++
					if (letter === '\n') [line, used] = [line + 1, 0]
				}
			}
			return line
		}
		const standIns = [
			spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height),
			spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
				const text = this.startContainer.textContent!
				const at = (line: number) => ({ top: line * 28, height: 23 })
				const line = lineAt(this)
				// (A soft hyphen is laid out only where a line breaks at it, and there with the letter after it too.)
				if (text[this.startOffset] === '\u00ad') return [] as never
				return (text[this.startOffset - 1] === '\u00ad' ? [at(line - 1), at(line)] : [at(line)]) as never
			})
		]
		try {
			await work()
		} finally {
			for (const standIn of standIns) standIn.mockRestore()
		}
	}
	/** The last picture's first text: its lines' places across and down the page, its styling, and what turns it. */
	const lastWritten = async () => {
		const svg = await [...markup.values()].at(-1)!.text()
		return { svg, across: [...svg.matchAll(/<tspan[^>]* x="([\d.]+)"/g)].map((m) => Number(m[1])), lines: [...svg.matchAll(/<tspan[^>]* y="([\d.]+)"/g)].map((m) => Number(m[1])), turned: /rotate\([^)]*\)/.exec(svg)?.[0] }
	}

	test('one longer than what was typed is written in the lines it has in its box, a turned one about their middle', () =>
		laidOut(56, async () => {
			const long = 'Ada of the many names that are longer than a box'
			const { pictures, properties } = vault([box('a', 'By {{author}}', 500, 1, { angle: 90, h: 28 }), box('b', 'By {{author}}', 500, 2, { autoSize: true })])
			properties[companionPathFor('Paper.pdf')] = { author: long }
			expect(await pictures(1)).toEqual([['By Ada of the many names', 'that are longer than a', 'box']])
			expect((await lastWritten()).turned).toBe('rotate(90 172 292)')
			expect(await pictures(2)).toEqual([[`By ${long}`]])
		}))

	test('its lines break where the box breaks them: after a hyphen, inside a word too long, at a blank line, which keeps its room', () =>
		laidOut(140, async () => {
			const { pictures } = vault([box('a', 'A well-considered-and-long-word here\n\nabcdefghijklmnopqrstuvwxyz1234', 500)])
			expect(await pictures(1)).toEqual([['A well-considered-and-', 'long-word here', '', 'abcdefghijklmnopqrstuvwxy', 'z1234']])
			// (Its size, 20, under its top at 272, then 1.4 of it from line to line, as in the view.)
			expect((await lastWritten()).lines).toEqual([292, 320, 348, 376, 404])
		}))

	test('a soft hyphen is a hyphen where a line breaks at it, and nothing elsewhere', () =>
		laidOut(56, async () => {
			const { pictures } = vault([box('a', 'so\u00adme words are hyphen\u00adated\u00ad')])
			expect(await pictures(1)).toEqual([['some words are hyphen-', 'ated']])
		}))

	test('spaces beside each other are kept, and lines stand at their box’s left, middle or right', () =>
		laidOut(28, async () => {
			const { pictures } = vault(['left', 'center', 'right'].map((align, i) => box(align, '  two  spaces  \nand more', 500, i + 1, { align })))
			for (const [page, anchor, x] of [[1, 'start', 72], [2, 'middle', 172], [3, 'end', 272]] as const) {
				expect(await pictures(page)).toEqual([['  two  spaces', 'and more']])
				const { svg, across } = await lastWritten()
				expect([across, svg.includes(`text-anchor="${anchor}"`), svg.includes('white-space: pre"')]).toEqual([[x, x], true, true])
			}
			expect(doc.body.querySelectorAll('[aria-hidden]')).toHaveLength(0)
		}))

	test('so does a text on the only page that has one', async () => {
		expect(await vault([box('a', 'By {{author}}', 500, 3)]).pictures(3)).toEqual([['By Ada']])
	})
})

describe('what *PDF to images* says of the values in its pictures', () => {
	const missing = (page: number) => `Look at page ${page} of the PDF: a value in a text there wasn’t ready yet, so it’s missing. Try again in a little while.`
	const fromOthers = 'The pictures hold values from other notes, for anyone who opens them to read.'

	test('that they are from other notes, only when one it wrote is', async () => {
		const { pictures } = vault([box('a', 'By {{author}}'), box('b', 'Total {{Budget$total}}', 500, 2)])
		await pictures(1)
		expect(notices).toEqual(['Saved 1 picture in Paper (pages).'])
		await pictures(1, 2)
		expect(notices.at(-1)).toBe(`Saved 2 pictures in Paper (pages) 1.\n${fromOthers}`)
	})

	/** A vault whose page 2 reads a cell of a spreadsheet, whose answer a test sets. */
	const reading = (text: string, first: Result) => {
		const cell = { answer: first }
		const made = vault([box('a', 'By {{author}}'), box('b', text, 500, 2)])
		made.service.cellReader = () => cell.answer
		return { ...made, cell }
	}

	test('nothing of one that is there within a few seconds: it is waited for, and so is what is worked out from it', async () => {
		const { pictures, arrive, cell, listening } = reading('{{Budget:A1}} kr, Budget:A1 * 2 =', { error: sheetLoading })
		setTimeout(() => {
			cell.answer = { value: 7 }
			arrive()
		}, 150)
		expect(await pictures(1, 2)).toEqual([['By Ada'], ['7 kr, Budget:A1 * 2 = 14']])
		expect(notices.join()).not.toContain('Look at')
		expect(listening()).toBe(0)
	})

	test('nor is a text on a page it isn’t to write waited for, but what one it writes reads there is', async () => {
		const { pictures, cell } = reading('Sum {{Budget:A1}}', { error: sheetLoading })
		const start = performance.now()
		expect(await pictures(1, 3)).toEqual([['By Ada'], ['']])
		expect(performance.now() - start).toBeLessThan(1000)
		expect(notices.join()).not.toContain('Look at')

		const given = vault([box('set', '$x = Budget:A1 * 2'), box('read', 'Sum {{$x}}, $x + 1 =', 500, 2)])
		given.service.cellReader = () => cell.answer
		setTimeout(() => {
			cell.answer = { value: 7 }
			given.arrive()
		}, 150)
		expect(await given.pictures(2)).toEqual([['Sum 14, $x + 1 = 15']])
	})

	test('the page of one that takes too long, which isn’t waited for longer, however many pages there are', async () => {
		const { pictures, listening } = reading('{{Budget:A1}} kr', { error: sheetLoading })
		// (A second passes each time the clock is looked at.)
		let clock = 0
		const passing = spyOn(performance, 'now').mockImplementation(() => (clock += 1000))
		try {
			await pictures(1, 2, 3)
			expect(notices.at(-1)).toContain(`\n${missing(2)}`)
			expect(notices.at(-1)).not.toContain('page 1 ')
			expect(clock).toBeLessThan(8000)
			expect(listening()).toBe(0)
		} finally {
			passing.mockRestore()
		}
	})

	test('a preview doesn’t wait: it shows what is there', async () => {
		const { preview, listening } = reading('{{Budget:A1}} kr, by {{author}}', { error: sheetLoading })
		const start = performance.now()
		expect(await preview(2)).toEqual(['{{Budget:A1}} kr, by Ada'])
		expect(performance.now() - start).toBeLessThan(1000)
		expect(listening()).toBe(0)
	})
})
