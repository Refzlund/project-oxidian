/*
	──────────────────────────────
	   Recognised words as a page's text
	──────────────────────────────
	Turns the words read from a picture of a page (`words.ts`) into the text content PDF.js would have given for
	that page, had its letters been text: one run per line, with the spaces between its words in it, a run of
	white space where a gap is too wide to be one, and a line's end marked on its last run. The page layer
	(`render/page-layer.ts` `textContent`) hands it on in place of an empty page's own, so selecting, finding,
	marking and quoting need not know that the page was read from a picture.

	→ KEY: the same shape as PDF.js's, field for field (`text-content.test.ts` holds it to a real page's): a run's
	  transform is its type size along its baseline and up from it, in user space, and its width runs along it.
	→ KEY: where each character sits comes with it (`edges`, as `render/glyph-edges.ts` gives them): PDF.js can't
	  tell, as the page draws no glyphs. So a selection covers the letters in the picture, not evenly spread ones.
	→ NOTE: the type size is worked out from the letters' heights, not read: it is the size whose usual box
	  (`usualBox`) just covers the line's letters, so a selection's height is theirs.
	→ NOTE: `placement.ts` `textItemsOf` gives *PDF to Markdown* a run per WORD instead: that reader joins words
	  by their places, and a run without a space at its end would join `Date` and `Signature` here.
*/

import type { PageGeometry } from '../core/types'
import { usualBox } from '../render/glyph-edges'
import type { PageEdges } from '../render/page-text'
import type { TextContent, TextItem } from '../render/pdfjs-types'
import { pictureOnPage } from './placement'
import type { OcrWord } from './words'

/** The font id recognised runs carry (`TextItem.fontName`): a page read from a picture has no fonts of its own. */
export const recognisedFont = 'oxidian-ocr'

/** A page's recognised text, as the page layer takes it. */
export interface RecognisedText {
	content: TextContent
	/** Where each run's characters sit along it, in the runs' order. */
	edges: PageEdges
}

/** A gap between words wider than this many type sizes is no space of the line: the run ends there, as PDF.js's does. */
const widestSpace = 1

/** A word this unsure is left out: letters seen in a picture's texture or a ruled line. */
const leastConfidence = 20
/** So is one with no letter or digit (`|`, `_`, `—`, what ruled lines and boxes read as) below this. */
const leastConfidenceOfMarks = 60

/** Whether a word is worth having as text. */
const isSure = (word: OcrWord) => word.confidence >= (/[\p{L}\p{N}]/u.test(word.text) ? leastConfidence : leastConfidenceOfMarks)

/** A letter this many times taller than the line's middle one is no letter of it (a rule or a box's side read as `|`). */
const tooTall = 1.7

/** The middle value of some numbers (0 for none). */
const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0

/** The size of a line's type (pixels): the one whose usual box reaches the tops and feet of its letters. */
function typeSize(line: readonly OcrWord[]): number {
	const reach = (heights: number[]) => {
		const usual = median(heights)
		return Math.max(0, ...heights.filter((height) => height <= usual * tooTall))
	}
	const rise = reach(line.map((word) => word.baseline - word.box.y0))
	const drop = reach(line.map((word) => word.box.y1 - word.baseline))
	// (Feet deeper than any type's, a word touching the line below, don't make the letters bigger.)
	return rise > 0 ? Math.max(rise / usualBox.ascent, Math.min(drop / -usualBox.descent, (rise / usualBox.ascent) * 1.3)) : line[0].lineHeight
}

/** Splits a line where the gap between two words is too wide to be a space of it. */
function pieces(line: readonly OcrWord[], size: number): OcrWord[][] {
	const out: OcrWord[][] = []
	for (const word of line) {
		const before = out.at(-1)?.at(-1)
		if (before && word.box.x0 >= before.box.x0 && word.box.x0 - before.box.x1 <= widestSpace * size) out.at(-1)!.push(word)
		else out.push([word])
	}
	return out
}

