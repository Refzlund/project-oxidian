import { describe, expect, spyOn, test } from 'bun:test'
import { entriesToDrop, KeptText, placeIn, readPage, samePdf, writePage, type KeptEntry, type KeptPdf, type KeptTextStorage, type ReadPage } from './kept-text'

/** The storage in memory, counting what's asked of it. */
class Memory implements KeptTextStorage {
	kept = new Map<string, KeptEntry>()
	pages = new Map<string, string>()
	broken = false
	async entries() {
		return [...this.kept.values()].map((entry) => ({ ...entry }))
	}
	async page(key: string, page: number) {
		return this.pages.get(`${key}#${page}`)
	}
	async put(entry: KeptEntry, page?: { page: number; text: string }) {
		if (this.broken) throw new Error('The disk is full')
		this.kept.set(entry.key, entry)
		if (page) this.pages.set(`${entry.key}#${page.page}`, page.text)
	}
	async drop(key: string) {
		this.kept.delete(key)
		for (const page of [...this.pages.keys()]) if (page.startsWith(`${key}#`)) this.pages.delete(page)
	}
}

const pdf = (sha256: string, extra: Partial<KeptPdf> = {}): KeptPdf => ({ sha256, size: 1000, languages: ['dan', 'eng'], ...extra })

/** A page read with `text` on it. */
const read = (text: string): ReadPage => ({ words: [{ text, box: { x0: 10, y0: 20, x1: 60, y1: 40 }, baseline: 36.5, lineHeight: 22.3, confidence: 91, line: 0, edges: Array.from({ length: text.length + 1 }, (_, i) => 10 + i) }], picture: { width: 2480, height: 3508 } })

/** A store over fresh memory, whose clock ticks once each time it's read. */
function setup(limit?: number) {
	const storage = new Memory()
	let time = 0
	const open = () => new KeptText(storage, limit, () => ++time)
	return { storage, open, kept: open() }
}

test('a page’s words come back as they were read, those without characters’ places too', () => {
	const page = read('Påmindelse')
	expect(readPage(writePage(page))).toEqual(page)
	const { edges: _none, ...bare } = page.words[0]
	expect(readPage(writePage({ ...page, words: [bare] }))).toEqual({ ...page, words: [bare] })
	expect(readPage(writePage({ ...page, words: [] })).words).toEqual([])
})

describe('looking a page up', () => {
	test('found by another session, on its own page only', async () => {
		const { kept, open } = setup()
		await kept.keep(pdf('a'), 2, read('Hello'))
		const later = open()
		expect((await later.read(pdf('a'), 2))?.words[0].text).toBe('Hello')
		expect(await later.read(pdf('a'), 1)).toBeNull()
	})

	test('another PDF (the file changed), or other languages, finds nothing', async () => {
		const { kept } = setup()
		await kept.keep(pdf('a'), 1, read('Hello'))
		expect(await kept.read(pdf('b'), 1)).toBeNull()
		expect(await kept.read(pdf('a', { languages: ['eng'] }), 1)).toBeNull()
		expect(samePdf(pdf('a'), pdf('a', { languages: ['eng'] }))).toBe(false)
	})

	test('a page read with nothing on it is told from one not read', async () => {
		const { kept } = setup()
		await kept.keep(pdf('a'), 1, { ...read(''), words: [] })
		expect((await kept.read(pdf('a'), 1))?.words).toEqual([])
	})

	test('a PDF of a length none was kept for needn’t be hashed', async () => {
		const { kept } = setup()
		expect(await kept.mayHold(1000)).toBe(false)
		await kept.keep(pdf('a'), 1, read('Hello'))
		expect([await kept.mayHold(1000), await kept.mayHold(1001)]).toEqual([true, false])
	})
})

