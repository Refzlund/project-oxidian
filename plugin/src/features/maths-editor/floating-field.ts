/*
	──────────────────────────────
	   A floating field
	──────────────────────────────
	Where a field can't live in the note's text, a formula is edited in a popover under its drawing: in a
	callout. Obsidian draws a callout as its widget again whenever the note's editor doesn't have the
	focus (app.js of Obsidian 1.15.1: `M=t.hasFocus?E.selection.ranges:[]`, then the callout's widget unless
	the selection touches it), and a field taking the focus is exactly that, so a field inside the callout
	would close with it. The popover is outside the editor (on the window's body), so the callout's
	widget coming back neither removes it nor takes its focus (Docs/Maths editor (design).md, "Taking over
	Obsidian's maths"), and the callout shows the new maths as each keystroke lands.

	Everything else is the field in place's (`field-widget.ts`): each edit is written to the note as it
	lands, the note's undo is the only one, the note's value replaces the field's when it changes under
	it, and a read-only note opens none. The popover follows its formula by where it starts. Escape, or
	the focus going elsewhere, closes it.

	→ GOTCHA: the popover is placed by the formula's drawing when it opens: that drawing goes when the
	  callout closes over it, and the popover stays where it was. It is placed again as it grows, so it
	  stays on screen (above the formula when there is no room under it).
*/

/** The popover's class (with the editor's own, for the field's look). */
export const floatingClass = 'oxidian-maths-popover'

/** The room kept between the popover and its formula, and between it and the window's edges, in pixels. */
const gap = 4

/**
 * @description Where a popover goes: under its formula, left-aligned with it, but inside the window. Without
 * room under the formula, above it; wider than the window, at its left edge.
 * @param anchor - the formula's drawing, in viewport pixels
 * @param size - the popover's size
 * @param viewport - the window's inner size
 * @returns the popover's top-left corner, in viewport pixels
 */
export function popoverPlace(
	anchor: { left: number; top: number; bottom: number },
	size: { width: number; height: number },
	viewport: { width: number; height: number }
): { left: number; top: number } {
	const left = Math.max(gap, Math.min(anchor.left, viewport.width - size.width - gap))
	const under = anchor.bottom + gap
	const above = anchor.top - gap - size.height
	const top = under + size.height > viewport.height - gap && above >= gap ? above : under
	return { left: Math.round(left), top: Math.round(top) }
}

/**
 * @description A popover for a formula's floating field, on the body of the formula's window, under the
 * formula's drawing (`popoverPlace`), and placed again as the field in it grows. Side effect: the element
 * is added to the page.
 * @param anchor - the formula's drawing in the note
 * @returns the popover, empty (the field goes in it)
 */
export function floatingPopover(anchor: HTMLElement): HTMLElement {
	const doc = anchor.ownerDocument
	const win = doc.defaultView
	const popover = doc.createElement('div')
	popover.className = `oxidian-maths ${floatingClass}`
	popover.classList.toggle('is-display', anchor.classList.contains('is-display'))
	const rect = anchor.getBoundingClientRect()
	popover.style.minWidth = `${Math.round(rect.width)}px`
	const place = () => {
		const viewport = { width: win?.innerWidth ?? Infinity, height: win?.innerHeight ?? Infinity }
		const { left, top } = popoverPlace(rect, { width: popover.offsetWidth, height: popover.offsetHeight }, viewport)
		popover.style.left = `${left}px`
		popover.style.top = `${top}px`
	}
	doc.body.appendChild(popover)
	place()
	if (win && 'ResizeObserver' in win) new win.ResizeObserver(place).observe(popover)
	return popover
}
