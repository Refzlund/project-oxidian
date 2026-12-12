/*
	──────────────────────────────
	        Page number labels
	──────────────────────────────
	The pure half of the *Page numbers* tool (see `Docs/PDFs (design).md` → PDF tools): which page gets
	which label, how a number is written (`1`, `iv`, `C`), and where on the page the label goes so it reads
	upright as the page is DISPLAYED, whatever the page's `/Rotate`.

	→ KEY: positions come back in the page's user space (points, y up, before `/Rotate`), the space every
	  PDF writer draws in. `rotate` is the counter-clockwise turn to draw the text with (pdf-lib's
	  `drawText({ rotate: degrees(r) })` turns about the text's origin), which cancels the page's own
	  clockwise display turn.
*/

import type { PageGeometry, UserPoint } from '../core/types'

/** How a page number is written: `decimal` 1 2 3, `roman`/`Roman` i ii iii / I II III, `letters`/`Letters` a b … z aa bb. */
export const numberStyles = ['decimal', 'roman', 'Roman', 'letters', 'Letters'] as const
export type NumberStyle = (typeof numberStyles)[number]

/** The two templates the dialog offers; any text with `{n}` and `{total}` works. */
export const labelTemplates = {
	plain: '{n}',
	pageOf: 'Page {n} of {total}'
} as const

/** Roman numeral values, largest first, with the subtractive pairs. */
const romanDigits: [number, string][] = [
	[1000, 'M'],
	[900, 'CM'],
	[500, 'D'],
	[400, 'CD'],
	[100, 'C'],
	[90, 'XC'],
	[50, 'L'],
	[40, 'XL'],
	[10, 'X'],
	[9, 'IX'],
	[5, 'V'],
	[4, 'IV'],
	[1, 'I']
]

/**
 * @description Writes a number in one of the page-number styles.
 * @param n - the number; roman numerals cover 1–3999 and letters 1 and up, and anything outside a style's
 * range falls back to decimal rather than printing nothing.
 * @example formatNumber(14, 'roman') // 'xiv'
 * @example formatNumber(28, 'letters') // 'bb' (the PDF page-label convention: z, then aa … zz, then aaa)
 */
export function formatNumber(n: number, style: NumberStyle): string {
	const whole = Math.trunc(n)
	if (style === 'roman' || style === 'Roman') {
		if (whole < 1 || whole > 3999) return String(whole)
		let rest = whole
		let out = ''
		for (const [value, digits] of romanDigits) {
			while (rest >= value) {
				out += digits
				rest -= value
			}
		}
		return style === 'roman' ? out.toLowerCase() : out
	}
	if (style === 'letters' || style === 'Letters') {
		if (whole < 1) return String(whole)
		const letter = String.fromCharCode(97 + ((whole - 1) % 26))
		const out = letter.repeat(Math.floor((whole - 1) / 26) + 1)
		return style === 'letters' ? out : out.toUpperCase()
	}
	return String(whole)
}

/** What decides each page's label. */
export interface NumberingOptions {
	/** How many pages the PDF has. */
	pageCount: number
	/** The first page (1-based) that gets a label; earlier pages (a cover) get none. */
	firstPage?: number
	/** The number written on `firstPage`. */
	firstNumber?: number
	/** The label's text, with `{n}` for the page's number and `{total}` for the last number. */
	template?: string
	style?: NumberStyle
}

/**
 * @description Each page's label.
 * @returns one entry per page (index 0 = page 1): the label, or null for a page before `firstPage`.
 * `{total}` is the LAST number written, so a 26-page file numbered from page 3 reads "Page 1 of 24".
 */
export function pageLabels(options: NumberingOptions): (string | null)[] {
	const count = Math.max(0, Math.trunc(options.pageCount))
	const firstPage = Math.max(1, Math.trunc(options.firstPage ?? 1))
	const firstNumber = Math.trunc(options.firstNumber ?? 1)
	const template = options.template ?? labelTemplates.plain
	const style = options.style ?? 'decimal'
	const total = formatNumber(firstNumber + count - firstPage, style)

	return Array.from({ length: count }, (_, index) => {
		const page = index + 1
		if (page < firstPage) return null
		const n = formatNumber(firstNumber + page - firstPage, style)
		// A function replacement, so a `$` in the template is never read as a replacement pattern.
		return template.replace(/\{(n|total)\}/g, (_, key: string) => (key === 'n' ? n : total))
	})
}

/** Where on the displayed page a label sits. */
export const anchors = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const
export type Anchor = (typeof anchors)[number]

/** The page's size as displayed (after `/Rotate`), in points. */
export function displaySize(geometry: Pick<PageGeometry, 'cropBox' | 'rotate'>): { width: number; height: number } {
	const [left, bottom, right, top] = geometry.cropBox
	const width = right - left
	const height = top - bottom
	return geometry.rotate === 90 || geometry.rotate === 270 ? { width: height, height: width } : { width, height }
}

/**
 * @description Converts a point on the displayed page (origin at its top-left corner, x right, y down,
 * in points) into the page's user space.
 */
export function displayToUser(geometry: Pick<PageGeometry, 'cropBox' | 'rotate'>, point: { x: number; y: number }): UserPoint {
	const [left, bottom, right, top] = geometry.cropBox
	const { x, y } = point
	// Derived by turning the unrotated view ((u, H − v) for user point (u, v)) clockwise by `rotate`.
	if (geometry.rotate === 90) return { x: left + y, y: bottom + x }
	if (geometry.rotate === 180) return { x: right - x, y: bottom + y }
	if (geometry.rotate === 270) return { x: right - y, y: top - x }
	return { x: left + x, y: top - y }
}

/** What placing a label needs: the page, where the label goes, and the label's measured size. */
export interface LabelPlacement {
	geometry: Pick<PageGeometry, 'cropBox' | 'rotate'>
	anchor: Anchor
	/** Distance from the displayed page's edges, in points. */
	margin: number
	/** The label's advance width in its font and size, in points (the caller measures it with the font). */
	textWidth: number
	/** How far the font's glyphs rise above the baseline at this size, in points. */
	ascent: number
	/** How far they drop below it, in points (positive). */
	descent?: number
}

/** Where to draw a label: its baseline origin in user space, and the turn to draw it with. */
export interface LabelPosition extends UserPoint {
	/** Counter-clockwise degrees; equal to the page's `/Rotate`, so the text reads upright as displayed. */
	rotate: 0 | 90 | 180 | 270
}

/**
 * @description Where a label's baseline starts so the label sits at `anchor`, `margin` points in from the
 * displayed page's edges, reading left to right as displayed.
 * @returns the user-space origin and the turn to pass to the PDF writer.
 */
export function placeLabel(placement: LabelPlacement): LabelPosition {
	const { geometry, anchor, margin, textWidth, ascent } = placement
	const descent = placement.descent ?? 0
	const page = displaySize(geometry)

	const [vertical, horizontal] = anchor.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right']
	const x = horizontal === 'left' ? margin : horizontal === 'right' ? page.width - margin - textWidth : (page.width - textWidth) / 2
	// The margin is measured to the glyphs' extent, not the baseline, so top and bottom labels look evenly inset.
	const y = vertical === 'top' ? margin + ascent : page.height - margin - descent

	return { ...displayToUser(geometry, { x, y }), rotate: geometry.rotate }
}
