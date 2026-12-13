/*
	──────────────────────────────
	  OCR's files, downloaded once
	──────────────────────────────
	Brings the files one OCR run needs (`assets.ts`) into the plugin's `ocr` folder and hands them over
	as bytes, each checked against its pinned length and SHA-256. A file that doesn't match, on disk or
	downloaded, is deleted and refused (Docs/PDFs (design).md → How the code reaches the device).

	→ KEY: the bytes handed to the engine are the bytes that were checked, read once: a file changed on
	  disk after it was checked can't reach the engine.
	→ KEY: nothing is downloaded while the manifest has placeholders (`OcrUnavailable('not-published')`),
	  and only from the manifest's addresses, through the fetcher the caller passes (`requestUrl`).
*/

import type { DataAdapter } from 'obsidian'
import { sha256Hex } from '../tools/vault-io'
import { assetsConfigured, ocrManifest, type OcrAsset, type OcrManifest } from './assets'

/** Why OCR's files couldn't be made ready. */
export class OcrUnavailable extends Error {
	/**
	 * @param reason - `not-published`: the release isn't filled in yet; `offline`: a download failed;
	 *   `mismatch`: a file isn't the one Oxidian pins
	 */
	constructor(
		readonly reason: 'not-published' | 'offline' | 'mismatch',
		message: string,
		options?: ErrorOptions
	) {
		super(message, options)
		this.name = 'OcrUnavailable'
	}
}

/** The files of one OCR run, each the pinned file. */
export interface OcrFiles {
	/** tesseract.js's worker script. */
	worker: Uint8Array
	/** The engine script (its WASM inside), and which build it is. */
	core: Uint8Array
	coreName: string
	/** The gzipped models, by language code. */
	languages: Record<string, Uint8Array>
}

/** What one run needs, as `assetsNeeded` gives it. */
export interface NeededAssets {
	worker: OcrAsset
	core: OcrAsset
	languages: Record<string, OcrAsset>
}

/** Downloads one address's bytes (`requestUrl` in Obsidian). */
export type FetchBytes = (url: string) => Promise<Uint8Array>

/** The folder OCR's files are kept in, inside the plugin's own folder (`manifest.dir`). */
export const ocrFolder = (pluginDir: string) => `${pluginDir}/ocr`

/** Whether bytes are exactly the file an asset pins: its length first, then its SHA-256. */
export async function matchesPin(bytes: Uint8Array, asset: OcrAsset): Promise<boolean> {
	return bytes.length === asset.size && (await sha256Hex(bytes)) === asset.sha256
}

/** Whether the connection is one the person pays for by the byte (Android reports it; iOS doesn't). */
export function onMeteredConnection(): boolean {
	const connection = (navigator as Navigator & { connection?: { type?: string; saveData?: boolean } }).connection
	return connection?.saveData === true || connection?.type === 'cellular'
}

/** The needed assets as one list, each once. */
const listOf = (needed: NeededAssets) => [needed.worker, needed.core, ...Object.values(needed.languages)]

/**
 * The needed files that aren't in the folder as the pinned file: what a run would download.
 *
 * @param folder - `ocrFolder(…)`
 */
export async function missingAssets(adapter: DataAdapter, folder: string, needed: NeededAssets): Promise<OcrAsset[]> {
	const missing: OcrAsset[] = []
	for (const asset of listOf(needed)) {
		const path = `${folder}/${asset.name}`
		if (!(await adapter.exists(path)) || !(await matchesPin(new Uint8Array(await adapter.readBinary(path)), asset))) missing.push(asset)
	}
	return missing
}

/**
 * Reads one asset from the folder, downloading it first when it isn't there as the pinned file.
 *
 * @throws {OcrUnavailable} `offline` when the download fails, `mismatch` when it isn't the pinned file
 */
async function readOrFetch(adapter: DataAdapter, folder: string, asset: OcrAsset, fetchBytes: FetchBytes, progress?: (asset: OcrAsset) => void): Promise<Uint8Array> {
	const path = `${folder}/${asset.name}`
	if (await adapter.exists(path)) {
		const kept = new Uint8Array(await adapter.readBinary(path))
		if (await matchesPin(kept, asset)) return kept
		// Not the pinned file (an older version, a broken download, or changed by something else): never run.
		await adapter.remove(path)
	}
	progress?.(asset)
	let bytes: Uint8Array
	try {
		bytes = await fetchBytes(asset.url)
	} catch (error) {
		throw new OcrUnavailable('offline', `Text recognition needs to download ${asset.name} once, and the download failed. Check the connection and try again.`, { cause: error })
	}
	if (!(await matchesPin(bytes, asset))) throw new OcrUnavailable('mismatch', `The downloaded ${asset.name} isn’t the file Oxidian expects, so it was refused.`)
	await adapter.writeBinary(path, bytes.slice().buffer as ArrayBuffer)
	return bytes
}

/**
 * The files one run needs, from the plugin's folder, downloading what is missing.
 *
 * @param folder - `ocrFolder(manifest.dir)`; made when missing
 * @param needed - `assetsNeeded(…)`, from `manifest`
 * @param fetchBytes - downloads a release asset
 * @param progress - told each file as its download starts
 * @param manifest - checked to be filled in before anything else happens (the default is Oxidian's own)
 * @throws {OcrUnavailable} when the release isn't published yet, a download fails, or a file doesn't
 *   match its pin
 */
export async function ocrFiles(
	adapter: DataAdapter,
	folder: string,
	needed: NeededAssets,
	fetchBytes: FetchBytes,
	progress?: (asset: OcrAsset) => void,
	manifest: OcrManifest = ocrManifest
): Promise<OcrFiles> {
	if (!assetsConfigured(manifest)) throw new OcrUnavailable('not-published', 'Text recognition isn’t available yet.')
	if (!(await adapter.exists(folder))) await adapter.mkdir(folder)
	const read = (asset: OcrAsset) => readOrFetch(adapter, folder, asset, fetchBytes, progress)
	const languages: Record<string, Uint8Array> = {}
	for (const [code, asset] of Object.entries(needed.languages)) languages[code] = await read(asset)
	return { worker: await read(needed.worker), core: await read(needed.core), coreName: needed.core.name, languages }
}
