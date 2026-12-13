/*
	Page maps, as every tool returns them: for each old page (index 0 = page 1), its new page number, or
	null when the page is gone (`write/pages.ts` `PageMap`). The few questions asked of them, without
	pdf-lib, so code that runs at start-up can ask them too.
*/

import type { PageNumber } from '../core/types'

/** For each old page (index 0 = page 1), its new page number, or null when it is gone. */
export type PageMap = readonly (PageNumber | null)[]

/** Whether a page map keeps every page where it was (rotations and crops only). */
export const isIdentity = (map: PageMap) => map.every((page, i) => page === i + 1)

/** The page map of a file that took `pages` (in that order) from a PDF of `count` pages: a split part. */
export function mapForPages(count: number, pages: readonly PageNumber[]): (PageNumber | null)[] {
	const map: (PageNumber | null)[] = Array.from({ length: count }, () => null)
	pages.forEach((page, i) => {
		if (page >= 1 && page <= count) map[page - 1] ??= i + 1
	})
	return map
}
