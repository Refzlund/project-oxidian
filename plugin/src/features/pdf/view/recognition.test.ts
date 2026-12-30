import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { workHeld } from '../../../shared/held-work'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { PageGeometry } from '../core/types'
import { KeptText, type KeptEntry, type KeptPdf, type KeptTextStorage } from '../ocr/kept-text'
import type { LetterRow } from '../ocr/letters'
import type { OcrSession } from '../ocr/run'
import type { OcrWord } from '../ocr/words'
import type { TextItem } from '../render/pdfjs-types'
import type { RecognisedPdf, RecognitionHost } from './recognition.svelte'

type Module = typeof import('./recognition.svelte')
let runes: CompiledRunes
let Recognition: Module['Recognition']
let nextPage: Module['nextPage']
let forgetDismissed: Module['forgetDismissed']

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['recognition'])
	;({ Recognition, nextPage, forgetDismissed } = await runes.load<Module>('recognition'))
})
afterAll(() => runes.remove())

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** Kept text in memory. */
function memory(): KeptTextStorage {
	const entries = new Map<string, KeptEntry>()
	const pages = new Map<string, string>()
	return {
		entries: async () => [...entries.values()],
		page: async (key, page) => pages.get(`${key}#${page}`),
		put: async (entry, page) => {
			entries.set(entry.key, entry)
			if (page) pages.set(`${entry.key}#${page.page}`, page.text)
		},
		drop: async (key) => void entries.delete(key)
	}
}

/** Rows of `letters` letters along the top of a page. */
const row = (letters: number): LetterRow[] => [{ x0: 72, y0: 700, x1: 300, y1: 712, letters }]

/** Work held until the test lets it go. */
function gate<T>() {
	let open!: (value: T) => void
	const waiting = new Promise<T>((resolve) => (open = resolve))
	return { waiting, open }
}

interface Setup {
	pages?: number
	/** Pages with text of their own. */
	withText?: number[]
	/** Each page's letters; 20 where not given. */
	letters?: Record<number, number>
	storage?: KeptTextStorage
	/** What the engine gives (null: the download was declined). */
	engine?: () => Promise<OcrSession | null>
	recognise?: (png: Uint8Array) => Promise<OcrWord[]>
	/** What a run would download here; nothing by default. */
	download?: string | null
	/** Pages that can't be drawn. */
	undrawable?: number[]
	/** Draws a page, in place of a drawing that works at once. */
	picture?: () => Promise<never>
	sha256?: string
	path?: string
}

/** A view with a PDF open and a recogniser that reads each page as `page <n>`. */
function setup(options: Setup = {}) {
	const { pages = 3, withText = [], letters = {}, storage = memory(), sha256 = 'a', path = 'Form.pdf' } = options
	const log = { recognised: [] as number[], changed: [] as number[], shown: [] as number[], started: 0, stopped: 0, said: [] as string[], stages: [] as string[], hashed: 0 }
	let inView = 1
	const session = (): OcrSession => ({
		languages: ['eng'],
		recognise: async (png) => {
			log.recognised.push(png[0])
			if (options.recognise) return options.recognise(png)
			return [{ text: `page${png[0]}`, box: { x0: 100, y0: 90, x1: 200, y1: 110 }, baseline: 108, lineHeight: 20, confidence: 90, line: 0 }]
		},
		stop: async () => void log.stopped++
	})
	const host: RecognitionHost = {
		pageInView: () => inView,
		available: () => true,
		toDownload: async () => options.download ?? null,
		engine: async () => {
			log.started++
			return options.engine ? options.engine() : session()
		},
		picture: async (_doc, page) => {
			if (options.picture) return options.picture()
			if (options.undrawable?.includes(page)) throw new Error('Out of canvas memory')
			return { png: Uint8Array.of(page), width: 2550, height: 3300 }
		},
		rows: async (_doc, page) => row(letters[page] ?? 20),
		textRead: (page) => log.shown.push(page),
		say: (message) => log.said.push(message)
	}
	const kept = new KeptText(storage)
	const recognition = new Recognition(host, kept)
	const key: KeptPdf = { sha256, size: 500, languages: ['eng'] }
	const pdf: RecognisedPdf = {
		path,
		size: 500,
		doc: { numPages: pages } as never,
		layer: { hasOwnText: async (page) => withText.includes(page), textChanged: (page) => void log.changed.push(page) },
		kept: async () => {
			log.hashed++
			return key
		}
	}
	recognition.opened(pdf)
	return { recognition, log, kept, key, pdf, storage, session, look: (page: number) => (inView = page), text: async (page: number) => (await recognition.recognised(pdf, page, letter))?.content.items.map((item) => (item as TextItem).str) ?? null }
}

beforeEach(() => forgetDismissed())

