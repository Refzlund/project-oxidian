import type { DrawingElement } from '@oxidian/drawing/model'
import { findInPages, findInTextBoxes, type SearchedTextBox } from '../core/find'
import type { Annotation, UserRect } from '../core/types'
import { matchRects } from '../render/page-text'
import { placer, plainText } from '../write/drawing-items'
import type { CameraNav } from './camera-nav'
import type { PdfControls } from './controls.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'

/*
	Find (Ctrl/Cmd+F, design → Find): every page's text searched page by page from the page in view, matches
	marked on the pages as they're found, next and previous bringing each into view. Your own text boxes are
	searched after the pages and listed after their matches, each box marked whole.

	→ NOTE: a text box is searched as it reads (`plainText`: Markdown marks gone, `{{variables}}` as typed), and
	  as it was when the search ran: typing on searches again, editing the box doesn't.
*/

/** The companion's text boxes on pages, as find searches them (`findInTextBoxes`). */
export function textBoxesOf(annotations: readonly Annotation[]): SearchedTextBox[] {
	const boxes: SearchedTextBox[] = []
	for (const a of annotations) {
		if (a.type !== 'text' || a.unplaced) continue
		const el = a as unknown as DrawingElement
		if (typeof el.text !== 'string' || !el.text.trim()) continue
		boxes.push({ id: a.id, page: a.page, rect: turnedBox(el), text: plainText(el.text) })
	}
	return boxes
}

/**
 * The user-space box around an element as it lies on its page. Its stored `w`/`h` are the editor's, around its
 * middle, and `angle` carries the page's `/Rotate` and the person's own turn (`core/coords.ts`): so on a turned
 * page, or for a turned box, `x..x+w, y..y+h` is not where it is.
 */
