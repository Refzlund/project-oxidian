import { parseColor } from '../../shared/colors'
import { update, type AttachTargets } from './edit'
import { center } from './geometry'
import { estimateText, plainText } from './mindmap'
import { hasWords, isBox, type BoxElement, type DrawingElement } from './model'
import { labelPadX } from './sticky'
import { holdsText, textColorOf } from './text-color'

/*
	──────────────────────────────
	  Wrapping a text in a shape
	──────────────────────────────
	A text box turned into a shape whose label is that text, and a shape's label taken out into a text box
	of its own.

	→ KEY: wrapping keeps the element's id: it is the same element, changed in kind, so arrows attached to
	  it, its groups and comment pins on it all still hold. Taking a label out makes a new element.
	→ GOTCHA: a text box and a label draw a missing setting differently: a text box's font size is 20 and
	  its text left-aligned, a label's 16 and centred (`Drawing.svelte`). Both ways, what was missing is
	  written out, so the words look as they did.
	→ GOTCHA: a text box's colour is its `stroke`; a label's is `textColor`, falling back to the shape's
	  line colour (`text-color.ts`).
*/

/** The kinds of shape a text can be wrapped in. */
export type WrapShape = 'rectangle' | 'ellipse' | 'diamond'

/** Room left round a text in the box its shape is fitted to, each side, in drawing units. */
export const wrapPadding = 12

/** What a missing font size means on a text box and on a label (as `Drawing.svelte` draws them). */
const textBoxFontSize = 20
const labelFontSize = 16

/** How tall a line of text is for its font size: the labels' and texts' `line-height` in `styles.css`. */
const lineHeight = 1.4

/**
 * How much bigger than the box a text must fit in a shape is: a rectangle is that box; an ellipse holds a
 * centred box √2 times smaller each way (its corners then lie on the ellipse); a diamond one half its size.
 */
const growth: Record<WrapShape, number> = { rectangle: 1, ellipse: Math.SQRT2, diamond: 2 }

/**
 * The elements with the text box `textId` turned into a shape of `type` around its words: the same id (so
 * what points at it still does), its box grown about its centre so the text fits inside the shape with
 * `wrapPadding` to spare, its words, font size, alignment and colour kept as the shape's label, and the
 * shape outlined in the default line colour. Its fill (a text box's background) becomes the shape's fill.
 * Arrows attached to it are routed to its new outline. Anything but a text box: the same array.
 * @param type - the shape to wrap it in
 * @param targets - things beside the elements that arrows stay attached to, as for `reroute`
 */
export function wrapInShape(elements: DrawingElement[], textId: string, type: WrapShape = 'rectangle', targets?: AttachTargets): DrawingElement[] {
	const el = elements.find((x) => x.id === textId)
	if (!el || el.type !== 'text') return elements

	const scale = growth[type]
	const w = Math.ceil((Math.max(0, el.w) + 2 * wrapPadding) * scale)
	const h = Math.ceil((Math.max(0, el.h) + 2 * wrapPadding) * scale)
	const c = center(el)
	const color = textColorOf(el)

	const shape: DrawingElement = {
		...el,
		type,
		x: c.x - w / 2,
		y: c.y - h / 2,
		w,
		h,
		stroke: 'default',
		fontSize: el.fontSize ?? textBoxFontSize,
		align: el.align ?? 'left'
	}
	if (color) shape.textColor = color
	else delete shape.textColor
	return update(elements, new Set([textId]), () => shape, targets)
}

/**
 * How tall a text looks wrapped to `width`, roughly: each line's guessed width (`estimateText`) over
 * `width`, rounded up, at the drawing's line height, rounded up to a whole unit. Only a first size: the drawing view measures a text
 * box once it's drawn and fits its height then.
 */
function estimateHeight(text: string, fontSize: number, width: number): number {
	let lines = 0
	for (const line of plainText(text).split('\n')) lines += Math.max(1, Math.ceil(estimateText(line, fontSize) / Math.max(1, width)))
	// (Whole units: a guess has no use for 33.599999999999994.)
	return Math.ceil(lines * fontSize * lineHeight)
}

/**
 * The elements with the shape `shapeId`'s label taken out into a new text box (`newId`), placed right after
 * the shape so it's drawn over it. The text box is centred on the shape, as wide as the label wrapped (the
 * shape's width less the label's padding), its height a guess for the drawing view to fit once drawn; it
 * carries the words, their font size, alignment and colour as the label drew them (its own colour, else the
 * shape's line colour without its opacity), and the shape's rotation, opacity and groups. The shape keeps
 * everything but its label and the label's settings. A shape without words in its label, a text box and a
 * line: the same array.
 * @param newId - the id for the new text box
 */
export function unwrapLabel(elements: DrawingElement[], shapeId: string, newId: string): DrawingElement[] {
	const index = elements.findIndex((x) => x.id === shapeId)
	const el = elements[index]
	if (!el || !isBox(el) || el.type === 'text' || !holdsText(el) || !hasWords(el.text)) return elements

	const fontSize = el.fontSize ?? labelFontSize
	const w = Math.max(fontSize * 2, el.w - 2 * labelPadX)
	const h = estimateHeight(el.text, fontSize, w)
	const c = center(el)
	const lineColor = el.stroke ? parseColor(el.stroke).base : ''

	const text: BoxElement = {
		id: newId,
		type: 'text',
		x: c.x - w / 2,
		y: c.y - h / 2,
		w,
		h,
		text: el.text,
		fontSize,
		align: el.align ?? 'center',
		stroke: textColorOf(el) ?? (lineColor && lineColor !== 'none' ? lineColor : 'default')
	}
	if (el.angle) text.angle = el.angle
	if (el.opacity !== undefined) text.opacity = el.opacity
	if (el.groups?.length) text.groups = [...el.groups]

	const shape: DrawingElement = { ...el }
	for (const key of ['text', 'textColor', 'fontSize', 'align', 'valign'] as const) delete shape[key]
	return [...elements.slice(0, index), shape, text, ...elements.slice(index + 1)]
}
