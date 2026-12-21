import { isEmoji } from './icon-search'
import { hasWords, isIcon, isPath, isStroke, type DrawingElement } from './model'
import { holdsText } from './text-color'

/*
	What the style bar shows for the elements selected. One element shows its own look; of several, the first that has
	a line, a fill or a text shows its. A size is only shown where they agree on it, since it can be typed: a number
	of one of them, set as it stands, would go to all.
*/

/** The style fields a look of several elements gives (the ones `Drawing.svelte` reads of a selected element). */
export type SharedLook = Partial<Pick<DrawingElement, 'stroke' | 'strokeWidth' | 'strokeStyle' | 'strokeEdges' | 'flow' | 'fill' | 'align' | 'valign'>>

/**
 * Whether an element is drawn with a line of its own to style: shapes, lines, pen strokes and icons. Not a text box
 * (its line colour is its text's, `text-color.ts`), nor what only holds something: a frame, a picture, a chart, an embed.
 */
const hasLine = (el: DrawingElement) => isPath(el) || isStroke(el) || el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond' || (isIcon(el) && !isEmoji(el.icon ?? ''))

/** The look shown for several elements: a text box among shapes says nothing about the shapes' lines, nor they about its text. */
export function sharedLook(list: readonly DrawingElement[]): SharedLook {
	const line = list.find(hasLine)
	const filled = list.find((el) => hasLine(el) && !isIcon(el) && !(isPath(el) && !el.closed) && !(isStroke(el) && el.highlighter))
	const text = list.find(holdsText)
	const { stroke, strokeWidth, strokeStyle, strokeEdges, flow } = line ?? {}
	return { stroke, strokeWidth, strokeStyle, strokeEdges, flow, fill: filled?.fill, align: text?.align, valign: text?.valign }
}

/** The value every one of `list` gives; undefined when they differ, or there are none. */
export function agreed<T, V>(list: readonly T[], read: (one: T) => V): V | undefined {
	if (!list.length) return undefined
	const first = read(list[0])
	return list.every((one) => read(one) === first) ? first : undefined
}

/** The line width the elements with lines have (2 when none has one); undefined when they differ. */
export function agreedLineWidth(list: readonly DrawingElement[]): number | undefined {
	const lines = list.filter((el) => hasLine(el) && !isStroke(el))
	return lines.length ? agreed(lines, (el) => el.strokeWidth ?? 2) : 2
}

/** The size an element's text is drawn at when it has none: a text box's, or a label's. */
export const defaultTextSize = (el: DrawingElement) => (el.type === 'text' ? 20 : 16)

/** The text size the elements with text have, or (none has any yet) would have; undefined when they differ. */
export function agreedTextSize(list: readonly DrawingElement[]): number | undefined {
	const able = list.filter(holdsText)
	const written = able.filter((el) => hasWords(el.text))
	return agreed(written.length ? written : able, (el) => el.fontSize ?? defaultTextSize(el))
}
