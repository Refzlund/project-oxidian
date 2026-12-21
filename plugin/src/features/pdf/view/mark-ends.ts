import type { Annotation, Companion, HighlightAnnotation, UserPoint, UserRect } from '../core/types'
import { matchRects, selectionOf, type PageText } from '../render/page-text'
import { letterSpans } from '../render/text-fit'
import { selectionPart } from './text-selection'

/*
	──────────────────────────────
	   A text mark's two ends
	──────────────────────────────
	What dragging a selected text mark's handles does (design → Text highlights): where the mark's ends are in
	its page's text, the character boundary nearest a point, where a dragged end lands, and the mark rebuilt
	over its new words. Pure, so it's tested on real PDF text without the view (`mark-handles.ts` is the
	view's part).

	→ KEY: the geometry is the highlighter's own. A character's box is `matchRects` over that one character,
	  and the rebuilt mark is `selectionPart`'s, exactly as a fresh selection of the same words makes it. So a
	  resized mark and a mark made over the same words are the same, and a fix to how text lines up with its
	  glyphs moves the handles too.
	→ KEY: a mark is one page's (a selection over a page break makes one per page), so an end never leaves its
	  page: dragged past the page's text, it stops at the page's first or last character.
	→ KEY: a mark keeps at least one character that isn't white space. An end dragged onto or past the other
	  stops one character short of it: resizing never deletes.
	→ NOTE: the end dragged never rests on white space (a space, a line's end): it moves inward to the next
	  character, so a mark never begins or ends with a gap drawn. The other end stays exactly where it was.
*/

/** A stretch of a page's text: offsets in `PageText.text`, `end` just after its last character. */
export interface Stretch {
	start: number
	end: number
}

/** Which end of a mark: where its words begin, or where they end. */
export type MarkEnd = 'start' | 'end'

/**
 * One character the page draws, which a mark's end can sit before or after: a character as the reader sees it
 * (a grapheme, as the text layer splits a run, `render/text-fit.ts` `letterSpans`), so a pair of UTF-16 units
 * (𝑥, an emoji) or a letter with its accent is one.
 */
export interface PlacedChar {
	/** Its offset in `PageText.text`. */
	at: number
	/** Just after it, in `PageText.text`: `at` + its UTF-16 length. */
	end: number
	/** Its box in user space: `matchRects` over it alone. */
	box: UserRect
	/** The way its line reads, a unit vector in user space (a right-to-left run reads against how it's drawn). */
	reads: UserPoint
}

/** A page's text with each drawn character placed: what the handles look up. */
export interface PlacedText {
	text: PageText
	/** In the text's order. */
	chars: PlacedChar[]
	/** `chars` by offset, each UTF-16 unit of a character giving it: none for a line break, or a character of a run with no box. */
	byOffset: (PlacedChar | undefined)[]
}

/** Each page text's characters, placed once (a drag asks on every move). */
const placedCache = new WeakMap<PageText, PlacedText>()

/** A page's characters placed (see the file's notes): kept per `PageText`, which `PageTexts` reads once per page. */
export function placedText(text: PageText): PlacedText {
	const known = placedCache.get(text)
	if (known) return known
	const chars: PlacedChar[] = []
	const byOffset: (PlacedChar | undefined)[] = new Array(text.text.length)
	for (const run of text.runs) {
		if (!run.item.str.length) continue
		// (A page text of this run alone: `matchRects` then looks at one run per character, not every run of the page.)
		const alone: PageText = { text: text.text, runs: [run] }
		const reads = readingWay(run.item.transform, run.item.dir === 'rtl')
		for (const [from, to] of letterSpans(run.item.str)) {
			const box = matchRects(alone, run.start + from, run.start + to)[0]
			if (!box) continue
			const char = { at: run.start + from, end: run.start + to, box, reads }
			chars.push(char)
			byOffset.fill(char, char.at, char.end)
		}
	}
	const placed = { text, chars, byOffset }
	placedCache.set(text, placed)
	return placed
}

