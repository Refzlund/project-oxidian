/*
	──────────────────────────────
	   Text runs a crop renumbers
	──────────────────────────────
	`selection=` links count a page's text runs as PDF.js reads them (`render/page-text.ts`), and PDF.js leaves
	out text outside the page's crop box. So a crop that hides text renumbers the runs after it on that page,
	and *Remove crop* puts them back (design → When pages change, links follow). This reads each cropped
	page's runs before and after and matches them, for its links to follow (`LinkRemap.runs`), and tells the
	Crop dialog when a box hides text.

	→ KEY: runs are matched by their text and where they start, in order. Where is user space, which a crop
	  doesn't change; a crop only takes runs out, and *Remove crop* only puts them back.
	→ GOTCHA: a run the box cuts through is read shorter after the crop (PDF.js drops each glyph outside it),
	  so it matches nothing: a selection in it can't follow, and the notice says so.
*/

import type { LinkRemap } from '../core/rewrite'
import type { PageNumber, UserRect } from '../core/types'
import { isTextItem, type PdfDocument, type TextItem } from '../render/pdfjs-types'
import { openPreview } from './pdfjs-pages'

/** A text run as matching reads it: its characters, and where its first one starts (user space). */
export interface RunKey {
	str: string
	x: number
	y: number
}

/** How far apart two runs' starts may be and still be one run, in points (one content stream gives one number). */
const samePlace = 0.01

/** Whether two runs are the same run: the same text starting at the same place. */
const sameRun = (a: RunKey, b: RunKey) => a.str === b.str && Math.abs(a.x - b.x) < samePlace && Math.abs(a.y - b.y) < samePlace

/**
 * The most runs between the shared start and end of a page that are aligned exactly (a table of their
 * product): past it, each run takes the next match in order, which only a run repeated at one place can fool.
 */
const alignLimit = 4_000_000

/**
 * For each run before a crop, the index of the same run after it, or null when it is gone (hidden, or cut
 * shorter). The runs kept are the longest sequence the two have in common, so a run gone doesn't take a later
 * one with the same text and place (text drawn twice to look bold).
 */
export function matchRuns(before: readonly RunKey[], after: readonly RunKey[]): (number | null)[] {
	const map: (number | null)[] = before.map(() => null)
	// The start and end both share (a crop hides headers, footers and margins) need no table.
	let head = 0
	while (head < before.length && head < after.length && sameRun(before[head], after[head])) {
		map[head] = head
		head++
	}
	let tail = 0
	while (tail < before.length - head && tail < after.length - head && sameRun(before[before.length - 1 - tail], after[after.length - 1 - tail])) {
		map[before.length - 1 - tail] = after.length - 1 - tail
		tail++
	}
	const rows = before.length - head - tail
	const columns = after.length - head - tail
	if (rows * columns > alignLimit) {
		let next = head
		for (let i = head; i < head + rows; i++) {
			const found = after.findIndex((candidate, j) => j >= next && j < head + columns && sameRun(before[i], candidate))
			if (found < 0) continue
			map[i] = found
			next = found + 1
		}
		return map
	}
	// Longest common subsequence of the middles: lengths[i][j] for before's runs from i and after's from j.
	const width = columns + 1
	const lengths = new Uint32Array((rows + 1) * width)
	for (let i = rows - 1; i >= 0; i--) {
		for (let j = columns - 1; j >= 0; j--) {
			lengths[i * width + j] = sameRun(before[head + i], after[head + j]) ? lengths[(i + 1) * width + j + 1] + 1 : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1])
		}
	}
	for (let i = 0, j = 0; i < rows && j < columns; ) {
		if (sameRun(before[head + i], after[head + j]) && lengths[i * width + j] === lengths[(i + 1) * width + j + 1] + 1) map[head + i++] = head + j++
		else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) i++
		else j++
	}
	return map
}

/** A page's text runs, as `selection=` counts them (`render/page-text.ts` reads them the same way). */
async function runsOf(doc: PdfDocument, page: PageNumber): Promise<RunKey[]> {
	const content = await (await doc.getPage(page)).getTextContent()
	return content.items.filter(isTextItem).map((item) => ({ str: item.str, x: item.transform[4], y: item.transform[5] }))
}

/**
 * The text runs a crop (or *Remove crop*) renumbered, for `LinkRemap.runs`: each page's runs read with PDF.js
 * before and after, and matched.
 *
 * @param pages - the pages whose box changed
 * @param password - the open password of both (a crop keeps it)
 * @returns by old page, the map of each page whose runs moved; undefined when no run on any of them moved
 */
export async function runChanges(before: Uint8Array, after: Uint8Array, pages: readonly PageNumber[], password?: string): Promise<LinkRemap['runs']> {
	const old = await openPreview(before, password)
	try {
		const now = await openPreview(after, password)
		try {
			const runs: (readonly (number | null)[] | undefined)[] = []
			for (const page of pages) {
				const map = matchRuns(await runsOf(old.doc, page), await runsOf(now.doc, page))
				// Runs added after the old ones (Remove crop showing text at the end) move no link.
				if (map.some((to, i) => to !== i)) runs[page - 1] = map
			}
			return runs.some(Boolean) ? runs : undefined
		} finally {
			now.close()
		}
	} finally {
		old.close()
	}
}

/** How far outside the box a run's end may be and still count as inside, in points: PDF.js's own edge. */
const edge = 0.5

/**
 * Whether a crop to `box` hides any text: a run with characters whose start or end, along its baseline, is
 * outside it. PDF.js keeps a glyph by where it starts on its baseline, so this is the same test, run by run.
 *
 * @param box - user space: left, bottom, right, top
 */
export function hidesText(items: readonly Pick<TextItem, 'str' | 'transform' | 'width'>[], [left, bottom, right, top]: UserRect): boolean {
	const inside = (x: number, y: number) => x >= left - edge && x <= right + edge && y >= bottom - edge && y <= top + edge
	return items.some(({ str, transform: [a, b, , , x, y], width }) => {
		if (!str.trim()) return false
		const across = Math.hypot(a, b) || 1
		return !inside(x, y) || !inside(x + (a / across) * width, y + (b / across) * width)
	})
}

/**
 * The pages among `pages` where a crop to `box` hides text (`hidesText`).
 *
 * @param read - a page's text runs (the dialog keeps them, so a box dragged anew reads nothing again)
 */
export async function pagesHidingText(pages: readonly PageNumber[], box: UserRect, read: (page: PageNumber) => Promise<readonly TextItem[]>): Promise<PageNumber[]> {
	const hiding: PageNumber[] = []
	for (const page of pages) if (hidesText(await read(page), box)) hiding.push(page)
	return hiding
}
