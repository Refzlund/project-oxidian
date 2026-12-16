import { findPdfLinks, isPdfLinkpath, parseTarget, writePageList } from '../core/link'
import { breakBraces, plainLine } from '../core/markdown-escape'
import { defaultSourceTemplate, sourceLabel } from '../core/source'
import { labelOf } from '../own/labels'

/*
	──────────────────────────────
	   Labels of unaliased PDF links
	──────────────────────────────
	A link to a place in a PDF without an alias reads `Paper, p. 3` (design → Links) instead of Obsidian's
	`Paper.pdf > page=3&selection=…`, in Reading view and Live Preview (`register.ts`, `live-preview.ts`) and on
	a PDF part's source line in drawings (`drawings/pdf-element.ts`). Pure: what a label says, and which links
	get one.

	→ KEY: the label is the default source label (`core/source.ts`) with only what a link names: the file's name
	  and the page. Never the person's own *Link and quote formats* template: without opening the PDF its author
	  and title are unknown, and a template such as `{author} ({year}), p. {page}` would then name no PDF at all.
	→ KEY: a page reads as the PDF's own label (`p. iii`) where its companion note keeps them: a view that read
	  them remembers them there (`own/labels.ts`), and `page-labels.ts` reads them for links. Otherwise, and
	  for a page without one, as its number. Links themselves keep the page's place (`#page=5`).
	→ GOTCHA: labels are the PDF's text, read from a note: one plain line each, and their braces broken
	  (`breakBraces`), or a label `{{…}}` would be worked out by Reading view as a note variable
	  (`core/markdown-escape.ts`).
	→ NOTE: a link naming no page reads as the file's name (`#rect=…` alone, `#id=h1`), except an `#id=` whose
	  annotation is in a companion note already read: one open in a view or an embed edited in place, or read
	  for an embed (`pageOfId`). A companion note is never read just to draw a link, so the same `#id=` link
	  reads `Paper` until something has the PDF's note open, and isn't drawn again when one opens.
*/

/** The page of an annotation by its id, from a companion note already read; null when none has it. */
export type PageOfId = (id: string) => number | null

/**
 * What an unaliased link to a place in a PDF reads: `Paper, p. 3`; `Paper, pp. 3–5` for a range,
 * `Paper, pp. 3, 5, 9–11` for a list; the file's name alone when the subpath names no page.
 * @param file - the PDF's file name or path (`Papers/Paper.pdf`); only its name is shown
 * @param subpath - the link's subpath, with or without its `#`, read with `core/link.ts`
 * @param pageOfId - for a link naming no page but an `id=`: its annotation's page, when a note already read
 *   has it. A page the link names wins, so a link that names one reads the same whatever is open.
 * @param labels - the PDF's own page labels, one per page (`page-labels.ts`); null or absent for numbers
 * @example pdfLinkLabel('Paper.pdf', '#page=3&selection=12,0,14,30') === 'Paper, p. 3'
 */
export function pdfLinkLabel(file: string, subpath: string, pageOfId?: PageOfId, labels?: readonly string[] | null): string {
	const target = parseTarget(subpath)
	const pages = target.pages && target.pages.length > 1 ? target.pages : null
	// (The PDF's text: one plain line, its braces broken; see above.)
	const shown = (page: number) => breakBraces(plainLine(labelOf(labels, page)).trim() || String(page))
	if (!pages) {
		const page = target.page ?? (target.id ? pageOfId?.(target.id) : null) ?? undefined
		return sourceLabel(defaultSourceTemplate, { file, page: page === undefined ? undefined : shown(page) })
	}
	// En dashes between a range's ends, a space after each comma: as a page range is typeset. The labels go in
	// last, so dashes and commas of their own stay as they are.
	const list = writePageList(pages).replace(/-/g, '–').replace(/,/g, ', ').replace(/\d+/g, (page) => shown(Number(page)))
	return sourceLabel(defaultSourceTemplate.replace('p. {page}', 'pp. {page}'), { file, page: list })
}

/** A link's path and subpath from an `href` as Obsidian writes it on a rendered link (`Paper.pdf#page=3`). */
export function splitHref(href: string): { linkpath: string; subpath: string } {
	const hash = href.indexOf('#')
	return hash < 0 ? { linkpath: href, subpath: '' } : { linkpath: href.slice(0, hash), subpath: href.slice(hash) }
}

/**
 * A rendered internal link (Reading view) that gets a label: an unaliased one to a place in a PDF. Obsidian
 * writes an unaliased link's text as its `href` with ` > ` for the `#` (`Paper.pdf > page=3`), and gives an
 * aliased one an `aria-label`; a Markdown link (`[text](Paper.pdf#page=3)`) has its own text.
 * @param text - the link's shown text
 * @param href - its `data-href`
 * @param aliased - it carries an `aria-label`
 * @returns the link's path and subpath, or null when it keeps its text
 */
export function renderedLinkToLabel(text: string, href: string, aliased: boolean): { linkpath: string; subpath: string } | null {
	if (aliased) return null
	const { linkpath, subpath } = splitHref(href)
	if (!subpath.replace(/^#/, '') || !isPdfLinkpath(linkpath)) return null
	return text === `${linkpath} > ${subpath.slice(1)}` ? { linkpath, subpath } : null
}

/** An unaliased wikilink to a place in a PDF, in a note's source (Live Preview). */
export interface LabelledLink {
	/** Where its `[[` starts. */
	from: number
	/** Just after its `]]`. */
	to: number
	/** The PDF as the link names it. */
	linkpath: string
	/** The subpath as written, with its `#`. */
	subpath: string
}

/**
 * The links in a text that read as a label in Live Preview: wikilinks (not embeds) to a PDF, with a subpath
 * and without an alias (an empty alias `[[…|]]` is one: Obsidian shows nothing for it). Code isn't skipped
 * here: the editor's syntax tree knows what is code.
 */
export function linksToLabel(text: string): LabelledLink[] {
	return findPdfLinks(text)
		.filter((link) => link.form === 'wiki' && !link.embed && link.alias === undefined && link.subpath.replace(/^#/, '') !== '')
		.map(({ from, to, linkpath, subpath }) => ({ from, to, linkpath, subpath }))
}