describe('keeping it bounded', () => {
	test('drops those used longest ago until the rest fit, never the one being written', () => {
		const entry = (key: string, used: number, size: number): KeptEntry => ({ key, used, size, pdfSize: 1 })
		const all = [entry('old', 1, 40), entry('new', 3, 40), entry('mid', 2, 40)]
		expect(entriesToDrop(all, 120, 'new')).toEqual([])
		expect(entriesToDrop(all, 119, 'new')).toEqual(['old'])
		expect(entriesToDrop(all, 50, 'new')).toEqual(['old', 'mid'])
		expect(entriesToDrop(all, 50, 'old')).toEqual(['mid', 'new'])
	})

	test('a PDF whose text was used again outlives one kept after it', async () => {
		const size = writePage(read('Hello')).length
		const { kept, open, storage } = setup(size * 2)
		await kept.keep(pdf('a'), 1, read('Hello'))
		await kept.keep(pdf('b'), 1, read('Hello'))
		const later = open()
		await later.read(pdf('a'), 1)
		await later.keep(pdf('c'), 1, read('Hello'))
		expect(await later.read(pdf('a'), 1)).not.toBeNull()
		expect(await later.read(pdf('b'), 1)).toBeNull()
		expect(await later.read(pdf('c'), 1)).not.toBeNull()
		expect(storage.pages.size).toBe(2)
	})

	test('a page read again takes its old place, and pages kept at the same time are all counted', async () => {
		const { kept, storage } = setup()
		await Promise.all([1, 2, 3, 3].map((page) => kept.keep(pdf('a'), page, read('Hello'))))
		const [entry] = await storage.entries()
		expect(entry.size).toBe([...storage.pages.values()].reduce((sum, text) => sum + text.length, 0))
		expect(storage.pages.size).toBe(3)
	})

	test('one PDF past the bound by itself keeps what fits, the rest for the session', async () => {
		const size = writePage(read('Hello')).length
		const { kept, open } = setup(size)
		await kept.keep(pdf('a'), 1, read('Hello'))
		await kept.keep(pdf('a'), 2, read('Hello'))
		expect(await kept.read(pdf('a'), 2)).not.toBeNull()
		expect([await open().read(pdf('a'), 1), await open().read(pdf('a'), 2)].map(Boolean)).toEqual([true, false])
	})
})

describe('kept for the session only', () => {
	test('the text of a PDF opened with a password never reaches the disk', async () => {
		const { kept, open, storage } = setup()
		const locked = pdf('a', { sessionOnly: true })
		await kept.keep(locked, 1, read('Secret'))
		await kept.setUnfinished(locked, true)
		expect((await kept.read(locked, 1))?.words[0].text).toBe('Secret')
		expect(await kept.mayHold(1000)).toBe(true)
		expect([storage.kept.size, storage.pages.size]).toEqual([0, 0])
		expect(await open().read(locked, 1)).toBeNull()
	})

	test('a page the disk refuses is kept for the session, and said in the log', async () => {
		const { kept, storage } = setup()
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		storage.broken = true
		await kept.keep(pdf('a'), 1, read('Hello'))
		expect(await kept.read(pdf('a'), 1)).not.toBeNull()
		expect(logged).toHaveBeenCalled()
		logged.mockRestore()
		// And the next page is stored once it can be.
		storage.broken = false
		await kept.keep(pdf('a'), 2, read('Hello'))
		expect(storage.pages.size).toBe(1)
	})
})

test('a PDF not read to its end is remembered as such until it is', async () => {
	const { kept, open } = setup()
	expect(await kept.unfinished(pdf('a'))).toBe(false)
	await kept.setUnfinished(pdf('a'), true)
	await kept.keep(pdf('a'), 1, read('Hello'))
	expect(await open().unfinished(pdf('a'))).toBe(true)
	await kept.setUnfinished(pdf('a'), false)
	expect(await open().unfinished(pdf('a'))).toBe(false)
	expect(await open().read(pdf('a'), 1)).not.toBeNull()
})

test('views hear of each page kept, whichever view read it, until they stop', async () => {
	const { kept } = setup()
	const heard: [string, number][] = []
	const stop = kept.onKept((from, page) => heard.push([from.sha256, page]))
	await kept.keep(pdf('a'), 4, read('Hello'))
	stop()
	await kept.keep(pdf('a'), 5, read('Hello'))
	expect(heard).toEqual([['a', 4]])
})

