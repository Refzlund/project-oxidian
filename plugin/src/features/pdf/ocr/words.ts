/*
	──────────────────────────────
	   Words read from a picture
	──────────────────────────────
	What text recognition gives the rest of Oxidian: each word with its box in the picture it was read
	from, the baseline and height of its line, its confidence, and which line it is on. The engine
	(`engine.ts`) fills it from Tesseract's blocks; tests fill it by hand, as a fake recogniser.

	→ KEY: everything here is in the PICTURE's pixels (y down, origin top-left). `placement.ts` turns
	  them into the page's user space, given what the picture showed.
*/

/** A box in a picture: pixels from its top-left corner, y down. */
export interface PixelBox {
	x0: number
	y0: number
	x1: number
	y1: number
}

/** A word read from a picture. */
export interface OcrWord {
	/** The word, without spaces around it. */
	text: string
	/** Where its letters are. */
	box: PixelBox
	/** The y of its line's baseline at the word's middle: letters sit on it, descenders go below. */
	baseline: number
	/** Its line's height, from the top of its tallest letters to the bottom of its descenders. */
	lineHeight: number
	/** How sure the recogniser is, 0–100. */
	confidence: number
	/** Its line, counting from 0 in reading order: the words of one line share it and follow each other. */
	line: number
	/**
	 * Where its characters begin and end across the picture (x, one more than `text.length`, never running back):
	 * absent when the recogniser gave no box for each.
	 */
	edges?: number[]
}

/** Reads the words of one picture (a PNG). */
export type Recognise = (png: Uint8Array) => Promise<OcrWord[]>

/** The part of Tesseract's `blocks` output this reads (tesseract.js `Block`, `Line`, `Word`). */
export interface TesseractBlock {
	paragraphs: {
		lines: {
			bbox: PixelBox
			/** From (x0, y0) to (x1, y1); absent when Tesseract found none. */
			baseline?: { x0: number; y0: number; x1: number; y1: number } | null
			words: { text: string; confidence: number; bbox: PixelBox; symbols?: { text: string; bbox: PixelBox }[] | null }[]
		}[]
	}[]
}

/** The y of a baseline at x, along the line from its start to its end (a level line when it has no length). */
function baselineAt(baseline: { x0: number; y0: number; x1: number; y1: number }, x: number): number {
	const run = baseline.x1 - baseline.x0
	return run ? baseline.y0 + ((baseline.y1 - baseline.y0) * (x - baseline.x0)) / run : baseline.y0
}

/**
 * Where a word's characters begin and end, from its symbols' boxes: a box is only a letter's ink, so two letters
 * meet halfway between theirs, and the word begins and ends where its own box does.
 * @returns undefined when the symbols don't spell the word (Tesseract sometimes splits or merges letters)
 */
function characterEdges(word: { text: string; bbox: PixelBox; symbols?: { text: string; bbox: PixelBox }[] | null }): number[] | undefined {
	const symbols = word.symbols?.filter((symbol) => symbol.text) ?? []
	if (!symbols.length || symbols.map((symbol) => symbol.text).join('') !== word.text) return undefined

	const edges: number[] = [word.bbox.x0]
	for (const [i, { text, bbox }] of symbols.entries()) {
		const from = edges[edges.length - 1]
		const next = symbols[i + 1]
		const to = Math.max(from, next ? (bbox.x1 + next.bbox.x0) / 2 : word.bbox.x1)
		// (A symbol of several characters, a ligature or a letter written as two units, shares its width.)
		for (let k = 1; k <= text.length; k++) edges.push(from + ((to - from) * k) / text.length)
	}
	return edges
}

/**
 * The words of Tesseract's blocks, in its reading order, each with its line's baseline and height.
 * A word with no letters (only spaces) is left out.
 *
 * @param blocks - tesseract.js's `data.blocks` (recognised with `{ blocks: true }`); null gives none
 */
export function wordsFromBlocks(blocks: readonly TesseractBlock[] | null): OcrWord[] {
	const words: OcrWord[] = []
	let line = 0
	for (const block of blocks ?? []) {
		for (const paragraph of block.paragraphs) {
			for (const row of paragraph.lines) {
				const lineHeight = row.bbox.y1 - row.bbox.y0
				let wrote = false
				for (const word of row.words) {
					const text = word.text.trim()
					if (!text) continue
					const middle = (word.bbox.x0 + word.bbox.x1) / 2
					// Without a baseline, descenders are taken as a fifth of the line, as in most Latin type.
					const baseline = row.baseline ? baselineAt(row.baseline, middle) : row.bbox.y1 - lineHeight / 5
					const edges = characterEdges({ ...word, text })
					words.push({ text, box: { ...word.bbox }, baseline, lineHeight, confidence: word.confidence, line, ...(edges ? { edges } : {}) })
					wrote = true
				}
				if (wrote) line++
			}
		}
	}
	return words
}
