import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test'
import { PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib'
import type { App } from 'obsidian'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type OxidianPlugin from '../../../main'
import { doc } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { DrawingSession } from '../../drawings/session.svelte'
import { sheetLoading, type Result } from '../../variables/expression'
import { VariablesService } from '../../variables/service'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, UserRect } from '../core/types'
import { PageTexts } from '../render/page-text'
import { appendContent, corpusFile } from '../testing/corpus'
import { arrange } from '../view/canvas-elements'
import type { PdfViewContext } from '../view/extensions'
import type { OpenedPdf } from '../view/opened-pdf.svelte'
import { allShownText } from '../write/file-contents-in-tests'
import { pageText, pageTextsOf, readWithPdfjs, testReencoder, testRenderer } from '../write/pdfjs-in-tests'
import { squeeze } from '../write/redact-check'
import type { CopyKind } from './copy-choices'
import type * as Dialog from './copy-dialog.svelte'

/*
	A print and a copy say what the text boxes show: the way from a PDF view (its values followed by
	`textValuesExtension`) through the dialog as it opens, nothing in it changed, into the finished PDF, read back with PDF.js.
	What the screen shows is drawn by the drawings' own `renderDrawingText`, Obsidian's Markdown renderer standing in as
	writing the text as it is.
*/

/** Debounced calls waiting for their time, which comes only when a test calls `elapse`. */
const waiting = new Set<() => void>()
const elapse = () => [...waiting].forEach((fn) => (waiting.delete(fn), fn()))
/** The notices shown. */
const notices: string[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	loadPdfJs: async () => ({ version: '5.0.0' }),
	debounce: (fn: () => void) => Object.assign(() => void waiting.add(fn), { cancel: () => void waiting.delete(fn), run() {} }),
	Notice: class {
		constructor(text: string) {
			notices.push(text)
		}
	},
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

// The redaction's renderer draws on the tests' canvases, and what would be printed is kept.
const renderer = testRenderer()
const renderPath = join(import.meta.dir, '../write/render.ts')
const realRender = { ...(await import(renderPath)) }
mock.module(renderPath, () => ({ ...realRender, pdfjsRenderer: () => ({ ...renderer, close: async () => {} }) }))
const printPath = join(import.meta.dir, 'print.ts')
const realPrint = { ...(await import(printPath)) }
let written: Uint8Array | undefined
/** How many notices were up when it was printed. */
let noticesAtPrint = 0
mock.module(printPath, () => ({ ...realPrint, printPages: async (bytes: Uint8Array) => void ((written = bytes), (noticesAtPrint = notices.length)) }))

const copyPath = join(import.meta.dir, '../write/copy.ts')
const realCopy = { ...(await import(copyPath)) }
/** What the finished copy's check finds, instead of making one. */
let foundLast: string[] | undefined
const refusedCopy = () => ({ notes: ['No copy was written'], leftOut: [], redactionReport: { check: { passed: true, checks: [{ name: 'nothing-visible', status: 'passed', problems: [] }], unread: [], elsewhere: [] }, finishProblems: foundLast } })
/** The pages the check can't read, instead of looking. */
let unreadNext: number[] | undefined
const unreadCopy = (bytes: unknown) => ({ bytes, notes: [], leftOut: [], redactionReport: { check: { passed: true, checks: [{ name: 'nothing-left-behind', status: 'passed', problems: [] }], notes: [], unread: unreadNext, elsewhere: [] }, finishProblems: [] } })
mock.module(copyPath, () => ({ ...realCopy, buildCopy: async (...args: unknown[]) => (foundLast ? refusedCopy() : unreadNext ? unreadCopy(args[0]) : realCopy.buildCopy(...args)) }))

let runes: CompiledRunes
let dialog: typeof Dialog
beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['copy-dialog'])
	dialog = await runes.load<typeof Dialog>('copy-dialog')
})
afterAll(async () => {
	mock.module('obsidian', () => obsidianStandIns)
	mock.module(watchPath, () => realWatch)
	mock.module(renderPath, () => realRender)
	mock.module(printPath, () => realPrint)
	mock.module(copyPath, () => realCopy)
	runes.remove()
	await renderer.close()
})

const { renderDrawingText } = await import('../../drawings/text')
const { textValuesExtension } = await import('../text-values/extension')
const { saveContext } = await import('../view/save-wiring')

