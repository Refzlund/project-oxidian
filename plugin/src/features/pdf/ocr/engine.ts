/*
	──────────────────────────────
	   Tesseract, from pinned files
	──────────────────────────────
	Starts tesseract.js on the files `download.ts` checked, and reads pictures into words (`words.ts`).
	tesseract.js loads its worker, its engine and its language models from jsDelivr unless told
	otherwise, and falls back to it when a path is missing; here nothing may come from anywhere but the
	checked bytes (Docs/PDFs (design).md → How the code reaches the device).

	How: every file becomes a `blob:` address made from its checked bytes. The worker is started from a
	small BOOTSTRAP script (`bootstrapSource`) that replaces the worker's `fetch` and `importScripts` with
	ones that answer only a fixed set of made-up addresses (`oxidian-ocr://…`), each from its blob, and
	refuse everything else; then it loads tesseract.js's worker script. tesseract.js is given those
	made-up addresses for the engine and the models, so a default it would fill in (jsDelivr) is refused
	in the worker even if one slipped through.

	→ KEY: `tesseract.js` (its main-thread part, +17.2 KB in `main.js` as measured) is imported here only,
	  and this module only through `import()` (`run.ts`), so it is evaluated the first time text is
	  recognised, never when Oxidian starts or a tool's dialog opens.
	→ KEY: the language models are fetched by NAME (`langPath` + `<code>.traineddata.gz`), not passed as
	  `{ code, data }`: tesseract.js 7.0.0's `initialize` joins such objects' `data` where it means
	  `code` (`worker-script/index.js`), so that form can't initialise.
	→ GOTCHA: Obsidian's desktop app turns on `nodeIntegrationInWorker` (seen in 1.15.1's `app.asar`), so
	  this worker has a Node `process`, and the engine script (Emscripten) then runs in its NODE mode
	  (`require('fs')` rather than `fetch`). Its WASM is inside the script, so nothing should be read from
	  disk either way. In Obsidian 1.15.1 on Windows the worker and the SIMD engine start from these blobs in
	  about 0.2 s (2026-12-21, with an empty model: no page was read).
	→ NOTE: never run in tests: Bun has no Web Worker that can load these scripts. `engine.test.ts` checks
	  the bootstrap and the options tesseract.js is given; `real-engine.test.ts` runs the release's engine
	  itself (without this worker) on a rendered page, when it is given the release's English model.
*/

import type { OcrFiles } from './download'
import { wordsFromBlocks, type Recognise, type TesseractBlock } from './words'

/** The made-up address prefix the worker's files are asked for by; only the bootstrap answers it. */
export const pinnedScheme = 'oxidian-ocr://'

/** A started engine: reads pictures until it is stopped. */
export interface OcrEngine {
	recognise: Recognise
	/** Ends the worker and frees the files' blob addresses. */
	stop(): Promise<void>
}

/** What tesseract.js reports while it works: a stage (`loading tesseract core`, `recognizing text`) and 0–1. */
export type EngineProgress = (status: string, progress: number) => void

/**
 * The worker's first script: answers `fetch` and `importScripts` from `routes` only, then loads the worker.
 *
 * @param routes - made-up address → the `blob:` address holding that file's checked bytes
 * @param workerUrl - the `blob:` address of tesseract.js's worker script
 */
export function bootstrapSource(routes: Readonly<Record<string, string>>, workerUrl: string): string {
	return `'use strict';
(() => {
	const routes = new Map(Object.entries(${JSON.stringify(routes)}));
	const route = (address) => {
		const text = typeof address === 'string' ? address : address && typeof address.url === 'string' ? address.url : String(address);
		const target = routes.get(text);
		if (target === undefined) throw new Error('Oxidian’s text recognition may only read its own files; refused ' + text);
		return target;
	};
	const fetchFile = self.fetch.bind(self);
	const loadScripts = self.importScripts.bind(self);
	self.fetch = (address, init) => {
		try {
			return fetchFile(route(address), init);
		} catch (error) {
			return Promise.reject(error);
		}
	};
	self.importScripts = (...addresses) => loadScripts(...addresses.map(route));
	loadScripts(${JSON.stringify(workerUrl)});
})();
`
}

/**
 * Starts Tesseract on checked files.
 *
 * @param files - from `ocrFiles` (each the pinned file)
 * @param languages - the models to read with, all in `files`; Tesseract weighs them together
 * @param progress - told each stage of loading and reading
 * @throws RangeError for a language `files` has no model for (before anything starts)
 * @throws when the worker can't start or a model can't be loaded (tesseract.js's own message)
 */
export async function startEngine(files: OcrFiles, languages: readonly string[], progress?: EngineProgress): Promise<OcrEngine> {
	const lacking = languages.find((code) => !Object.hasOwn(files.languages, code))
	if (lacking !== undefined) throw new RangeError(`Text recognition’s files have no model for “${lacking}”`)

	const addresses: string[] = []
	const blobOf = (bytes: Uint8Array, type: string) => {
		const address = URL.createObjectURL(new Blob([bytes.slice()], { type }))
		addresses.push(address)
		return address
	}
	const free = () => addresses.forEach((address) => URL.revokeObjectURL(address))

	// The engine's address ends in `.js`, so tesseract.js loads exactly it instead of picking a build itself.
	const corePath = `${pinnedScheme}core/${files.coreName}`
	const langPath = `${pinnedScheme}lang`
	const routes: Record<string, string> = { [corePath]: blobOf(files.core, 'text/javascript') }
	for (const code of languages) routes[`${langPath}/${code}.traineddata.gz`] = blobOf(files.languages[code], 'application/gzip')
	const bootstrap = blobOf(new TextEncoder().encode(bootstrapSource(routes, blobOf(files.worker, 'text/javascript'))), 'text/javascript')

	try {
		const { createWorker, OEM } = await import('tesseract.js')
		const worker = await createWorker([...languages], OEM.LSTM_ONLY, {
			workerPath: bootstrap,
			// Start the worker from `workerPath` itself, not from a blob that `importScripts` it from wherever.
			workerBlobURL: false,
			corePath,
			langPath,
			gzip: true,
			// Not kept in IndexedDB as well: the checked files in the plugin's folder are the only copy.
			cacheMethod: 'none',
			logger: (message) => progress?.(message.status, message.progress)
		})
		return {
			async recognise(png) {
				const { data } = await worker.recognize(new Blob([png.slice()], { type: 'image/png' }), {}, { blocks: true, text: false })
				return wordsFromBlocks(data.blocks as unknown as TesseractBlock[] | null)
			},
			async stop() {
				try {
					await worker.terminate()
				} finally {
					free()
				}
			}
		}
	} catch (error) {
		free()
		throw error
	}
}
