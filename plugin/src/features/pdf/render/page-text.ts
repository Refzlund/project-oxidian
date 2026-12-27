import { preparePages, type PreparedPages } from '../core/normalize'
import { letterAt, type Letter } from '../core/letters'
import type { PageNumber, UserPoint, UserRect } from '../core/types'
import { isVertical, runBox, usualBox, type RunBox } from './glyph-edges'
import { isTextItem, type TextContent, type TextItem } from './pdfjs-types'
import { letterSpans } from './text-fit'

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
	→ KEY: a match's rectangle runs along its run from its first character's glyph to its last one's (the
	  run's `edges`, `glyph-edges.ts`), and across it from the font's descent to its ascent (`box`): the glyphs'
	  own box, which the text layer's selection covers too (`text-fit.ts`). A page's edges come with its text where
	  PDF.js gives its glyphs' boxes (Obsidian's), else are read from its drawing only when asked for
	  (`PageTexts.placed`); until then, and for runs they can't place, a run's width is spread evenly
	  for all but a redaction (`coverRects`).
	→ NOTE: `selection=` counts the text layer's spans, one per text run (markers aren't runs); runs with
	  no characters count too, as PDF.js's text layer gives them a span. Only the PDF's own runs have numbers another
	  reader knows (`isNumbered`).
*/

/** One text run of a page's text: where its characters are in the page's `text`, and how they sit on the page. */
export interface PageRun {
	start: number
	end: number
	item: TextItem
	/** Its font's ascent and descent (`runBox`); the usual box when absent. */
	box?: RunBox
	/**
	 * Where its characters sit along it (`glyph-edges.ts` `runEdges`: one more than its characters, in drawing
	 * order); absent until the page's glyphs are read (`PageTexts.placed`), and for runs they can't place.
	 */
	edges?: readonly number[]
	/** It's written top to bottom: its `item.height` runs down from its start, and no edges follow it. */
	vertical?: boolean
}

/** A page's text, and which run each stretch of it came from. */
export interface PageText {
	text: string
	/** In page order. */
	runs: PageRun[]
	/** Read from a picture of the page (`TextContent.recognised`): its runs' numbers are only this device's. */
	recognised?: boolean
}

/** Joins a page's text runs: a line break after each run that ends a line. */
export function pageText(content: TextContent): PageText {
	let text = ''
	const runs: PageRun[] = []
	for (const item of content.items) {
		if (!isTextItem(item)) continue
		const style = content.styles[item.fontName]
		runs.push({ start: text.length, end: text.length + item.str.length, item, box: runBox(style), ...(isVertical(item, content.styles) ? { vertical: true } : {}) })
		text += item.str
		if (item.hasEOL) text += '\n'
	}
	return { text, runs, ...(content.recognised ? { recognised: true } : {}) }
}

/**
 * Where characters `lo` to `hi` of a run lie along it, in points from its start: from its edges when it has
 * them, else its width spread evenly. A right-to-left run (`dir: 'rtl'`) holds its characters in reading order
 * and its edges in drawing order, so its first character is at its far end.
 */
function alongRun(run: PageRun, lo: number, hi: number): [number, number] {
	const length = run.item.str.length
	const [first, last] = run.item.dir === 'rtl' ? [length - hi, length - lo] : [lo, hi]
	const edges = run.edges
	if (edges?.length === length + 1) return [edges[first], edges[last]]
	return [(first / length) * run.item.width, (last / length) * run.item.width]
}

/** The rectangles (user space) a stretch of a page's text covers: one per run it touches (see the file's notes). */
export const matchRects = (page: PageText, start: number, end: number): UserRect[] => rectsAcross(page, start, end, (run) => run.box ?? usualBox)

/** A quarter of the type's height below the baseline to its full height above: where any letter's ink can reach. */
export const typeBox: RunBox = { ascent: 1, descent: -0.25 }

/**
 * The rectangles a stretch of a page's text must be HIDDEN by (a redaction): as `matchRects` along the runs, and
 * across them the whole type (`typeBox`), or the font's box where that reaches further. A font's ascent leaves
 * out an accent over a capital (`Å` reaches 0.93 of Helvetica's size, its ascent 0.72), which a mark may, and a
 * redaction may not.
 *
 * → KEY: rather too much than too little. Of a run whose characters have no edges nobody can tell where one is, so all
 *   of it is hidden: text at an angle, or written top to bottom, and any on a page that isn't placed (`PageTexts.placed`).
 *   So it is where words read from the right stand beside numbers or words read from the left: such a run may have edges,
 *   but where letters repeat, they can be another's.
 */