/** Words' characters along the picture (x), the space between two words taking the gap between them. */
function characterEdges(words: readonly OcrWord[]): number[] {
	const edges: number[] = []
	for (const word of words) {
		const { text, box } = word
		const own = word.edges?.length === text.length + 1 ? word.edges : Array.from({ length: text.length + 1 }, (_, k) => box.x0 + ((box.x1 - box.x0) * k) / text.length)
		edges.push(...own)
	}
	// (Two words' boxes may touch or overlap: a character is then narrow, never backwards.)
	for (let i = 1; i < edges.length; i++) edges[i] = Math.max(edges[i], edges[i - 1])
	return edges
}

/**
 * A page's text content from the words read from its picture.
 *
 * @param words - in reading order, a line's words following each other
 * @param picture - the picture's size in pixels; it shows the page's whole visible box, turned by `/Rotate`
 * @returns its runs and where their characters sit; no runs when nothing read is worth having
 */
export function recognisedText(words: readonly OcrWord[], picture: { width: number; height: number }, geometry: PageGeometry): RecognisedText {
	const { sx, sy, along, at } = pictureOnPage(picture, geometry)
	const lines = new Map<number, OcrWord[]>()
	for (const word of words) {
		if (!word.text || !(word.box.x1 > word.box.x0) || !isSure(word)) continue
		const line = lines.get(word.line)
		if (line) line.push(word)
		else lines.set(word.line, [word])
	}

	const items: TextItem[] = []
	const edges: (readonly number[] | null)[] = []
	/** One run: its string from picture x `x0` to `x1`, its baseline's height at each. */
	const push = (str: string, x0: number, y0: number, x1: number, y1: number, size: number, characters: number[] | null) => {
		const from = at(x0, y0)
		const to = at(x1, y1)
		const width = Math.hypot(to.x - from.x, to.y - from.y)
		const run = width > 0 ? { x: (to.x - from.x) / width, y: (to.y - from.y) / width } : along
		const height = size * sy
		// (Up from the baseline is a quarter turn anticlockwise from along it: user space's y runs up, and a picture
		// shows its page turned, never mirrored. `|| 0` turns -0 into 0.)
		items.push({ str, dir: 'ltr', transform: [run.x * height, run.y * height, -run.y * height || 0, run.x * height, from.x, from.y], width, height, fontName: recognisedFont, hasEOL: false })
		const share = x1 > x0 ? width / ((x1 - x0) * sx) : 1
		edges.push(characters?.map((x) => (x - x0) * sx * share) ?? null)
	}

	for (const line of lines.values()) {
		const size = typeSize(line)
		const split = pieces(line, size)
		for (const [i, piece] of split.entries()) {
			const first = piece[0]
			const last = piece[piece.length - 1]
			// Its baseline: level, unless the scan leans enough to leave its letters.
			const middle = median(piece.map((word) => word.baseline))
			const [y0, y1] = Math.abs(last.baseline - first.baseline) > size * 0.1 ? [first.baseline, last.baseline] : [middle, middle]
			push(piece.map((word) => word.text).join(' '), first.box.x0, y0, last.box.x1, y1, size, characterEdges(piece))
			const next = split[i + 1]?.[0]
			// (A wide gap is a run of its own, as PDF.js writes it; nothing where the next piece starts back to the left.)
			if (next && next.box.x0 > last.box.x1) push(' ', last.box.x1, y1, next.box.x0, y1, size, [last.box.x1, next.box.x0])
		}
		if (items.length) items[items.length - 1].hasEOL = true
	}
	// (PDF.js marks no line's end after the page's last.)
	if (items.length) items[items.length - 1].hasEOL = false

	return {
		content: { items, styles: { [recognisedFont]: { fontFamily: 'sans-serif', ascent: usualBox.ascent, descent: usualBox.descent, vertical: false } }, recognised: true },
		edges
	}
}
