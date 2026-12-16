/*
	──────────────────────────────
	      What OCR downloads
	──────────────────────────────
	Making scans searchable runs Tesseract (`tesseract.js`): a worker script, a WASM engine and one model
	per language, ~4 MB for the engine plus ~2–3 MB per language. That is too large to ship in `main.js`,
	so it is downloaded the first time it is used from a fixed address (assets of an Oxidian release on
	GitHub), and every file is checked against the size and SHA-256 written here: downloaded WASM runs
	inside Obsidian (Docs/PDFs (design).md → Libraries, How the code reaches the device).

	→ KEY: the files are the assets of the release `ocr-assets-7.0.0` of Refzlund/project-oxidian (`ocrRelease`).
	  It is NOT that repository's latest release: devices update the plugin from `releases/latest`.
	  `ocrAvailable()` still guards every start: it says false while any address, size or hash is a
	  placeholder or isn't a GitHub release download, and nothing is downloaded then.
	→ KEY: the worker and the engines are tesseract.js's own published files, byte for byte
	  (`assets.test.ts` checks them against the installed packages). The worker must be the SAME version as
	  the `tesseract.js` bundled in `main.js`: the two talk through tesseract.js's private message protocol.
	  A new tesseract.js means a new release (`ocr-assets-<version>`) with its own versioned file names.
	→ NOTE: this module is pure (no Obsidian), so the tools' start path can ask `ocrAvailable()` cheaply.
*/

/** Marks an address or hash that hasn't been filled in yet. */
export const PLACEHOLDER = 'PLACEHOLDER'

/** One published file OCR needs. */
export interface OcrAsset {
	/** Its file name, in the release and in the plugin's `ocr` folder. */
	name: string
	/** Its release-asset address: `https://github.com/<owner>/<repo>/releases/download/<tag>/<file>`. */
	url: string
	/** Its length in bytes: a download of any other length is refused before it is hashed. */
	size: number
	/** SHA-256 of the file, lower-case hex. */
	sha256: string
}

/** Every file OCR can download. */
export interface OcrManifest {
	/** tesseract.js's worker script (`tesseract.js/dist/worker.min.js`). */
	worker: OcrAsset
	/**
	 * The engine, with its WASM inside the script (`tesseract.js-core`'s LSTM-only builds). One is
	 * downloaded: the SIMD build where the device runs WASM SIMD, the plain one elsewhere.
	 */
	core: { simd: OcrAsset; plain: OcrAsset }
	/** A model per language, by Tesseract's code (`dan`, `eng`): `<code>.traineddata.gz`, LSTM "best_int". */
	languages: Readonly<Record<string, OcrAsset>>
}

/** Where OCR's files are published: the release's download address, each file's name after it. */
export const ocrRelease = 'https://github.com/Refzlund/project-oxidian/releases/download/ocr-assets-7.0.0/'

/** One file of the OCR release: its address is the release's, followed by its name. */
const released = (name: string, size: number, sha256: string): OcrAsset => ({ name, url: ocrRelease + name, size, sha256 })

/**
 * The OCR release, `ocr-assets-7.0.0`, where each file came from:
 * - `tesseract-worker-7.0.0.min.js` = `tesseract.js` 7.0.0's `dist/worker.min.js`;
 * - `tesseract-core-simd-lstm-7.0.0.wasm.js` and `tesseract-core-lstm-7.0.0.wasm.js` = the files of the same
 *   names without `-7.0.0` in `tesseract.js-core` 7.0.0;
 * - `dan.traineddata.gz` and `eng.traineddata.gz` = `4.0.0_best_int/<code>.traineddata.gz` of the npm packages
 *   `@tesseract.js-data/dan` and `@tesseract.js-data/eng` 1.0.0 (tesseract.js's own default models).
 * The versioned names let a later tesseract.js sit beside this one.
 */
export const ocrManifest: OcrManifest = {
	worker: released('tesseract-worker-7.0.0.min.js', 111_307, '576b7df7e3393e137e51849357c9adb53fe7ac1bb69bfa06cf3d61520f182c6d'),
	core: {
		simd: released('tesseract-core-simd-lstm-7.0.0.wasm.js', 3_899_472, 'c58b46a4c796c0b8afccf77591d5b875b6896b45d402bbce8caa6f5362447b38'),
		plain: released('tesseract-core-lstm-7.0.0.wasm.js', 3_896_484, 'eef5f8b2f8e20e150680b20adaec4a60babafee3adbe8a94583c81fee46e8680')
	},
	languages: {
		dan: released('dan.traineddata.gz', 1_845_116, '6af1a07c22894b728ebc75f0fd0c8519eca002cfab6da903eb4d62e24f163abc'),
		eng: released('eng.traineddata.gz', 2_952_873, '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91')
	}
}