/** Liberation Sans, as Obsidian's PDF.js ships it, and the page's colours: what `copyRuntime` reads of the running app. */
const font = Bun.file(join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf'))
const globals = globalThis as unknown as Record<string, unknown>
const before = { document: globals.document, getComputedStyle: globals.getComputedStyle, window: globals.window }
let fetching: ReturnType<typeof spyOn>
beforeEach(() => {
	globals.document = doc
	globals.window = { setTimeout, clearTimeout, requestAnimationFrame: (draw: () => void) => setTimeout(draw, 0), cancelAnimationFrame: clearTimeout }
	notices.length = 0
	waiting.clear()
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
async function view(annotations: Annotation[], settings: { variables?: boolean; math?: boolean } = {}, own?: { bytes: Uint8Array; texts: PageTexts }) {
	/** What hears that values arrived. */
	let arrived = () => {}
	const app = {
		vault: { getFileByPath: (path: string) => ({ path, extension: 'md' }), cachedRead: async () => '', readBinary: async () => (own?.bytes ?? (await corpusFile('text')).bytes).slice().buffer, getAbstractFileByPath: () => null, createBinary: async (_path: string, bytes: ArrayBuffer) => ((written = new Uint8Array(bytes)), { name: 'Copy.pdf' }) },
		metadataCache: {
			on: () => ({}),
			offref() {},
			getFirstLinkpathDest: (name: string) => (name === 'Budget' ? { path: 'Budget.md', extension: 'md' } : null),
			getFileCache: (file: { path: string }) => ({ frontmatter: file.path === 'Budget.md' ? { variables: { total: 1250 } } : properties })
		},
		workspace: { on: (_name: string, heard: () => void) => ((arrived = heard), {}), offref() {}, getLeaf: () => ({ openFile: async () => {} }) }
	} as unknown as App
	const on = { readingView: true, livePreview: true, typesetAnswers: 'never' }
	const data = { variables: { ...on, enabled: settings.variables ?? true }, math: { ...on, enabled: settings.math ?? true }, pdf: { redactColour: '#000000', redactLabel: '' } }
	const plugin = { app, settings: { data, onChange: () => () => {} } } as unknown as OxidianPlugin
	const companion: Companion = { ...emptyCompanion(), annotations }
	const store = {
		path: 'Paper.pdf.annotations.md',
		companion,
		flush: async () => {},
		texts: own?.texts ?? null,
		change(edit: (companion: Companion) => Companion) {
			this.companion = edit(this.companion)
			return true
		}
	}
	const page = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
	const pdf = { file: { path: 'Paper.pdf', name: 'Paper.pdf' }, store, layer: {}, arrangement: arrange([page as never], 0, { mode: 'column' }, []) } as unknown as OpenedPdf
	const session = { drawing: { version: 1, elements: [] }, values: null, valuesVersion: 0 } as unknown as DrawingSession
	const ctx = { app, plugin, session, pdf, password: null } as unknown as PdfViewContext
	const service = new VariablesService(app)
	textValuesExtension(service).mount!(ctx)
	// The companion's first read.
	await Bun.sleep(0)
	return {
		app,
		service,
		store,
		/** Values have arrived, and the view has worked its texts out again. */
		async arrive() {
			service.invalidate()
			arrived()
			elapse()
			await Bun.sleep(0)
		},
		/** What a text box shows on screen. */
		async screen(id: string): Promise<string> {
			const el = doc.createElement('div')
			const text = (annotations.find((a) => a.id === id) as { text?: string }).text!
			renderDrawingText(app, plugin, service, el, text, id, store.path, session.values)
			await Bun.sleep(0)
			return el.textContent!
		},
		/** One of the dialogs, as it opens. */
		model: (kind: CopyKind) => new dialog.CopyDialogModel(saveContext(ctx)!, kind, () => {}),
		/** What one of the dialogs writes and says when its button is pressed straight away; `notes` are those of a print's notice, or the dialog's. */
		async copy(kind: CopyKind) {
			written = undefined
			notices.length = 0
			const model = new dialog.CopyDialogModel(saveContext(ctx)!, kind, () => {})
			await model.load()
			await model.submit()
			expect(model.error).toBeNull()
			return { bytes: written, notes: kind === 'print' ? notices.slice(0, noticesAtPrint) : (model.outcome?.notes ?? []), failed: model.outcome?.failed ?? [], passed: model.outcome?.passed ?? [] }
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

describe('a copy with redactions', () => {
	/** The account number of the text corpus file, marked from a selection. */
	const redaction = async () => {
		const mark = (await corpusFile('text')).marks.find((m) => m.text === 'Account number 1234-5678-9012')!
		return { id: 'r', type: 'redaction', page: 1, map: 0, rects: [mark.rect], text: '1234-5678-9012' } as Annotation
	}

	test('says the values, and leaves out a text whose worked-out words hold a redacted phrase', async () => {
		const parts = '**$first = "1234-56"** **$last = "78-9012"**'
		const { copy } = await view([
			await redaction(),
			box('set', parts, 580),
			box('whole', 'It was {{account}}', 560),
			box('joined', '{{$first}}{{$last}}', 540),
			box('label', '', 1, { type: 'rectangle', autoSize: undefined, y: 300, w: 200, h: 60, text: 'No. {{account}}' }),
			box('fine', 'By {{author}}', 500)
		])
		const result = await copy('annotated')
		expect(result.failed).toEqual([])
		expect(result.passed).not.toEqual([])
		const text = await read(result.bytes!)
		expect(text).toContain('By Ada')
		for (const words of [text, await allShownText(result.bytes!)]) expect(squeeze(words)).not.toContain(squeeze('1234-5678-9012'))
		// (Its whole text, two halves of it, both side by side, and a shape's label.)
		expect(result.notes).toEqual(['Page 1: a text box (4 of them) is left out: its words repeat a redacted phrase'])
	}, 60_000)

	test('says of a text that isn’t in the copy only that', async () => {
		const mark = { id: 'm', type: 'redaction', page: 1, map: 0, rects: [[60, 440, 300, 480]], text: 'Grey heron' } as Annotation
		const pane = await view([mark, box('a', 'Sum {{Budget:A1}}, {{Budget$total}}', 450, { angle: 90 }), box('label', '', 1, { type: 'rectangle', autoSize: undefined, y: 445, x: 200, w: 60, h: 30, radius: 4, text: '{{Budget$total}}' }), box('label alone', '', 1, { type: 'rectangle', autoSize: undefined, y: 200, w: 200, h: 60, angle: 30, text: 'Grey heron, {{Budget$total}}' }), box('fine', 'By {{author}}', 300)])
		// (A sheet that is still being read when the wait is over.)
		pane.service.cellReader = () => ({ error: sheetLoading })
		await pane.arrive()
		const { bytes, notes } = await pane.copy('annotated')
		expect(await read(bytes!)).toContain('By Ada')
		expect(notes).toEqual(['Page 1: a text box is left out: it’s under or around a mark for redaction', 'Page 1: a shape is left out: it’s under or around a mark for redaction', 'Page 1: a text box is left out: its words repeat a redacted phrase'])
	}, 60_000)
})

test('the dialog says each note once, with what the check couldn’t look for', async () => {
	const { copy } = await view([box('a', 'One', 500, { angle: 30 }), box('b', 'Two', 300, { angle: 30 }), { id: 'r', type: 'redaction', page: 1, map: 0, rects: [[400, 100, 440, 120]], text: 'QX' } as unknown as Annotation])
	const { notes } = await copy('annotated')
	expect(notes).toEqual(['Page 1: a text box is written upright', '"QX" is too short to search the file for; only its marked area was checked'])
})

test('the dialog says of a file name that repeats marked words that it does', async () => {
	const mark = { id: 'r', type: 'redaction', page: 1, map: 0, rects: [[400, 100, 440, 120]], text: 'The lease with Jane Doe' } as unknown as Annotation
	const { model } = await view([mark])
	const says = (kind: 'redacted' | 'annotated' | 'print', name: string) => {
		const asked = model(kind)
		asked.choices.fileName = name
		return asked.nameNote
	}
	expect(says('redacted', 'Lease Jane Doe (redacted).pdf')).toBe('This name repeats words you marked for redaction.')
	expect(says('annotated', 'jane-doe')).not.toBeNull()
	for (const name of ['Lease (redacted)', 'The lease', '']) expect(says('redacted', name)).toBeNull()
	expect(says('print', 'Jane Doe')).toBeNull()
	const without = model('annotated')
	without.choices.fileName = 'Jane Doe'
	without.include('redactions', false)
	expect(without.nameNote).toBeNull()
})

test('the dialog says what a mark on an area does, when one is applied', async () => {
	const mark = (text?: string) => ({ id: 'r', type: 'redaction', page: 1, map: 0, rects: [[400, 100, 440, 120]], ...(text ? { text } : {}) }) as unknown as Annotation
	const area = await view([mark()])
	expect(area.model('redacted').areaNote).toContain('doesn’t look for the same words elsewhere')
	expect(area.model('annotated').areaNote).not.toBeNull()
	expect(area.model('print').areaNote).toBeNull()
	expect((await view([mark('Jane Doe')])).model('redacted').areaNote).toBeNull()
})

test('the dialog says which pages the check couldn’t read', async () => {
	const { model } = await view([box('a', 'One')])
	const asked = model('annotated')
	await asked.load()
	unreadNext = [2]
	await asked.submit().finally(() => (unreadNext = undefined))
	expect(asked.outcome?.path).toBeDefined()
	expect(asked.outcome?.toRead).toEqual([expect.stringMatching(/^Page 2 couldn’t be checked/)])
	expect(asked.outcome?.passed).toEqual(['Nothing left behind in what could be read of the file'])
})

describe('marked words that stand elsewhere too', () => {
	/** A PDF of lines, a page for each list of them, at 12 points from 700 down, 100 apart. */
	const linesPdf = async (...pages: string[][]) => {
		const pdf = await PDFDocument.create()
		const font = await pdf.embedFont(StandardFonts.TimesRoman)
		for (const lines of pages) {
			const page = pdf.addPage([612, 792])
			lines.forEach((text, i) => page.drawText(text, { x: 72, y: 700 - i * 100, size: 12, font }))
		}
		return pdf.save()
	}
	/** A mark on the first line of page 1. */
	const mark = (text = 'Jane Doe', rect = [70, 696, 124, 712]) => ({ id: text, type: 'redaction', page: 1, map: 0, rects: [rect], text }) as unknown as Annotation

	/** The redacted copy's dialog when Save was pressed over such a PDF, with these marks. `texts` is what the view reads of it. */
	const asked = async (bytes: Uint8Array, marks = [mark()], texts?: PageTexts) => {
		const pane = await view(marks, {}, { bytes, texts: texts ?? (await pageTextsOf(bytes)) })
		written = undefined
		const model = pane.model('redacted')
		await model.load()
		await model.submit()
		return { model, store: pane.store, pane }
	}
	const twice = () => linesPdf(['Jane Doe', 'Jane Doe'])
	/** Dark dots of the copy's page 1 in an area. */
	const ink = async (rect: UserRect) => {
		const { data } = await renderer.renderArea(written!, 1, rect)
		return data.filter((value, i) => i % 4 === 0 && value < 128).length
	}

	test('it’s asked before anything is saved', async () => {
		const { model } = await asked(await twice())
		expect([model.phase, model.elsewhere, model.unmarkable, model.outcome, written]).toEqual(['elsewhere', [1], null, null, undefined])
		// (Pressing Save again answers nothing.)
		await model.submit()
		expect([model.phase, written]).toEqual(['elsewhere', undefined])
	})

	test('marked too, the copy is made with those marks', async () => {
		const { model, store } = await asked(await twice())
		await model.markElsewhere()
		expect(store.companion.annotations).toHaveLength(2)
		expect(store.companion.annotations[1]).toMatchObject({ type: 'redaction', page: 1, text: 'Jane Doe', color: '#000000' })
		expect([model.phase, model.marks, model.outcome?.toRead]).toEqual(['done', 2, []])
		expect(model.outcome?.passed).toContain('Nothing left behind in the file')
		expect(written).toBeDefined()
	})

	test('within a long line, the mark is over their letters', async () => {
		const line = 'The following witnesses were heard on Monday morning: Jane Doe, Bill Hill, Jill Little.'
		const { model } = await asked(await linesPdf(['Jane Doe', line]))
		await model.markElsewhere()
		expect([model.phase, model.outcome?.toRead]).toEqual(['done', []])
		const font = await (await PDFDocument.create()).embedFont(StandardFonts.TimesRoman)
		const [from, to] = ['Jane Doe', ','].map((words) => 72 + font.widthOfTextAtSize(line.slice(0, line.indexOf(words)), 12))
		// (All dark there: the mark's box. Beside it the line goes on as it was.)
		const { data } = await renderer.renderArea(written!, 1, [from, 599, to, 608])
		expect(data.every((value, i) => i % 4 > 2 || value < 40)).toBe(true)
		expect(await ink([72, 596, from - 4, 612])).toBeGreaterThan(200)
	})

	test('only the words asked about are marked: none too short to compare', async () => {
		const { model, store } = await asked(await linesPdf(['Jane Doe', 'Sex: M', 'Jane Doe'], ['The committee met on Monday morning.']), [mark(), mark('M', [97, 597, 110, 612])])
		expect(model.elsewhere).toEqual([1])
		await model.markElsewhere()
		expect([model.phase, store.companion.annotations.map((a) => (a as { text?: string }).text)]).toEqual(['done', ['Jane Doe', 'M', 'Jane Doe']])
	})

	test('saved as it is, the result says so once more', async () => {
		const { model, store } = await asked(await twice())
		await model.saveAsItIs()
		expect(written).toBeDefined()
		expect(store.companion.annotations).toHaveLength(1)
		expect(model.outcome?.toRead).toEqual([expect.stringMatching(/^Page 1 shows words you marked in another place too/)])
		expect(model.outcome?.passed).toEqual(['Nothing visible under a mark', 'Nothing hidden under a mark'])
	})

	test('words a search doesn’t find there are marked by the letters drawn', async () => {
		const { model, store } = await asked(await linesPdf(['Jane Doe', 'J a n e D o e']))
		expect([model.phase, model.elsewhere, model.unmarkable]).toEqual(['elsewhere', [1], null])
		await model.markElsewhere()
		expect([model.phase, model.outcome?.toRead, store.companion.annotations.length]).toEqual(['done', [], 2])
		expect(store.companion.annotations[1]).toMatchObject({ type: 'redaction', page: 1, text: 'Jane Doe' })
	})

	test('where nobody can tell their place, it says so at once, and marks nothing', async () => {
		const pdf = await PDFDocument.load(await linesPdf(['Jane Doe']))
		const page = pdf.addPage([612, 792])
		const { context } = pdf
		const font = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier' })
		const tile = context.register(context.stream('BT /F 10 Tf 0 5 Td (Jane Doe) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 60, 20], XStep: 60, YStep: 20, Resources: { Font: { F: font } } }))
		page.node.set(PDFName.of('Resources'), context.obj({ Pattern: { P: tile } }))
		page.node.set(PDFName.of('Contents'), context.register(context.stream('/Pattern cs /P scn 100 100 200 200 re f')))
		const mine = await asked(await pdf.save())
		// (On a page without marks the finished copy still has them as text, and is refused.)
		expect([mine.model.phase, mine.model.outcome?.path, written]).toEqual(['done', undefined, undefined])
		const both = await asked(await pdf.save(), [mark(), { ...mark(), id: 'other', page: 2, rects: [[500, 700, 510, 710]], text: undefined } as unknown as Annotation])
		expect([both.model.phase, both.model.elsewhere]).toEqual(['elsewhere', [2]])
		expect(both.model.unmarkable).toStartWith('They can’t be marked from here')
		await both.model.markElsewhere()
		expect([both.model.phase, written, both.store.companion.annotations.length]).toEqual(['elsewhere', undefined, 2])
	})

	test('words recognised in a picture are asked about as well, and the page is one to read', async () => {
		const typed = await twice()
		const { width, height, data } = await renderer.renderPage(typed, 1, 100)
		const grey = new Uint8Array(data.filter((_, i) => i % 4 === 0))
		const photo = await (await testReencoder())({ kind: 'pixels', width, height, components: 1, bytes: grey } as never, { width, height, quality: 0.9 })
		const scan = await PDFDocument.create()
		scan.addPage([612, 792]).drawImage(await scan.embedJpg(photo!), { x: 0, y: 0, width: 612, height: 792 })
		const [page] = await (await pageTextsOf(typed)).pages()
		const { model } = await asked(await scan.save(), [mark()], new PageTexts(1, async () => ({ ...page, recognised: true })))
		expect([model.phase, model.elsewhere, written]).toEqual(['elsewhere', [1], undefined])
		await model.markElsewhere()
		expect([model.phase, model.outcome?.toRead]).toEqual(['done', [expect.stringMatching(/^On page 1, words may be in a picture/)]])
		expect(model.outcome?.passed).toContain('Nothing left behind in what could be read of the file')
	})

	test('so is a page without words that something is drawn on; with no words marked, nothing is said of it', async () => {
		const pdf = await PDFDocument.load(await linesPdf(['Jane Doe']))
		pdf.addPage([612, 792]).drawCircle({ x: 300, y: 300, size: 40 })
		const bytes = await pdf.save()
		const says = async (marks: Annotation[]) => (await asked(bytes, marks)).model.outcome?.toRead
		expect(await says([mark()])).toEqual([expect.stringMatching(/^On page 2, words may be in a picture or drawn as shapes/)])
		expect(await says([{ ...mark(), text: undefined } as Annotation])).toEqual([])
	})

	test('words the pane reads that the copy doesn’t have are not asked about', async () => {
		const [page] = await (await pageTextsOf(await twice())).pages()
		// (A layer that is hidden: its words are in the page's text, and nothing draws them.)
		const { model } = await asked(await linesPdf(['Jane Doe', 'Quarterly']), [mark()], new PageTexts(1, async () => page))
		expect([model.phase, model.outcome?.toRead]).toEqual(['done', []])
	})

	test('when the pane can’t tell its text any more, the copy is saved, and is one to read', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const { model } = await asked(await linesPdf(['Jane Doe']), [mark()], new PageTexts(1, () => Promise.reject(new Error('Closed'))))
		expect([model.phase, !!written, model.outcome?.toRead]).toEqual(['done', true, [expect.stringMatching(/^The pages’ text couldn’t be searched/)]])
		expect(logged).toHaveBeenCalledTimes(1)
		logged.mockRestore()
	})

	test('marks that can’t be made leave the question open, with Cancel first', async () => {
		const refused = await asked(await twice())
		refused.store.change = () => false
		await refused.model.markElsewhere()
		expect([refused.model.phase, refused.model.unmarkable, written]).toEqual(['elsewhere', 'The annotations can’t be changed right now.', undefined])

		const changed = await asked(await twice())
		changed.store.companion = { ...changed.store.companion, header: { ...changed.store.companion.header, pageMap: 7 } }
		await changed.model.markElsewhere()
		expect([changed.model.phase, changed.model.unmarkable, changed.store.companion.annotations.length]).toEqual(['elsewhere', expect.stringMatching(/pages changed meanwhile/), 1])
	})

	test('a copy that can’t be written is said not to be, and can be tried again', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const { model, pane } = await asked(await twice())
		const { vault } = pane.app
		const create = vault.createBinary
		vault.createBinary = () => Promise.reject(new Error('Disk full'))
		await model.saveAsItIs()
		expect([model.phase, model.error, model.outcome]).toEqual(['asking', 'The copy couldn’t be made: Disk full', null])
		vault.createBinary = create
		await model.submit()
		expect(model.phase).toBe('elsewhere')
		logged.mockRestore()
	})

	test('a dialog closed before the question tells it in a notice', async () => {
		const bytes = await twice()
		const { model } = await view([mark()], {}, { bytes, texts: await pageTextsOf(bytes) })
		written = undefined
		notices.length = 0
		const closed = model('redacted')
		await closed.load()
		const saving = closed.submit()
		closed.dispose()
		await saving
		expect([written, notices]).toEqual([undefined, ['No copy was made: the words you marked also stand unmarked on page 1. Save it again to choose what happens there.']])
		// (So is what goes wrong.)
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		notices.length = 0
		const failing = await view([mark()], {}, { bytes, texts: await pageTextsOf(bytes) })
		const late = failing.model('redacted')
		await late.load()
		failing.store.flush = () => Promise.reject(new Error('Disk full'))
		late.dispose()
		await late.submit()
		expect(notices).toEqual(['The copy couldn’t be made: Disk full'])
		logged.mockRestore()
	})
})

test('where marks aren’t applied, the dialog says so', async () => {
	const { model } = await view([{ id: 'r', type: 'redaction', page: 1, map: 0, rects: [[400, 100, 440, 120]], text: 'Jane Doe' } as unknown as Annotation])
	expect(model('print').unappliedNote).toBe('Your redaction mark isn’t applied: what it covers can be read on paper. To print without it, save a redacted copy and print that.')
	expect([model('redacted').unappliedNote, model('annotated').unappliedNote]).toEqual([null, null])
	const without = model('annotated')
	without.include('redactions', false)
	expect(without.unappliedNote).toBe('Your redaction mark isn’t applied: what it covers can be read in the copy.')
	expect((await view([box('a', 'One')])).model('print').unappliedNote).toBeNull()
})

test('a copy that fails its last check is said to have failed it', async () => {
	const { copy } = await view([box('a', 'By {{author}}')])
	foundLast = ['Page 1: something']
	const { bytes, failed, notes } = await copy('annotated').finally(() => (foundLast = undefined))
	expect(bytes).toBeUndefined()
	expect(failed).toEqual([{ title: 'The finished copy', problems: ['Page 1: something'] }])
	expect(notes).toEqual(['No copy was written'])
})

describe('values that aren’t ready when a copy is made', () => {
	/** A view with a text that reads a cell of the note `Budget`, whose answer a test sets (and tells of with `arrive`). */
	const reading = async (text: string, first: Result) => {
		const pane = await view([box('a', text)])
		const cell = { answer: first }
		pane.service.cellReader = () => cell.answer
		await pane.arrive()
		return { ...pane, cell }
	}
	const missing = 'Look at page 1 of the copy: a value in a text there wasn’t ready yet, so it’s missing. Try again in a little while.'

	test('a sheet that is read for the first time is waited for, also by a text the screen never drew', async () => {
		const { copy, cell } = await reading('Sum {{Budget:A1}} kr', { error: sheetLoading })
		setTimeout(() => (cell.answer = { value: 7 }), 250)
		const { bytes, notes } = await copy('print')
		expect(await read(bytes!)).toContain('Sum 7 kr')
		expect(notes).toEqual([])
	})

	test('so is an answer, which is worked out again once the sheet is read', async () => {
		const { copy, cell, arrive } = await reading('Budget:A1 * 2 =', { error: sheetLoading })
		setTimeout(() => {
			cell.answer = { value: 7 }
			void arrive()
		}, 250)
		expect(await read((await copy('print')).bytes!)).toContain('* 2 = 14')
	})

	for (const [what, answer] of [
		['a sheet', { error: sheetLoading }],
		['a maths job', { error: 'Working', job: { key: 'k', state: 'working' } }]
	] as [string, Result][]) {
		test(`${what} that takes too long isn't: the copy says on which page, a print before it prints`, async () => {
			const { copy } = await reading('Sum {{Budget:A1}} kr', answer)
			// (A second passes each time the clock is looked at.)
			let clock = 0
			const passing = spyOn(performance, 'now').mockImplementation(() => (clock += 1000))
			try {
				expect((await copy('annotated')).notes).toEqual([missing])
				expect((await copy('print')).notes.join()).toContain(missing)
			} finally {
				passing.mockRestore()
			}
		})
	}

	test('an answer that gave up isn’t waited for, and is said', async () => {
		const { copy } = await reading('Sum {{Budget:A1}} kr', { error: 'Gave up', job: { key: 'k', state: 'gave-up' } } as Result)
		const start = performance.now()
		expect((await copy('annotated')).notes).toEqual([missing])
		expect(performance.now() - start).toBeLessThan(3000)
	})

	test('a value that failed for good is neither waited for nor said, and shows once it is there', async () => {
		const { copy, screen, cell } = await reading('Sum {{Budget:A1}} kr', { error: 'No such note' })
		expect(await screen('a')).toBe('Sum {{Budget:A1}} kr')
		const { bytes, notes } = await copy('print')
		expect(await read(bytes!)).toContain('Sum {{Budget:A1}} kr')
		expect(notes).toEqual([])
		cell.answer = { value: 7 }
		expect(await screen('a')).toBe('Sum 7 kr')
		expect(await read((await copy('print')).bytes!)).toContain('Sum 7 kr')
	})
})

describe('a saved copy with values from other notes', () => {
	const says = 'The copy holds values from other notes, for anyone who opens it to read.'
	const notesOf = async (kind: CopyKind, ...texts: string[]) => (await (await view(texts.map((text, i) => box(`t${i}`, text, 600 - 30 * i)))).copy(kind)).notes

	test('says so, whichever way the value came', async () => {
		for (const texts of [['{{Budget$total}}'], ['{{Budget$total}} * 2 ='], ['{{={{Budget$total}} + 1}}'], ['**$sum = {{Budget$total}}**', 'So {{$sum}}'], ['**$sum = {{Budget$total}}**', '$sum * 2 =']]) {
			expect([texts, await notesOf('annotated', ...texts)]).toEqual([texts, [says]])
		}
	}, 30_000)

	test('says nothing for the PDF’s own values or one that isn’t there, nor on paper', async () => {
		expect(await notesOf('annotated', 'By {{author}}, 6 * 7 =', '{{Budget$nothing}}', '**$price = 40**', '{{$price}}')).toEqual([])
		expect(await notesOf('print', '{{Budget$total}}')).toEqual([])
	})
})

describe('what is asked about, or named', () => {
	const hex = (text: string) => [...Array(text.length)].map((_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('')
	const mark = (text: string, rect: UserRect) => ({ id: 'first', type: 'redaction', page: 1, map: 0, rects: [rect], text }) as unknown as Annotation
	/** The redacted copy's dialog when Save was pressed over pages of this content. */
	const asked = async (marks: Annotation[], ...pages: { content: string; resources: (pdf: PDFDocument) => object }[]) => {
		const pdf = await PDFDocument.create()
		for (const { content, resources } of pages) {
			const page = pdf.addPage([612, 792])
			page.node.set(PDFName.of('Resources'), pdf.context.obj(resources(pdf) as never))
			appendContent(page, content)
		}
		const bytes = await pdf.save()
		const pane = await view(marks, {}, { bytes, texts: await pageTextsOf(bytes) })
		written = undefined
		const model = pane.model('redacted')
		await model.load()
		await model.submit()
		return model
	}
	const font = (more: object = {}) => ({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', ...more })

	test('words read from the right that PDF.js places elsewhere than they are drawn', async () => {
		// (Letters with points, a glyph each: PDF.js counts them as nothing wide, so what follows them is placed too far left.)
		const says = [...'אבגדהוזחטיכל ', 'ב\u05bc', 'ש\u05c1', 'נ\u05b8']
		const map = `1 begincodespacerange <00> <ff> endcodespacerange ${says.length} beginbfchar ${says.map((text, code) => `<${(0x41 + code).toString(16)}> <${hex(text)}>`).join(' ')} endbfchar`
		const model = await asked([mark('והדזגבא', [70, 696, 134, 713])], {
			content: 'BT /F 12 Tf 72 700 Td (ABCGDEF) Tj ET BT /F 12 Tf 72 600 Td (HNIOJPKHNIOJPKNHNIOHMABCGDEFMGH) Tj ET',
			resources: ({ context }) => ({ Font: { F: context.obj(font({ Encoding: undefined, ToUnicode: context.register(context.stream(map)) }) as never) } })
		})
		expect([model.phase, model.outcome?.passed]).toEqual(['elsewhere', undefined])
	}, 30_000)

	test('a number in groups right behind its letters', async () => {
		const model = await asked([mark('12345678', [70, 696, 120, 713])], {
			content: 'BT /F 10 Tf 72 700 Td (12345678) Tj ET BT /F 10 Tf 72 600 Td (Invoice from DK12 34 56 78, paid) Tj ET',
			resources: ({ context }) => ({ Font: { F: context.obj(font() as never) } })
		})
		expect([model.phase, model.outcome?.passed]).toEqual(['elsewhere', undefined])
	}, 30_000)

	test('a page that is all picture, painted as a pattern, is one to read', async () => {
		const model = await asked([mark('Jane Doe', [70, 696, 134, 713])], {
			content: 'BT /F 12 Tf 72 700 Td (Jane Doe) Tj ET',
			resources: ({ context }) => ({ Font: { F: context.obj(font() as never) } })
		}, {
			content: '/Pattern cs /P scn 0 0 612 792 re f',
			resources: ({ context }) => ({ Pattern: { P: context.register(context.stream('612 0 0 792 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 612, 792], XStep: 612, YStep: 792, Resources: {} } as never)) } })
		})
		expect(model.outcome?.toRead).toEqual([expect.stringMatching(/^On page 2, words may be in a picture/)])
	}, 30_000)
})
