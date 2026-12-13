import { expect, mock, test } from 'bun:test'
import type { PageGeometry } from '../core/types'
import type { DocumentParams, LoadingTask, PdfDocument, PdfJsLib } from './pdfjs-types'

let shippedVersion: unknown = '5.3.34'
const real = await import('obsidian')
/** Obsidian's `Platform`, changed by a test that runs as a phone. */
const platform = { isMobile: false }
mock.module('obsidian', () => ({ ...real, loadPdfJs: async () => ({ version: shippedVersion }), Platform: platform }))
const { acquireDocument, closeDocuments, readMetadata, documentKey, explicitTarget, untestedPdfJsNotice, watchPdfJsVersion, geometryOf, loadPdfLib, openPdf, PdfJsTooOld, PdfPasswordCancelled, quarterTurn, releaseDocument, resolveDestination, TooManyPdfsOpen, versionAtLeast } = await import('./pdfjs')

test('versions compare part by part, as numbers', () => {
	expect(versionAtLeast('5.3.34', '4.2.67')).toBe(true)
	expect(versionAtLeast('4.2.67', '4.2.67')).toBe(true)
	expect(versionAtLeast('4.10.38', '4.2.67')).toBe(true)
	expect(versionAtLeast('4.2.66', '4.2.67')).toBe(false)
	expect(versionAtLeast('3.11.174', '4.2.67')).toBe(false)
	expect(versionAtLeast('5', '4.2.67')).toBe(true)
	expect(versionAtLeast('?', '4.2.67')).toBe(false)
})

test("Obsidian's PDF.js is refused when it's older than 4.2.67 or doesn't say its version", async () => {
	shippedVersion = '5.3.34'
	expect((await loadPdfLib()).version).toBe('5.3.34')
	for (const old of ['4.2.66', undefined]) {
		shippedVersion = old
		const error = await loadPdfLib().then(
			() => null,
			(e: unknown) => e
		)
		expect(error).toBeInstanceOf(PdfJsTooOld)
	}
	shippedVersion = '5.3.34'
})

/** A PDF.js whose documents need `secret`, recording what each `getDocument` was given. */
function lockedLib() {
	const params: DocumentParams[] = []
	let destroyed = 0
	const doc = { numPages: 3 } as PdfDocument
	const lib = {
		version: '5.3.34',
		getDocument(given: DocumentParams) {
			params.push(given)
			let resolve!: (doc: PdfDocument) => void
			const task: LoadingTask = {
				promise: new Promise((r) => (resolve = r)),
				onPassword: null,
				destroy: async () => void destroyed++
			}
			const attempt = (password: string | undefined, first: boolean) => {
				if (password === 'secret') resolve(doc)
				else task.onPassword?.((next) => attempt(next, false), first && password === undefined ? 1 : 2)
			}
			queueMicrotask(() => attempt(given.password, true))
			return task
		}
	} as unknown as PdfJsLib
	return { lib, doc, params, destroyed: () => destroyed }
}

test('every document is opened with eval and XFA off', async () => {
	const { lib, params } = lockedLib()
	await openPdf(lib, new Uint8Array(1), { known: 'secret' })
	expect(params[0].isEvalSupported).toBe(false)
	expect(params[0].enableXfa).toBe(false)
	expect('enableScripting' in params[0]).toBe(false)
})

test('a protected PDF asks for its password until it is right, and says which one opened it', async () => {
	const { lib, doc } = lockedLib()
	const asked: boolean[] = []
	const answers = ['wrong', 'secret']
	let kept = null as string | null
	const opened = await openPdf(lib, new Uint8Array(1), {
		password: async (wrong) => (asked.push(wrong), answers.shift() ?? null),
		unlocked: (password) => (kept = password)
	})
	expect(opened).toBe(doc)
	expect(asked).toEqual([false, true])
	expect(kept).toBe('secret')
})

test('giving up on the password closes the document', async () => {
	const { lib, destroyed } = lockedLib()
	const error = await openPdf(lib, new Uint8Array(1), { password: async () => null }).catch((e: unknown) => e)
	expect(error).toBeInstanceOf(PdfPasswordCancelled)
	expect(destroyed()).toBe(1)
	// Without a way to ask, a protected PDF fails the same way.
	expect(await openPdf(lib, new Uint8Array(1)).catch((e: unknown) => e)).toBeInstanceOf(PdfPasswordCancelled)
})

