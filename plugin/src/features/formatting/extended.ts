/**
 * Oxidian's extra formatting: `~={orange}text=~`, the syntax of the Fast Text Color plugin, extended.
 * Inside the braces go one or more styles separated by commas: a colour (one of the theme's colours, or
 * `#rgb` / `#rrggbb`), `underline` or `double-underline`. Pure: no Obsidian APIs.
 */
import { applyEdits, clearSpans, formatSpan, mapPos, type Edit, type Span } from './toggle'
import { imageAttributes, type ImageStyleFields } from '../image-bar/image-look'
import type { CellStyleFields } from './cell-look'

/** The theme's colours (Obsidian's `--color-<name>` variables); Fast Text Color's built-in set. */
export const themeColors = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const
export type ThemeColor = (typeof themeColors)[number]

export const underlines = ['underline', 'double-underline'] as const
export type Underline = (typeof underlines)[number]

/**
 * A mark's look; the image fields (`image`, `caption`) are the image bar's (see `image-bar/image-look.ts`),
 * and `cell` a table cell's (see `cell-look.ts`).
 */
export interface TextStyle extends ImageStyleFields, CellStyleFields {
	/** A theme colour's name, or a `#hex` colour. */
	color?: string
	underline?: Underline
	/**
	 * Highlighted as Obsidian highlights: `true` in the theme's highlight colour, or a colour (one of
	 * Obsidian's highlight colours, a theme colour, or `#hex`). Only the formatting section writes it.
	 */
	highlight?: true | string
	/** A background colour (as `color`); only the formatting section writes it. */
	background?: string
	/** How strong the background is, 1–100 (%); missing: 100. */
	backgroundStrength?: number
	font?: Font
	size?: Size
}

export const fonts = ['serif', 'sans', 'mono'] as const
export type Font = (typeof fonts)[number]
export const sizes = ['small', 'large'] as const
export type Size = (typeof sizes)[number]

export interface StyledSpan extends Span {
	/** As written between the braces. */
	spec: string
	style: TextStyle
}

export const closeMarker = '=~'
export const openMarker = (spec: string) => `~={${spec}}`

const hexColor = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/** The style a spec stands for, or null if any part of it isn't a known style. */
export function parseSpec(spec: string): TextStyle | null {
	const style: TextStyle = {}
	const parts = spec.split(',').map((p) => p.trim().toLowerCase())
	if (!parts.length) return null
	for (const part of parts) {
		if ((themeColors as readonly string[]).includes(part) || hexColor.test(part)) style.color = part
		else if ((underlines as readonly string[]).includes(part)) style.underline = part as Underline
		else return null
	}
	return style
}

/** Writes a style back as a spec (`orange,underline`), or '' when it has none. */
export function specOf(style: TextStyle): string {
	return [style.color, style.underline].filter(Boolean).join(',')
}

const opening = /~=\{([^\s{}]+)\}/y

/**
 * The styled stretches in `text` (one line), in the order they open. Nested ones close innermost first.
 * `skip(i)`: true where the text isn't Markdown (code, maths), so markers there don't count.
 */
export function findStyledSpans(text: string, skip: (i: number) => boolean = () => false): StyledSpan[] {
	const spans: StyledSpan[] = []
	const open: { from: number; openTo: number; spec: string; style: TextStyle; index: number }[] = []
	for (let i = 0; i < text.length; ) {
		if (skip(i)) {
			i++
			continue
		}
		if (text[i] === '\\') {
			i += 2
			continue
		}
		if (text.startsWith('=~', i) && open.length) {
			const o = open.pop()!
			spans[o.index] = { from: o.from, openTo: o.openTo, closeFrom: i, to: i + 2, spec: o.spec, style: o.style }
			i += 2
			continue
		}
		opening.lastIndex = i
		const m = text[i] === '~' ? opening.exec(text) : null
		const style = m && parseSpec(m[1])
		if (m && style) {
			open.push({ from: i, openTo: i + m[0].length, spec: m[1], style, index: spans.length })
			spans.length++
			i += m[0].length
			continue
		}
		i++
	}
	// Openings never closed aren't styled.
	return spans.filter(Boolean)
}

export interface LineChange {
	text: string
	anchor: number
	head: number
	/** The edits made, in turn: each in the text as the one before left it. */
	steps: Edit[][]
}