/** The only place assets may come from: GitHub's release downloads, over HTTPS. */
const releaseAddress = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[^/\s]+\/[^/\s]+$/

/** Whether one asset has a real release address, a length and a SHA-256. */
const assetConfigured = (asset: OcrAsset) => releaseAddress.test(asset.url) && Number.isInteger(asset.size) && asset.size > 0 && /^[0-9a-f]{64}$/.test(asset.sha256)

/** Every asset a manifest names. */
export const allAssets = (manifest: OcrManifest): OcrAsset[] => [manifest.worker, manifest.core.simd, manifest.core.plain, ...Object.values(manifest.languages)]

/** Whether every asset of a manifest is filled in: nothing is downloaded otherwise. */
export const assetsConfigured = (manifest: OcrManifest = ocrManifest): boolean => allAssets(manifest).every(assetConfigured)

/** Whether OCR can be offered at all: its assets are published and pinned. */
export const ocrAvailable = (): boolean => assetsConfigured()

/**
 * The language codes a setting names: separated by commas, plus signs or spaces, lower-cased, each once.
 *
 * @param setting - `settings.pdf.ocrLanguages`, such as `dan,eng` or `eng + deu`
 * @example parseLanguages(' Dan, eng+dan ') // ['dan', 'eng']
 */
export function parseLanguages(setting: string): string[] {
	const codes = setting
		.toLowerCase()
		.split(/[\s,+]+/)
		.filter(Boolean)
	return [...new Set(codes)]
}

/** Which languages a manifest can read, and which of those asked for it can't. */
export function knownLanguages(codes: readonly string[], manifest: OcrManifest = ocrManifest): { known: string[]; unknown: string[] } {
	const known = codes.filter((code) => Object.hasOwn(manifest.languages, code))
	return { known, unknown: codes.filter((code) => !known.includes(code)) }
}

/**
 * The languages a setting or a dialog's field names, or why they can't be read, in words for the person.
 *
 * @param text - Tesseract codes, such as `dan,eng`
 * @example readLanguages('eng, deu') // { error: 'Text recognition can’t read deu yet. It reads dan, eng.' }
 */
export function readLanguages(text: string, manifest: OcrManifest = ocrManifest): { value: string[]; error?: undefined } | { value?: undefined; error: string } {
	const { known, unknown } = knownLanguages(parseLanguages(text), manifest)
	const offered = Object.keys(manifest.languages).join(', ')
	if (unknown.length) return { error: `Text recognition can’t read ${unknown.join(', ')} yet. It reads ${offered}.` }
	if (!known.length) return { error: `Name the languages to read: ${offered}.` }
	return { value: known }
}

/**
 * The files one run needs: the worker, one engine and the languages' models.
 *
 * @param languages - codes the manifest has (`knownLanguages`)
 * @param simd - the device runs WASM SIMD (`wasmSimd`)
 * @throws RangeError for a language the manifest doesn't have
 */
export function assetsNeeded(languages: readonly string[], simd: boolean, manifest: OcrManifest = ocrManifest): { worker: OcrAsset; core: OcrAsset; languages: Record<string, OcrAsset> } {
	const models: Record<string, OcrAsset> = {}
	for (const code of languages) {
		if (!Object.hasOwn(manifest.languages, code)) throw new RangeError(`Text recognition has no model for “${code}”`)
		models[code] = manifest.languages[code]
	}
	return { worker: manifest.worker, core: simd ? manifest.core.simd : manifest.core.plain, languages: models }
}

/**
 * The smallest WASM module that uses a SIMD instruction (`i8x16.popcnt` on a `v128.const`), as the
 * `wasm-feature-detect` package tests for it: a runtime that validates it runs WASM SIMD.
 */
const simdProbe = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])

/** Whether this device runs WASM SIMD, which the faster engine needs (iOS before 16.4 doesn't). */
export const wasmSimd = (): boolean => typeof WebAssembly === 'object' && WebAssembly.validate(simdProbe)
