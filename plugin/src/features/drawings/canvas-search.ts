/*
	──────────────────────────────
	   Find in the canvas
	──────────────────────────────
	Which elements hold some words (`DrawingFind.svelte` steps through them): a text's words, a frame's name, a
	chart's title, matched as the reader sees them rather than as they're written.

	→ Both the words and the query lose their Markdown emphasis markers and link brackets before they're compared,
	  so "important" finds `**important**`, "Note" finds `[[Note]]`, and a query typed WITH the markers still
	  finds the same words.
	→ Results come in reading order by where the elements are drawn (`readingOrder`, as the text section lists
	  them), so "next" goes down the page as the eye does.
*/

import { boundsOf } from './geometry'
import { isComment, withoutFormatting, type DrawingElement } from './model'
import { readingOrder } from './format'

/** Emphasis markers (`**`, `_`, `~~`, `==`, code ticks) and a wiki link's `[[`/`]]`: dropped before comparing. */
const markers = /\*+|_+|~~|==|`+|\[\[|\]\]/g

/**
 * @description Words as compared: lower case, without emphasis markers or link brackets, every run of blank
 * space (a line break among them) one space.
 */
export function comparable(text: string): string {
	return text.replace(markers, '').replace(/\s+/g, ' ').toLowerCase()
}

/**
 * @description Everything of an element's that can be found, as one string: its text (labels, text boxes; its
 * `<o-N>` format marks dropped), a frame's name and a chart's title, each on its own line. Empty for a comment
 * pin, whose words are its thread's, not the drawing's.
 */
export function findableText(el: DrawingElement): string {
	if (isComment(el)) return ''
	const parts: string[] = []
	if (typeof el.text === 'string') parts.push(withoutFormatting(el.text))
	if (typeof el.name === 'string') parts.push(el.name)
	const title = (el.chart as { title?: unknown } | undefined)?.title
	if (typeof title === 'string') parts.push(title)
	return parts.join('\n')
}

/**
 * @description The ids of the elements holding `query`, matched case-insensitively and regardless of Markdown
 * emphasis and link brackets (`comparable`), in reading order by their drawn bounds: top to bottom, tops within
 * 10 px one row, each row left to right. None for a query of blank space alone.
 * @param elements - the drawing's elements as shown
 * @param query - what was typed into the find bar
 */
export function searchMatches(elements: readonly DrawingElement[], query: string): string[] {
	const wanted = comparable(query).trim()
	if (!wanted) return []
	const found = elements.filter((el) => comparable(findableText(el)).includes(wanted))

	// (By where each is drawn, its rotated bounds' top-left: a turned box reads where it shows.)
	const placed = found.map((el) => {
		const box = boundsOf(el)
		return { id: el.id, x: box.x, y: box.y }
	})
	return readingOrder(placed).map((at) => at.id)
}
