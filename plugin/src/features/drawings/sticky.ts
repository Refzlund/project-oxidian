import type { ColorName } from '../../shared/colors'
import { hasWords, type BoxElement, type DrawingElement, type TextAlign, type VerticalAlign } from './model'

/*
	──────────────────────────────
	         Sticky notes
	──────────────────────────────
	A sticky note is a rectangle with `sticky` set (`model.ts`): filled, no outline, its label shrinking to
	fit and, once it can't shrink further, the note growing taller.

	→ GOTCHA: "no outline" is `strokeWidth: 0`, not `stroke: 'none'`. A label without its own colour is drawn
	  in its shape's line colour (`textCss` in `text-color.ts`), so `stroke: 'none'` would ask for text in no
	  colour at all.
	→ Pure: the drawing view measures the label and applies the fit (`Drawing.svelte`).
*/

/** The largest a sticky note's text is drawn: what it starts at, and goes back to when there's room. */
export const stickyFontMax = 20
/** The smallest a sticky note's text shrinks to before the note grows taller instead. */
export const stickyFontMin = 12

/**
 * Room between a label's box and its text, across and up and down, in drawing units: the padding of
 * `.oxidian-drawing-label` in `styles.css` (`padding: 4px 8px`). Change both together.
 */
export const labelPadX = 8
export const labelPadY = 4

/** What a new sticky note looks like: a yellow 200 × 200 square without an outline, its text centred. */
export const stickyDefaults: {
	w: number
	h: number
	fill: ColorName
	strokeWidth: number
	fontSize: number
	align: TextAlign
	valign: VerticalAlign
} = {
	w: 200,
	h: 200,
	fill: 'yellow',
	strokeWidth: 0,
	fontSize: stickyFontMax,
	align: 'center',
	valign: 'middle'
}

/** A new, empty sticky note centred on (`x`, `y`), with `stickyDefaults`' look. */
export function newSticky(id: string, x: number, y: number): BoxElement {
	const { w, h } = stickyDefaults
	return { id, type: 'rectangle', sticky: true, ...stickyDefaults, x: x - w / 2, y: y - h / 2 }
}

/**
 * How high a label's text is when drawn at a font size and wrapped to a width, in drawing units: measured
 * by the drawing view on the rendered Markdown.
 * @param fontSize - the font size to measure at
 * @param width - the width the text wraps at: the label's box less its padding across
 */
export type MeasureLabel = (fontSize: number, width: number) => number

/** A sticky note's fitted text: the font size to draw it at, and how tall the note must be. */
export interface StickyFit {
	fontSize: number
	h: number
}

/**
 * The font size a sticky note's text fits its note at, and the note's height. The largest whole size from
 * `stickyFontMax` down to `stickyFontMin` whose text fits inside the label's padding; if none does, the
 * smallest, with the note grown just tall enough (rounded up). The note never comes out shorter than it is,
 * so one grown for a long text stays that tall when the text gets shorter. A note without text keeps the
 * largest size.
 * @param measure - the label's height at a font size and wrapping width (`MeasureLabel`)
 */
export function stickyFit(el: BoxElement, measure: MeasureLabel): StickyFit {
	if (!hasWords(el.text)) return { fontSize: stickyFontMax, h: el.h }
	const width = Math.max(0, el.w - 2 * labelPadX)
	const room = el.h - 2 * labelPadY
	for (let fontSize = stickyFontMax; fontSize >= stickyFontMin; fontSize--) if (measure(fontSize, width) <= room) return { fontSize, h: el.h }
	// (Taller than it is by construction: the text overflowed `room` at this size.)
	return { fontSize: stickyFontMin, h: Math.ceil(measure(stickyFontMin, width) + 2 * labelPadY) }
}

/**
 * @description The sticky notes a change made or changed (new, or a new text, width or height) fitted to their text
 *   (`stickyFit`); every other note left exactly as it is. The same array when no note changed, so the editor
 *   can apply it on each change.
 *
 *   → KEY: only notes this change touched. Measuring uses this device's font; fitting every note on every
 *     change would make two devices with different fonts change each other's notes back and forth, inside
 *     unrelated undo steps.
 * @param before - the elements before the change (the touched notes are found against them)
 * @param measureFor - how to measure a note's text (`MeasureLabel`), given the note
 */
export function fitStickies(elements: DrawingElement[], before: readonly DrawingElement[], measureFor: (el: BoxElement) => MeasureLabel): DrawingElement[] {
	const was = new Map(before.map((el) => [el.id, el]))
	let changed = false
	const out = elements.map((el) => {
		if (el.type !== 'rectangle' || !el.sticky) return el
		const old = was.get(el.id)
		if (old && old.type === el.type && old.sticky && old.text === el.text && old.w === el.w && old.h === el.h) return el
		const box = el as BoxElement
		const fit = stickyFit(box, measureFor(box))
		const fontSize = box.fontSize ?? stickyFontMax
		if (fit.fontSize === fontSize && fit.h === box.h) return el
		changed = true
		return { ...box, fontSize: fit.fontSize, h: fit.h }
	})
	return changed ? out : elements
}
