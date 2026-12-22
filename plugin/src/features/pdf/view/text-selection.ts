import { findQuote } from '../core/anchor'
import { normalizeText } from '../core/normalize'
import { quoteText } from '../core/source'
import type { HighlightAnnotation, TextQuote, UserRect } from '../core/types'
import { coverStretches, isNumbered, matchRects, selectionRange, type CoverStretch, type PageText, type PageTexts } from '../render/page-text'

/*
	──────────────────────────────
	   Text selected on the pages
	──────────────────────────────
	What the selection pop-up and its items act on: text selected in the pages' text layer, split per page,
	each part with Obsidian's `selection=` numbers, its place in the page's text, its rectangles merged per
	line, and its quote; or a highlight clicked on the page.
*/

/** The part of a selection on one page. */
export interface PdfSelectionPart {
	/** 1-based page. */
	page: number
	/**
	 * Obsidian's `selection=` numbers: begin span, begin offset, end span, end offset (its text layer's spans);
	 * absent for a highlight stored without them, for words recognised on a page without text
	 * (`PageText.recognised`: they count this device's reading of it), and for words of a part of a page moved here
	 * (`TextItem.movedFrom`): another device, or Obsidian's own viewer, has no such spans. Its `quads` say where it is
	 * everywhere (`quote-text.ts` `passageTarget`).
	 */
	selection?: [number, number, number, number]
	/** Where the part is in the page's text (`render/page-text.ts` `pageText`); absent for a highlight clicked. */
	start?: number
	end?: number
	/** One rectangle per line of text, in user space: the glyphs' box (`matchRects`), what a mark covers. */
	quads: UserRect[]
	/**
	 * What a redaction of it must hide, where the PDF has it (`coverStretches`): one rectangle per line, reaching the
	 * whole type. Absent for a highlight clicked until it's read again from the page (`withCover`).
	 */
	cover?: CoverStretch[]
	/** The words with a little context either side, normalized as the core compares them (`core/anchor.ts`). */
	quote: TextQuote
}

/** Text selected on the pages (or a highlight clicked), as the pop-up's items get it. */
export interface PdfTextSelection {
	/** One part per page the selection touches, in page order. */
	parts: PdfSelectionPart[]
	/** The words, cleaned up for quoting (`core/source.ts` `quoteText`). */
	text: string
	/** Set when a highlight was clicked rather than text selected: the items act on it. */
	highlight?: HighlightAnnotation
}

/** A place in a page's text layer: a text run (Obsidian's span number, `data-idx`) and a character offset in it. */
export interface SpanPoint {
	run: number
	offset: number
}

/**
 * Characters of a span's text before a boundary point inside it (`node` is the span or a node within it, at any
 * depth: a span laid out on its glyphs holds one element per character, `render/text-fit.ts`).
 */
function offsetInSpan(span: Element, node: Node, offset: number): number {
	const before = span.ownerDocument.createRange()
	before.setStart(span, 0)
	before.setEnd(node, offset)
	return before.toString().length
}

/**
 * Where a DOM range starts and ends in one page's text layer, in Obsidian's numbering: the text spans carry
 * their run's number (`data-idx`, as Obsidian's own viewer numbers them: every text run of PDF.js's text
 * content counts, empty ones too, though those have no span).
 * @returns null when the range touches none of the layer's text
 */
export function rangeInLayer(range: Range, layer: Element): { begin: SpanPoint; end: SpanPoint } | null {
	const spans = [...layer.querySelectorAll('span[data-idx]')].filter((span) => range.intersectsNode(span))
	const first = spans[0]
	const last = spans.at(-1)
	if (!first || !last) return null
	const inside = (span: Element, node: Node) => span === node || span.contains(node)
	const begin = { run: Number(first.getAttribute('data-idx')), offset: inside(first, range.startContainer) ? offsetInSpan(first, range.startContainer, range.startOffset) : 0 }
	const end = { run: Number(last.getAttribute('data-idx')), offset: inside(last, range.endContainer) ? offsetInSpan(last, range.endContainer, range.endOffset) : (last.textContent?.length ?? 0) }
	return Number.isInteger(begin.run) && Number.isInteger(end.run) ? { begin, end } : null
}

/** How much of the shorter of two lines' heights must overlap for them to be one line. */
const sameLine = 0.5

/**
 * Rectangles (one per text run, `matchRects`) merged into one per line: runs that overlap in height by half
 * the shorter one and lie within a line's height of each other across. Columns further apart stay apart.
 * @returns lines from the top of the page down, each left to right
 */
