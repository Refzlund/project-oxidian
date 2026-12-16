import { mindOf } from './mindmap'
import type { DrawingElement } from './model'

/*
	──────────────────────────────
	        A text box's size
	──────────────────────────────
	A text box is either sized to its text (`autoSize: true`: as wide as its longest line, as tall as its
	lines, never wrapping) or has a fixed width its text wraps in, as tall as its lines. New text boxes are
	sized to their text; a text box saved without the field has a fixed width, so drawings and PDFs made
	before it keep their look. Dragging a side handle fixes the width; "Auto size" in the style bar lets it
	follow the text again.

	→ The size shown is measured on screen (`Drawing.svelte`'s `measure`); these decide what of it is kept.
	→ GOTCHA: a width set from a value (`bind.w`) is the value's, so such a text keeps it even when auto.
*/

/** A text box sized to its text: its width (and height) follow what's written in it. */
export function isAutoSized(el: DrawingElement): boolean {
	return el.type === 'text' && el.autoSize === true && !mindOf(el) && !el.bind?.w?.trim()
}

/** The size a text keeps, from its rendered text's size (world units); only what differs by more than a pixel. */
export interface FittedSize {
	/** Its new width: only an auto-sized text's follows its text. */
	w?: number
	/** Its new height, never under one line of its text. */
	h?: number
}

/**
 * The size a text box takes from its text as measured on screen: every text box is as tall as its text (at
 * least one line); an auto-sized one is as wide as it too. Null when nothing differs by more than a pixel,
 * so a measurement a hair off (fonts rounding differently) changes nothing.
 * @param measured - the rendered text's width and height, in world units (one line wide when it's auto-sized
 *   and laid out without wrapping)
 */
export function fittedSize(el: DrawingElement, measured: { w: number; h: number }): FittedSize | null {
	const out: FittedSize = {}
	const h = Math.max(measured.h, (el.fontSize ?? 20) * 1.4)
	if (Math.abs(h - el.h) > 1) out.h = h
	if (isAutoSized(el)) {
		const w = Math.max(1, measured.w)
		if (Math.abs(w - el.w) > 1) out.w = w
	}
	return out.w === undefined && out.h === undefined ? null : out
}

/**
 * A text box set to be sized to its text (`auto`) or to keep the width it has. Fixed is the field left out,
 * as texts saved before it have it. Anything that isn't a text box (a mind map's idea included) is left as it is.
 */
export function withSizing<T extends DrawingElement>(el: T, auto: boolean): T {
	if (el.type !== 'text' || mindOf(el)) return el
	const next: Record<string, unknown> = { ...el }
	if (auto) next.autoSize = true
	else delete next.autoSize
	return next as T
}

/** A text box resized by hand: once its width changed, the width is fixed (its text wraps in it). */
export function fixedByResize<T extends DrawingElement>(before: DrawingElement, after: T): T {
	return isAutoSized(before) && Math.abs(after.w - before.w) > 0.5 ? withSizing(after, false) : after
}

/**
 * Whether a text box's own size is to be saved once measured: an auto-sized one whose text, text size or
 * sizing changed here. (Sizes measured on just opening a drawing are not saved: devices with other fonts
 * would keep overwriting each other's.)
 */
export function refitsOnChange(before: DrawingElement | undefined, after: DrawingElement): boolean {
	if (!isAutoSized(after)) return false
	return !before || before.text !== after.text || before.fontSize !== after.fontSize || !isAutoSized(before)
}

/** The widest a pasted text is sized to its text; a wider one wraps at this width. */
export const pastedTextWidth = 480

/**
 * A pasted text's width and sizing: sized to its text when its longest line fits `pastedTextWidth`, wrapping
 * at that width when it doesn't (a pasted paragraph stays readable instead of one line across the page).
 * @param measure - a line's width at a text size, in world units
 */
export function pastedTextSize(text: string, fontSize: number, measure: (line: string, fontSize: number) => number): { w: number; autoSize?: true } {
	const widest = Math.max(1, ...text.split('\n').map((line) => measure(line, fontSize)))
	return widest <= pastedTextWidth ? { w: widest, autoSize: true } : { w: pastedTextWidth }
}
