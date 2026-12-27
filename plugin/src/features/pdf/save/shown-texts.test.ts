import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test'
import type { App } from 'obsidian'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type OxidianPlugin from '../../../main'
import { doc } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import type { DrawingSession } from '../../drawings/session.svelte'
import { VariablesService } from '../../variables/service'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { arrange } from '../view/canvas-elements'
import type { PdfViewContext } from '../view/extensions'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { buildCopy } from '../write/copy'
import { allShownText } from '../write/file-contents-in-tests'
import { pageText, readWithPdfjs, testRenderer } from '../write/pdfjs-in-tests'
import { squeeze } from '../write/redact-check'
import { copyOptions, defaultChoices, type CopyKind } from './copy-choices'
import { copyRuntime } from './copy-deps'

/*
	A print, a copy and a redacted copy say what the text boxes show: the way from a PDF view (its values followed by
	`textValuesExtension`) over the save tools' own context and dependencies into the finished PDF, read back with PDF.js.
	What the screen shows is drawn by the drawings' own `renderDrawingText`, Obsidian's Markdown renderer standing in as
	writing the text as it is.
*/

mock.module('obsidian', () => ({
	...obsidianStandIns,
	debounce: () => Object.assign(() => {}, { cancel() {}, run() {} }),
	Component: class {
		load() {}
		unload() {}
	},
	MarkdownRenderer: { render: async (_app: unknown, markdown: string, el: HTMLElement) => void (el.textContent = markdown) }
}))
// `watch` runs at once and never again: each view here holds its text boxes from the start.
const watchPath = join(import.meta.dir, '../view/watch.svelte.ts')
const realWatch = { ...(await import(watchPath)) }
mock.module(watchPath, () => ({ watch: (read: () => unknown, run: (value: unknown) => void) => (run(read()), () => {}) }))

const renderer = testRenderer()
afterAll(async () => {
	mock.module('obsidian', () => obsidianStandIns)
	mock.module(watchPath, () => realWatch)
	await renderer.close()
})

const { renderDrawingText } = await import('../../drawings/text')
const { textValuesExtension } = await import('../text-values/extension')
const { saveContext } = await import('../view/save-wiring')