/**
 * The way a run reads, as a unit vector in user space: along its baseline, against it for right-to-left.
 * @param transform - the run's text-to-user transform (`TextItem.transform`)
 */
function readingWay([a, b]: readonly number[], rtl: boolean): UserPoint {
	const length = Math.hypot(a, b)
	const sign = rtl ? -1 : 1
	return length ? { x: (sign * a) / length, y: (sign * b) / length } : { x: sign, y: 0 }
}

/** Whether a character's line runs across the page (rather than up or down it). */
const across = (char: PlacedChar) => Math.abs(char.reads.x) >= Math.abs(char.reads.y)

/** How much a point's distance along a line counts against its distance from it, when it's on no line. */
const alongWeight = 0.5

/**
 * @description The character boundary nearest a point on the page (user space), as a text cursor finds it: on
 *   the line the point is level with, else the nearest line; then before or after the character nearest it.
 * @returns an offset in the page's text (a character's own offset is the boundary before it); null when the
 *   page draws no text
 * @example boundaryNear(placedText(page), { x: 300, y: 650 }) // 41: just after the 41st character
 */
export function boundaryNear(placed: PlacedText, point: UserPoint): number | null {
	// Lines the point is level with come first (it may be past their end); only off every line does the nearest count.
	let level: { char: PlacedChar; along: number } | null = null
	let nearest: { char: PlacedChar; score: number } | null = null
	for (const char of placed.chars) {
		const [left, bottom, right, top] = char.box
		const dx = Math.max(left - point.x, 0, point.x - right)
		const dy = Math.max(bottom - point.y, 0, point.y - top)
		const [along, off] = across(char) ? [dx, dy] : [dy, dx]
		if (off === 0) {
			if (!level || along < level.along) level = { char, along }
			continue
		}
		const score = Math.hypot(along * alongWeight, off)
		if (!nearest || score < nearest.score) nearest = { char, score }
	}
	const char = level?.char ?? nearest?.char
	if (!char) return null
	const [left, bottom, right, top] = char.box
	// Past the character's middle, the way its line reads: the boundary after it.
	const ahead = (point.x - (left + right) / 2) * char.reads.x + (point.y - (bottom + top) / 2) * char.reads.y
	return ahead >= 0 ? char.end : char.at
}

/** Whether a character is drawn and isn't white space: what a mark must hold one of, and what its dragged end rests on. */
const shown = (placed: PlacedText, at: number) => {
	const char = placed.byOffset[at]
	return !!char && /\S/.test(placed.text.text[char.at] ?? '')
}

/** Where the character holding `at` begins: `at` itself between characters, a mark never starts inside one. */
const charStart = (placed: PlacedText, at: number) => placed.byOffset[at]?.at ?? at

/** Where the character holding `at - 1` ends: `at` itself between characters, a mark never ends inside one. */
const charEnd = (placed: PlacedText, at: number) => placed.byOffset[at - 1]?.end ?? at

/**
 * @description A mark's words after one end is dragged to a boundary (see the file's notes): that end moves
 *   there, inward past white space; the other stays. Past the other end, it stops one shown character short.
 *   Ends fall between whole characters, as the text layer's selection does (a pair of UTF-16 units, a letter
 *   with its accent, is never split).
 * @param stretch - the mark's words before the drag
 * @param boundary - where the end was dragged to (`boundaryNear`)
 * @returns the new stretch; the old one when it holds no shown character to keep
 */
export function draggedEnd(placed: PlacedText, stretch: Stretch, which: MarkEnd, boundary: number): Stretch {
	let { start, end } = stretch
	if (which === 'start') {
		start = charStart(placed, boundary)
		while (start < end && !shown(placed, start)) start = Math.max(start + 1, placed.byOffset[start]?.end ?? 0)
		if (start < end) return { start, end }
		// (Onto or past the end: the last shown character before the end stays.)
		for (let at = stretch.end - 1; at >= 0; at--) if (shown(placed, at)) return { start: charStart(placed, at), end: stretch.end }
		return stretch
	}
	end = charEnd(placed, boundary)
	while (end > start && !shown(placed, end - 1)) end = Math.min(end - 1, placed.byOffset[end - 1]?.at ?? end)
	if (end > start) return { start, end }
	for (let at = stretch.start; at < placed.text.text.length; at++) if (shown(placed, at)) return { start: stretch.start, end: charEnd(placed, at + 1) }
	return stretch
}

