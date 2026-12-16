import { describe, expect, test } from 'bun:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { allAssets, assetsConfigured, assetsNeeded, knownLanguages, ocrAvailable, ocrManifest, parseLanguages, PLACEHOLDER, readLanguages, wasmSimd, type OcrManifest } from './assets'
import { sha256Hex } from '../tools/vault-io'

/** A manifest with every entry filled in, as a published release would have it. */
const published: OcrManifest = {
	worker: { ...ocrManifest.worker, url: 'https://github.com/owner/oxidian/releases/download/ocr-1/tesseract-worker-7.0.0.min.js' },
	core: {
		simd: { ...ocrManifest.core.simd, url: 'https://github.com/owner/oxidian/releases/download/ocr-1/simd.wasm.js' },
		plain: { ...ocrManifest.core.plain, url: 'https://github.com/owner/oxidian/releases/download/ocr-1/plain.wasm.js' }
	},
	languages: { eng: { name: 'eng.traineddata.gz', url: 'https://github.com/owner/oxidian/releases/download/ocr-1/eng.traineddata.gz', size: 10, sha256: 'a'.repeat(64) } }
}

describe('the OCR manifest', () => {
	test('is published: OCR is on, every file an asset of the release ocr-assets-7.0.0 of Oxidian', () => {
		expect(ocrAvailable()).toBe(true)
		expect(allAssets(ocrManifest).map((asset) => asset.url)).toEqual(
			['tesseract-worker-7.0.0.min.js', 'tesseract-core-simd-lstm-7.0.0.wasm.js', 'tesseract-core-lstm-7.0.0.wasm.js', 'dan.traineddata.gz', 'eng.traineddata.gz'].map(
				(name) => `https://github.com/Refzlund/project-oxidian/releases/download/ocr-assets-7.0.0/${name}`
			)
		)
		for (const asset of allAssets(ocrManifest)) expect(asset.url.endsWith(`/${asset.name}`)).toBe(true)
	})

	test('keeps OCR off while any address, size or hash is a placeholder', () => {
		expect(assetsConfigured(published)).toBe(true)
		expect(assetsConfigured({ ...published, worker: { ...published.worker, url: PLACEHOLDER } })).toBe(false)
		expect(assetsConfigured({ ...ocrManifest, languages: { ...ocrManifest.languages, dan: { ...ocrManifest.languages.dan, sha256: PLACEHOLDER } } })).toBe(false)
	})

	test('counts only a GitHub release asset over HTTPS, with a length and a full SHA-256, as filled in', () => {
		const withEng = (eng: Partial<OcrManifest['languages'][string]>): OcrManifest => ({ ...published, languages: { eng: { ...published.languages.eng, ...eng } } })
		expect(assetsConfigured(withEng({ url: 'http://github.com/owner/oxidian/releases/download/ocr-1/eng.traineddata.gz' }))).toBe(false)
		expect(assetsConfigured(withEng({ url: 'https://example.com/eng.traineddata.gz' }))).toBe(false)
		expect(assetsConfigured(withEng({ url: 'https://github.com.evil.example/owner/oxidian/releases/download/ocr-1/eng.traineddata.gz' }))).toBe(false)
		expect(assetsConfigured(withEng({ sha256: 'A'.repeat(64) }))).toBe(false)
		expect(assetsConfigured(withEng({ sha256: 'a'.repeat(63) }))).toBe(false)
		expect(assetsConfigured(withEng({ size: 0 }))).toBe(false)
		expect(assetsConfigured(withEng({ size: 1.5 }))).toBe(false)
	})

	test('pins tesseract.js’s own published worker and engines, byte for byte', async () => {
		// The release's files are these npm files: a tesseract.js upgrade that forgets the pins fails here.
		const require = createRequire(import.meta.url)
		const tesseract = dirname(require.resolve('tesseract.js/package.json'))
		const core = dirname(createRequire(join(tesseract, 'package.json')).resolve('tesseract.js-core/package.json'))
		const bundled = (await Bun.file(join(tesseract, 'package.json')).json()) as { version: string }
		expect(ocrManifest.worker.name).toContain(bundled.version)
		const pairs = [
			[ocrManifest.worker, join(tesseract, 'dist', 'worker.min.js')],
			[ocrManifest.core.simd, join(core, 'tesseract-core-simd-lstm.wasm.js')],
			[ocrManifest.core.plain, join(core, 'tesseract-core-lstm.wasm.js')]
		] as const
		for (const [asset, path] of pairs) {
			const bytes = new Uint8Array(await Bun.file(path).arrayBuffer())
			expect({ name: asset.name, size: bytes.length, sha256: await sha256Hex(bytes) }).toEqual({ name: asset.name, size: asset.size, sha256: asset.sha256 })
		}
	})

	test('reads the languages setting as codes, each once', () => {
		expect(parseLanguages('dan,eng')).toEqual(['dan', 'eng'])
		expect(parseLanguages(' Dan, eng+dan  DEU ')).toEqual(['dan', 'eng', 'deu'])
		expect(parseLanguages(' , ')).toEqual([])
		expect(knownLanguages(['dan', 'deu', 'eng'])).toEqual({ known: ['dan', 'eng'], unknown: ['deu'] })
		// A name every object has is not a language.
		expect(knownLanguages(['constructor', 'toString']).known).toEqual([])
		expect(readLanguages('eng, dan')).toEqual({ value: ['eng', 'dan'] })
		expect(readLanguages('eng, deu, fra')).toEqual({ error: 'Text recognition can’t read deu, fra yet. It reads dan, eng.' })
		expect(readLanguages('  ')).toEqual({ error: 'Name the languages to read: dan, eng.' })
	})

	test('needs the worker, the engine the device runs and each language’s model', () => {
		expect(assetsNeeded(['eng'], true, published)).toEqual({ worker: published.worker, core: published.core.simd, languages: { eng: published.languages.eng } })
		expect(assetsNeeded(['eng'], false, published).core).toBe(published.core.plain)
		expect(() => assetsNeeded(['deu'], true, published)).toThrow(RangeError)
	})

	test('knows whether the device runs WASM SIMD', () => {
		// Bun (JavaScriptCore) runs WASM SIMD; a probe that couldn't validate would always say false.
		expect(wasmSimd()).toBe(true)
	})
})
