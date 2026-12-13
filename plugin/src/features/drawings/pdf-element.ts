import { parseLinkText } from '../pdf/core/link'
import { pdfLinkLabel } from '../pdf/link-labels/label'
import { quoteBlocks } from '../pdf/quote/footer'
import { unescapeQuoted } from '../pdf/view/quote-text'
import { isPdf, isQuote, type DrawingElement, type PdfElement, type QuoteElement } from './model'

/*
	The PDF parts a drawing holds (`@oxidian/drawing` `pdf` and `quote`): what their source line says, what a
	paste of one looks like and where they open. A `pdf` element is drawn as the region or page it links to
	(`DrawingPdf.svelte`, through `features/pdf/embed/part.ts`); its links follow a PDF's page changes through
	the PDF tools' drawings holder (`features/pdf/tools/link-holders.ts`).
*/

/**
 * A part of a PDF (a region or a quote): shown from its source, so it isn't edited as a text is (its words
 * are the passage's). It moves, turns and resizes as any box does.
 */
export const isPdfPart = (el: DrawingElement): el is PdfElement | QuoteElement => isPdf(el) || isQuote(el)

/** An embed's size written where an alias goes (`|300`, `|300x200`): no alias. */
const embedSize = /^\s*\d+(?:\s*x\s*\d+)?\s*$/

/**
 * What a PDF part's source line says (`link`, `[[Paper.pdf#page=3&rect=…|Smith 2020, p. 3]]`, or the
 * Markdown link a vault without wikilinks writes): its alias when it has one; otherwise the file's name, with
 * the page when the link has one (`Paper, p. 3`, as `pdf/link-labels/label.ts` labels an unaliased link in a
 * note). An embed's size after the `|` (`|300`, `|300x200`) is no alias. Text that isn't one link to a PDF is
 * shown as it's written.
 *
 * @example linkLabel('[[Papers/Paper.pdf#page=3&rect=72,640,410,652]]') // 'Paper, p. 3'
 * @example linkLabel('[Smith 2020, p. 3](Paper.pdf#page=3)') // 'Smith 2020, p. 3'
 */
export function linkLabel(link: string): string {
	const parsed = parseLinkText(link)
	if (!parsed) return link.trim()
	// A Markdown link's text was escaped as Markdown when it was written (`view/link-format.ts`); a wikilink's
	// alias shows as written, so only the Markdown form is unescaped.
	const alias = parsed.form === 'markdown' ? unescapeQuoted(parsed.alias ?? '') : (parsed.alias ?? '')
	if (alias.trim() && !embedSize.test(alias)) return alias.trim()
	// (As an unaliased link to the PDF reads in notes.)
	return pdfLinkLabel(parsed.linkpath, parsed.subpath)
}

/**
 * Where a PDF part opens: its link's path and subpath (`Paper.pdf#page=3&rect=…`), as `openLinkText` takes
 * it; null when the link isn't one to a PDF.
 */
export function pdfPartTarget(link: string): string | null {
	const parsed = parseLinkText(link)
	return parsed ? `${parsed.linkpath}${parsed.subpath}` : null
}

/** A PDF part made from pasted text, with the size it's given on the canvas (drawing units, CSS pixels). */
export type PastedPdfPart = { type: 'pdf'; link: string; w: number; h: number } | { type: 'quote'; text: string; link: string; w: number; h: number }

/** Points to drawing units at actual size (96 dpi). */
const actualSize = 96 / 72
/** The widest a pasted region is made; a page is pasted this wide too (its height a letter page's). */
const pastedWidth = 480
/** A pasted quote's width, and its text's line height at the quote's default 16 px. */
const quoteWidth = 320
const quoteLine = 24

/**
 * Reads pasted text that is one PDF embed (`![[Paper.pdf#page=3&rect=…]]`, a page, or a Markdown embed) or
 * one quote callout with a source line (`> [!quote]` … `> — [[Paper.pdf#…|label]]`). Null for anything
 * else, which pastes as it did. A region is pasted at its actual size (no wider than `pastedWidth`); a page,
 * whose shape isn't known without the PDF, as a letter page.
 */
export function pdfPartFromPaste(text: string): PastedPdfPart | null {
	const trimmed = text.trim()
	const embed = parseLinkText(trimmed)
	if (embed?.embed) {
		const link = trimmed.slice(1)
		const rect = embed.target.rect
		if (!rect) return { type: 'pdf', link, w: pastedWidth, h: Math.round((pastedWidth * 11) / 8.5) }
		const w = Math.abs(rect[2] - rect[0]) * actualSize
		const h = Math.abs(rect[3] - rect[1]) * actualSize
		const shrink = w > pastedWidth ? pastedWidth / w : 1
		return w > 0 && h > 0 ? { type: 'pdf', link, w: Math.round(w * shrink), h: Math.round(h * shrink) } : null
	}

	const lines = trimmed.split(/\r?\n/)
	const [block] = quoteBlocks(lines)
	if (!block || block.start !== 0 || lines.slice(block.footerLine + 1).some((line) => line.replace(/^\s*>/, '').trim())) return null
	const words = block.footer.body.join('\n').trim()
	if (!words || !/\.pdf$/i.test(block.footer.link.linkpath)) return null
	const rows = words.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 38)), 0)
	return { type: 'quote', text: words, link: block.footer.link.text, w: quoteWidth, h: rows * quoteLine + quoteLine + 16 }
}