/**
 * @description The characters between two boundaries, in either order, as a selection made by dragging from one to
 *   the other holds them: whole characters, both ends moved inward past white space, as a dragged end is.
 * @returns null when no shown character lies between them
 * @example trimmedStretch(placed, 41, 30) // { start: 30, end: 41 }, or less if it began or ended on a space
 */
export function trimmedStretch(placed: PlacedText, from: number, to: number): Stretch | null {
	let start = charStart(placed, Math.min(from, to))
	let end = charEnd(placed, Math.max(from, to))
	while (start < end && !shown(placed, start)) start = Math.max(start + 1, placed.byOffset[start]?.end ?? 0)
	while (end > start && !shown(placed, end - 1)) end = Math.min(end - 1, placed.byOffset[end - 1]?.at ?? end)
	return end > start ? { start, end } : null
}

/**
 * @description Where a dragged end's handle stands: the edge of the stretch's first (or last) drawn character
 *   that faces out of the mark, from the foot of its box (the line's bottom, as it stands) to its head.
 * @returns the edge's foot and head in user space; null when the stretch draws no character
 */
export function endEdge(placed: PlacedText, stretch: Stretch, which: MarkEnd): { foot: UserPoint; head: UserPoint } | null {
	let char: PlacedChar | undefined
	if (which === 'start') for (let at = stretch.start; at < stretch.end && !char; at++) char = placed.byOffset[at]
	else for (let at = stretch.end - 1; at >= stretch.start && !char; at--) char = placed.byOffset[at]
	if (!char) return null
	const [left, bottom, right, top] = char.box
	// The edge facing out: before the first character the way the line reads, after the last.
	const forward = which === 'end'
	if (across(char)) {
		const x = char.reads.x > 0 === forward ? right : left
		return { foot: { x, y: bottom }, head: { x, y: top } }
	}
	const y = char.reads.y > 0 === forward ? top : bottom
	return { foot: { x: left, y }, head: { x: right, y } }
}

/**
 * @description A text mark over new words: its lines, quote and `selection=` numbers made as a fresh selection
 *   of them makes them (`selectionPart`). Its id, page, colour, style and comment stay; a *Check this* flag goes,
 *   since its new place was picked by hand.
 * @returns null when the stretch draws nothing
 */
export function markResized(mark: HighlightAnnotation, text: PageText, stretch: Stretch): HighlightAnnotation | null {
	const numbers = selectionOf(text, stretch.start, stretch.end)
	const part = numbers ? selectionPart(mark.page, text, { run: numbers[0], offset: numbers[1] }, { run: numbers[2], offset: numbers[3] }) : null
	if (!part?.quads.length) return null
	// (Recognised words have no numbers: the mark's old ones, for other words, mustn't stay.)
	const { unverified: _placedByHand, selection: _old, ...kept } = mark
	return { ...kept, quads: part.quads, quote: part.quote, ...(part.selection ? { selection: part.selection } : {}) }
}

/**
 * The companion with one text mark resized over new words (`markResized`); as it was when that mark isn't
 * there now or the words draw nothing.
 */
export function withMarkResized(companion: Companion, id: string, text: PageText, stretch: Stretch): Companion {
	let changed = false
	const annotations = companion.annotations.map((a): Annotation => {
		if (a.id !== id || a.type !== 'highlight' || a.unplaced) return a
		const resized = markResized(a as HighlightAnnotation, text, stretch)
		if (!resized) return a
		changed = true
		return resized
	})
	return changed ? { ...companion, annotations } : companion
}
