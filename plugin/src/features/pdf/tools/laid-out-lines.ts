import { letterSpans } from '../render/text-fit'

/**
 * The lines the browser breaks an overlay's text into, read from where it lays out each letter: at spaces, after hyphens
 * and inside a word too long for the box, as the embeds and the view show it.
 * → GOTCHA: it is laid out outside its box to be read: in it a turn would put a line's letters at different heights.
 * @param shown - the text's element, moved into `host` and taken out again; its styles must not need the overlay
 * @param width - its box's
 * @param host - an element of the document, off screen
 */
export function laidOutLines(shown: HTMLElement, width: number, host: HTMLElement): string[] {
	const text = shown.textContent ?? ''
	const node = shown.firstChild
	if (!node) return [text]
	shown.style.width = `${width}px`
	host.appendChild(shown)
	const letter = shown.ownerDocument.createRange()
	const lines = ['']
	/** Where the last letter of the line stands; null at a line's start. */
	let top: number | null = null
	for (const [from, to] of letterSpans(text)) {
		if (text.slice(from, to).endsWith('\n')) {
			lines.push('')
			top = null
			continue
		}
		letter.setStart(node, from)
		letter.setEnd(node, to)
		const box = letter.getBoundingClientRect()
		// (More than half a letter lower: letters of another font on the same line may stand a little lower.)
		if (top !== null && box.top > top + box.height / 2) lines.push('')
		top = box.top
		lines[lines.length - 1] += text.slice(from, to)
	}
	shown.remove()
	// (A space a line breaks at would move one set to the right or the middle.)
	return lines.map((line) => line.trimEnd())
}
