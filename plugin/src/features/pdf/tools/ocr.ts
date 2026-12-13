/*
	──────────────────────────────
	     OCR, downloaded on first use
	──────────────────────────────
	Making scans searchable needs Tesseract (`tesseract.js`, its WASM engine and a model per language:
	~2–3 MB each), too large to ship in `main.js`. It is downloaded the first time it is used from a
	fixed address (assets of an Oxidian release on GitHub) and every file is checked against a SHA-256
	written into this code: a file that doesn't match is deleted and refused, since downloaded WASM runs
	inside Obsidian (Docs/PDFs (design).md → Libraries, How the code reaches the device).

	→ KEY: OCR is OFF until the assets are published. `ocrAssets` holds placeholders, `ocrAvailable()`
	  says false while any remains, and nothing is ever downloaded until Arthur publishes the release
	  and fills in each file's address and hash.
	→ TODO(Arthur): publish the Tesseract assets as a GitHub release of Oxidian, then replace each
	  `PLACEHOLDER` below with its asset URL and its SHA-256 (`sha256sum <file>`).
*/

import { requestUrl, type App } from 'obsidian'
import { sha256Hex } from './vault-io'

/** Marks an address or hash that hasn't been filled in yet. */
export const PLACEHOLDER = 'PLACEHOLDER'

/** One file OCR needs, where it comes from, and the hash it must have. */
export interface OcrAsset {
	/** Its file name in the plugin's `ocr` folder. */
	name: string
	/** A fixed GitHub release-asset address (`https://github.com/<owner>/<repo>/releases/download/<tag>/<file>`). */
	url: string
	/** SHA-256 of the file, lower-case hex. */
	sha256: string
}

/** The engine and the default languages (Danish and English, as the design's setting defaults to). */
export const ocrAssets: readonly OcrAsset[] = [
	{ name: 'tesseract-worker.min.js', url: PLACEHOLDER, sha256: PLACEHOLDER },
	{ name: 'tesseract-core-simd-lstm.wasm.js', url: PLACEHOLDER, sha256: PLACEHOLDER },
	{ name: 'dan.traineddata.gz', url: PLACEHOLDER, sha256: PLACEHOLDER },
	{ name: 'eng.traineddata.gz', url: PLACEHOLDER, sha256: PLACEHOLDER }
]

/** The only host assets may come from: GitHub's release downloads, over HTTPS. */
const releaseAddress = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[^/\s]+\/[^/\s]+$/

/** Whether every asset has a real release address and a SHA-256 (nothing is downloaded otherwise). */
export function assetsConfigured(assets: readonly OcrAsset[] = ocrAssets): boolean {
	return assets.every((asset) => releaseAddress.test(asset.url) && /^[0-9a-f]{64}$/.test(asset.sha256))
}

/** Whether OCR can be offered at all: its assets are published and pinned. */
export const ocrAvailable = () => assetsConfigured()

/** Whether downloaded bytes are the file the code pins. */
export async function matchesPin(bytes: Uint8Array, asset: OcrAsset): Promise<boolean> {
	return (await sha256Hex(bytes)) === asset.sha256
}

/** Whether the connection is one the person pays for by the byte (Android reports it; iOS doesn't). */
export function onMeteredConnection(): boolean {
	const connection = (navigator as Navigator & { connection?: { type?: string; saveData?: boolean } }).connection
	return connection?.saveData === true || connection?.type === 'cellular'
}

/** Why the assets couldn't be made ready. */
export class OcrUnavailable extends Error {
	constructor(
		readonly reason: 'not-published' | 'offline' | 'mismatch',
		message: string,
		options?: ErrorOptions
	) {
		super(message, options)
		this.name = 'OcrUnavailable'
	}
}

/**
 * Makes sure every OCR file is in the plugin's folder and matches its pin, downloading what is missing.
 * A file that doesn't match (on disk or downloaded) is deleted and refused.
 *
 * @param folder - the plugin's own folder (`manifest.dir`)
 * @param progress - told each file as it is fetched
 * @returns the files' vault-relative paths, by name
 * @throws {OcrUnavailable} when the assets aren't published yet, the network is down, or a file
 *   doesn't match its hash
 */
export async function ensureOcrAssets(app: App, folder: string, progress?: (asset: OcrAsset, index: number) => void): Promise<Record<string, string>> {
	if (!assetsConfigured()) throw new OcrUnavailable('not-published', 'Text recognition isn’t available yet.')
	const { adapter } = app.vault
	const dir = `${folder}/ocr`
	if (!(await adapter.exists(dir))) await adapter.mkdir(dir)
	const paths: Record<string, string> = {}
	for (const [index, asset] of ocrAssets.entries()) {
		const path = `${dir}/${asset.name}`
		paths[asset.name] = path
		if (await adapter.exists(path)) {
			if (await matchesPin(new Uint8Array(await adapter.readBinary(path)), asset)) continue
			await adapter.remove(path)
		}
		progress?.(asset, index)
		let bytes: Uint8Array
		try {
			bytes = new Uint8Array((await requestUrl({ url: asset.url })).arrayBuffer)
		} catch (error) {
			throw new OcrUnavailable('offline', `Text recognition needs to download ${asset.name} once, and the download failed. Check the connection and try again.`, { cause: error })
		}
		if (!(await matchesPin(bytes, asset))) throw new OcrUnavailable('mismatch', `The downloaded ${asset.name} isn’t the file Oxidian expects, so it was refused.`)
		await adapter.writeBinary(path, bytes.slice().buffer as ArrayBuffer)
	}
	return paths
}