describe('when recognising is offered', () => {
	test('trying to select on a page that shows letters and has no text, with what it downloads; nothing starts by itself', async () => {
		const { recognition, log } = setup({ download: '8.8 MB' })
		expect(recognition.bar).toBeNull()
		await recognition.tried(2)
		expect(recognition.bar).toEqual({ kind: 'offer', why: 'select', size: '8.8 MB' })
		expect(log.started).toBe(0)
	})

	test('never on a page with text of its own, a blank or pictorial one, or a few marks', async () => {
		const { recognition } = setup({ withText: [1], letters: { 2: 0, 3: 7 } })
		for (const page of [1, 2, 3]) await recognition.tried(page)
		expect(recognition.bar).toBeNull()
	})

	test('a drag that may not have been for text needs letters under it', async () => {
		const { recognition } = setup()
		await recognition.tried(1, [72, 100, 300, 200])
		expect(recognition.bar).toBeNull()
		await recognition.tried(1, [280, 690, 400, 705])
		expect(recognition.bar?.kind).toBe('offer')
	})

	test('not again in that PDF once dismissed, in another view of it either; in another PDF it is', async () => {
		const { recognition } = setup()
		await recognition.tried(1)
		recognition.dismiss()
		expect(recognition.bar).toBeNull()
		await recognition.tried(2)
		await recognition.searched([1, 2, 3])
		expect(recognition.bar).toBeNull()
		const again = setup()
		await again.recognition.tried(1)
		expect(again.recognition.bar).toBeNull()
		const other = setup({ path: 'Other.pdf' })
		await other.recognition.tried(1)
		expect(other.recognition.bar?.kind).toBe('offer')
	})

	test('a page read before, with or without words, has nothing to offer', async () => {
		const { recognition, kept, key } = setup()
		await kept.keep(key, 1, { words: [], picture: { width: 1, height: 1 } })
		await recognition.tried(1)
		expect(recognition.bar).toBeNull()
		await recognition.tried(2)
		expect(recognition.bar?.kind).toBe('offer')
	})

	test('a search offers it for pages it couldn’t search when one of them near the page in view shows letters, and only then', async () => {
		const all = Array.from({ length: 40 }, (_, i) => i + 1)
		const { recognition, look } = setup({ pages: 40, letters: { 20: 0, 21: 0 } })
		look(20)
		await recognition.searched(all)
		expect(recognition.bar).toMatchObject({ kind: 'offer', why: 'find' })
		const pictures = setup({ pages: 3, letters: { 1: 0, 2: 0, 3: 0 }, path: 'Photos.pdf' })
		await pictures.recognition.searched([1, 2, 3])
		expect(pictures.recognition.bar).toBeNull()
	})

	test('a typed cover, or a scan half read, has pages a search missed: offered as such, however many were read', async () => {
		const { recognition, kept, key } = setup({ pages: 30, withText: [1] })
		// The pages up to 25 were read; those with nothing on them have no text still.
		for (let page = 2; page <= 25; page++) await kept.keep(key, page, { words: [], picture: { width: 1, height: 1 } })
		await recognition.searched(Array.from({ length: 29 }, (_, i) => i + 2))
		expect(recognition.bar).toMatchObject({ kind: 'offer', why: 'find-some' })
		// The rest a photo and a blank page: nothing to offer.
		const done = setup({ pages: 3, withText: [1], letters: { 2: 0, 3: 3 }, path: 'Report.pdf' })
		await done.recognition.searched([2, 3])
		expect(done.recognition.bar).toBeNull()
	})
})

