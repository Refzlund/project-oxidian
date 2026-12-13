/*
	──────────────────────────────
	       Make searchable
	──────────────────────────────
	The whole of *Make searchable* apart from Obsidian: each chosen page that has no text yet is pictured,
	read, and its words written under it as an invisible text layer (`write/ocr-layer.ts`). The picture,
	the "has text" check and the recogniser are passed in, so tests run it on a fake recogniser and the
	tools on PDF.js and Tesseract.

	→ KEY: a page that already has text is left as it is: recognising it would put every word in the file
	  twice, and a search would find each one twice.
	→ KEY: the writing layer (pdf-lib) is reached through `import()`, as every tool reaches it.
*/

import type { PageNumber } from '../core/types'
import type { OcrLayerOptions, OcrPage } from '../write/ocr-layer'
import type { Recognise } from './words'

/** A picture of a page as a reader shows it (visible box, its `/Rotate`), for the recogniser. */
export interface PagePicture {
	png: Uint8Array
	width: number
	height: number
}

/** What *Make searchable* needs from where it runs. */
export interface SearchableDeps {
	/** Pictures a page (1-based). */
	picture(page: PageNumber): Promise<PagePicture>
	/** Whether a page already has text a reader can find. */
	hasText(page: PageNumber): Promise<boolean>
	recognise: Recognise
	/** Told each page as it is read. */
	progress?(text: string): void
}

/** What came of it. */
export interface SearchableResult {
	/** The searchable copy; null when no page needed reading or none showed any text (nothing to write). */
	bytes: Uint8Array | null
	/** Pages read, and pages left alone because they already had text. */
	recognised: PageNumber[]
	skipped: PageNumber[]
	/** Words written. */
	words: number
	/** What the copy lacks, in words for the person. */
	notes: string[]
}

/**
 * Reads the chosen pages that have no text and writes what was read under them, in a copy.
 *
 * @param bytes - the PDF; never changed
 * @param pages - the pages to make searchable, 1-based
 * @param options - the input's password and what to do about it, and the font to write in
 */
export async function makeSearchable(bytes: Uint8Array, pages: readonly PageNumber[], deps: SearchableDeps, options: OcrLayerOptions = {}): Promise<SearchableResult> {
	const read: OcrPage[] = []
	const skipped: PageNumber[] = []
	for (const [i, page] of pages.entries()) {
		if (await deps.hasText(page)) {
			skipped.push(page)
			continue
		}
		deps.progress?.(`Reading page ${page} (${i + 1} of ${pages.length})`)
		const picture = await deps.picture(page)
		read.push({ page, picture: { width: picture.width, height: picture.height }, words: await deps.recognise(picture.png) })
	}

	const recognised = read.map((entry) => entry.page)
	const notes: string[] = []
	const empty = read.filter((entry) => !entry.words.length).map((entry) => entry.page)
	if (empty.length) notes.push(`No text was found on ${empty.length === 1 ? `page ${empty[0]}` : `pages ${empty.join(', ')}`}.`)
	// Nothing read, nothing to write: a copy would be the original under a new name.
	if (!read.some((entry) => entry.words.length)) return { bytes: null, recognised, skipped, words: 0, notes }

	deps.progress?.('Writing the text layer')
	const { addOcrLayer } = await import('../write/ocr-layer')
	const layer = await addOcrLayer(bytes, read, options)
	return { bytes: layer.bytes, recognised, skipped, words: layer.words, notes: [...notes, ...layer.notes] }
}