test('page geometry normalises boxes and turns', () => {
	expect(geometryOf([0, 0, 612, 792], 0)).toEqual({ mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 })
	expect(geometryOf([612, 792, 10, 20], -90).cropBox).toEqual([10, 20, 612, 792])
	expect(quarterTurn(-90)).toBe(270)
	expect(quarterTurn(450)).toBe(90)
	expect(quarterTurn(180)).toBe(180)
})

test('explicit destinations give their page and the spot they name', () => {
	const ref = { num: 12, gen: 0 }
	expect(explicitTarget([ref, { name: 'XYZ' }, 72, 700, null])).toEqual({ ref, left: 72, top: 700 })
	expect(explicitTarget([ref, { name: 'FitH' }, 500])).toEqual({ ref, left: null, top: 500 })
	expect(explicitTarget([ref, { name: 'FitR' }, 10, 20, 300, 400])).toEqual({ ref, left: 10, top: 400 })
	expect(explicitTarget([ref, { name: 'Fit' }])).toEqual({ ref, left: null, top: null })
	expect(explicitTarget('named')).toBeNull()
	expect(explicitTarget([ref])).toBeNull()
})

test('named and explicit destinations resolve to 1-based pages, and a page past the end to nothing', async () => {
	const doc = {
		numPages: 5,
		getDestination: async (name: string) => (name === 'chapter2' ? [{ num: 40, gen: 0 }, { name: 'XYZ' }, 0, 600, 0] : null),
		getPageIndex: async (ref: { num: number }) => (ref.num === 40 ? 3 : 9)
	} as unknown as PdfDocument
	expect(await resolveDestination(doc, 'chapter2')).toEqual({ page: 4, left: 0, top: 600 })
	expect(await resolveDestination(doc, 'missing')).toBeNull()
	expect(await resolveDestination(doc, [1, { name: 'Fit' }])).toEqual({ page: 2, left: null, top: null })
	expect(await resolveDestination(doc, [{ num: 7, gen: 0 }, { name: 'Fit' }])).toBeNull()
})

test("a 1,000-page PDF opens on page 1's size at once, and the other sizes follow", async () => {
	const pages = new Map<number, { view: number[]; rotate: number }>()
	for (let n = 1; n <= 1000; n++) pages.set(n, { view: [0, 0, 612, 792], rotate: 0 })
	pages.set(700, { view: [0, 0, 792, 612], rotate: 90 })
	let asked = 0
	const doc = { numPages: 1000, getPage: async (n: number) => (asked++, pages.get(n)) } as unknown as PdfDocument
	const updates: number[] = []
	let last: unknown[] = []
	const { readGeometries } = await import('./pdfjs')
	const stop = await readGeometries(doc, (all) => {
		updates.push(asked)
		last = all
	})
	// Resolved after reading page 1 alone.
	expect(updates).toEqual([1])
	expect(last).toHaveLength(1000)
	await new Promise((r) => setTimeout(r, 20))
	// One more update, when page 700 turned out different.
	expect(updates).toHaveLength(2)
	expect((last[699] as { rotate: number }).rotate).toBe(90)
	expect(await stop.measured).toBe(true)
	stop()
})

test('a PDF whose page sizes all differ is laid out a handful of times, not once per batch of 50', async () => {
	// 20,000 pages, each a different size: before, every batch of 50 laid out all of them again (400 times).
	const doc = { numPages: 20_000, getPage: async (n: number) => ({ view: [0, 0, 600 + (n % 97), 800], rotate: 0 }) } as unknown as PdfDocument
	const updates: PageGeometry[][] = []
	const { readGeometries } = await import('./pdfjs')
	const stop = await readGeometries(doc, (all) => void updates.push(all))
	expect(await stop.measured).toBe(true)
	expect(updates.length).toBeLessThanOrEqual(12)
	// The first pages' sizes come at once (the first batch), and the last update holds every page's.
	expect(updates[1][1].mediaBox).toEqual([0, 0, 602, 800])
	expect(updates.at(-1)!.map((g) => g.mediaBox[2])).toEqual(Array.from({ length: 20_000 }, (_, i) => 600 + ((i + 1) % 97)))
})

