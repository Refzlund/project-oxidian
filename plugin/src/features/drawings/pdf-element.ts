import { isPdf, isQuote, type DrawingElement, type PdfElement, type QuoteElement } from './model'

/*
	The PDF parts a drawing holds (`@oxidian/drawing` `pdf` and `quote`): what their source line says.
	Drawing a `pdf` region from its PDF is a later step; until then it's a placeholder naming its link.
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
 * when it has one; otherwise the file's name, with the page when the link has one (`Paper, page 3`). A link
 * that isn't a wikilink is shown as it's written.
 *
 * @example linkLabel('[[Papers/Paper.pdf#page=3&rect=72,640,410,652]]') // 'Paper, page 3'
 */
export function linkLabel(link: string): string {
	const parts = wikilink.exec(link.trim())
	if (!parts) return link.trim()
	const [, target, subpath, alias] = parts
	if (alias?.trim()) return alias.trim()
	const name = target.slice(target.lastIndexOf('/') + 1).replace(/\.pdf$/i, '')
	const page = /[#&]page=(\d+)/.exec(subpath ?? '')?.[1]
	return page ? `${name}, page ${page}` : name
}
