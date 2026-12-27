import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import type { App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { doc, installDomGlobals } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { sheetLoading, type Result } from '../../variables/expression'
import { VariablesService } from '../../variables/service'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation } from '../core/types'
import type { PdfDocument } from '../render/pdfjs-types'

/*
	An embedded PDF says what its text boxes and shape labels show, as the PDF view does (`text-values/`): the whole way
	from the companion note in the vault through `PdfEmbeds` to the marks over the embed's page. Obsidian's app and the
	PDF's pages are stood in for; the values are Variables' own.
*/

/** Debounced calls waiting for their time, which comes only when a test calls `elapse`. */
const waiting = new Set<() => void>()
const elapse = () => [...waiting].forEach((fn) => (waiting.delete(fn), fn()))
class File {
	extension: string
	stat = { mtime: 1, size: 1 }
	constructor(readonly path: string) {
		this.extension = path.split('.').pop()!
	}
}
/** Obsidian's `Component`, taking back what it registered when it's unloaded. */
class Component {
	#cleanups: (() => void)[] = []
	register(cleanup: () => void) {
		this.#cleanups.push(cleanup)
	}
	registerDomEvent() {}
	load() {
		this.onload()
	}
	unload() {
		this.onunload()
		for (const cleanup of this.#cleanups.splice(0)) cleanup()
	}
	onload() {}
	onunload() {}
}
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Component,
	Platform: { isMobile: false },
	TFile: File,
	debounce: (fn: () => void) => Object.assign(() => void waiting.add(fn), { cancel: () => void waiting.delete(fn), run() {} })
}))
const { PdfEmbed } = await import('./pdf-embed')
const { mountPdfPart, setPdfPartService } = await import('./part')
const { PagePicture } = await import('./picture')
const { PdfEmbeds } = await import('./service')
const { EmbedValues } = await import('../text-values/embeds')

