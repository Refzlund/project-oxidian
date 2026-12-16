/*
	──────────────────────────────
	   The PDF's own page labels
	──────────────────────────────
	Many books number their front matter i, ii, iii and start "1" later; PDFs say so in their page labels
	(PDF.js `getPageLabels`). The view shows them where a person reads a page number (the page field, the
	thumbnails' badges, links' and quotes' labels, `p. iv`); links themselves keep the page's place (`#page=5`).

	→ NOTE: labels that only repeat the page numbers ("1", "2", …) are no labels: nothing changes then.
*/

import { plainLine } from '../core/markdown-escape'
import type { CompanionHeader } from '../core/types'

/**
 * The labels to show, from what PDF.js read: one per page (index 0 = page 1), or null when the PDF has none
 * or they only repeat the page numbers.
 */
export function pageLabelsOf(raw: unknown, pageCount: number): string[] | null {
	if (!Array.isArray(raw) || raw.length !== pageCount) return null
	// (The PDF's text, written into notes and file names: one plain line, `core/markdown-escape.ts`.)
	const labels = raw.map((label) => (typeof label === 'string' ? plainLine(label).trim() : ''))
	return labels.every((label, index) => label === '' || label === String(index + 1)) ? null : labels
}

/** A page as a person reads its number: its label, or its number where it has none. */
export function labelOf(labels: readonly string[] | null | undefined, page: number): string {
	return labels?.[page - 1] || String(page)
}

/**
 * The page a typed page means: a label first (any case: `iv`, `A-3`), else a page number.
 * @returns null when it names no page
 */
export function pageForLabel(labels: readonly string[] | null | undefined, typed: string, pageCount: number): number | null {
	const text = typed.trim()
	if (!text) return null
	const byLabel = labels?.findIndex((label) => label !== '' && label.toLowerCase() === text.toLowerCase()) ?? -1
	if (byLabel >= 0) return byLabel + 1
	if (!/^\d+$/.test(text)) return null
	const page = Number(text)
	return page >= 1 && page <= pageCount ? page : null
}

/*
	──────────────────────────────
	   Kept in the companion note
	──────────────────────────────
	Reading labels needs the PDF opened, which a link's label can't afford; so a view that read them keeps them
	in the companion note's header (`CompanionHeader.pageLabels`), and links read them from there
	(`link-labels/page-labels.ts`). Never a note made for them: a PDF without one shows page numbers.

	→ KEY: they are kept with the SHA-256 of the PDF they were read from, and count only while that is the
	  header's own. A page tool or a new version of the PDF moves the header on, and the labels with it stop
	  counting until a view reads the new PDF's.
	→ GOTCHA: what a note holds is untrusted like the PDF itself (a note can be edited, or synced from another
	  device): read back, each label is made one plain line again (`pageLabelsOf`).
*/

/**
 * The most a note keeps of labels, as written (JSON characters): about 4,000 pages of short labels. A PDF
 * gives one prefix to a whole range of pages, so a few bytes of it can label every page with a long text;
 * kept, that would grow the note (and every sync of it) by megabytes. Longer ones aren't kept: numbers then.
 */
export const keptLabelsLimit = 32_768

/** The labels a companion note keeps for its PDF, when they still count (see above); null otherwise. */
export function storedPageLabels(header: CompanionHeader): string[] | null {
	// (Read from a note: the field may hold anything.)
	const kept = header.pageLabels as { sha256?: unknown; labels?: unknown } | null | undefined
	const labels = kept?.labels
	if (!header.sha256 || kept?.sha256 !== header.sha256 || !Array.isArray(labels)) return null
	return pageLabelsOf(labels, header.pages ?? labels.length)
}

/**
 * The header keeping these labels for the PDF it is placed against, or none (`labels` null, or too long to
 * keep: `keptLabelsLimit`).
 * @returns the same header when nothing changes, so the note isn't written for nothing
 */
export function withPageLabels(header: CompanionHeader, labels: readonly string[] | null): CompanionHeader {
	const keep = labels && JSON.stringify(labels).length <= keptLabelsLimit ? labels : null
	if (!keep) {
		if (!('pageLabels' in header)) return header
		const { pageLabels: _gone, ...rest } = header
		return rest as CompanionHeader
	}
	const kept = header.pageLabels
	const same = kept?.sha256 === header.sha256 && Array.isArray(kept?.labels) && kept.labels.length === keep.length && keep.every((label, index) => kept.labels[index] === label)
	if (same) return header
	return { ...header, pageLabels: { sha256: header.sha256, labels: [...keep] } }
}
