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
