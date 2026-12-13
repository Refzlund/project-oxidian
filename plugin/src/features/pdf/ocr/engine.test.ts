import { describe, expect, mock, test } from 'bun:test'
import type { OcrFiles } from './download'

/** What the stand-in tesseract.js was asked to start, and the pictures it was given. */
const started: { langs: unknown; oem: unknown; options: Record<string, unknown> }[] = []
const recognised: unknown[] = []
let terminated = 0

// tesseract.js can't run in Bun (no Web Worker for its scripts, no models installed): a stand-in records
// how the engine starts it and answers with Tesseract-shaped blocks.
mock.module('tesseract.js', () => ({
	OEM: { LSTM_ONLY: 1 },
	createWorker: async (langs: unknown, oem: unknown, options: Record<string, unknown>) => {
		started.push({ langs, oem, options })
		return {
			recognize: async (image: unknown, _options: unknown, output: unknown) => {
				recognised.push({ image, output })
				const bbox = { x0: 10, y0: 10, x1: 90, y1: 40 }
				return { data: { blocks: [{ paragraphs: [{ lines: [{ bbox, baseline: { x0: 10, y0: 34, x1: 90, y1: 34 }, words: [{ text: 'Read', confidence: 93, bbox }] }] }] }] } }
			},
			terminate: async () => void terminated++
		}
	}
}))

const { bootstrapSource, pinnedScheme, startEngine } = await import('./engine')

/** A worker's global scope stand-in: records what reached the real `fetch` and `importScripts`. */
function fakeWorkerScope() {
	const fetched: string[] = []
	const imported: string[] = []
	const scope = {
		fetch: async (address: string) => {
			fetched.push(address)
			return new Response('model')
		},
		importScripts: (...addresses: string[]) => void imported.push(...addresses)
	}
	return { scope, fetched, imported }
}

describe('the OCR worker’s bootstrap', () => {
	const routes = { 'oxidian-ocr://core/engine.wasm.js': 'blob:app/engine', 'oxidian-ocr://lang/eng.traineddata.gz': 'blob:app/eng' }

	test('loads the worker, then answers only its own files, from their blobs', async () => {
		const { scope, fetched, imported } = fakeWorkerScope()
		new Function('self', bootstrapSource(routes, 'blob:app/worker'))(scope)
		expect(imported).toEqual(['blob:app/worker'])

		scope.importScripts('oxidian-ocr://core/engine.wasm.js')
		expect(await (await scope.fetch('oxidian-ocr://lang/eng.traineddata.gz')).text()).toBe('model')
		expect(imported).toEqual(['blob:app/worker', 'blob:app/engine'])
		expect(fetched).toEqual(['blob:app/eng'])
	})

	test('refuses everything else, tesseract.js’s CDN defaults included', async () => {
		const { scope, fetched, imported } = fakeWorkerScope()
		new Function('self', bootstrapSource(routes, 'blob:app/worker'))(scope)
		expect(() => scope.importScripts('https://cdn.jsdelivr.net/npm/tesseract.js-core@v7.0.0/tesseract-core-simd-lstm.wasm.js')).toThrow(/refused/)
		await expect(scope.fetch('https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')).rejects.toThrow(/refused/)
		await expect(scope.fetch('oxidian-ocr://lang/deu.traineddata.gz')).rejects.toThrow(/refused/)
		// A blob address itself isn't one of the made-up ones: the worker can't reach other blobs either.
		await expect(scope.fetch('blob:app/eng')).rejects.toThrow(/refused/)
		expect(fetched).toEqual([])
		expect(imported).toEqual(['blob:app/worker'])
	})

	test('carries addresses as data, whatever they contain', () => {
		const { scope } = fakeWorkerScope()
		const odd = { "oxidian-ocr://lang/x'); throw 1; ('.traineddata.gz": 'blob:app/x' }
		expect(() => new Function('self', bootstrapSource(odd, "blob:app/'\"`"))(scope)).not.toThrow()
	})
})

describe('the OCR engine', () => {
	const files: OcrFiles = {
		worker: new TextEncoder().encode('worker'),
		core: new TextEncoder().encode('engine'),
		coreName: 'tesseract-core-simd-lstm-7.0.0.wasm.js',
		languages: { dan: new TextEncoder().encode('dan'), eng: new TextEncoder().encode('eng') }
	}

	test('starts tesseract.js on its own files only, with no download and no second copy', async () => {
		started.length = 0
		const engine = await startEngine(files, ['dan', 'eng'])
		expect(started).toHaveLength(1)
		const { langs, oem, options } = started[0]
		expect(langs).toEqual(['dan', 'eng'])
		expect(oem).toBe(1)
		expect(options).toMatchObject({ workerBlobURL: false, corePath: `${pinnedScheme}core/tesseract-core-simd-lstm-7.0.0.wasm.js`, langPath: `${pinnedScheme}lang`, gzip: true, cacheMethod: 'none' })
		expect(String(options.workerPath)).toStartWith('blob:')
		// The bootstrap it starts from routes exactly the engine and the two models, and loads the worker.
		const source = await (await fetch(String(options.workerPath))).text()
		const { scope, imported } = fakeWorkerScope()
		new Function('self', source)(scope)
		expect(await (await fetch(imported[0])).text()).toBe('worker')
		for (const [address, contents] of [
			[`${pinnedScheme}core/tesseract-core-simd-lstm-7.0.0.wasm.js`, 'engine'],
			[`${pinnedScheme}lang/dan.traineddata.gz`, 'dan'],
			[`${pinnedScheme}lang/eng.traineddata.gz`, 'eng']
		]) {
			scope.importScripts(address)
			expect(await (await fetch(imported.at(-1)!)).text()).toBe(contents)
		}
		await engine.stop()
	})

	test('reads a picture into words, and frees its files when stopped', async () => {
		recognised.length = 0
		const before = terminated
		const engine = await startEngine(files, ['eng'])
		const words = await engine.recognise(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
		expect(words).toEqual([{ text: 'Read', box: { x0: 10, y0: 10, x1: 90, y1: 40 }, baseline: 34, lineHeight: 30, confidence: 93, line: 0 }])
		expect((recognised[0] as { output: unknown }).output).toEqual({ blocks: true, text: false })
		expect((recognised[0] as { image: Blob }).image.type).toBe('image/png')

		const workerPath = String(started.at(-1)!.options.workerPath)
		await engine.stop()
		expect(terminated).toBe(before + 1)
		await expect(fetch(workerPath)).rejects.toThrow()
	})

	test('refuses a language its files have no model for, before starting anything', async () => {
		started.length = 0
		await expect(startEngine(files, ['deu'])).rejects.toThrow(RangeError)
		expect(started).toEqual([])
	})
})
