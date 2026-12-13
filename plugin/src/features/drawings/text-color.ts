import { fillCss, parseColor, strokeCss } from '../../shared/colors'
import { defaultLabelStyle } from './line-label'
import { isBox, isPath, type DrawingElement } from './model'

/*
	The colour of an element's text. Text boxes are drawn in their line colour (\`stroke\`), so that's their
	text colour; shapes and lines keep theirs apart (\`textColor\`), and without one their text takes the
	line's colour, except on a solid line label, which is drawn in the page colour on the line's colour.
	→ Text following its line takes the line's colour, not its opacity: a faint line (a mind map's, say) keeps
	  readable text. A text box's line colour IS its text colour, so its opacity stays.
*/

/**
 * Elements whose text can be formatted: text boxes, shapes' labels and lines' labels (not frames, images,
 * icons, charts, plots, embeds, pen strokes, or PDF parts, whose words are a passage's).
 */
export const holdsText = (el: DrawingElement) =>
	el.type === 'text' || isPath(el) || (isBox(el) && el.type !== 'frame' && el.type !== 'image' && el.type !== 'icon' && el.type !== 'chart' && el.type !== 'plot' && el.type !== 'embed' && el.type !== 'pdf' && el.type !== 'quote')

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