function turnedBox(el: DrawingElement): UserRect {
	const at = placer(el)
	const corners = [at(0, 0), at(el.w, 0), at(el.w, el.h), at(0, el.h)]
	const xs = corners.map((p) => p.x)
	const ys = corners.map((p) => p.y)
	return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

/** What find needs from the view. */
export interface FindHost {
	opened(): OpenedPdf | null
	controls: PdfControls
	nav: CameraNav
	/** A search went through every page, and these had no text to search (scans, letters drawn as shapes, blank ones). */
	foundTextless?(pages: readonly number[]): void
}

/** A place the query was found. */
interface Match {
	page: number
	rects: UserRect[]
	/** In a text box of the person's own, listed after every page's. */
	box?: true
}

export class FindSearch {
	#matches: Match[] = []
	#searches = 0
	/** The page the search on screen started at: its matches run from there to the end, then from page 1. */
	#start = 1

	constructor(private host: FindHost) {}

	/** Searches every page, page by page, showing matches as they're found (an empty query clears them). */
	async search(query: string): Promise<void> {
		const { controls } = this.host
		const search = ++this.#searches
		const opened = this.host.opened()
		controls.query = query
		this.#matches = []
		controls.matches = 0
		controls.current = -1
		opened?.layer.setMarks([])
		if (!opened || !query.trim()) {
			controls.searching = false
			return
		}
		controls.searching = true
		// Start at the page in view, so the first match is the nearest one ahead.
		const start = controls.page
		const count = opened.doc.numPages
		this.#start = start
		const textless: number[] = []
		for (let k = 0; k < count; k++) {
			const page = ((start - 1 + k) % count) + 1
			// (Each page's text and its prepared forms are kept, so typing on searches them again cheaply.)
			// (Whether it has any is asked of the page itself: what was moved away from it, or onto it, is no answer.)
			const [text, prepared, own] = await Promise.all([opened.texts.text(page), opened.texts.prepared(page), (opened.source.texts() ?? opened.texts).text(page)])
			if (search !== this.#searches || this.host.opened() !== opened) return
			if (!own.text?.trim()) textless.push(page)
			// (On its glyphs where the page's are known already, as they are with its text in Obsidian's PDF.js: reading
			// every page's drawing for find, with a PDF.js without glyph boxes, would cost too much.)
			const placed = opened.texts.placedIfKnown(page, text)
			for (const match of findInPages(prepared, query)) this.#matches.push({ page, rects: matchRects(placed, match.start, match.end) })
			controls.matches = this.#matches.length
			if (controls.current < 0 && this.#matches.length) this.#select(0)
		}
		// Then the text boxes, after every page's matches (design → Find).
		for (const box of findInTextBoxes(textBoxesOf(opened.store.companion.annotations), query)) this.#matches.push({ page: box.page, rects: [box.rect], box: true })
		controls.matches = this.#matches.length
		if (controls.current < 0 && this.#matches.length) this.#select(0)
		controls.searching = false
		this.#mark()
		if (textless.length) this.host.foundTextless?.(textless)
	}

	/**
	 * A page has other text now (its words were recognised, or a part of it was moved): its matches take the place of
	 * those it had in the search on screen, the current one staying current. A search still under way starts again, as it may have passed the page.
	 */
	async textChanged(page: number): Promise<void> {
		const { controls } = this.host
		const search = this.#searches
		const opened = this.host.opened()
		const query = controls.query
		if (!opened || !query.trim()) return
		if (controls.searching) return this.search(query)
		const [text, prepared] = await Promise.all([opened.texts.text(page), opened.texts.prepared(page)])
		if (search !== this.#searches || this.host.opened() !== opened) return
		const placed = opened.texts.placedIfKnown(page, text)
		const found = findInPages(prepared, query).map((match): Match => ({ page, rects: matchRects(placed, match.start, match.end) }))
		const current = this.#matches[controls.current]
		// (Where the search would have come to the page: pages are recognised in any order.)
		const turn = (of: number) => (of - this.#start + opened.doc.numPages) % opened.doc.numPages
		const others = this.#matches.filter((match) => match.box || match.page !== page)
		const at = others.findIndex((match) => match.box || turn(match.page) > turn(page))
		const before = this.#matches
		this.#matches = at < 0 ? [...others, ...found] : [...others.slice(0, at), ...found, ...others.slice(at)]
		controls.matches = this.#matches.length
		const kept = current ? this.#matches.indexOf(current) : -1
		if (current && current.page === page && !current.box) {
			// (The same one of the page's matches, or its last; the view stays, as it's the person who changed the page.)
			const nth = before.filter((match) => !match.box && match.page === page).indexOf(current)
			controls.current = Math.min((at < 0 ? others.length : at) + Math.min(nth, Math.max(0, found.length - 1)), this.#matches.length - 1)
			this.#mark()
		} else if (kept < 0 && found.length) this.#select(this.#matches.indexOf(found[0]))
		else {
			controls.current = kept
			this.#mark()
		}
	}

	/** The next (1) or previous (-1) match. */
	step(by: 1 | -1): void {
		if (!this.#matches.length) return
		this.#select((this.host.controls.current + by + this.#matches.length) % this.#matches.length)
	}

	/** The PDF closed: its matches go. */
	clear(): void {
		this.#matches = []
		this.host.controls.matches = 0
		this.host.controls.current = -1
	}

	/** Makes a match current, and brings it into view. */
	#select(index: number): void {
		const match = this.#matches[index]
		const opened = this.host.opened()
		if (!match || !opened) return
		this.host.controls.current = index
		this.#mark()
		const [left, , , top] = match.rects[0] ?? [0, 0, 0, 0]
		const spot = opened.layer.worldPoint(match.page, left, top)
		const slot = opened.arrangement.slots[match.page - 1]?.page
		if (!spot || !slot) return
		// Already on screen: the view stays.
		this.host.nav.reveal(spot)
	}

	#mark(): void {
		this.host.opened()?.layer.setMarks(this.#matches.map((m, i) => ({ page: m.page, rects: m.rects, current: i === this.host.controls.current })))
	}
}
