import { fillCss, parseColor, strokeCss, withAlpha } from '../../shared/colors'
import { defaultLabelStyle } from './line-label'
import { isBox, isPath, type DrawingElement } from './model'

/*
	The colour of an element's text. Text boxes are drawn in their line colour (\`stroke\`), so that's their
	text colour; shapes and lines keep theirs apart (\`textColor\`), and without one their text takes the
	line's colour, except on a solid line label, which is drawn in the page colour on the line's colour.
	→ Text following its line takes the line's colour, not its opacity: a faint line (a mind map's, say) keeps
	  readable text. A text box's line colour IS its text colour, so its opacity stays.
	→ A text's opacity is the whole text's (`textLook`): its coloured words, links and emojis fade with it. Some of its
	  words can't have one of their own: a word's colour is a mark in its Markdown, which holds a theme colour's name
	  and nothing else (`formatting/marks.ts`).
*/

/**
 * Elements whose text can be formatted: text boxes, shapes' labels and lines' labels (not frames, images,
 * icons, charts, plots, embeds, pen strokes, or PDF parts and moved parts of a page, whose words are a passage's).
 */
export const holdsText = (el: DrawingElement) =>
	el.type === 'text' || isPath(el) || (isBox(el) && el.type !== 'frame' && el.type !== 'image' && el.type !== 'icon' && el.type !== 'chart' && el.type !== 'plot' && el.type !== 'embed' && el.type !== 'pdf' && el.type !== 'quote' && el.type !== 'piece')

/** The colour an element's text is set to; undefined when it follows the line's (or is the default). */
export function textColorOf(el: DrawingElement): string | undefined {
	const color = el.type === 'text' ? el.stroke : (el.textColor as string | undefined)
	// (New text boxes are saved with `stroke: 'default'`: that's no colour picked.)
	return color === 'default' ? undefined : color
}

/** The CSS colour its text is drawn in. */
export function textCss(el: DrawingElement): string {
	const own = textColorOf(el)
	if (own) return strokeCss(own)
	if (isPath(el) && (el.labelStyle ?? defaultLabelStyle) === 'solid') return 'var(--background-primary)'
	if (el.type === 'text') return strokeCss(el.stroke)
	const { base } = parseColor(el.stroke ?? '')
	return strokeCss(base || el.stroke)
}

/** How an element's text is painted. */
export interface TextLook {
	/** Its colour, solid. */
	css: string
	/** The whole text's opacity, 0–1 (1 for a solid one). */
	opacity: number
}

/**
 * How the text is painted on the canvas: its colour (`textCss`) as a solid one and the opacity apart, for the element
 * holding the text. (Mixed into the colour, it would leave the words with a colour of their own solid.)
 */
export function textLook(el: DrawingElement): TextLook {
	const { base, alpha } = parseColor(textColorOf(el) ?? '')
	if (alpha >= 100) return { css: textCss(el), opacity: 1 }
	return { css: strokeCss(base), opacity: alpha / 100 }
}

/** Whether a text's opacity can be set: a line's solid label without a colour of its own is in the page's, which has no name to fade. */
export const fadesText = (el: DrawingElement) => holdsText(el) && !(isPath(el) && (el.labelStyle ?? defaultLabelStyle) === 'solid' && !textColorOf(el))

/**
 * The element with its text at another opacity, in the colour it has. Text following its line gets that colour as
 * its own to be faded in, and follows the line again at 100%.
 * @param alpha - in percent
 */
export function withTextAlpha(el: DrawingElement, alpha: number): DrawingElement {
	if (!fadesText(el)) return el
	const own = textColorOf(el)
	if (el.type === 'text') return withTextColor(el, withAlpha(own ?? 'default', alpha))
	const line = parseColor(el.stroke || 'default').base
	const follows = line === 'none' ? 'default' : line
	const { base } = parseColor(own ?? follows)
	return withTextColor(el, alpha >= 100 && base === follows ? undefined : withAlpha(base, alpha))
}

/** The element with its text in `color`; undefined goes back to the line's colour. Elements without text stay as they are. */
export function withTextColor(el: DrawingElement, color: string | undefined): DrawingElement {
	if (!holdsText(el)) return el
	const next: Record<string, unknown> = { ...el }
	if (el.type === 'text') next.stroke = color ?? 'default'
	else if (color) next.textColor = color
	else delete next.textColor
	return next as DrawingElement
}

/** A text box's background: where it's drawn, and in what (`fill`, as shapes' fills are). */
export interface TextBackground {
	x: number
	y: number
	w: number
	h: number
	/** The CSS colour. */
	css: string
}

/**
 * The background drawn behind a text box (a table too, being one), or null without one. It reaches a
 * little past the box, so the text doesn't touch its edge; the box itself stays where the text is, so
 * nothing moves when a background is set.
 */
export function textBackground(el: DrawingElement): TextBackground | null {
	if (el.type !== 'text') return null
	const css = fillCss(el.fill)
	if (css === 'none') return null
	const pad = Math.round((el.fontSize ?? 20) * 0.3)
	return { x: el.x - pad, y: el.y - pad, w: Math.max(0, el.w) + 2 * pad, h: Math.max(0, el.h) + 2 * pad, css }
}
