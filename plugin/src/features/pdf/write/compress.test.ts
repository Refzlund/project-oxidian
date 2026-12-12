import { beforeAll, describe, expect, test } from 'bun:test'
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib'
import { corpusFile } from '../testing/corpus'
import { compressPdf, jpegInfo, type ReencodeImage } from './compress'
import { removePassword } from './encrypt'
import { openForWrite, readEncryption } from './load'
import { readWithPdfjs, testReencoder } from './pdfjs-in-tests'

let reencode: ReencodeImage
beforeAll(async () => {
	reencode = await testReencoder()
})

/** Width and height of every picture in a file. */
async function imageSizes(bytes: Uint8Array): Promise<[number, number][]> {
	const doc = await PDFDocument.load(bytes)
	return doc.context
		.enumerateIndirectObjects()
		.filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'))
		.map(([, o]) => ['Width', 'Height'].map((k) => (o as PDFRawStream).dict.lookup(PDFName.of(k), PDFNumber).asNumber()) as [number, number])
}

describe('compressPdf', () => {
	test('scans shown at 100 dpi shrink to the screen preset (72 dpi) and still render', async () => {
		const { bytes } = await corpusFile('scanned')
		const result = await compressPdf(bytes, 'screen', reencode)
		expect(result).toMatchObject({ reencoded: 2, skipped: 0, smaller: true, before: bytes.length })
		expect(result.after).toBeLessThan(bytes.length / 2)
		expect(await imageSizes(result.bytes)).toEqual([
			[612, 792],
			[612, 792]
		])
		expect((await readWithPdfjs(result.bytes)).numPages).toBe(2)
	})

	test('pictures already below the preset are left alone, and "smaller" tells the truth', async () => {
		const { bytes } = await corpusFile('scanned')
		const result = await compressPdf(bytes, 'print', reencode)
		expect(result).toMatchObject({ reencoded: 0, skipped: 2 })
		expect(result.smaller).toBe(result.after < result.before)
	})

	test('a re-encoder that returns something not a JPEG, or bigger, changes nothing', async () => {
		const { bytes } = await corpusFile('scanned')
		const garbage = await compressPdf(bytes, 'screen', async () => new Uint8Array([1, 2, 3]))
		const bigger = await compressPdf(bytes, 'screen', async (image, target) => {
			const jpeg = await reencode(image, target)
			return jpeg && new Uint8Array([...jpeg, ...new Uint8Array(3_000_000)])
		})
		for (const result of [garbage, bigger]) {
			expect(result.reencoded).toBe(0)
			expect(await imageSizes(result.bytes)).toEqual([
				[850, 1100],
				[850, 1100]
			])
		}
	})

	test('remove password, then compress, then open again (the pdf-lib defect worked around)', async () => {
		const plain = await PDFDocument.load((await corpusFile('scanned')).bytes)
		plain.encrypt({ userPassword: 'pw' })
		const locked = await plain.save({ useObjectStreams: true })
		const open = await removePassword(locked, 'pw')
		const result = await compressPdf(open, 'screen', reencode)
		expect(result.reencoded).toBe(2)
		expect((await openForWrite(result.bytes)).doc.getPageCount()).toBe(2)
		expect((await readWithPdfjs(result.bytes)).numPages).toBe(2)
	})

	test('a protected file is compressed with its password and stays protected', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		const result = await compressPdf(bytes, 'ebook', reencode, { password: password!.user, keepPassword: password })
		expect((await readEncryption(result.bytes)).encrypted).toBe(true)
		expect((await readWithPdfjs(result.bytes, password!.user)).numPages).toBe(3)
	})
})

describe('jpegInfo', () => {
	test('reads size and components from the start-of-frame marker', async () => {
		const jpeg = await reencode({ kind: 'pixels', bytes: new Uint8Array(30 * 20 * 3).fill(128), width: 30, height: 20, components: 3 }, { width: 15, height: 10, quality: 0.5 })
		expect(jpegInfo(jpeg!)).toEqual({ width: 15, height: 10, components: 3 })
		expect(jpegInfo(new Uint8Array([0x89, 0x50]))).toBeUndefined()
	})
})
