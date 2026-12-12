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

	→ GOTCHA: the popover is positioned once, under the formula's drawing when it opens: that drawing goes
	  when the callout closes over it, and the popover stays where it was.
*/

/** The popover's class (with the editor's own, for the field's look). */
export const floatingClass = 'oxidian-maths-popover'

/**
 * @description A popover for a formula's floating field, on the body of the formula's window, under the
 * formula's drawing. Side effect: the element is added to the page.
 * @param anchor - the formula's drawing in the note
 * @returns the popover, empty (the field goes in it)
 */
export function floatingPopover(anchor: HTMLElement): HTMLElement {
	const doc = anchor.ownerDocument
	const popover = doc.createElement('div')
	popover.className = `oxidian-maths ${floatingClass}`
	popover.classList.toggle('is-display', anchor.classList.contains('is-display'))
	const rect = anchor.getBoundingClientRect()
	popover.style.left = `${Math.round(rect.left)}px`
	popover.style.top = `${Math.round(rect.bottom) + 4}px`
	popover.style.minWidth = `${Math.round(rect.width)}px`
	doc.body.appendChild(popover)
	return popover
}