describe('reading', () => {
	test('goes on from the page nearest the one in view, the later of two as near', () => {
		const left = new Set([1, 2, 3, 6, 7])
		expect(nextPage(left, 6)).toBe(6)
		expect(nextPage(new Set([1, 2, 3, 7]), 5)).toBe(7)
		expect(nextPage(new Set([1, 3]), 2)).toBe(3)
		expect(nextPage(new Set(), 2)).toBeNull()
	})

	test('the page asked about first, then its neighbours, pages with text left out, each shown as it is read, then kept', async () => {
		const { recognition, log, look, text, storage } = setup({ pages: 5, withText: [4] })
		look(3)
		await recognition.tried(3)
		await recognition.start()
		expect(log.recognised).toEqual([3, 2, 5, 1])
		expect(log.changed).toEqual([3, 2, 5, 1])
		expect(log.shown).toEqual([3, 2, 5, 1])
		expect(await text(3)).toEqual(['page3'])
		expect([recognition.bar, log.stopped, log.said]).toEqual([null, 1, []])

		// Opened again: its text is there, nothing is offered or started.
		const again = setup({ pages: 5, withText: [4], storage })
		expect(await again.text(3)).toEqual(['page3'])
		await again.recognition.tried(3)
		expect([again.recognition.bar, again.log.started]).toEqual([null, 0])
	})

	test('a PDF whose bytes changed has none of it, and one of a length nothing was kept for is never hashed', async () => {
		const { recognition, storage } = setup()
		await recognition.start()
		expect(await setup({ storage, sha256: 'b' }).text(1)).toBeNull()
		const fresh = setup()
		expect(await fresh.text(1)).toBeNull()
		expect(fresh.log.hashed).toBe(0)
	})

	test('follows the person to another page', async () => {
		const first = gate<OcrWord[]>()
		const { recognition, log, look } = setup({ pages: 9, recognise: async (png) => (png[0] === 1 ? first.waiting : []) })
		const reading = recognition.start()
		while (!log.recognised.length) await Bun.sleep(1)
		look(8)
		first.open([])
		await reading
		expect(log.recognised.slice(0, 4)).toEqual([1, 8, 9, 7])
	})

	test('nothing found in the whole PDF is said', async () => {
		const { recognition, log } = setup({ recognise: async () => [] })
		await recognition.start()
		expect(log.said).toEqual(['No text was found in this PDF.'])
	})

	test('pages that couldn’t be drawn are named, never called empty; the others are read', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const none = setup({ undrawable: [1, 2, 3] })
		await none.recognition.start()
		expect(none.log.said).toEqual(['The text on pages 1–3 couldn’t be read.'])
		const one = setup({ undrawable: [2] })
		await one.recognition.start()
		expect([one.log.said, one.log.changed]).toEqual([['The text on page 2 couldn’t be read.'], [1, 3]])
		// Not taken as read: it's offered again there.
		await one.recognition.tried(2)
		expect(one.recognition.bar?.kind).toBe('offer')
		logged.mockRestore()
	})

	test('renamed while it is read, the pages after are kept under its new name only, in the languages it was started in', async () => {
		const names: (string | undefined)[] = []
		const { recognition, log, kept, key, pdf } = setup()
		// (Page 3 was read in another pane, under the new name already.)
		await kept.keep({ ...key, place: 'New.pdf' }, 3, { words: [], picture: { width: 1, height: 1 } })
		const keep = kept.keep.bind(kept)
		kept.keep = async (one, page, read) => (names.push(`${one.place} ${one.languages}`), keep(one, page, read))
		pdf.kept = async () => ({ ...key, place: log.recognised.length ? 'New.pdf' : 'Old.pdf', languages: log.recognised.length ? ['dan'] : key.languages })
		await recognition.start()
		expect(names).toEqual(['New.pdf eng', 'New.pdf eng'])
		// Deleted: nothing is left of it.
		await kept.left('New.pdf')
		expect((await kept.total()).pdfs).toBe(0)
	})

	test('a PDF saved over while it is read ends the run, and says so', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const { recognition, log, kept, key, pdf } = setup()
		pdf.kept = async () => (log.recognised.length ? null : key)
		await recognition.start()
		expect(recognition.bar).toEqual({ kind: 'failed', problem: 'This PDF changed since it was opened. Open it again first.' })
		expect([log.recognised.length, (await kept.total()).pdfs]).toEqual([1, 0])
		logged.mockRestore()
	})

	test('a page the engine fails on twice is left out and named, the rest read', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const { recognition, log } = setup({ recognise: async (png) => (png[0] === 1 ? Promise.reject(new Error('Bad page')) : [])})
		await recognition.start()
		await recognition.start()
		expect([log.recognised, recognition.bar?.kind]).toEqual([[1, 1], 'failed'])
		await recognition.start()
		expect([log.recognised, recognition.bar, log.said]).toEqual([[1, 1, 2, 3], null, ['The text on page 1 couldn’t be read.']])
		logged.mockRestore()
	})

	test('a PDF closed while a page is drawn is no error', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const drawing = gate<never>()
		const { recognition } = setup({ picture: () => drawing.waiting.then(() => Promise.reject(new Error('The document was destroyed'))) })
		const reading = recognition.start()
		await Bun.sleep(2)
		recognition.closed()
		drawing.open(undefined as never)
		await reading
		await Bun.sleep(1)
		expect(logged).not.toHaveBeenCalled()
		logged.mockRestore()
	})

	test('a download declined leaves everything as it was, and the offer can be made again', async () => {
		const { recognition, log } = setup({ engine: async () => null })
		await recognition.start()
		expect([recognition.bar, log.recognised, log.said]).toEqual([null, [], []])
		await recognition.tried(1)
		expect(recognition.bar?.kind).toBe('offer')
	})

	test('a failure is said, and tried again on asking', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		let fails = true
		const { recognition, log } = setup({
			recognise: async () => {
				if (fails) throw new Error('The engine ran out of memory.')
				return []
			}
		})
		await recognition.start()
		expect(recognition.bar).toEqual({ kind: 'failed', problem: 'The engine ran out of memory.' })
		expect(log.stopped).toBe(1)
		fails = false
		await recognition.start()
		expect([recognition.bar, log.stopped]).toEqual([null, 2])
		logged.mockRestore()
	})
})

