import { describe, expect, test } from 'bun:test'
import type { DataAdapter } from 'obsidian'
import { sha256Hex } from '../tools/vault-io'
import { assetsNeeded, type OcrAsset, type OcrManifest } from './assets'
import { matchesPin, missingAssets, OcrUnavailable, ocrFiles } from './download'

/** The bytes each published file stands for in these tests. */
const contents: Record<string, Uint8Array> = {
	'worker.js': new TextEncoder().encode('worker'),
	'simd.wasm.js': new TextEncoder().encode('engine with simd'),
	'plain.wasm.js': new TextEncoder().encode('engine'),
	'eng.traineddata.gz': new TextEncoder().encode('english model')
}

/** An asset pinned to `contents[name]`, at a release address. */
async function pinned(name: string): Promise<OcrAsset> {
	const bytes = contents[name]
	return { name, url: `https://github.com/owner/oxidian/releases/download/ocr-1/${name}`, size: bytes.length, sha256: await sha256Hex(bytes) }
}

const manifest: OcrManifest = {
	worker: await pinned('worker.js'),
	core: { simd: await pinned('simd.wasm.js'), plain: await pinned('plain.wasm.js') },
	languages: { eng: await pinned('eng.traineddata.gz') }
}
const needed = assetsNeeded(['eng'], true, manifest)

/** The parts of Obsidian's adapter the downloader uses, over a map of paths. */
function memoryAdapter(files = new Map<string, Uint8Array>()) {
	const folders = new Set<string>()
	const adapter = {
		exists: async (path: string) => files.has(path) || folders.has(path),
		mkdir: async (path: string) => void folders.add(path),
		readBinary: async (path: string) => files.get(path)!.slice().buffer,
		writeBinary: async (path: string, data: ArrayBuffer) => void files.set(path, new Uint8Array(data)),
		remove: async (path: string) => void files.delete(path)
	}
	return { adapter: adapter as unknown as DataAdapter, files, folders }
}

/** A fetcher serving the release, recording what was asked for. */
function release(overrides: Record<string, Uint8Array> = {}) {
	const asked: string[] = []
	const fetchBytes = async (url: string) => {
		asked.push(url)
		const name = url.slice(url.lastIndexOf('/') + 1)
		return (overrides[name] ?? contents[name]).slice()
	}
	return { fetchBytes, asked }
}

describe('OCR’s files', () => {
	test('are accepted only when they are exactly the pinned file', async () => {
		const asset = manifest.worker
		expect(await matchesPin(contents['worker.js'], asset)).toBe(true)
		expect(await matchesPin(new TextEncoder().encode('worker!'), asset)).toBe(false)
		expect(await matchesPin(new TextEncoder().encode('workeR'), asset)).toBe(false)
		// A pin whose length disagrees with its hash (a typo when publishing) refuses the file too.
		expect(await matchesPin(contents['worker.js'], { ...asset, size: asset.size + 1 })).toBe(false)
	})

	test('download nothing while the release isn’t published', async () => {
		const { adapter, files } = memoryAdapter()
		const { fetchBytes, asked } = release()
		const unpublished: OcrManifest = { ...manifest, worker: { ...manifest.worker, url: 'PLACEHOLDER' } }
		const failure = await ocrFiles(adapter, 'plugin/ocr', needed, fetchBytes, undefined, unpublished).catch((error: unknown) => error)
		expect(failure).toBeInstanceOf(OcrUnavailable)
		expect((failure as OcrUnavailable).reason).toBe('not-published')
		expect(asked).toEqual([])
		expect(files.size).toBe(0)
	})

	test('are downloaded once, kept, and read from the folder after that', async () => {
		const { adapter, files } = memoryAdapter()
		const first = release()
		const got = await ocrFiles(adapter, 'plugin/ocr', needed, first.fetchBytes, undefined, manifest)
		expect(first.asked.map((url) => url.slice(url.lastIndexOf('/') + 1)).sort()).toEqual(['eng.traineddata.gz', 'simd.wasm.js', 'worker.js'])
		expect(got).toEqual({ worker: contents['worker.js'], core: contents['simd.wasm.js'], coreName: 'simd.wasm.js', languages: { eng: contents['eng.traineddata.gz'] } })
		expect([...files.keys()].sort()).toEqual(['plugin/ocr/eng.traineddata.gz', 'plugin/ocr/simd.wasm.js', 'plugin/ocr/worker.js'])

		const second = release()
		expect(await ocrFiles(adapter, 'plugin/ocr', needed, second.fetchBytes, undefined, manifest)).toEqual(got)
		expect(second.asked).toEqual([])
		expect(await missingAssets(adapter, 'plugin/ocr', needed)).toEqual([])
	})

	test('refuse a download that isn’t the pinned file, and keep nothing of it', async () => {
		const { adapter, files } = memoryAdapter()
		const { fetchBytes } = release({ 'simd.wasm.js': new TextEncoder().encode('engine with SIMD') })
		const failure = await ocrFiles(adapter, 'plugin/ocr', needed, fetchBytes, undefined, manifest).catch((error: unknown) => error)
		expect((failure as OcrUnavailable).reason).toBe('mismatch')
		expect(files.has('plugin/ocr/simd.wasm.js')).toBe(false)
	})

	test('replace a kept file that was changed, and never hand it to the engine', async () => {
		const { adapter, files } = memoryAdapter(new Map([['plugin/ocr/worker.js', new TextEncoder().encode('tampered')]]))
		expect((await missingAssets(adapter, 'plugin/ocr', needed)).map((asset) => asset.name)).toEqual(['worker.js', 'simd.wasm.js', 'eng.traineddata.gz'])
		const { fetchBytes, asked } = release()
		const got = await ocrFiles(adapter, 'plugin/ocr', needed, fetchBytes, undefined, manifest)
		expect(got.worker).toEqual(contents['worker.js'])
		expect(files.get('plugin/ocr/worker.js')).toEqual(contents['worker.js'])
		expect(asked.some((url) => url.endsWith('/worker.js'))).toBe(true)
	})

	test('say the connection failed when a download does, and keep no changed file meanwhile', async () => {
		const { adapter, files } = memoryAdapter(new Map([['plugin/ocr/eng.traineddata.gz', new TextEncoder().encode('tampered')]]))
		const failure = await ocrFiles(adapter, 'plugin/ocr', needed, async () => Promise.reject(new Error('offline')), undefined, manifest).catch((error: unknown) => error)
		expect((failure as OcrUnavailable).reason).toBe('offline')
		expect((failure as OcrUnavailable).cause).toBeInstanceOf(Error)
		expect(files.has('plugin/ocr/eng.traineddata.gz')).toBe(false)
	})
})