/** Liberation Sans, as Obsidian's PDF.js ships it, and the page's colours: what `copyRuntime` reads of the running app. */
const font = Bun.file(join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf'))
const globals = globalThis as unknown as Record<string, unknown>
const before = { document: globals.document, getComputedStyle: globals.getComputedStyle }
let fetching: ReturnType<typeof spyOn>
beforeEach(() => {
	globals.document = doc
	globals.getComputedStyle = (el: Element) => doc.defaultView!.getComputedStyle(el)
	fetching = spyOn(globalThis, 'fetch').mockImplementation((async () => new Response(await font.arrayBuffer())) as never)
	setSystemTime(new Date(2026, 11, 27, 12))
})
afterEach(() => {
	setSystemTime()
	fetching.mockRestore()
	Object.assign(globals, before)
})

/** A text box on page 1, sized to its text unless `more` says otherwise; each further down than the last by its `y`. */
const box = (id: string, text: string, y = 500, more: object = {}) => ({ id, type: 'text', page: 1, map: 0, x: 72, y, w: 60, h: 20, fontSize: 12, autoSize: true, text, ...more }) as unknown as Annotation

/** The companion's properties: what a `{{property}}` reads. */
const properties: Record<string, unknown> = { author: 'Ada', marks: '**bold** $& $1 [[A|b]] {{author}} `x`', lines: 'one\ntwo\tthree', account: '1234-5678-9012', none: '' }

/** A PDF view showing `annotations`, its values worked out as the plugin does. */
async function view(annotations: Annotation[], settings: { variables?: boolean; math?: boolean } = {}) {
	const app = {
		vault: { getFileByPath: (path: string) => ({ path, extension: 'md' }), cachedRead: async () => '' },
		metadataCache: {
			on: () => ({}),
			offref() {},
			getFirstLinkpathDest: (name: string) => (name === 'Budget' ? { path: 'Budget.md', extension: 'md' } : null),
			getFileCache: (file: { path: string }) => ({ frontmatter: file.path === 'Budget.md' ? { variables: { total: 1250 } } : properties })
		},
		workspace: { on: () => ({}), offref() {} }
	} as unknown as App
	const on = { readingView: true, livePreview: true, typesetAnswers: 'never' }
	const data = { variables: { ...on, enabled: settings.variables ?? true }, math: { ...on, enabled: settings.math ?? true }, pdf: { redactColour: '#000000', redactLabel: '' } }
	const plugin = { app, settings: { data, onChange: () => () => {} } } as unknown as OxidianPlugin
	const companion: Companion = { ...emptyCompanion(), annotations }
	const store = { path: 'Paper.pdf.annotations.md', companion }
	const page = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
	const pdf = { file: { path: 'Paper.pdf', name: 'Paper.pdf' }, store, layer: {}, arrangement: arrange([page as never], 0, { mode: 'column' }, []) } as unknown as OpenedPdf
	const session = { drawing: { version: 1, elements: [] }, values: null, valuesVersion: 0 } as unknown as DrawingSession
	const ctx = { app, plugin, session, pdf, password: null } as unknown as PdfViewContext
	const service = new VariablesService(app)
	textValuesExtension(service).mount!(ctx)
	// The companion's first read.
	await Bun.sleep(0)
	return {
		service,
		/** What a text box shows on screen. */
		async screen(id: string): Promise<string> {
			const el = doc.createElement('div')
			const text = (annotations.find((a) => a.id === id) as { text?: string }).text!
			renderDrawingText(app, plugin, service, el, text, id, store.path, session.values)
			await Bun.sleep(0)
			return el.textContent!
		},
		/** The copy one of the dialogs writes, from the save tools' context and what they make of it. */
		async copy(kind: CopyKind) {
			const save = saveContext(ctx)!
			const choices = defaultChoices(kind, 'Paper.pdf')
			if (kind === 'redacted') Object.assign(choices.include, { text: true, shapes: true })
			const { deps, close } = await copyRuntime(save, false)
			const { bytes } = await corpusFile('text')
			const result = await buildCopy(bytes, save.store.companion, copyOptions(kind, choices, false), { ...deps, renderPage: renderer.renderPage, renderArea: renderer.renderArea })
			await close()
			return result
		}
	}
}

/** Every text a reader finds on page 1: drawn into it, and in its annotations. */
async function read(bytes: Uint8Array): Promise<string> {
	const pdf = await readWithPdfjs(bytes)
	const notes = (await (await pdf.getPage(1)).getAnnotations()) as { contentsObj?: { str: string } }[]
	await pdf.destroy()
	return [await pageText(bytes, 1), ...notes.map((note) => note.contentsObj?.str ?? '')].join('\n')
}

/** The lines a print writes for one text box, as drawn. */
async function printed(text: string, more: object = {}, settings = {}): Promise<string[]> {
	const { copy } = await view([box('a', text, 500, more)], settings)
	const pdf = await readWithPdfjs((await copy('print')).bytes!)
	const { items } = await (await pdf.getPage(1)).getTextContent()
	await pdf.destroy()
	const own = (items as { str: string; transform: number[] }[]).filter((item) => item.str.trim() && item.transform[5] < 540)
	return own.map((item) => item.str)
}

const typed = [
	box('date', "Printed {{=TODAY('DD.MM.YYYY')}}", 600),
	box('property', 'By **{{author}}**', 570),
	box('set', '**$price = 40**', 550),
	box('variable', 'Price: {{$price}} kr', 530),
	box('note', 'Total: {{Budget$total}}', 510),
	box('answer', '$price * 2 =', 490),
	box('formula', '=SUM(1, 2)', 470),
	box('failed', 'So $nope + 1 =', 450),
	box('unknown', 'See {{nothing}}', 430),
	{ id: 'shape', type: 'rectangle', page: 1, map: 0, x: 72, y: 300, w: 200, h: 60, text: 'For {{author}}, 6 * 7 =' } as unknown as Annotation
]
const shown = ['Printed 27.12.2026', 'By Ada', 'Price: 40 kr', 'Total: 1250', '$price * 2 = 80', '=SUM(1, 2) = 3', 'So $nope + 1 = ?', 'See {{nothing}}', 'For Ada, 6 * 7 = 42']

describe('text boxes and shape labels in a finished PDF', () => {
	for (const kind of ['print', 'annotated'] as const) {
		test(`${kind}: every kind of value as the screen shows it, never its braces`, async () => {
			const { copy, screen } = await view(typed)
			const text = await read((await copy(kind)).bytes!)
			for (const words of shown) expect(text).toContain(words)
			expect(text.match(/\{\{.*?\}\}/g)).toEqual(['{{nothing}}'])
			// (The screen's own words, but for the Markdown marks the renderer stood in for leaves.)
			for (const id of ['date', 'variable', 'note', 'answer', 'formula', 'failed', 'unknown', 'shape']) expect(text).toContain(await screen(id))
		})
	}

	test('a random number is the one on the screen, also once a note changed since it was drawn', async () => {
		const { copy, screen, service } = await view([box('a', '{{=RAND()}}')])
		const drawn = await screen('a')
		expect(drawn).toMatch(/^0\.\d+$/)
		service.invalidate()
		expect(await read((await copy('print')).bytes!)).toContain(drawn)
	})

	test('a value stays as it is: marks, braces and `$&` in it are no Markdown and no pattern, and a line break is a space', async () => {
		expect(await printed('Is {{marks}}.')).toEqual(['Is **bold** $& $1 [[A|b]] {{author}} `x`.'])
		expect(await printed('**{{lines}}**')).toEqual(['one two three'])
	})

	test('with variables or maths switched off, as typed, as on the screen', async () => {
		expect(await printed('{{author}} 1 + 1 =', {}, { variables: false })).toEqual(['{{author}} 1 + 1 ='])
		expect(await printed('{{author}} 1 + 1 =', {}, { math: false })).toEqual(['Ada 1 + 1 ='])
	})

	test('a text of fixed width wraps the value, not what was typed', async () => {
		expect(await printed("{{=TODAY('DD.MM.YYYY')}}", { autoSize: undefined, w: 70 })).toEqual(['27.12.2026'])
		expect(await printed('{{=REPT("word ", 6)}}', { autoSize: undefined, w: 70 })).toEqual(['word word', 'word word', 'word word'])
	})
})

describe('a redacted copy', () => {
	/** The account number of the text corpus file, marked from a selection. */
	const redaction = async () => {
		const mark = (await corpusFile('text')).marks.find((m) => m.text === 'Account number 1234-5678-9012')!
		return { id: 'r', type: 'redaction', page: 1, map: 0, rects: [mark.rect], text: '1234-5678-9012' } as Annotation
	}

	test('says the values too, and leaves out a text whose worked-out words hold a redacted phrase', async () => {
		const parts = '**$first = "1234-56"** **$last = "78-9012"**'
		const { copy } = await view([
			await redaction(),
			box('set', parts, 580),
			box('whole', 'It was {{account}}', 560),
			box('joined', '{{$first}}{{$last}}', 540),
			box('label', '', 1, { type: 'rectangle', autoSize: undefined, y: 300, w: 200, h: 60, text: 'No. {{account}}' }),
			box('fine', 'By {{author}}', 500)
		])
		const result = await copy('redacted')
		expect(result.redactionReport?.check.passed).toBe(true)
		expect(result.redactionReport?.finishProblems).toEqual([])
		const text = await read(result.bytes!)
		expect(text).toContain('By Ada')
		for (const words of [text, await allShownText(result.bytes!)]) expect(squeeze(words)).not.toContain(squeeze('1234-5678-9012'))
		// (Its whole text, two values side by side, and a shape's label.)
		expect(result.notes).toEqual(Array(3).fill('Page 1: a text box is left out: its words hold a redacted phrase'))
	}, 60_000)
})