describe('stopping', () => {
	test('Stop ends it at once though the engine never answers, keeps the pages read, and asks again', async () => {
		const { recognition, log, text } = setup({ recognise: async (png) => (png[0] === 1 ? [{ text: 'one', box: { x0: 1, y0: 1, x1: 9, y1: 9 }, baseline: 9, lineHeight: 9, confidence: 90, line: 0 }] : new Promise<never>(() => {})) })
		const reading = recognition.start()
		while (log.recognised.length < 2) await Bun.sleep(1)
		expect(recognition.bar).toMatchObject({ kind: 'reading', done: 1, pages: 3 })
		// (It is work under way for as long as that takes, looked at or not.)
		expect(workHeld()).toContain('the text of a PDF being recognised')
		await recognition.stop()
		await reading
		expect(workHeld()).not.toContain('the text of a PDF being recognised')
		expect([recognition.bar, log.stopped, log.recognised.length]).toEqual([null, 1, 2])
		expect([await text(1), await text(2)]).toEqual([['one'], null])
		await recognition.tried(2)
		expect(recognition.bar?.kind).toBe('offer')
	})

	test('stopped while the engine starts, the engine is let go once it is there', async () => {
		const starting = gate<OcrSession | null>()
		const { recognition, log, session } = setup({ engine: () => starting.waiting })
		const reading = recognition.start()
		while (!log.started) await Bun.sleep(1)
		await recognition.stop()
		await reading
		expect(log.stopped).toBe(0)
		starting.open(session())
		await Bun.sleep(1)
		expect([log.stopped, log.recognised]).toEqual([1, []])
	})

	/** A PDF of which page 1 was read before it was closed, in the storage given back. */
	async function halfRead(): Promise<KeptTextStorage> {
		const { recognition, log, storage } = setup({ recognise: async (png) => (png[0] === 1 ? [] : new Promise<never>(() => {})) })
		const reading = recognition.start()
		while (log.recognised.length < 2) await Bun.sleep(1)
		recognition.closed()
		await reading
		expect([recognition.bar, log.stopped]).toEqual([null, 1])
		return storage
	}

	test('closed before it was all read, it goes on without asking when text is wanted again, not on opening', async () => {
		const later = setup({ storage: await halfRead() })
		await Bun.sleep(1)
		expect(later.log.started).toBe(0)
		await later.recognition.tried(3)
		// Page 3, asked about, first; page 1 was read already.
		expect(later.log.recognised).toEqual([3, 2])
	})

	test('it asks after all where the engine isn’t (another vault, the files removed): nothing is downloaded without a yes', async () => {
		const elsewhere = setup({ storage: await halfRead(), download: '8.8 MB' })
		await elsewhere.recognition.tried(3)
		expect(elsewhere.recognition.bar).toEqual({ kind: 'offer', why: 'select', size: '8.8 MB' })
		await Bun.sleep(1)
		expect(elsewhere.log.started).toBe(0)
	})

	test('a run that stopped before reading a page, or on a failure, isn’t started again by itself', async () => {
		const storage = await halfRead()
		// Carried on, and the app went away while it read its first page.
		const killed = setup({ storage, recognise: () => new Promise<never>(() => {}) })
		void killed.recognition.tried(3)
		while (!killed.log.recognised.length) await Bun.sleep(1)
		const after = setup({ storage })
		await after.recognition.tried(3)
		expect([after.recognition.bar?.kind, after.log.started]).toEqual(['offer', 0])

		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const failing = setup({ storage: await halfRead(), recognise: async (png) => (png[0] === 2 ? Promise.reject(new Error('Out of memory')) : []) })
		await failing.recognition.tried(3)
		expect(failing.recognition.bar?.kind).toBe('failed')
		expect(await failing.kept.unfinished(failing.key)).toBe(false)
		logged.mockRestore()
	})
})

test('a second pane on the same PDF shows the pages the first reads; one on another PDF doesn’t', async () => {
	const { recognition, kept, pdf } = setup()
	const heard: Record<string, number[]> = { same: [], other: [] }
	const pane = (name: string, sha256: string) => {
		const view = new Recognition({ textRead: () => {} } as unknown as RecognitionHost, kept)
		view.opened({ ...pdf, kept: async () => ({ sha256, size: 500, languages: ['eng'] }), layer: { hasOwnText: async () => false, textChanged: (page) => void heard[name].push(page) } })
		return view
	}
	const same = pane('same', 'a')
	pane('other', 'b')
	await recognition.start()
	expect(heard).toEqual({ same: [1, 3, 2].sort(), other: [] })
	same.closed()
})
