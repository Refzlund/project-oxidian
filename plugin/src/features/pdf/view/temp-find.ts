import type { UserRect } from '../core/types'
import { isTextItem, type TextContent, type TextItem } from '../render/pdfjs-types'

/*
	──────────────────────────────
	        Find, for now
	──────────────────────────────
	A page's text as one string (its runs joined, a line break after each line), the matcher over it, and the
	rectangles of a match on the page, from the runs' positions.

	→ TODO(pdf-integration): `findInPages` is a stand-in for pdf-core's `core/find.ts` (same signature; it adds
	  prepared pages cached across keystrokes). `pageText` and `matchRects` stay: they tie the text to the page.
*/

/** A page's text, and which run each stretch of it came from. */
export interface PageText {
	text: string
	runs: { start: number; end: number; item: TextItem }[]
}

/** Joins a page's text runs: a line break after each run that ends a line. */
export function pageText(content: TextContent): PageText {
	let text = ''
	const runs: PageText['runs'] = []
	for (const item of content.items) {
		if (!isTextItem(item)) continue
		runs.push({ start: text.length, end: text.length + item.str.length, item })
		text += item.str
		if (item.hasEOL) text += '\n'
	}
	return { text, runs }
}

/** A match: a 1-based page and the stretch of its `pageText` (original offsets). */
export interface FindMatch {
	page: number
	start: number
	end: number
}

/**
 * Text folded for matching (lower case, whitespace runs as one space, a hyphen ending a line joined to the next
 * line), with each folded character's offset in the original.
 */
function fold(text: string): { folded: string; from: number[] } {
	let folded = ''
	const from: number[] = []
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (ch === '-' && text[i + 1] === '\n') {
			i++
			continue
		}
		if (/\s/.test(ch)) {
			if (folded.endsWith(' ')) continue
			folded += ' '
		} else folded += ch.toLowerCase()
		from.push(i)
	}
	return { folded, from }
}

/** Every match of `query` in the pages (index 0 = page 1), in page order. */
export function findInPages(pageTexts: readonly string[], query: string, options: { limit?: number } = {}): FindMatch[] {
	const needle = fold(query.trim()).folded
	const limit = options.limit ?? Number.POSITIVE_INFINITY
	const matches: FindMatch[] = []
	if (!needle) return matches
	pageTexts.forEach((text, index) => {
		const { folded, from } = fold(text)
		for (let at = folded.indexOf(needle); at >= 0 && matches.length < limit; at = folded.indexOf(needle, at + needle.length)) {
			matches.push({ page: index + 1, start: from[at], end: from[at + needle.length - 1] + 1 })
		}
	})
	return matches
}

/** The rectangles (user space) a stretch of a page's text covers: one per run it touches. */
export function matchRects(page: PageText, start: number, end: number): UserRect[] {
	const rects: UserRect[] = []
	for (const run of page.runs) {
		if (run.end <= start || run.start >= end || !run.item.str.length) continue
		const [a, b, c, d, e, f] = run.item.transform
		const length = run.item.str.length
		// The run's width is spread evenly over its characters: close enough to mark the words.
		const from = (Math.max(start, run.start) - run.start) / length
		const to = (Math.min(end, run.end) - run.start) / length
		const across = Math.hypot(a, b) || 1
		const up = Math.hypot(c, d) || run.item.height || 1
		const [ux, uy] = [a / across, b / across]
		const [vx, vy] = [c / up, d / up]
		const corners = [
			[from, -0.25],
			[to, -0.25],
			[from, 1],
			[to, 1]
		].map(([along, height]) => [e + ux * along * run.item.width + vx * height * up, f + uy * along * run.item.width + vy * height * up])
		const xs = corners.map((p) => p[0])
		const ys = corners.map((p) => p[1])
		rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
	}
	return rects
}
