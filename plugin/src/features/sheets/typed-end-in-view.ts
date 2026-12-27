/** Room kept between the end of the text and the edge of its box, in px of the box's own: the text's side padding. */
const besides = 4
/** A text whose last letter is of a script written from right to left (Hebrew, Arabic and those beside them). */
const endsRightToLeft = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]\P{L}*$/u

/**
 * @description Scrolls a box that shows a text on one line (its first text node) so that the end of the text, where the
 *   typing is, is in view: a text that fits stays where it is.
 *
 * → KEY: the end is where its last letter is drawn, which is asked of the browser. In a text of both directions (Hebrew
 *   after English) that is not at either side of it, so no alignment finds it.
 * → KEY: the box itself runs from the left (`direction: ltr` in its style), also in a page that doesn't: what is measured
 *   and scrolled here counts from there.
 */
export function showTypedEnd(box: HTMLElement): void {
	box.scrollLeft = 0
	const text = box.querySelector('span')?.firstChild
	const typed = text?.nodeValue ?? ''
	// (Written to the left, to its last letter: the spaces after it are drawn at the other side of all of it.)
	const length = (endsRightToLeft.test(typed) ? typed.trimEnd() : typed).length
	if (!text || !length || !box.offsetWidth) return

	const last = box.ownerDocument.createRange()
	// (A letter outside the first plane is two units long: half of one is drawn nowhere.)
	last.setStart(text, length > 1 && /[\uDC00-\uDFFF]/.test(typed[length - 1]) ? length - 2 : length - 1)
	last.setEnd(text, length)
	const end = last.getBoundingClientRect()
	const frame = box.getBoundingClientRect()

	// (Drawn larger or smaller, both are measured as drawn; scrolling is in the box's own px.)
	const scale = frame.width / box.offsetWidth
	const over = (end.right - frame.right) / scale + besides
	if (over <= 0) return
	// (Written to the left, what was typed just before is at the right of the end: as much of that as there is room for.)
	box.scrollLeft = endsRightToLeft.test(typed) ? (end.left - frame.left) / scale - besides : over
}

/** @description An attachment for such a box: its end is shown again whenever `text` or `width` changes. */
export const typedEndInView = (text: string, width?: number) => (box: HTMLElement) => {
	void [text, width]
	showTypedEnd(box)
}