export function lineQuads(rects: readonly UserRect[]): UserRect[] {
	const lines: UserRect[] = []
	const sorted = [...rects].sort((a, b) => b[3] - a[3] || a[0] - b[0])
	for (const rect of sorted) {
		const h = rect[3] - rect[1]
		const line = lines.find((l) => {
			const overlap = Math.min(l[3], rect[3]) - Math.max(l[1], rect[1])
			const reach = Math.max(h, l[3] - l[1])
			const gap = Math.max(l[0], rect[0]) - Math.min(l[2], rect[2])
			return overlap >= sameLine * Math.min(h, l[3] - l[1]) && gap <= reach
		})
		if (!line) {
			lines.push([...rect])
			continue
		}
		line[0] = Math.min(line[0], rect[0])
		line[1] = Math.min(line[1], rect[1])
		line[2] = Math.max(line[2], rect[2])
		line[3] = Math.max(line[3], rect[3])
	}
	return lines
}

/** Characters of context kept on either side of a quote (W3C TextQuoteSelector's prefix and suffix). */
export const quoteContext = 32

/**
 * A stretch of a page's text as a quote: its words and some context either side, cleaned up as the core
 * compares quotes (`normalizeText`), so the anchor finds it again after a re-typeset.
 */
export function quoteAt(text: string, start: number, end: number, context = quoteContext): TextQuote {
	return {
		exact: normalizeText(text.slice(start, end)).text,
		prefix: normalizeText(text.slice(Math.max(0, start - context * 2), start)).text.slice(-context),
		suffix: normalizeText(text.slice(end, end + context * 2)).text.slice(0, context)
	}
}

/** What a redaction of a stretch of a page's text must hide (`PdfSelectionPart.cover`). */
const covering = (page: number, text: PageText, start: number, end: number): CoverStretch[] => coverStretches(page, text, start, end).map((stretch) => ({ ...stretch, rects: lineQuads(stretch.rects), text: normalizeText(stretch.text).text }))

/**
 * One page's part of a selection, from where it begins and ends in that page's text layer.
 * @returns null when it holds no characters
 */
export function selectionPart(page: number, text: PageText, begin: SpanPoint, end: SpanPoint): PdfSelectionPart | null {
	const first = text.runs[begin.run]
	const last = text.runs[end.run]
	if (!first || !last) return null
	const start = first.start + Math.min(begin.offset, first.end - first.start)
	const stop = last.start + Math.min(end.offset, last.end - last.start)
	if (stop <= start) return null
	return {
		page,
		...(isNumbered(text, begin.run, end.run) ? { selection: [begin.run, begin.offset, end.run, end.offset] as [number, number, number, number] } : {}),
		start,
		end: stop,
		quads: lineQuads(matchRects(text, start, stop)),
		cover: covering(page, text, start, stop),
		quote: quoteAt(text.text, start, stop)
	}
}

/**
 * @description Where a mark's words are in its page's text: its `selection=` numbers when they name its quote's
 *   words, else its quote found on the page.
 *
 *   → GOTCHA: the numbers alone are not enough. They count the runs of the PDF the mark was made on, so after the
 *   PDF changed they can name other words (`core/remap.ts` `placedByQuote` refreshes them, but notes written
 *   before it still carry stale ones). Only the quote says which words the mark is on.
 * @param mark - a text mark, or a clicked highlight's selection part: its quote, and its numbers when it has them
 * @returns null when neither finds them (a page with no text, a quote the page doesn't hold)
 */
export function markStretch(mark: { quote: TextQuote; selection?: readonly [number, number, number, number] }, text: PageText): { start: number; end: number } | null {
	const words = normalizeText(mark.quote.exact).text
	const numbered = mark.selection ? selectionRange(text, mark.selection) : null
	if (numbered && normalizeText(text.text.slice(numbered.start, numbered.end)).text === words) return numbered
	if (!words) return null
	const found = findQuote(mark.quote, [text.text], 1)
	return found ? { start: found.start, end: found.end } : null
}

/**
 * A selection whose parts all have their `cover`: a clicked highlight's read again from its page, over the
 * words `markStretch` finds for it. A part whose words can't be found or read (reported) keeps none, and its
 * marks' lines stand in.
 */
export async function withCover(selection: PdfTextSelection, texts: PageTexts | null): Promise<PdfTextSelection> {
	if (!texts || selection.parts.every((part) => part.cover)) return selection
	const parts = await Promise.all(
		selection.parts.map(async (part) => {
			if (part.cover) return part
			try {
				const text = await texts.placed(part.page)
				const range = markStretch(part, text)
				return range ? { ...part, cover: covering(part.page, text, range.start, range.end) } : part
			} catch (error) {
				console.error(`[Oxidian] PDFs: page ${part.page}'s text couldn't be read to cover the highlight's whole type; its lines are redacted as marked`, error)
				return part
			}
		})
	)
	return { ...selection, parts }
}

/**
 * The words of a selection's parts, cleaned up for quoting. Pages are joined as lines are: a sentence running
 * over a page break stays one paragraph, and a word hyphenated across it is joined again.
 */
export const selectionText = (parts: readonly PdfSelectionPart[], texts: readonly PageText[]): string =>
	quoteText(parts.map((part, i) => (texts[i] && part.start !== undefined ? texts[i].text.slice(part.start, part.end) : part.quote.exact)).join('\n'))
