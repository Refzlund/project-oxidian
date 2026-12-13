/*
	──────────────────────────────
	   Where OCR lives in the plugin
	──────────────────────────────
	The tools reach Obsidian through `app` alone, but OCR needs two things only the plugin knows: its own
	folder (where the downloaded files are kept) and the *Languages* setting. `registerPdfTools` registers
	how to read them when Oxidian starts; OCR reads them when it runs, so a changed setting applies at once.

	→ NOTE: tiny and import-free on purpose: `tools/register.ts`, on Oxidian's start path, imports it.
*/

/** Where OCR keeps its files and which languages it reads, as the plugin knows them now. */
export interface OcrPlace {
	/** The plugin's own folder (`manifest.dir`), vault-relative. */
	pluginDir: string
	/** The *Languages* setting (`settings.pdf.ocrLanguages`): Tesseract codes, such as `dan,eng`. */
	languages: string
}

let current: (() => OcrPlace) | null = null

/**
 * Says how OCR reads the plugin's folder and its languages setting.
 *
 * @returns a function that forgets it again
 */
export function registerOcrPlace(read: () => OcrPlace): () => void {
	current = read
	return () => {
		if (current === read) current = null
	}
}

/** The plugin's folder and languages setting now; null before the plugin registered them. */
export const ocrPlace = (): OcrPlace | null => current?.() ?? null
