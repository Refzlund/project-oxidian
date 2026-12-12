import type { HighlightAnnotation, TextQuote, UserRect } from '../core/types'

/*
	──────────────────────────────
	   Text selected on the pages
	──────────────────────────────
	What the selection pop-up and its items act on: text selected in the pages' text layer, split per page,
	each part with Obsidian's `selection=` numbers, its place in the page's text, its rectangles merged per
	line, and its quote; or a highlight clicked on the page.
*/

/** The part of a selection on one page. */
export interface PdfSelectionPart {
	/** 1-based page. */
	page: number
	/** Obsidian's `selection=` numbers: begin span, begin offset, end span, end offset (its text layer's spans). */
	selection: [number, number, number, number]
	/** Where the part is in the page's text (`render/page-text.ts` `pageText`). */
	start: number
	end: number
	/** One rectangle per line of text, in user space. */
	quads: UserRect[]
	/** The words with a little context either side, normalized as the core compares them (`core/anchor.ts`). */
	quote: TextQuote
}

/** Text selected on the pages (or a highlight clicked), as the pop-up's items get it. */
export interface PdfTextSelection {
	/** One part per page the selection touches, in page order. */
	parts: PdfSelectionPart[]
	/** The words, cleaned up for quoting (`core/source.ts` `quoteText`). */
	text: string
	/** Set when a highlight was clicked rather than text selected: the items act on it. */
	highlight?: HighlightAnnotation
}
