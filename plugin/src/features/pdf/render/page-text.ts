import { preparePages, type PreparedPages } from '../core/normalize'
import type { UserRect } from '../core/types'
import { isTextItem, type TextContent, type TextItem } from './pdfjs-types'

/*
	──────────────────────────────
	        A page's text
	──────────────────────────────
	A page's text as ONE string (its runs joined, a line break after each run that ends a line), and how
	stretches of it map back to the page: the rectangles a match covers, and Obsidian's `selection=` numbers.
	Find, re-placing highlights by their quotes (`core/anchor.ts`) and the highlight tool all read pages
	through this one form, so an offset one of them stores means the same characters to the others.

	→ KEY: `PageTexts` reads each page once per document, and prepares its normalized forms once
	  (`core/normalize.ts`), so searching as you type and re-placing hundreds of quotes stay cheap.
	→ NOTE: `selection=` counts the text layer's spans, one per text run (markers aren't runs); runs with
	  no characters count too, as PDF.js's text layer gives them a span.
*/

/** A page's text, and which run each stretch of it came from. */
export interface PageText {
	text: string
	/** In page order: where each run's characters are in `text`, and the run. */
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

/**
 * The rectangles (user space) a stretch of a page's text covers: one per run it touches. A right-to-left run
 * (`dir: 'rtl'`) holds its characters in reading order, so its first character is at its far end.
 */
export function matchRects(page: PageText, start: number, end: number): UserRect[] {
	const rects: UserRect[] = []
	for (const run of page.runs) {
		if (run.end <= start || run.start >= end || !run.item.str.length) continue
		const [a, b, c, d, e, f] = run.item.transform
		const length = run.item.str.length
		// The run's width is spread evenly over its characters: close enough to mark the words.
		const first = (Math.max(start, run.start) - run.start) / length
		const last = (Math.min(end, run.end) - run.start) / length
		// A right-to-left run's characters are in reading order: its first is at the end the run is drawn towards.
		const rtl = run.item.dir === 'rtl'
		const from = rtl ? 1 - last : first
		const to = rtl ? 1 - first : last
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

/**
 * The stretch of `page.text` that Obsidian's `selection=begin span,begin offset,end span,end offset` names.
 * @returns start and end offsets in `page.text`, or null when a span is past the page's runs
 */
export function selectionRange(page: PageText, [beginSpan, beginOffset, endSpan, endOffset]: readonly [number, number, number, number]): { start: number; end: number } | null {
	const begin = page.runs[beginSpan]
	const end = page.runs[endSpan]
	if (!begin || !end) return null
	const start = Math.min(begin.start + beginOffset, begin.end)
	const stop = Math.min(end.start + endOffset, end.end)
	return stop > start ? { start, end: stop } : null
}

/**
 * Every page's text, read once per document and kept: for find, re-placing quotes, and making them.
 * @example const texts = new PageTexts(doc.numPages, async (page) => pageText(await layer.textContent(page)))
 */
export class PageTexts {
	#read = new Map<number, Promise<PageText>>()
	#single = new Map<number, PreparedPages>()
	#all: Promise<PreparedPages> | null = null

	/**
	 * @param count - the document's page count
	 * @param read - reads a 1-based page's text from the PDF (asked at most once per page, unless it fails)
	 */
	constructor(
		public readonly count: number,
		private read: (page: number) => Promise<PageText>
	) {}

	/** One page's text (1-based). */
	text(page: number): Promise<PageText> {
		let text = this.#read.get(page)
		if (!text) {
			text = this.read(page)
			this.#read.set(page, text)
			// A page that failed is read again next time.
			text.catch(() => this.#read.delete(page))
		}
		return text
	}

	/** One page's text prepared for matching (as page 1 of its own `PreparedPages`), kept across searches. */
	async prepared(page: number): Promise<PreparedPages> {
		const known = this.#single.get(page)
		if (known) return known
		const prepared = preparePages([(await this.text(page)).text])
		this.#single.set(page, prepared)
		return prepared
	}

	/** Every page's text, index 0 = page 1 (reads every page). */
	pages(): Promise<PageText[]> {
		return Promise.all(Array.from({ length: this.count }, (_, i) => this.text(i + 1)))
	}

	/** Every page's text prepared, index 0 = page 1 (reads every page: for re-placing quotes). */
	all(): Promise<PreparedPages> {
		this.#all ??= this.pages().then((pages) => preparePages(pages.map((p) => p.text)))
		this.#all.catch(() => (this.#all = null))
		return this.#all
	}
}
