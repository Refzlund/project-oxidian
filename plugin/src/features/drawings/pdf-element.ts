import { findFencedBlocks } from '../pdf/core/companion'
import { parseLinkText } from '../pdf/core/link'
import { pdfLinkLabel } from '../pdf/link-labels/label'
import { applyEdits, type LinkProblem, type RewriteResult, type TextEdit } from '../pdf/core/rewrite'
import { quoteBlocks } from '../pdf/quote/footer'
import { isPdf, isQuote, type DrawingElement, type PdfElement, type QuoteElement } from './model'

/*
	The PDF parts a drawing holds (`@oxidian/drawing` `pdf` and `quote`): what their source line says, what a
	paste of one looks like, where they open, and how their links follow a PDF's page changes. A `pdf` element
	is drawn as the region or page it links to (`DrawingPdf.svelte`, through `features/pdf/embed/part.ts`).
*/

/**
 * A part of a PDF (a region or a quote): shown from its source, so it isn't edited as a text is (its words
 * are the passage's). It moves, turns and resizes as any box does.
 */
export const isPdfPart = (el: DrawingElement): el is PdfElement | QuoteElement => isPdf(el) || isQuote(el)

/** A wikilink's parts: `[[target#subpath|alias]]`, with or without the `!`. */
const wikilink = /^!?\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/

/**
 * What a PDF part's source line says (`link`, `[[Paper.pdf#page=3&rect=…|Smith 2020, p. 3]]`): its alias
 * when it has one; otherwise the file's name, with the page when the link has one (`Paper, p. 3`, as
 * `pdf/link-labels/label.ts` labels an unaliased link in a note). An
 * embed's size after the `|` (`|300`, `|300x200`) is no alias. A link that isn't a wikilink is shown as it's
 * written.
 *
 * @example linkLabel('[[Papers/Paper.pdf#page=3&rect=72,640,410,652]]') // 'Paper, p. 3'
 */
export function linkLabel(link: string): string {
	const parts = wikilink.exec(link.trim())
	if (!parts) return link.trim()
	const [, target, subpath, alias] = parts
	if (alias?.trim() && !/^\s*\d+(?:\s*x\s*\d+)?\s*$/.test(alias)) return alias.trim()
	// (As an unaliased link to the PDF reads in notes.)
	return pdfLinkLabel(target, subpath ?? '')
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

/** Whether a drawing block's line is a `pdf` or `quote` element (other lines, broken ones included, aren't). */
function isPdfPartLine(line: string): boolean {
	if (!/\.pdf/i.test(line)) return false
	try {
		const value: unknown = JSON.parse(line)
		return typeof value === 'object' && value !== null && ['pdf', 'quote'].includes((value as { type?: unknown }).type as string)
	} catch {
		// Not JSON: a broken line the drawing keeps as it is, never a part.
		return false
	}
}

/**
 * Rewrites the PDF links of `pdf` and `quote` elements in every `oxidian-drawing` block of a note (a drawing
 * note, or any note holding blocks), for the PDF tools' link following (design → When pages change, links
 * follow). Only those elements' lines are handed to `rewrite`; other lines are never touched.
 * @param rewrite - rewrites one JSON line (`core/rewrite.ts` `rewriteJsonLinks` with the PDF and its remap)
 * @returns the note's new text, the edits (offsets in `text`) and the links the notice should list (at their line)
 */
export function rewriteDrawingPdfLinks(text: string, rewrite: (json: string) => RewriteResult): RewriteResult {
	const edits: TextEdit[] = []
	const problems: LinkProblem[] = []
	for (const block of findFencedBlocks(text, 'oxidian-drawing')) {
		let offset = block.contentFrom
		for (const line of block.source.split('\n')) {
			const at = offset
			offset += line.length + 1
			if (!isPdfPartLine(line)) continue
			const result = rewrite(line)
			for (const edit of result.edits) edits.push({ ...edit, from: edit.from + at, to: edit.to + at })
			for (const problem of result.problems) problems.push({ ...problem, from: problem.from + at, to: problem.to + at })
		}
	}
	return { text: applyEdits(text, edits).text, edits, problems }
}
