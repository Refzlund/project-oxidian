import { isShownHighlight, type Annotation, type Companion, type HighlightAnnotation, type TextMarkStyle, type UserPoint, type UserRect } from '../core/types'
import type { PdfSelectionPart, PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Highlights from selections
	──────────────────────────────
	What a colour picked over selected text does to the companion note (design → Text highlights): one
	`highlight` per page the selection touches, stored as user-space rectangles per line, with its quote and
	Obsidian's `selection=` numbers. Pure, so it's tested without the view.

	→ KEY: marking text that already has a mark in the same style exactly (same page, same `selection=`)
	  recolours that mark rather than stacking a second one on it. A mark in ANOTHER style on the same words is
	  left alone, and the new one is made beside it: a stretch may hold a highlight, an underline, a
	  strikethrough and a squiggle at once (Arthur, 2026-12-16: "a yellow highlight, a red underline, etc.").
	  A comment's colourless highlight counts as a plain highlight, so highlighting commented words colours it.
	→ KEY: words recognised on a page without text have no `selection=` numbers (`text-selection.ts`), nor have their
	  marks: which marks lie on them is told by their lines instead.
	→ NOTE: `style` is written only when it isn't a plain highlight, as the design's companion note shows.
*/

/** A highlight's fields from a colour and a style. */
const look = (colour: string, style: TextMarkStyle) => ({ color: colour, ...(style === 'highlight' ? {} : { style }) })

/** Whether two `selection=` number lists are the same. */
const sameNumbers = (a: readonly number[] | undefined, b: readonly number[]) => !!a && a.length === b.length && a.every((n, i) => n === b[i])

/** How far apart two lines' edges may be and still be the same (points): what rounding a stored mark leaves. */
const lineSlack = 0.5

/** Whether every line of `inner` lies within a line of `outer`. */
const linesHold = (outer: readonly UserRect[], inner: readonly UserRect[]) =>
	inner.length > 0 && inner.every((line) => outer.some((o) => line[0] >= o[0] - lineSlack && line[1] >= o[1] - lineSlack && line[2] <= o[2] + lineSlack && line[3] <= o[3] + lineSlack))

/** Whether a mark is on exactly a part's words: the same numbers, or, for a part without them, the same lines. */
const isOn = (mark: HighlightAnnotation, part: PdfSelectionPart) =>
	part.selection ? sameNumbers(mark.selection, part.selection) : linesHold(mark.quads, part.quads) && linesHold(part.quads, mark.quads)

/**
 * The companion with a selection marked: a mark per page part, or the existing mark in that style on exactly
 * those words recoloured (see the file's notes).
 * @param newId - makes ids for new marks
 * @returns the new companion, and the ids of the marks made or recoloured, in page order
 */
export function markSelection(companion: Companion, selection: PdfTextSelection, colour: string, style: TextMarkStyle, newId: () => string): { companion: Companion; ids: string[] } {
	const ids: string[] = []
	let annotations: Annotation[] = companion.annotations
	for (const part of selection.parts) {
		const existing = annotations.find((a): a is HighlightAnnotation => a.type === 'highlight' && !a.unplaced && a.page === part.page && ((a as HighlightAnnotation).style ?? 'highlight') === style && isOn(a as HighlightAnnotation, part))
		if (existing) {
			ids.push(existing.id)
			annotations = annotations.map((a) => {
				if (a !== existing) return a
				const { style: _old, ...rest } = existing
				return { ...rest, ...look(colour, style) } as HighlightAnnotation
			})
			continue
		}
		const highlight: HighlightAnnotation = { id: newId(), type: 'highlight', page: part.page, map: companion.header.pageMap, ...look(colour, style), quads: part.quads, quote: part.quote, ...(part.selection ? { selection: part.selection } : {}) }
		ids.push(highlight.id)
		annotations = [...annotations, highlight]
	}
	return { companion: annotations === companion.annotations ? companion : { ...companion, annotations }, ids }
}

/** How far outside its lines a click still hits a highlight (points). */
const reach = 1

/**
 * The highlight under a user-space point on a page: the last drawn (topmost) whose lines hold it; null when none.
 * A comment's highlight (`isCommentMark`) is never one: nobody sees it, so a click there is the comment's (its card
 * opens, `comments/hosts/pdf-host.ts` `clickComment`), never a highlight pop-up for something invisible.
 */
export function highlightAt(annotations: readonly Annotation[], page: number, point: UserPoint): HighlightAnnotation | null {
	for (let i = annotations.length - 1; i >= 0; i--) {
		const a = annotations[i]
		if (!isShownHighlight(a) || a.page !== page || a.unplaced) continue
		const hit = (a as HighlightAnnotation).quads.some(([l, b, r, t]) => point.x >= l - reach && point.x <= r + reach && point.y >= b - reach && point.y <= t + reach)
		if (hit) return a as HighlightAnnotation
	}
	return null
}

/** Whether a place in the text layer (span, offset) is at or before another. */
const atOrBefore = (span: number, offset: number, span2: number, offset2: number) => span < span2 || (span === span2 && offset <= offset2)

/** Whether a `selection=` range holds another: it begins at or before it and ends at or after it. */
const holds = (outer: readonly number[], inner: readonly number[]) => atOrBefore(outer[0], outer[1], inner[0], inner[1]) && atOrBefore(inner[2], inner[3], outer[2], outer[3])

/** The four text mark styles, in the pop-up's order. */
export const textMarkStyles: readonly TextMarkStyle[] = ['highlight', 'underline', 'strike', 'squiggly']

/** A text mark's style (a plain highlight is stored without one). */
export const styleOf = (mark: HighlightAnnotation): TextMarkStyle => mark.style ?? 'highlight'

/**
 * Whether a shown text mark lies on a part's words, on its page: its `selection=` range holds the part's. A part
 * without numbers (recognised words, or a mark stored without them, clicked) has the marks whose lines hold its own.
 */
function onPart(mark: Annotation, part: PdfSelectionPart): mark is HighlightAnnotation {
	if (!isShownHighlight(mark) || mark.unplaced || mark.page !== part.page) return false
	if (part.selection) return !!mark.selection && holds(mark.selection, part.selection)
	return linesHold((mark as HighlightAnnotation).quads, part.quads)
}

/**
 * @description The marks that cover all of selected text now: on each page it touches, the topmost shown text
 *   mark (in `style`, when given) whose words hold the part's. Null when some of the text has no such mark. A
 *   deleted mark, or one the view hides, covers nothing.
 * @param annotations - the companion's annotations the person can see now (a comment's own highlight never counts)
 */
export function coveringMarks(annotations: readonly Annotation[], selection: PdfTextSelection, style?: TextMarkStyle): HighlightAnnotation[] | null {
	const covering: HighlightAnnotation[] = []
	for (const part of selection.parts) {
		// (The topmost: the last drawn.)
		const mark = [...annotations].reverse().find((a): a is HighlightAnnotation => onPart(a, part) && (!style || styleOf(a as HighlightAnnotation) === style))
		if (!mark) return null
		covering.push(mark)
	}
	return covering.length ? covering : null
}

/** Every shown text mark in a style lying on any of selected text's words (`onPart`): what its lit style button takes off. */
export function marksOn(annotations: readonly Annotation[], selection: PdfTextSelection, style: TextMarkStyle): HighlightAnnotation[] {
	return annotations.filter((a): a is HighlightAnnotation => selection.parts.some((part) => onPart(a, part)) && styleOf(a as HighlightAnnotation) === style)
}

/**
 * The marks on exactly selected text's words: on each page, the topmost shown text mark with the part's
 * `selection=` numbers (or, for a part without them, its lines). Null when some part has none.
 */
export function exactMarks(annotations: readonly Annotation[], selection: PdfTextSelection): HighlightAnnotation[] | null {
	const marks: HighlightAnnotation[] = []
	for (const part of selection.parts) {
		const exact = (a: Annotation) => onPart(a, part) && isOn(a, part)
		const mark = [...annotations].reverse().find((a): a is HighlightAnnotation => exact(a))
		if (!mark) return null
		marks.push(mark)
	}
	return marks.length ? marks : null
}

/** What the selection pop-up shows lit over words (`stretchLook`). */
export interface StretchLook {
	/**
	 * The colour ringed, which a style button marks in: the colour of the marks the pop-up is on, or, on selected
	 * text, the one colour every mark covering it has. Null when there is none, or they differ.
	 */
	colour: string | null
	/** Each style all of the words are covered by (`coveringMarks`), with its marks' colour (null when they differ). */
	styles: Partial<Record<TextMarkStyle, string | null>>
}

/** The one colour a list of marks has; null for none or several. */
const sharedColour = (marks: readonly HighlightAnnotation[]): string | null => {
	const colours = new Set(marks.map((m) => m.color))
	return colours.size === 1 ? marks[0].color : null
}

/**
 * @description What the selection pop-up shows lit over words now (design → Text highlights): each style the words
 *   are covered by, in its marks' colour, and the colour ringed.
 * @param annotations - the companion's annotations the person can see now
 * @param focus - the marks the pop-up is on (made from it last, or clicked); none over selected text
 */
export function stretchLook(annotations: readonly Annotation[], selection: PdfTextSelection, focus: readonly HighlightAnnotation[]): StretchLook {
	const styles: StretchLook['styles'] = {}
	const covering: HighlightAnnotation[] = []
	for (const style of textMarkStyles) {
		const marks = coveringMarks(annotations, selection, style)
		if (!marks) continue
		styles[style] = sharedColour(marks)
		covering.push(...marks)
	}
	return { colour: sharedColour(focus.length ? focus : covering), styles }
}

/**
 * The other shown text marks on exactly a mark's words, on its page: the same `selection=` numbers, or, for a mark
 * without them, the same lines. They move with it when its ends are dragged.
 */
export function stretchMates(annotations: readonly Annotation[], mark: HighlightAnnotation): HighlightAnnotation[] {
	const lines = JSON.stringify(mark.quads)
	return annotations.filter(
		(a): a is HighlightAnnotation => a.id !== mark.id && isShownHighlight(a) && !a.unplaced && a.page === mark.page && (mark.selection ? sameNumbers(a.selection, mark.selection) : !a.selection && JSON.stringify(a.quads) === lines)
	)
}

/** A highlight as the selection pop-up's items get it: one part, its words, the highlight itself. */
export function highlightSelection(highlight: HighlightAnnotation): PdfTextSelection {
	return marksSelection([highlight])
}

/**
 * Text marks (one per page, as one selection marked makes them) as the selection pop-up's items get them: a part
 * and the words of each, and the mark itself when there is one only (`PdfTextSelection.highlight`).
 */
export function marksSelection(marks: readonly HighlightAnnotation[]): PdfTextSelection {
	return {
		parts: marks.map((mark) => ({ page: mark.page, ...(mark.selection ? { selection: mark.selection } : {}), quads: mark.quads, quote: mark.quote })),
		text: marks.map((mark) => mark.quote.exact).join(' '),
		...(marks.length === 1 ? { highlight: marks[0] } : {})
	}
}
