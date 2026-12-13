import type { PdfTarget } from '../core/types'

/* Links to pages for the sidebar's page menu (`page-menu-items.ts`): a page, a range or a list. Pure. */

/** Where a link to some pages points (`page=3`, `page=3-5`, `page=3,5,9-11`). */
export function pagesTarget(pages: readonly number[]): PdfTarget {
	const sorted = [...new Set(pages)].sort((a, b) => a - b)
	return sorted.length > 1 ? { page: sorted[0], pages: sorted } : { page: sorted[0] }
}

/** The pages named for a menu item: `page 3`, `pages 3–5`, `3 pages`. */
export function pagesName(pages: readonly number[]): string {
	const sorted = [...new Set(pages)].sort((a, b) => a - b)
	if (sorted.length === 1) return `page ${sorted[0]}`
	const run = sorted.every((p, i) => !i || p === sorted[i - 1] + 1)
	return run ? `pages ${sorted[0]}–${sorted.at(-1)}` : `${sorted.length} pages`
}
