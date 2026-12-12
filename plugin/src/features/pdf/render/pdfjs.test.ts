import { expect, mock, test } from 'bun:test'
import type { PageGeometry, UserRect } from '../core/types'
import type { DocumentParams, LoadingTask, PdfDocument, PdfJsLib } from './pdfjs-types'

let shippedVersion: unknown = '5.3.34'
const real = await import('obsidian')
mock.module('obsidian', () => ({ ...real, loadPdfJs: async () => ({ version: shippedVersion }), Platform: { isMobile: false } }))
const { explicitTarget, geometryOf, loadPdfLib, openPdf, PdfJsTooOld, PdfPasswordCancelled, quarterTurn, resolveDestination, versionAtLeast } = await import('./pdfjs')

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
	stop()
})

test('a page is shown turned by its own /Rotate plus the view', async () => {
	const { displaySize } = await import('./pdfjs')
	const page = (cropBox: UserRect, rotate: PageGeometry['rotate']): PageGeometry => ({ mediaBox: cropBox, cropBox, rotate })
	expect(displaySize(page([0, 0, 612, 792], 0), 0)).toEqual({ w: 612, h: 792 })
	expect(displaySize(page([0, 0, 612, 792], 0), 90)).toEqual({ w: 792, h: 612 })
	expect(displaySize(page([0, 0, 612, 792], 90), 90)).toEqual({ w: 612, h: 792 })
	expect(displaySize(page([10, 20, 310, 420], 270), 0)).toEqual({ w: 400, h: 300 })
})