export const coverRects = (page: PageText, start: number, end: number): UserRect[] =>
	page.runs.flatMap((run) => {
		if (run.end <= start || run.start >= end || !run.item.str.length) return []
		return isPlaced(run) ? rectsAcross({ text: '', runs: [run] }, start, end, typeOf) : wholeRun(run)
	})

/** A letter read from the right, and a letter or digit read from the left. */
const fromRight = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u
const fromLeft = /[\p{Nd}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u

/** Whether it's known where each letter of a run is (see `coverRects`). */
const isPlaced = ({ item: { str }, edges, vertical }: PageRun): boolean => !vertical && edges?.length === str.length + 1 && !(fromRight.test(str) && fromLeft.test(str))

/**
 * What `coverRects` was for a search until it followed the letters: each run's width spread evenly over its characters.
 * Only for knowing the marks made so.
 *
 * @param page - as it was searched, without `edges`
 * @param placed - the same with its `edges`
 * @returns null where the letters can't be followed now either: a mark made by hand was spread so too there
 */
export const spreadRects = (page: PageText, placed: PageText, start: number, end: number): UserRect[] | null =>
	placed.runs.every((run) => run.end <= start || run.start >= end || !run.item.str.trim() || isPlaced(run)) ? rectsAcross(page, start, end, typeOf) : null

/**
 * The boxes a page's words have their ink in: each letter's own, and all of a run nobody can tell the letters of. (The
 * tip of a slanted letter may hang past its own: too little to read it by.)
 */
export const inkRects = (page: PageText): UserRect[] =>
	page.runs.flatMap((run) => (!run.item.str.trim() ? [] : isPlaced(run) ? lettersOf({ text: '', runs: [run] }).map(({ reach }) => reach) : wholeRun(run)))

/** How far letters written top to bottom reach to either side of their line, and past its two ends, in shares of their size. */
const besideColumn = 0.6

/**
 * The boxes that hide all of a run: one for a level run, else one for each stretch of it, the shorter the steeper it is.
 * One around a long run at an angle would hide much beside it, and so would these if they were joined into one: each
 * overlaps the next by less than half its height, which keeps them apart (`core/letters.ts` `joined`, `lineQuads`).
 */
function wholeRun(run: PageRun): UserRect[] {
	const { transform, width, height } = run.item
	const [a, b, c, d, e, f] = transform
	const size = Math.hypot(c, d) || 1
	const { ascent, descent } = typeOf(run)
	const across = Math.hypot(a, b) || 1
	// Along the run and across it. (Written top to bottom, its line runs down through the middle of its letters from their top.)
	const [long, from, to] = run.vertical ? [height, -besideColumn, besideColumn] : [width, descent, ascent]
	const place = run.vertical
		? (along: number, beside: number) => ({ x: e + a * beside - (c * along) / size, y: f + b * beside - (d * along) / size })
		: (along: number, up: number) => ({ x: e + (a * along) / across + c * up, y: f + (b * along) / across + d * up })
	const past = run.vertical ? besideColumn * size : 0
	const [ahead, start] = [place(1, 0), place(0, 0)]
	const slope = Math.abs(ahead.x - start.x) / Math.abs(ahead.y - start.y)
	const count = Math.max(1, Math.floor((long + 2 * past) / (size * Math.max(1, 2 * (to - from) * slope))) || 1)
	const step = (long + 2 * past) / count
	return Array.from({ length: count }, (_, i) => boxOf([i, i + 1].flatMap((at) => [from, to].map((side) => place(at * step - past, side)))))
}

/** What of a page's text the PDF has in one place, and the rectangles that hide it there (`coverRects`). */
export interface CoverStretch {
	page: PageNumber
	rects: UserRect[]
	/** The words. */
	text: string
}

/**
 * Where a redaction of a stretch of a page's shown text has to be: on the page, and for the words of a part of a page
 * moved there, where the PDF has them, their letters whole however the part was cut.
 * @param number - the page's
 * @returns in reading order, one for each stretch of words the PDF has together
 */
export function coverStretches(number: PageNumber, page: PageText, start: number, end: number): CoverStretch[] {
	const stretches: (CoverStretch & { moved: boolean; end: number })[] = []
	for (const run of page.runs) {
		const [first, last] = [Math.max(start, run.start), Math.min(end, run.end)]
		if (last <= first) continue
		const from = run.item.movedFrom
		// (The PDF's own run, as a page's whole text, its characters counted from its start.)
		const own: PageRun = from ? { start: 0, end: from.run.str.length, item: from.run, box: run.box, edges: from.edges ?? undefined, vertical: run.vertical } : run
		const shift = from ? from.from - run.start : 0
		const rects = coverRects({ text: '', runs: [own] }, first + shift, last + shift)
		const before = stretches.at(-1)
		if (before && before.page === (from?.page ?? number) && before.moved === !!from) {
			before.rects.push(...rects)
			before.text += page.text.slice(before.end, last)
			before.end = last
		} else stretches.push({ page: from?.page ?? number, rects, text: page.text.slice(first, last), moved: !!from, end: last })
	}
	return stretches.map(({ page, rects, text }) => ({ page, rects, text }))
}

/**
 * Where points of a stretch of a run are on the page: how far along the stretch (0 where it begins, 1 where it ends), and
 * how far up from its line, in shares of the type's size.
 * @param lo - its first character, by its place in the run
 * @param hi - the one after its last
 */
function placeIn(run: PageRun, lo: number, hi: number): (along: number, up: number) => UserPoint {
	const [a, b, c, d, e, f] = run.item.transform
	const [from, to] = alongRun(run, lo, hi)
	const across = Math.hypot(a, b) || 1
	const size = Math.hypot(c, d) || run.item.height || 1
	const height = Math.hypot(c, d) || 1
	return (along, up) => {
		const far = (from + along * (to - from)) / across
		const high = (up * size) / height
		return { x: e + a * far + c * high, y: f + b * far + d * high }
	}
}

/** The box around points. */
const boxOf = (points: readonly UserPoint[]): UserRect => [Math.min(...points.map(({ x }) => x)), Math.min(...points.map(({ y }) => y)), Math.max(...points.map(({ x }) => x)), Math.max(...points.map(({ y }) => y))]

/** What of a run hides any of its letters: the whole type, or the font's box where that reaches further (`coverRects`). */
function typeOf(run: PageRun): RunBox {
	const { ascent, descent } = run.box ?? usualBox
	return { ascent: Math.max(ascent, typeBox.ascent), descent: Math.min(descent, typeBox.descent) }
}

/** The letters of a page's text, one by one, where their ink is (`core/letters.ts`): not the spaces. */
export const lettersOf = (page: PageText): Letter[] =>
	page.runs.flatMap((run) =>
		letterSpans(run.item.str).flatMap(([from, to]) => {
			const char = run.item.str.slice(from, to)
			if (!char.trim()) return []
			const place = placeIn(run, from, to)
			const { ascent, descent } = typeOf(run)
			return [letterAt(char, boxOf([place(0, descent), place(1, descent), place(0, ascent), place(1, ascent)]), place)]
		})
	)

/** One rectangle per run a stretch of a page's text touches: along it from its characters' edges, across it the box given. */
function rectsAcross(page: PageText, start: number, end: number, across: (run: PageRun) => RunBox): UserRect[] {
	const rects: UserRect[] = []
	for (const run of page.runs) {
		if (run.end <= start || run.start >= end || !run.item.str.length) continue
		const place = placeIn(run, Math.max(start, run.start) - run.start, Math.min(end, run.end) - run.start)
		const { ascent, descent } = across(run)
		rects.push(boxOf([place(0, descent), place(1, descent), place(0, ascent), place(1, ascent)]))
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
 * Whether some of a page's runs have `selection=` numbers that mean anything elsewhere: words recognised on a page
 * without text are only this device's reading of it, and those of a part of a page moved here are on another place of
 * the PDF.
 */
export const isNumbered = (page: PageText, first: number, last: number): boolean => !page.recognised && !page.runs.slice(first, last + 1).some((run) => run.item.movedFrom)

/**
 * @description `selectionRange` the other way: the `selection=` numbers that name a stretch of `page.text`. It
 *   begins in the first run with characters that ends after `start` (at `start`, or that run's own start when
 *   `start` is a line break before it), and ends in the last run with characters that starts before `end`.
 * @returns begin span, begin offset, end span, end offset; null when the stretch holds no run's characters
 * @example selectionOf(page, 6, 11) // [0, 6, 0, 11] on a page whose first run is "Hello world"
 */
export function selectionOf(page: PageText, start: number, end: number): [number, number, number, number] | null {
	const first = page.runs.findIndex((run) => run.end > run.start && run.end > start)
	const last = page.runs.findLastIndex((run) => run.end > run.start && run.start < end)
	const begin = page.runs[first]
	const stop = page.runs[last]
	if (!begin || !stop || last < first) return null
	return [first, Math.max(0, start - begin.start), last, Math.min(end, stop.end) - stop.start]
}

/** A page's runs' edges, in its runs' order (`glyph-edges.ts` `runEdges`): null for a run they can't place. */
export type PageEdges = readonly (readonly number[] | null)[]

/**
 * A page's text with its runs placed: each run given the edges read for it, when they fit its text. A new
 * object (its runs too, where placed): a text already handed out never changes under its holder.
 */
export function placeRuns(text: PageText, edges: PageEdges): PageText {
	return {
		...text,
		runs: text.runs.map((run, i) => {
			const found = edges[i]
			return found?.length === run.item.str.length + 1 ? { ...run, edges: found } : run
		})
	}
}

/**
 * Every page's text, read once per document and kept: for find, re-placing quotes, and making them.
 * @example const texts = new PageTexts(doc.numPages, async (page) => pageText(await layer.textContent(page)), (page) => layer.charEdges(page), (page) => layer.edgesIfRead(page))
 */
export class PageTexts {
	#read = new Map<number, Promise<PageText>>()
	#placed = new Map<number, Promise<PageText>>()
	/** The pages placed so far (`placed`, `placedIfKnown`). */
	#placedNow = new Map<number, PageText>()
	#single = new Map<number, PreparedPages>()
	#all: Promise<PreparedPages> | null = null

	/**
	 * @param count - the document's page count
	 * @param read - reads a 1-based page's text from the PDF (asked at most once per page, unless it fails)
	 * @param edges - reads where a 1-based page's characters sit (`placed`); without it pages are never placed
	 * @param known - where a page's characters sit if that's been read already, else null (`placedIfKnown`)
	 */
	constructor(
		public readonly count: number,
		private read: (page: number) => Promise<PageText>,
		private edges?: (page: number) => Promise<PageEdges>,
		private known?: (page: number) => PageEdges | null
	) {}

	/**
	 * One page's text (1-based) with its characters placed on their glyphs (its runs' `edges`), for marks made
	 * from it: placed once and kept, a different object from `text`'s (which never gets edges).
	 * @throws what reading the page's text throws. Edges that can't be read are reported, and the text comes
	 *   back without them (marks then spread runs evenly, and a redaction hides the whole of them), to be tried again next time.
	 */
	placed(page: number): Promise<PageText> {
		let placed = this.#placed.get(page)
		if (!placed) {
			placed = this.#place(page)
			this.#placed.set(page, placed)
			placed.catch(() => this.#placed.delete(page))
		}
		return placed
	}

	async #place(page: number): Promise<PageText> {
		const reading = this.text(page)
		const text = await reading
		if (!this.edges) return text
		let edges: PageEdges
		try {
			edges = await this.edges(page)
		} catch (error) {
			console.error(`[Oxidian] PDFs: where page ${page}'s characters sit couldn't be read; marks there spread each run's width evenly`, error)
			this.#placed.delete(page)
			return text
		}
		const placed = placeRuns(text, edges)
		// (Read again meanwhile, `forget`: this was the text before.)
		if (this.#read.get(page) === reading) this.#placedNow.set(page, placed)
		return placed
	}

	/**
	 * A page has other text now (its words were recognised, or a part of it was moved): it's read again the next time
	 * it's asked for. Text
	 * already handed out stays as it was with whoever holds it.
	 */
	forget(page: number): void {
		for (const kept of [this.#read, this.#placed, this.#placedNow, this.#single]) kept.delete(page)
		this.#all = null
	}

	/**
	 * A page's text placed on its glyphs if where they sit is known already (its text came with its glyphs' boxes,
	 * the page was shown, or a mark made on it), else `text` as it is: for find, whose marks follow the glyphs
	 * where they're known without reading every page's drawing.
	 * @param text - the page's text (`text(page)`)
	 */
	placedIfKnown(page: number, text: PageText): PageText {
		const done = this.#placedNow.get(page)
		if (done) return done
		const edges = this.known?.(page)
		if (!edges) return text
		const placed = placeRuns(text, edges)
		this.#placedNow.set(page, placed)
		return placed
	}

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
		const reading = this.text(page)
		const prepared = preparePages([(await reading).text])
		if (this.#read.get(page) === reading) this.#single.set(page, prepared)
		return prepared
	}

	/** Every page's text, index 0 = page 1 (reads every page). */
	pages(): Promise<PageText[]> {
		return Promise.all(Array.from({ length: this.count }, (_, i) => this.text(i + 1)))
	}

	/** Every page's text prepared, index 0 = page 1 (reads every page: for re-placing quotes). */
	all(): Promise<PreparedPages> {
		if (this.#all) return this.#all
		const all = this.pages().then((pages) => preparePages(pages.map((p) => p.text)))
		this.#all = all
		all.catch(() => {
			if (this.#all === all) this.#all = null
		})
		return all
	}
}
