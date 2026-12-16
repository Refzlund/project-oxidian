/*
	Every tool on every corpus file (Docs/PDFs (design).md → How it's tested: "Each tool runs on each
	file, and the output is read back with PDF.js"). Each output must open in PDF.js with the expected
	page count, and keep the input's password when asked to. The tools' own tests check what each
	output holds; this sweep catches a file shape a tool trips over.
*/

import { beforeAll, describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { corpus, corpusFile, type CorpusFile } from '../testing/corpus'
import { exportAnnotations } from './annotations'
import { compressPdf, type ReencodeImage } from './compress'
import { addPassword, PasswordChoiceError, removePassword } from './encrypt'
import { addPageNumbers, addWatermark, cropPages, mergePdfs, organisePages, restoreCrops, splitPdf } from './pages'
import { readWithPdfjs, testReencoder } from './pdfjs-in-tests'
import { saveRedactedCopy } from './redact'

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
		const merged = await mergePdfs(
			[
				{ bytes: file.bytes, password: pw, title: 'A', pages: [1] },
				{ bytes: file.bytes, password: pw, title: 'B' }
			],
			{ dropPasswords: true }
		)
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

describe('a protected input with no word on its password', () => {
	/*
		Every tool refuses rather than write an open copy of a protected file on its own (review,
		2026-12-12: the password used to go unless the caller opted in to keeping it). The refusal comes
		before any work, so the redaction's engine and renderer are never called.
	*/
	test('every tool refuses it', async () => {
		const file = await corpusFile('encrypted')
		const password = file.password!.user
		const never = () => Promise.reject(new Error('not reached'))
		const tools: [string, () => Promise<unknown>][] = [
			['organise', () => organisePages(file.bytes, [{ kind: 'rotate', pages: [1], by: 90 }], { password })],
			['merge', () => mergePdfs([{ bytes: file.bytes, password, title: 'A' }])],
			['split', () => splitPdf(file.bytes, { kind: 'every', size: 1 }, { password })],
			['crop', () => cropPages(file.bytes, [1], [30, 30, 500, 700], { password })],
			['restore crops', () => restoreCrops(file.bytes, { 1: [0, 0, 612, 792] }, { password })],
			['page numbers', () => addPageNumbers(file.bytes, {}, { password })],
			['watermark', () => addWatermark(file.bytes, { text: 'COPY' }, { password })],
			['compress', () => compressPdf(file.bytes, 'screen', reencode, { password })],
			['export', () => exportAnnotations(file.bytes, [], { mode: 'editable', password })],
			['redact', () => saveRedactedCopy(file.bytes, { areas: [], password, engine: never, renderArea: never })]
		]
		for (const [name, run] of tools) {
			const refused = await run().then(
				() => false,
				(error) => error instanceof PasswordChoiceError
			)
			expect([name, refused]).toEqual([name, true])
		}
	}, 60_000)

	test('an inserted protected PDF needs the same say-so when the result is open', async () => {
		const open = (await corpus()).find((f) => f.name === 'text')!
		const locked = await corpusFile('encrypted')
		const step = { kind: 'insertFrom' as const, before: null, source: locked.bytes, password: locked.password!.user }
		await expect(organisePages(open.bytes, [step])).rejects.toThrow(PasswordChoiceError)
		// `keepPassword` on an open file keeps nothing, so it is no say-so for the inserted pages.
		await expect(organisePages(open.bytes, [step], { keepPassword: locked.password })).rejects.toThrow(PasswordChoiceError)
		// Nor is an EMPTY open password: a file with limits only opens without one (review, 2026-12-13).
		const limited = await PDFDocument.load(open.bytes)
		limited.encrypt({ userPassword: '', ownerPassword: 'owner', permissions: { printing: false } })
		const keepLimits = { keepPassword: { user: '', owner: 'owner' } }
		await expect(organisePages(await limited.save({ useObjectStreams: false }), [step], keepLimits)).rejects.toThrow(PasswordChoiceError)
		const result = await organisePages(open.bytes, [{ ...step, dropPassword: true }])
		expect(await pagesOf(result.bytes)).toBe(open.pages + locked.pages)
	}, 60_000)
})