test('a PDF with more pages than any real document is refused when it opens, and closed', async () => {
	let destroyed = 0
	const lib = (numPages: number) =>
		({ getDocument: () => ({ promise: Promise.resolve({ numPages, destroy: async () => void destroyed++ }), destroy: async () => {} }) }) as unknown as PdfJsLib
	const { openPdf, maxPages, TooManyPages } = await import('./pdfjs')
	expect((await openPdf(lib(maxPages), new Uint8Array())).numPages).toBe(maxPages)
	const refused = openPdf(lib(maxPages + 1), new Uint8Array())
	await expect(refused).rejects.toBeInstanceOf(TooManyPages)
	await expect(refused).rejects.toThrow(`${(maxPages + 1).toLocaleString('en-US')} pages`)
	expect(destroyed).toBe(1)
})

test('a reading stopped before every page is read never says the pages are measured', async () => {
	let release: () => void = () => {}
	const gate = new Promise<void>((r) => (release = r))
	const doc = { numPages: 3, getPage: async (n: number) => (n > 1 && (await gate), { view: [0, 0, 612, 792], rotate: 0 }) } as unknown as PdfDocument
	const { readGeometries } = await import('./pdfjs')
	const stop = await readGeometries(doc, () => {})
	stop()
	release()
	expect(await stop.measured).toBe(false)
})

test('a phone holds at most 3 PDFs: a fourth closes one nobody shows, or is refused while all 3 are shown', async () => {
	platform.isMobile = true
	closeDocuments()
	const closed: string[] = []
	const doc = (name: string) => async () => ({ destroy: async () => void closed.push(name) }) as unknown as PdfDocument
	try {
		for (const name of ['a', 'b', 'c']) await acquireDocument(name, doc(name))
		await expect(acquireDocument('d', doc('d'))).rejects.toBeInstanceOf(TooManyPdfsOpen)
		releaseDocument('b')
		await acquireDocument('d', doc('d'))
		await Promise.resolve()
		expect(closed).toEqual(['b'])
	} finally {
		closeDocuments()
		platform.isMobile = false
	}
})

test('a phone showing 3 PDFs reloads one of them when it changes: its new version replaces it, and adds none', async () => {
	platform.isMobile = true
	closeDocuments()
	const doc = async () => ({ destroy: async () => {} }) as unknown as PdfDocument
	const key = (path: string, mtime: number) => documentKey(path, 100, mtime)
	try {
		for (const path of ['A.pdf', 'B.pdf', 'C.pdf']) await acquireDocument(key(path, 1), doc)
		// A rotated in place: its view opens the new version before it lets go of the old one.
		await acquireDocument(key('A.pdf', 2), doc)
		releaseDocument(key('A.pdf', 1))
		// Still three PDFs: a fourth is refused as before.
		await expect(acquireDocument(key('D.pdf', 1), doc)).rejects.toBeInstanceOf(TooManyPdfsOpen)
	} finally {
		closeDocuments()
		platform.isMobile = false
	}
})

test('a PDF.js newer than the newest tested is named once per version; a tested one never', async () => {
	expect(untestedPdfJsNotice('5.3.34', '')).toBeNull()
	expect(untestedPdfJsNotice('5.2.0', '')).toBeNull()
	expect(untestedPdfJsNotice('5.4.149', '')).toContain('PDF.js 5.4.149, newer than 5.3.34')
	expect(untestedPdfJsNotice('5.4.149', '5.4.149')).toBeNull()
	expect(untestedPdfJsNotice('6.0.0', '5.4.149')).toContain('6.0.0')

	const heard: string[] = []
	const stop = watchPdfJsVersion((version) => heard.push(version))
	shippedVersion = '5.4.149'
	try {
		await loadPdfLib()
		stop()
		await loadPdfLib()
		expect(heard).toEqual(['5.4.149'])
	} finally {
		shippedVersion = '5.3.34'
	}
})

test("the PDF's title and author are one plain line each, from the info dictionary or the XMP", async () => {
	const doc = (info: Record<string, unknown>, xmp: Record<string, string> = {}) =>
		({ numPages: 2, getMetadata: async () => ({ info, metadata: { get: (key: string) => xmp[key] ?? null } }) }) as unknown as Pick<PdfDocument, 'getMetadata' | 'numPages'>
	expect(await readMetadata(doc({ Title: ' T\r<img src="https://example.invalid/b.png"> ', Author: 'A\u2028B\u202E' }))).toEqual({ title: 'T <img src="https://example.invalid/b.png">', author: 'A B', pages: 2 })
	expect(await readMetadata(doc({ Title: '\r\n' }, { 'dc:title': 'X\ry', 'dc:creator': 'C' }))).toEqual({ title: 'X y', author: 'C', pages: 2 })
})