/**
 * Gives the selection `a`–`b` of `text` the colour `color`, replacing the colour it had; null removes the
 * colour. No selection: starts typing in that colour (or, for null, removes the colour around the cursor).
 * Only stretches with just a colour are changed; ones that also underline are left as written.
 */
export function setColor(text: string, a: number, b: number, color: string | null, skip?: (i: number) => boolean): LineChange {
	const colored = (t: string) => findStyledSpans(t, skip).filter((s) => s.style.color && !s.style.underline)
	return restyle(text, a, b, color ? [openMarker(color), closeMarker] : null, colored)
}

/**
 * Gives the selection `a`–`b` of `text` one look, written with `markers`, replacing the stretches
 * `removable` finds there (the ones that carry only what's being set, e.g. only a colour); null markers
 * just remove them. No selection: an empty pair to type into (or, for null, removes the stretch around the
 * cursor). Stretches that carry more than that are left as written.
 */
export function restyle(text: string, a: number, b: number, markers: [string, string] | null, removable: (text: string) => Span[]): LineChange {
	if (a > b) [a, b] = [b, a]
	if (markers && a === b) {
		const result = formatSpan(text, [], a, a, ...markers)
		const out = applyEdits(text, result.edits)
		return { text: out, anchor: result.cursor!, head: result.cursor!, steps: [result.edits] }
	}
	const cleared = clearSpans(text, removable(text), a, b)
	const steps: Edit[][] = [cleared.edits]
	let current = applyEdits(text, cleared.edits)
	let from = cleared.cursor ?? mapPos(a, cleared.edits, 1)
	let to = cleared.cursor ?? mapPos(b, cleared.edits, -1)
	if (markers) {
		const [open, close] = markers
		const same = removable(current).filter((s) => current.slice(s.from, s.openTo) === open && current.slice(s.closeFrom, s.to) === close)
		const result = formatSpan(current, same, from, to, open, close)
		current = applyEdits(current, result.edits)
		steps.push(result.edits)
		from = mapPos(from, result.edits, 1)
		to = mapPos(to, result.edits, -1)
	}
	return { text: current, anchor: from, head: to, steps }
}

/** The single replacement that turns `before` into `after` (what differs between their common ends). */
export function diffEdit(before: string, after: string): Edit | null {
	if (before === after) return null
	let start = 0
	while (start < before.length && start < after.length && before[start] === after[start]) start++
	let end = 0
	while (
		end < before.length - start &&
		end < after.length - start &&
		before[before.length - 1 - end] === after[after.length - 1 - end]
	)
		end++
	return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) }
}

/** Obsidian's highlight colours (`--highlight-background-<name>`), which `highlight <name>` uses. */
export const obsidianHighlightColors = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const

/** A colour as CSS: theme colours as their variables (so themes can restyle them), `#hex` as written. */
export function cssColor(color: string): string {
	const [base, alpha] = color.split('/')
	const css = base.startsWith('#') ? base : `var(--color-${base})`
	return alpha === undefined ? css : `color-mix(in srgb, ${css} ${Number(alpha)}%, transparent)`
}

/** The CSS classes and inline style for a style (theme colours use classes, so themes can restyle them). */
export function styleAttributes(style: TextStyle): { cls: string[]; css: Record<string, string> } {
	const cls = ['oxidian-styled']
	const css: Record<string, string> = {}
	if (style.color) {
		if (style.color.startsWith('#') || style.color.includes('/')) css.color = cssColor(style.color)
		else cls.push(`oxidian-color-${style.color}`)
	}
	if (style.underline) cls.push(`oxidian-${style.underline}`)
	if (style.highlight) {
		cls.push('oxidian-highlight')
		const color = style.highlight
		if (color === true) {
			// The theme's own highlight colour.
		} else if ((obsidianHighlightColors as readonly string[]).includes(color)) cls.push(`oxidian-highlight-${color}`)
		else css['--highlight-background'] = cssColor(color)
	}
	if (style.background) {
		const strength = style.backgroundStrength ?? 100
		const color = cssColor(style.background)
		css['background-color'] = strength >= 100 ? color : `color-mix(in srgb, ${color} ${strength}%, transparent)`
	}
	if (style.font) cls.push(`oxidian-font-${style.font}`)
	if (style.size) cls.push(`oxidian-size-${style.size}`)
	const image = imageAttributes(style)
	return { cls: [...cls, ...image.cls], css: { ...css, ...image.css } }
}