describe('it goes with its PDF', () => {
	const at = (path: string, vault = 'v') => placeIn(vault, path)

	test('dropped when the file it was read from is gone, in whichever languages; another PDF’s stays', async () => {
		const { kept, storage } = setup()
		await kept.keep(pdf('a', { place: at('Scans/A.pdf') }), 1, read('Hello'))
		await kept.keep(pdf('a', { place: at('Scans/A.pdf'), languages: ['eng'] }), 1, read('Hello'))
		await kept.keep(pdf('b', { place: at('B.pdf') }), 1, read('Hello'))
		await kept.keep(pdf('c', { place: at('C.pdf', 'other'), sessionOnly: true }), 1, read('Hello'))
		expect(await Promise.all([at('Scans/A.pdf'), at('Scans'), at('Scan'), at(''), at('', 'other')].map((place) => kept.places(place)))).toEqual([[at('Scans/A.pdf')], [at('Scans/A.pdf')], [], [at('Scans/A.pdf'), at('B.pdf')], [at('C.pdf', 'other')]])
		await kept.left(at('Scans/A.pdf'))
		expect([...storage.pages.keys()].map((key) => key[0])).toEqual(['b'])
	})

	test('kept while another file has the same bytes, here or in another vault, and gone with the last', async () => {
		const { kept, open, storage } = setup()
		await kept.keep(pdf('a', { place: at('A.pdf') }), 1, read('Hello'))
		// The copy was never read itself: its text was there when it was opened.
		await open().read(pdf('a', { place: at('A.pdf', 'other') }), 1)
		await Bun.sleep(1)
		await kept.left(at('A.pdf'))
		expect(storage.pages.size).toBe(1)
		await kept.left(at('A.pdf', 'other'))
		expect(storage.pages.size).toBe(0)
	})

	test('a PDF deleted and put back is linked to its text again when it’s opened, so deleting its twin leaves it', async () => {
		const { kept, storage } = setup()
		const [one, twin] = [pdf('a', { place: at('A.pdf') }), pdf('a', { place: at('Twin.pdf') })]
		await kept.keep(one, 1, read('Hello'))
		await kept.read(one, 1)
		await kept.read(twin, 1)
		await kept.left(at('A.pdf'))
		await kept.read(one, 1)
		await kept.left(at('Twin.pdf'))
		expect(storage.pages.size).toBe(1)
	})

	test('dropped when the file holds other bytes, not when it was written again as it was', async () => {
		const { kept, storage } = setup()
		await kept.keep(pdf('a', { place: at('A.pdf') }), 1, read('Hello'))
		await kept.left(at('A.pdf'), 'a')
		expect(storage.pages.size).toBe(1)
		await kept.left(at('A.pdf'), 'redacted')
		expect(storage.pages.size).toBe(0)
	})

	test('it follows the file, or the folder it is in, when it’s renamed', async () => {
		const { kept, storage } = setup()
		await kept.keep(pdf('a', { place: at('Scans/A.pdf') }), 1, read('Hello'))
		await kept.moved(at('Scans'), at('Old/Scans'))
		await kept.left(at('Scans/A.pdf'))
		expect(storage.pages.size).toBe(1)
		await kept.left(at('Old'))
		expect(storage.pages.size).toBe(0)
	})

	test('text kept for the session goes with its file too', async () => {
		const { kept } = setup()
		const locked = pdf('a', { sessionOnly: true, place: at('Locked.pdf') })
		await kept.keep(locked, 1, read('Secret'))
		await kept.left(at('Locked.pdf'))
		expect(await kept.read(locked, 1)).toBeNull()
	})
})

test('how much is kept is told, and Clear drops all of it, the session’s included', async () => {
	const { kept, storage } = setup()
	expect(await kept.total()).toEqual({ pdfs: 0, size: 0 })
	const size = writePage(read('Hello')).length
	await kept.keep(pdf('a'), 1, read('Hello'))
	await kept.keep(pdf('b', { sessionOnly: true }), 1, read('Hello'))
	expect(await kept.total()).toEqual({ pdfs: 2, size: size * 2 })
	await kept.clear()
	expect([await kept.total(), storage.pages.size]).toEqual([{ pdfs: 0, size: 0 }, 0])
	expect([await kept.read(pdf('a'), 1), await kept.read(pdf('b', { sessionOnly: true }), 1)]).toEqual([null, null])
})
