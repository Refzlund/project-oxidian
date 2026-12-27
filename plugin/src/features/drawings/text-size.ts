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

/**
 * A text box with the size its words were measured at as `like` has it, where that has the same words in the same
 * way: the height, and the width of one sized to its text. Else, and where it has that size, the very same object.
 * → KEY: nobody chose that size: another device's fonts give another. Whether this person changed a text is told
 *   without it (`remote-rebase.ts`), or somebody's deletion of a text only shown here would be taken back.
 */
export function measuredAs<T extends DrawingElement>(el: T, like: DrawingElement): T {
	if (el.type !== 'text' || like.type !== 'text' || mindOf(el) || el.text !== like.text || el.fontSize !== like.fontSize) return el
	if (el.w !== like.w && !(isAutoSized(el) && isAutoSized(like))) return el
	return el.w === like.w && el.h === like.h ? el : { ...el, w: like.w, h: like.h }
}

/**
 * The auto-sized texts whose measured size is saved, not just shown: those whose text, text size or sizing this
 * person changed here (`refitsOnChange`). Each owes its size for as long as it's shown, so a size that settles
 * late (maths typeset after its first load, an answer arriving) is saved too, however late.
 * → KEY: nothing else owes one. A drawing just opened owes nothing, so opening it never rewrites sizes (devices
 *   with other fonts would otherwise keep overwriting each other's), and a text changed elsewhere stops owing:
 *   its size is the other device's to keep.
 */
export class OwedSizes {
	readonly #owed = new Set<string>()

	/** This person saved `after` over `before`: the texts they changed owe their size; those gone, nothing. */
	saved(before: readonly DrawingElement[], after: readonly DrawingElement[]): void {
		const was = new Map(before.map((el) => [el.id, el]))
		const now = new Set<string>()
		for (const el of after) {
			now.add(el.id)
			if (refitsOnChange(was.get(el.id), el)) this.#owed.add(el.id)
		}
		for (const id of this.#owed) if (!now.has(id)) this.#owed.delete(id)
	}

	/**
	 * A change arrived from elsewhere, `before` being what was last saved: a text whose content it changed, or
	 * that it removed, owes nothing any more. Only content counts, as `refitsOnChange` reads it: this person's
	 * own save coming back (rounded, its fields reordered) changes none, so the text keeps owing.
	 */
	arrived(before: readonly DrawingElement[], after: readonly DrawingElement[]): void {
		if (!this.#owed.size) return
		const now = new Map(after.map((el) => [el.id, el]))
		for (const el of before) {
			if (!this.#owed.has(el.id)) continue
			const next = now.get(el.id)
			if (!next || refitsOnChange(el, next) || next.text !== el.text || next.fontSize !== el.fontSize) this.#owed.delete(el.id)
		}
	}

	/** Another note is shown: nothing is owed. */
	clear(): void {
		this.#owed.clear()
	}

	/** Whether a size measured for this text is saved: it owes one, and is still sized to its text. */
	owes(el: DrawingElement): boolean {
		return this.#owed.has(el.id) && isAutoSized(el)
	}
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
