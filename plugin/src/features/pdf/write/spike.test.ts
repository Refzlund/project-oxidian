/*
	The libraries spike (Tasks/Which PDF libraries to use) as tests, so its answers stay true:
	- PDFium (`@embedpdf/pdfium` 2.15.1, a dev dependency only) is run through the redaction check.
	  It removes text and image pixels but leaves vector drawings under the marks, so it FAILS, and the
	  pipeline uses the picture engine (`redact.ts`). If a later PDFium passes, the first test fails
	  and says so: then it can become the engine.
	- pdf-lib (`@cantoo/pdf-lib`) opens a file another producer (PDFium) encrypted with AES-256.
*/

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium'
import { corpusFile } from '../testing/corpus'
import { openForWrite, readEncryption } from './load'
import { testRenderer } from './pdfjs-in-tests'
import { checkRedaction, type RedactMark } from './redact-check'
import { prepareRedaction, type RedactEngine } from './redact'

const renderer = testRenderer()
let pdfium: WrappedPdfiumModule

beforeAll(async () => {
	const wasm = await Bun.file(new URL(import.meta.resolve('@embedpdf/pdfium/pdfium.wasm'))).arrayBuffer()
	pdfium = await init({ wasmBinary: wasm })
	pdfium.PDFiumExt_Init()
})
afterAll(() => renderer.close())

/** Copies bytes into PDFium's memory and opens them; returns the document and a cleanup. */
function openInPdfium(bytes: Uint8Array) {
	const heap = (pdfium.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8
	const pointer = pdfium.pdfium.wasmExports.malloc(bytes.length)
	heap.set(bytes, pointer)
	const doc = pdfium.FPDF_LoadMemDocument(pointer, bytes.length, '')
	if (!doc) throw new Error(`PDFium couldn't open the file (error ${pdfium.FPDF_GetLastError()})`)
	return { doc, close: () => (pdfium.FPDF_CloseDocument(doc), pdfium.pdfium.wasmExports.free(pointer)) }
}

/** Saves a PDFium document (a full rewrite) and returns its bytes. */
function savePdfium(doc: number): Uint8Array {
	const writer = pdfium.PDFiumExt_OpenFileWriter()
	pdfium.PDFiumExt_SaveAsCopy(doc, writer)
	const size = pdfium.PDFiumExt_GetFileWriterSize(writer)
	const out = pdfium.pdfium.wasmExports.malloc(size)
	pdfium.PDFiumExt_GetFileWriterData(writer, out, size)
	const bytes = (pdfium.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8.slice(out, out + size)
	pdfium.pdfium.wasmExports.free(out)
	pdfium.PDFiumExt_CloseFileWriter(writer)
	return bytes
}

/** PDFium's own redaction: a /Redact annotation per mark, then `EPDFPage_ApplyRedactions` on the page. */
const pdfiumEngine: RedactEngine = async (bytes, marks) => {
	const { doc, close } = openInPdfium(bytes)
	const floats = (values: number[]) => {
		const pointer = pdfium.pdfium.wasmExports.malloc(values.length * 4)
		values.forEach((v, i) => pdfium.pdfium.setValue(pointer + i * 4, v, 'float'))
		return pointer
	}
	for (const pageNumber of new Set(marks.map((m) => m.page))) {
		const page = pdfium.FPDF_LoadPage(doc, pageNumber - 1)
		for (const { rect } of marks.filter((m) => m.page === pageNumber)) {
			const [l, b, r, t] = rect
			// FPDF_ANNOT_REDACT is 28; FS_RECTF is left, top, right, bottom; quad points as the spec orders them.
			const annotation = pdfium.FPDFPage_CreateAnnot(page, 28)
			pdfium.FPDFAnnot_SetRect(annotation, floats([l, t, r, b]))
			pdfium.FPDFAnnot_AppendAttachmentPoints(annotation, floats([l, t, r, t, l, b, r, b]))
			pdfium.FPDFPage_CloseAnnot(annotation)
		}
		expect(pdfium.EPDFPage_ApplyRedactions(page)).toBe(true)
		pdfium.FPDFPage_GenerateContent(page)
		pdfium.FPDF_ClosePage(page)
	}
	const out = savePdfium(doc)
	close()
	return out
}

/** Runs PDFium on a corpus file's marks and checks the result. */
async function pdfiumOn(name: Parameters<typeof corpusFile>[0], pick: (what: string) => boolean = () => true) {
	const file = await corpusFile(name)
	const marks: RedactMark[] = file.marks.filter((m) => pick(m.what))
	const { checked } = await prepareRedaction(file.bytes, { areas: marks, engine: pdfiumEngine })
	return checkRedaction(checked, { marks, phrases: file.marks.flatMap((m) => (m.text && pick(m.what) ? [m.text] : [])), renderArea: renderer.renderArea })
}

describe('PDFium as the redaction engine (spike)', () => {
	test('it leaves vector drawings under the marks, so it fails the check', async () => {
		const result = await pdfiumOn('mixed')
		expect(result.passed).toBe(false)
		const problems = result.checks.flatMap((c) => c.problems)
		// Only the two drawings: the corner of the square and the tip of the triangle, seen by both checks.
		expect(problems.every((p) => p.includes('[380, 530, 420, 570]') || p.includes('[485, 500, 515, 560]'))).toBe(true)
		expect(problems.some((p) => p.includes('a drawing is still under the mark'))).toBe(true)
		expect(problems.some((p) => p.includes('something still shows in the marked area'))).toBe(true)
	}, 30_000)

	test('it does remove text (plain, in a form, invisible) and picture pixels', async () => {
		const result = await pdfiumOn('mixed', (what) => !what.includes('square') && !what.includes('triangle'))
		expect(result.checks.flatMap((c) => c.problems)).toEqual([])
		expect(result.passed).toBe(true)
	}, 30_000)

	test.each(['rotated', 'offsetBoxes', 'noToUnicode', 'text'] as const)('it removes the text of %s', async (name) => {
		expect((await pdfiumOn(name)).passed).toBe(true)
	}, 30_000)
})

describe('pdf-lib and files from another producer (spike)', () => {
	test('pdf-lib opens a file PDFium encrypted with AES-256 and reads its limits', async () => {
		const { doc, close } = openInPdfium((await corpusFile('text')).bytes)
		// Allowed: printing (bit 3) and copying (bit 5) only.
		expect(pdfium.EPDF_SetEncryption(doc, 'u-pass', 'o-pass', 4 | 16)).toBe(true)
		const encrypted = savePdfium(doc)
		close()
		const info = await readEncryption(encrypted)
		expect(info).toMatchObject({ encrypted: true, cipher: 'AES-256', permissions: { copying: true, modifying: false } })
		expect((await openForWrite(encrypted, 'u-pass')).doc.getPageCount()).toBe(3)
		expect((await openForWrite(encrypted, 'o-pass')).doc.getPageCount()).toBe(3)
	})
})
