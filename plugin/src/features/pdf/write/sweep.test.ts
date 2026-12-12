/*
	Every tool on every corpus file (Docs/PDFs (design).md → How it's tested: "Each tool runs on each
	file, and the output is read back with PDF.js"). Each output must open in PDF.js with the expected
	page count, and keep the input's password when asked to. The tools' own tests check what each
	output holds; this sweep catches a file shape a tool trips over.
*/

import { beforeAll, describe, expect, test } from 'bun:test'
import { corpus, type CorpusFile } from '../testing/corpus'
import { exportAnnotations } from './annotations'
import { compressPdf, type ReencodeImage } from './compress'
import { addPassword, removePassword } from './encrypt'
import { addPageNumbers, addWatermark, cropPages, mergePdfs, organisePages, splitPdf } from './pages'
import { readWithPdfjs, testReencoder } from './pdfjs-in-tests'

const files = await corpus()
let reencode: ReencodeImage
beforeAll(async () => {
	reencode = await testReencoder()
})

/** Opens an output with PDF.js and returns its page count. */
async function pagesOf(bytes: Uint8Array, password?: string): Promise<number> {
	const pdf = await readWithPdfjs(bytes, password)
	const count = pdf.numPages
	await pdf.getPage(count)
	await pdf.destroy()
	return count
}

/** The options every tool takes for a file: its password, kept on the output. */
const protection = (file: CorpusFile) => ({ password: file.password?.user, keepPassword: file.password })

describe.each(files.map((f) => [f.name, f] as const))('%s', (_, file) => {
	const pw = file.password?.user

	test('organise: delete the last page, rotate the first', async () => {
		if (file.pages < 2) return
		const { bytes } = await organisePages(file.bytes, [{ kind: 'delete', pages: [file.pages] }, { kind: 'rotate', pages: [1], by: 90 }], protection(file))
		expect(await pagesOf(bytes, pw)).toBe(file.pages - 1)
	}, 30_000)

	test('crop, page numbers, watermark', async () => {
		const cropped = await cropPages(file.bytes, [1], [30, 30, 500, 700], protection(file))
		expect(await pagesOf(cropped.bytes, pw)).toBe(file.pages)
		const numbered = await addPageNumbers(file.bytes, { format: 'page-of' }, protection(file))
		expect(await pagesOf(numbered.bytes, pw)).toBe(file.pages)
		const marked = await addWatermark(file.bytes, { text: 'COPY', layout: 'tiled', layer: 'under', pages: [1] }, protection(file))
		expect(await pagesOf(marked.bytes, pw)).toBe(file.pages)
	}, 60_000)

	test('merge with itself, split in two', async () => {
		const merged = await mergePdfs([
			{ bytes: file.bytes, password: pw, title: 'A', pages: [1] },
			{ bytes: file.bytes, password: pw, title: 'B' }
		])
		expect(await pagesOf(merged.bytes)).toBe(file.pages + 1)
		const parts = await splitPdf(file.bytes, { kind: 'every', size: Math.ceil(file.pages / 2) }, protection(file))
		expect(parts.reduce((n, p) => n + p.pages.length, 0)).toBe(file.pages)
		for (const part of parts) expect(await pagesOf(part.bytes, pw)).toBe(part.pages.length)
	}, 60_000)

	test('compress', async () => {
		const result = await compressPdf(file.bytes, 'screen', reencode, protection(file))
		expect(await pagesOf(result.bytes, pw)).toBe(file.pages)
	}, 60_000)

	test('password: add, then remove', async () => {
		const locked = await addPassword(file.bytes, { userPassword: 'sweep', ownerPassword: 'owner' }, pw)
		await expect(pagesOf(locked)).rejects.toThrow()
		expect(await pagesOf(locked, 'sweep')).toBe(file.pages)
		expect(await pagesOf(await removePassword(locked, 'sweep'))).toBe(file.pages)
	}, 60_000)

	test('annotations: editable and flattened', async () => {
		const items = [
			{ kind: 'markup' as const, id: 'h', page: 1, style: 'highlight' as const, color: '#ffd400', quads: [[72, 690, 200, 710]] as [number, number, number, number][] },
			{ kind: 'text' as const, id: 't', page: 1, rect: [72, 72, 300, 120] as [number, number, number, number], text: 'Sweep', fontSize: 12, color: '#000000' }
		]
		for (const mode of ['editable', 'flatten'] as const) {
			const result = await exportAnnotations(file.bytes, items, { mode, ...protection(file) })
			expect(await pagesOf(result.bytes, pw)).toBe(file.pages)
		}
	}, 60_000)
})
