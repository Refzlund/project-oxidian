import { describe, expect, test } from 'bun:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib'
import { sha256Hex } from '../tools/vault-io'
import type { AreaPixels } from '../write/redact-check'
import { testRenderer } from '../write/pdfjs-in-tests'
import { ocrManifest } from './assets'

/*
	The engine OCR downloads, run for real: the release's plain LSTM engine (the same bytes as
	`tesseract.js-core`'s installed file, `assets.test.ts`) reads a page this test renders, with the
	release's English model.

	→ NOTE: skipped unless `OXIDIAN_OCR_ASSETS` names a folder holding the release's `eng.traineddata.gz`
	  (2.9 MB, too big to commit), which must be the pinned file. Nothing is downloaded here.
	→ NOTE: the engine runs in the test's own process, not in tesseract.js's worker (Bun has no Web Worker
	  that can load it, `engine.ts`): the same calls tesseract.js's worker makes (`worker-script/index.js`).
*/

/** The folder holding the release's files, when the person running the tests gave one. */
const assets = process.env.OXIDIAN_OCR_ASSETS

/** Tesseract's "LSTM only" engine mode, the one the downloaded engines are built for. */
const lstmOnly = 1

/** The parts of the engine module these calls use (tesseract.js-core's Emscripten module). */
interface TessModule {
	FS: { writeFile(path: string, data: Uint8Array): void }
	TessBaseAPI: new () => {
		Init(dataPath: null, languages: string, oem: number): number
		SetImageFile(exifOrientation: number, angle: number): number
		Recognize(monitor: null): number
		GetUTF8Text(): string
		End(): void
	}
}

/** Pixels as a binary greyscale PGM file, which Leptonica reads without any image library. */
function pgm({ width, height, data }: AreaPixels): Uint8Array {
	const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`)
	const grey = new Uint8Array(width * height)
	for (let i = 0; i < grey.length; i++) grey[i] = Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2])
	const file = new Uint8Array(header.length + grey.length)
	file.set(header)
	file.set(grey, header.length)
	return file
}

/** A page with one line of Helvetica on it, rendered at 300 dpi. */
async function renderedLine(text: string): Promise<AreaPixels> {
	const doc = await PDFDocument.create()
	const page = doc.addPage([420, 60])
	page.drawText(text, { x: 16, y: 22, size: 24, font: await doc.embedFont(StandardFonts.Helvetica) })
	const renderer = testRenderer()
	try {
		return await renderer.renderPage(await doc.save(), 1, 300)
	} finally {
		await renderer.close()
	}
}

describe.skipIf(!assets)('the OCR engine, run for real', () => {
	test('reads a known sentence off a rendered page with the release’s English model', async () => {
		const model = new Uint8Array(await Bun.file(join(assets!, 'eng.traineddata.gz')).arrayBuffer())
		// Only the pinned model: the folder is data, and a different file proves nothing about the release.
		expect({ size: model.length, sha256: await sha256Hex(model) }).toEqual({ size: ocrManifest.languages.eng.size, sha256: ocrManifest.languages.eng.sha256 })

		const require = createRequire(import.meta.url)
		const tesseract = dirname(require.resolve('tesseract.js/package.json'))
		const core = dirname(createRequire(join(tesseract, 'package.json')).resolve('tesseract.js-core/package.json'))
		const TesseractCore = require(join(core, 'tesseract-core-lstm.wasm.js')) as (options: object) => Promise<TessModule>
		const tess = await TesseractCore({})

		tess.FS.writeFile('./eng.traineddata', Bun.gunzipSync(model))
		const api = new tess.TessBaseAPI()
		expect(api.Init(null, 'eng', lstmOnly)).toBe(0)
		tess.FS.writeFile('/input', pgm(await renderedLine('Oxidian reads scanned pages')))
		expect(api.SetImageFile(1, 0)).toBe(0)
		api.Recognize(null)
		const text = api.GetUTF8Text()
		api.End()
		expect(text.trim()).toBe('Oxidian reads scanned pages')
	}, 120_000)
})