const globals = globalThis as Record<string, unknown>
const before = { ResizeObserver: globals.ResizeObserver, IntersectionObserver: globals.IntersectionObserver, window: globals.window }
beforeAll(() => {
	installDomGlobals()
	globals.window ??= globalThis
	const observer = class {
		observe() {}
		disconnect() {}
	}
	globals.ResizeObserver = observer
	// (Every page of a scrolling box is near its view.)
	globals.IntersectionObserver = class {
		constructor(private report: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
		observe(target: Element) {
			this.report([{ target, isIntersecting: true }])
		}
		disconnect() {}
	}
})
afterAll(() => {
	for (const [name, value] of Object.entries(before)) {
		if (value === undefined) delete globals[name]
		else globals[name] = value
	}
	setPdfPartService(null)
	mock.module('obsidian', () => obsidianStandIns)
})
beforeEach(() => waiting.clear())

/** Lets the readings settle: the companion's, the pages', the embed's. */
const settle = () => Bun.sleep(5)

/** A text box; each further down its page than the last by its `y` (which counts up from the page's foot). */
const box = (id: string, text: string, y = 500, more: object = {}) => ({ id, type: 'text', page: 1, map: 0, x: 72, y, w: 200, h: 20, text, ...more }) as unknown as Annotation
const label = (id: string, text: string, y = 500) => box(id, text, y, { type: 'rectangle', h: 60 })

const companionPath = 'Paper.pdf.annotations.md'

/** A vault holding `Paper.pdf` of three pages (turned by `rotate`) with these annotations, and the embeds of it a test makes. */
function vault(annotations: Annotation[], settings: { variables?: boolean; math?: boolean; rotate?: number } = {}) {
	/** What hears each of the app's events, by its name. */
	const heard = new Map<string, Set<(...given: unknown[]) => void>>()
	const refs = new Map<object, () => void>()
	const on = (name: string, listener: (...given: unknown[]) => void) => {
		const listeners = heard.get(name) ?? new Set()
		heard.set(name, listeners.add(listener))
		const ref = {}
		refs.set(ref, () => listeners.delete(listener))
		return ref
	}
	const events = { on, offref: (ref: object) => refs.get(ref)?.() }
	const tell = (name: string, ...given: unknown[]) => [...(heard.get(name) ?? [])].forEach((listener) => listener(...given))
	const noteOf = (now: Annotation[], author = 'Ada') => writeCompanionNote(`---\nauthor: ${author}\n---\n`, { ...emptyCompanion(), annotations: now }, 'Paper.pdf')
	const notes: Record<string, string> = { [companionPath]: noteOf(annotations) }
	const files = new Map([companionPath, 'Paper.pdf', 'Budget.md'].map((path) => [path, new File(path)]))
	const properties: Record<string, Record<string, unknown>> = { [companionPath]: { author: 'Ada' }, 'Budget.md': { variables: { total: 1250 } } }
	const app = {
		vault: { ...events, getFileByPath: (path: string) => files.get(path) ?? null, getFiles: () => [...files.values()], cachedRead: async (file: File) => notes[file.path] ?? '' },
		metadataCache: {
			...events,
			getFirstLinkpathDest: (name: string) => files.get(name) ?? files.get(`${name}.md`) ?? null,
			getFileCache: (file: File) => ({ frontmatter: properties[file.path] })
		},
		workspace: events,
		loadLocalStorage: () => null
	} as unknown as App
	const show = { readingView: true, livePreview: true, typesetAnswers: 'never' }
	const settingsHeard = new Set<() => void>()
	const data = {
		variables: { ...show, enabled: settings.variables ?? true },
		math: { ...show, enabled: settings.math ?? true },
		pdf: { enabled: true, darkMode: 'theme', lightMode: 'original', keepPictures: false, embedLayers: { region: 'text,shapes', page: 'text,shapes', range: 'text,shapes', whole: 'text,shapes' } }
	}
	const onChange = (listener: () => void) => (settingsHeard.add(listener), () => void settingsHeard.delete(listener))
	const plugin = { app, register() {}, registerEvent() {}, settings: { data, onChange } } as unknown as OxidianPlugin
	const service = new VariablesService(app)
	const embeds = new PdfEmbeds(plugin)
	embeds.values = new EmbedValues(plugin, service)
	const page = (n: number) => ({ pageNumber: n, rotate: settings.rotate ?? 0, view: [0, 0, 612, 792] })
	const pdf = { numPages: 3, getPage: async (n: number) => page(n) } as unknown as PdfDocument
	embeds.open = async () => ({ lib: { OPS: {} } as never, doc: pdf, key: 'k', release() {} })
	/** The words of the text boxes and labels over a picture, as shown. */
	const texts = (el: HTMLElement) => [...el.querySelectorAll('.oxidian-pdf-embed-text')].map((div) => div.textContent)
	return {
		app,
		tell,
		service,
		embeds,
		data,
		pdf,
		properties,
		/** `![[Paper.pdf…]]` in a note. */
		async embed(subpath = '#page=1') {
			const containerEl = doc.body.appendChild(doc.createElement('div'))
			const made = new PdfEmbed(embeds, { containerEl, sourcePath: 'Note.md', linktext: `Paper.pdf${subpath}` } as never, files.get('Paper.pdf') as never, subpath)
			made.load()
			await made.loadFile()
			await settle()
			return { containerEl, texts: () => texts(containerEl), marks: () => containerEl.querySelector('.oxidian-pdf-embed-marks'), remove: () => made.unload() }
		},
		/** The PDF in a drawing or a spreadsheet. */
		async part(link = '[[Paper.pdf#page=1]]') {
			setPdfPartService(embeds)
			const el = doc.body.appendChild(doc.createElement('div'))
			const made = mountPdfPart(el, link, 'Note.md', { label: 'Paper' })
			await settle()
			return { texts: () => texts(el), remove: () => made.destroy() }
		},
		/**
		 * The companion note is written with other annotations (or its author's name), as a view or sync writes it.
		 * @param read - whether Obsidian has read its properties by then; without it they stay as they were
		 */
		async write(now: Annotation[], author = 'Ada', read = true) {
			if (read) properties[companionPath] = { author }
			notes[companionPath] = noteOf(now, author)
			const file = files.get(companionPath)!
			file.stat = { mtime: file.stat.mtime + 1, size: notes[companionPath].length }
			tell('modify', file)
			await settle()
		},
		/** A note's metadata changed, and the wait after it passed. */
		async noteChanged(path: string) {
			service.invalidate()
			tell('changed', files.get(path))
			elapse()
			await settle()
		},
		/** Values arrived that weren't ready, and the wait after it passed. */
		async arrive() {
			service.invalidate()
			tell('oxidian:values-arrived')
			elapse()
			await settle()
		},
		settingsChanged: async () => (settingsHeard.forEach((listener) => listener()), elapse(), await settle()),
		/** How many listeners hear the app and the settings. */
		listening: () => [...heard.values()].reduce((sum, listeners) => sum + listeners.size, 0) + settingsHeard.size
	}
}

const typed = [box('a', 'By {{author}}', 700), box('set', '**$price = 40**', 650), box('b', 'Price: {{$price}} kr', 600), box('c', '$price * 2 =', 550), box('d', '{{=SUM(1, 2)}}', 500), label('e', 'Total {{Budget$total}}, 6 * 7 =', 400)]
const shown = ['By Ada', '**$price = 40**', 'Price: 40 kr', '$price * 2 = 80', '3', 'Total 1250, 6 * 7 = 42']

describe('an embedded PDF shows the values of its text boxes and shape labels', () => {
	test('a turned box turns about the middle of its value’s lines, once they are on screen', async () => {
		const observers: { tell(): void; seen: Element[] }[] = []
		const { ResizeObserver: before } = globals
		globals.ResizeObserver = class {
			seen: Element[] = []
			constructor(private report: (entries: { target: Element }[]) => void) {
				observers.push(this)
			}
			observe = (target: Element) => void this.seen.push(target)
			disconnect = () => void (this.seen = [])
			tell = () => this.report(this.seen.map((target) => ({ target })))
		}
		try {
			const { embed, write } = vault([box('a', 'By {{author}}', 500, { angle: 90 }), box('b', 'As typed', 400, { angle: 90 })])
			const { containerEl } = await embed()
			const shown = containerEl.querySelector('.oxidian-pdf-embed-text')!
			const turned = () => shown.closest('g')!.getAttribute('transform')
			expect(turned()).toBe('rotate(90 172 282)')
			// (Three lines, where one was typed.)
			Object.defineProperties(shown, { offsetWidth: { value: 200 }, offsetHeight: { value: 84 } })
			const hearing = observers.find(({ seen }) => seen.includes(shown))!
			expect(hearing.seen).toEqual([shown])
			hearing.tell()
			expect(turned()).toBe('rotate(90 172 314)')
			await write([box('b', 'As typed')])
			expect(hearing.seen).toEqual([])
		} finally {
			globals.ResizeObserver = before
		}
	})

	test('a page, a region, a whole PDF, and a part of it in a drawing or a spreadsheet', async () => {
		const { embed, part } = vault(typed)
		for (const subpath of ['#page=1', '#page=1&rect=0,0,612,792', '#page=1-2', '']) expect([subpath, (await embed(subpath)).texts()]).toEqual([subpath, shown])
		expect((await part()).texts()).toEqual(shown)
	})

	test('errors as the view shows them, and Markdown as typed', async () => {
		const { embed } = vault([box('a', 'See **{{nothing}}**', 600), box('b', 'So $nope + 1 =', 500), box('c', 'just = words', 400)])
		expect((await embed()).texts()).toEqual(['See **{{nothing}}**', 'So $nope + 1 = ?', 'just = words'])
	})

	test('a value given in a box on another page, in the pages’ order', async () => {
		const { embed } = vault([box('set', '$x = 4', 100), box('read', '{{$x}}', 700, { page: 2 }), box('later', '$y = 5', 700, { page: 3 }), box('early', '{{$y}}', 100, { page: 2 })])
		expect((await embed('#page=2')).texts()).toEqual(['4', '{{$y}}'])
	})

	test('a turned page is read as it is shown, from its top', async () => {
		const { embed } = vault([box('set', '$x = 4', 100), box('read', '{{$x}}', 700)], { rotate: 180 })
		expect((await embed()).texts()).toEqual(['$x = 4', '4'])
	})

	test('with variables or maths switched off, as typed; switched on while it is open, their values', async () => {
		const { embed, data, settingsChanged } = vault([box('a', '{{author}} 1 + 1 =')], { variables: false, math: false })
		const { texts } = await embed()
		expect(texts()).toEqual(['{{author}} 1 + 1 ='])
		data.variables.enabled = true
		await settingsChanged()
		expect(texts()).toEqual(['Ada 1 + 1 ='])
		data.math.enabled = true
		await settingsChanged()
		expect(texts()).toEqual(['Ada 1 + 1 = 2'])
	})
})

describe('values that aren’t ready, or change', () => {
	/** A vault whose `{{Budget:A1}}` answers what a test sets. */
	const withCell = (first: Result, annotations = [box('a', 'Sum {{Budget:A1}} kr')]) => {
		const made = vault(annotations)
		const cell = { answer: first }
		made.service.cellReader = () => cell.answer
		return { ...made, cell }
	}

	test('a sheet still read holds nothing up, and its value comes by itself, in every embed', async () => {
		const { embed, cell, arrive } = withCell({ error: sheetLoading })
		const embeds = [await embed(), await embed('#page=1-3')]
		for (const { texts } of embeds) expect(texts()).toEqual(['Sum {{Budget:A1}} kr'])
		cell.answer = { value: 7 }
		// (One drawn between the answer's coming and its being told leaves the others none the less right.)
		embeds.push(await embed())
		await arrive()
		for (const { texts } of embeds) expect(texts()).toEqual(['Sum 7 kr'])
	})

	test('a part in a drawing or a spreadsheet shows it too, with no other embed of the PDF', async () => {
		const { part, cell, arrive } = withCell({ error: sheetLoading })
		const { texts } = await part()
		expect(texts()).toEqual(['Sum {{Budget:A1}} kr'])
		cell.answer = { value: 7 }
		await arrive()
		expect(texts()).toEqual(['Sum 7 kr'])
	})

	test('a maths answer says it is worked out, that it gave up, then its value', async () => {
		const job = (state: string) => ({ error: 'Not yet', job: { key: 'k', state } }) as Result
		const { embed, cell, arrive } = withCell(job('working'))
		const { texts } = await embed()
		expect(texts()).toEqual(['Sum working… kr'])
		cell.answer = job('gave-up')
		await arrive()
		expect(texts()).toEqual(['Sum gave up kr'])
		cell.answer = { value: 7 }
		await arrive()
		expect(texts()).toEqual(['Sum 7 kr'])
	})

	test('one that never comes is not asked for again and again', async () => {
		const { embed, service } = withCell({ error: sheetLoading })
		await embed()
		const asked = spyOn(service, 'evaluate')
		await Bun.sleep(400)
		expect([asked.mock.calls.length, waiting.size]).toEqual([0, 0])
	})

	test('another note’s value and the PDF’s own property are followed', async () => {
		const boxes = [box('a', '{{Budget$total}}', 600), box('b', '{{author}}', 500)]
		const { embed, properties, write, noteChanged } = vault(boxes)
		const { texts } = await embed()
		properties['Budget.md'] = { variables: { total: 9 } }
		await noteChanged('Budget.md')
		expect(texts()).toEqual(['9', 'Ada'])
		await write(boxes, 'Grace')
		await noteChanged(companionPath)
		expect(texts()).toEqual(['9', 'Grace'])
	})

	test('properties that come with the first text reading them are read once Obsidian has them', async () => {
		for (const before of [undefined, 'Ada']) {
			const { embed, properties, write, noteChanged } = vault([box('a', 'Plain words')])
			properties[companionPath] = before ? { author: before } : {}
			const { texts, marks } = await embed()
			const now = [box('a', 'By {{author}}')]
			await write(now, 'Grace', false)
			expect(texts()).toEqual([before ? `By ${before}` : 'By {{author}}'])
			properties[companionPath] = { author: 'Grace' }
			await noteChanged(companionPath)
			expect(texts()).toEqual(['By Grace'])
			// (Saved again with the same properties and words: nothing is drawn again.)
			const drawn = marks()
			await noteChanged(companionPath)
			expect(marks()).toBe(drawn)
		}
	})

	test('a text changed in the PDF shows its new value at once, with nothing worked out from a wait', async () => {
		const reads = box('c', '{{$x}}', 400)
		const { embed, write } = vault([box('a', '$x = 1', 600), box('b', '{{$x}}', 500), reads])
		const { texts } = await embed()
		expect(texts()).toEqual(['$x = 1', '1', '1'])
		const drawn = spyOn(PagePicture.prototype, 'setMarks')
		await write([box('a', '$x = 2', 600), box('b', '{{$x}} and $x + 1 =', 500), reads])
		expect(drawn).toHaveBeenCalledTimes(1)
		drawn.mockRestore()
		expect(texts()).toEqual(['$x = 2', '2 and $x + 1 = 3', '2'])
		expect(waiting.size).toBe(0)
	})

	test('a changed text is as typed, never with another text’s values, while a page that has text now is still read', async () => {
		const { embed, write, pdf } = vault([box('a', '{{author}} {{Budget$total}}')])
		const { texts } = await embed()
		const { getPage } = pdf
		let read = () => {}
		pdf.getPage = (page) => new Promise((resolve) => (read = () => resolve(getPage(page))))
		await write([box('a', 'Sum {{Budget$total}} by {{author}}'), box('new', 'words', 500, { page: 2 })])
		expect(texts()).toEqual(['Sum {{Budget$total}} by {{author}}'])
		read()
		await settle()
		expect(texts()).toEqual(['Sum 1250 by Ada'])
	})

	test('a note changing that says nothing else here leaves the marks as drawn', async () => {
		const { embed, noteChanged } = vault([box('a', '{{Budget$total}}')])
		const { marks } = await embed()
		const drawn = marks()
		await noteChanged('Budget.md')
		expect(marks()).toBe(drawn)
	})
})

describe('what it costs', () => {
	test('many embeds and pages work the values out once, and again once for a change', async () => {
		const { embed, part, service, noteChanged } = vault([...typed, box('p2', '{{author}}', 500, { page: 2 })])
		const worked = spyOn(service, 'evaluate')
		for (const subpath of ['#page=1', '#page=2', '', '']) await embed(subpath)
		await part()
		expect(worked).toHaveBeenCalledTimes(1)
		await noteChanged('Budget.md')
		expect(worked).toHaveBeenCalledTimes(2)
	})

	test('without a value in it, or in the part shown, nothing is read, worked out or listened to', async () => {
		const made = vault([box('a', 'Plain words'), box('b', '{{author}}', 500, { page: 3 })])
		const [worked, read, page] = [spyOn(made.service, 'evaluate'), spyOn(made.app.vault, 'cachedRead'), spyOn(made.pdf, 'getPage')]
		const idle = made.listening()
		expect((await made.embed()).texts()).toEqual(['Plain words'])
		// (The annotations are read, and the page shown.)
		expect([worked, read, page].map((spy) => spy.mock.calls.length)).toEqual([0, 1, 1])
		expect(made.listening()).toBe(idle)
	})

	test('nothing listens once the last embed is gone, nor once the PDF holds no value any more', async () => {
		const { embed, part, listening, write, arrive, service, tell } = vault([box('a', '{{author}}')])
		const idle = listening()
		const embeds = [await embed(), await embed(), await part()]
		expect(listening()).toBeGreaterThan(idle)
		embeds[0].remove()
		expect(embeds[1].texts()).toEqual(['Ada'])
		embeds[1].remove()
		expect(listening()).toBeGreaterThan(idle)
		embeds[2].remove()
		expect(listening()).toBe(idle)

		const last = await embed()
		await write([box('a', 'Ada herself')])
		expect(last.texts()).toEqual(['Ada herself'])
		expect(listening()).toBe(idle)
		await write([box('a', '{{author}}')])
		expect(last.texts()).toEqual(['Ada'])
		// (Taken out while a change waits, or the note is read for it: neither is gone on with.)
		const worked = spyOn(service, 'evaluate')
		void arrive()
		tell('oxidian:values-arrived')
		expect(waiting.size).toBe(1)
		last.remove()
		await settle()
		expect([listening(), waiting.size, worked.mock.calls.length]).toEqual([idle, 0, 0])
	})
})
