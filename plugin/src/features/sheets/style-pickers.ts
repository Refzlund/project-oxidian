/*
	──────────────────────────────
	   The style bar's pictures
	──────────────────────────────
	What the style bar's pickers show (`shared/visual-picker.ts`, as the drawing editor's style bar has
	them): a picture per choice instead of a list of words, the current one in the accent colour, each
	named for tooltips and screen readers. Cell text colour and fill, alignment, borders (where, line and
	colour) and number formats with their decimals. Each builder reads and acts through a `StyleTarget`
	(`style-menus.ts` makes one from the session), so this file draws and decides without the grid.

	→ KEY: given a `ColorHost`, the colour pickers' swatches are in tabs (`shared/color-tabs.ts`: Vibrant,
	  Faded, My Palette) and the opacity row is always there, dimmed while there is no colour to fade. Without
	  one (the table style bar, `formatting/table-style-bar.ts`, until it adopts them) they offer the theme's
	  colours only, as before.

	→ NOTE: border positions are ACTIONS (they never show as on); the line and colour are the "pen" the
	  next border is drawn with, and picking one also redraws the borders the selection already has.
*/

import { alphaOf, colorNames, fillCss, parseColor, strokeCss, withAlpha } from '../../shared/colors'
import { colorTabSections, type ColorHost, type ColorTabsOptions } from '../../shared/color-tabs'
import { opacitySection, swatchSection } from '../../shared/picker-swatches'
import { section, svgEl, textLines, type PickerSection } from '../../shared/visual-picker'
import type { BorderChoice } from './edit'
import type { BorderSide, CellStyle, NumberFormat } from './model'
import { formatCodeDecimals, formatCodeShows, withFormatCodeDecimals } from './format-code'
import { formatCellDisplay, formatCellValue } from './number-format'

/** What the pickers read (the active cell, asked again on every drawing) and do (to the selection). */
export interface StyleTarget {
	/** The active cell's style. */
	style(): CellStyle
	/** The active cell's own number format (undefined: automatic). */
	format(): NumberFormat | undefined
	/** Sets style fields on the selection (undefined removes one). */
	setStyle(patch: Partial<CellStyle>): void
	/** Puts borders on the selection, drawn with `side`. */
	setBorders(which: BorderChoice, side: BorderSide): void
	/** Redraws the selection's existing borders with `side`. */
	restyleBorders(side: BorderSide): void
	/** A number format on the selection (undefined: automatic). */
	setFormat(format: NumberFormat | undefined): void
	/** A number of decimals on the selection, each cell keeping its kind of format. */
	setDecimals(decimals: number): void
}

/** A theme colour's name as shown in a tooltip ("Red"). */
const title = (name: string) => name[0].toUpperCase() + name.slice(1)

/** The theme colours a cell can take, without `default` (which is "no colour" here). */
const themeColors = colorNames.filter((name) => name !== 'default')

// ─── Colours ───

/** How a colour picker's swatches are offered (`swatchesOf`): the colour tabs' options but the host and the theme's colours. */
type Swatches = Omit<ColorTabsOptions, 'host' | 'themeNames'>

/**
 * A colour picker's swatches: in tabs with a `ColorHost` (Vibrant, Faded, My Palette), else the theme's
 * colours (by name, so they follow light and dark themes) after the unset swatch.
 */
function swatchesOf(swatches: Swatches, colors: ColorHost | undefined): PickerSection<unknown>[] {
	if (colors) return colorTabSections({ ...swatches, host: colors, themeNames: themeColors })
	const label = swatches.label ?? ((name: string) => name)
	const choices = [swatches.unset, ...themeColors.map((name) => ({ value: name, label: label(title(name)), css: swatches.css(name) }))]
	return [swatchSection(choices, swatches.now, swatches.pick)]
}

/**
 * The opacity row while there is no colour to fade ("No fill", a tab with no colour): there, so the picker
 * doesn't change size when a colour is picked, but dimmed and doing nothing, its title saying why.
 */
const idleOpacity = (title: string) => ({ ...opacitySection((alpha) => strokeCss(withAlpha('default', alpha)), () => -1, () => {}, title), disabled: true })

/**
 * Text colour or fill: the swatches (`swatchesOf`), after "Default" (the text colour) or "No fill", and the
 * opacity. A new colour keeps the opacity chosen.
 *
 * @param colors - The colour tabs' host; without it, the theme's colours only, and no opacity row for no fill.
 */
export function colorSections(target: StyleTarget, key: 'color' | 'fill', colors?: ColorHost): PickerSection<unknown>[] {
	const unset = key === 'fill' ? { value: 'none', label: 'No fill', css: '' } : { value: '', label: 'Default', css: strokeCss('default') }
	const css = key === 'fill' ? fillCss : strokeCss
	const current = () => (target.style()[key] as string | undefined) ?? unset.value
	/** The colour the opacity row fades: the cell's own, or the default text colour; none without a fill. */
	const fadable = () => {
		const { base } = parseColor(current())
		return base === unset.value ? (key === 'fill' ? null : 'default') : base
	}
	/** A value to store: the default text colour fully opaque is no colour of its own. */
	const stored = (value: string) => (value === unset.value || (key === 'color' && value === 'default') ? undefined : value)
	const sections = swatchesOf(
		{
			unset,
			css,
			now: () => parseColor(current()).base,
			// A new colour keeps the opacity chosen (the unset choice has none to keep).
			pick: (value) => target.setStyle({ [key]: value === unset.value ? undefined : stored(withAlpha(value, alphaOf(current()))) })
		},
		colors
	)
	if (fadable() !== null) {
		sections.push(
			opacitySection(
				(alpha) => css(withAlpha(fadable() ?? 'default', alpha)),
				() => alphaOf(current()),
				(alpha) => target.setStyle({ [key]: stored(withAlpha(fadable() ?? 'default', alpha)) })
			)
		)
	} else if (colors) sections.push(idleOpacity('Opacity (needs a fill)'))
	return sections
}

/**
 * A tab's colour: "None" and the swatches (`swatchesOf`, drawn as a tab shows them, as a line's colour),
 * then its opacity. A new colour keeps the opacity chosen.
 *
 * @param current - The tab's colour now (undefined: none).
 * @param set - Sets the tab's colour (undefined removes it).
 * @param colors - The colour tabs' host; without it, the theme's colours only, and no opacity row for none.
 */
export function tabColorSections(current: () => string | undefined, set: (color: string | undefined) => void, colors?: ColorHost): PickerSection<unknown>[] {
	const now = () => current() ?? 'none'
	const sections = swatchesOf(
		{
			unset: { value: 'none', label: 'None', css: '' },
			css: strokeCss,
			now: () => parseColor(now()).base,
			pick: (value) => set(value === 'none' ? undefined : withAlpha(value, alphaOf(now())))
		},
		colors
	)
	const base = parseColor(now()).base
	if (base !== 'none') sections.push(opacitySection((alpha) => strokeCss(withAlpha(base, alpha)), () => alphaOf(now()), (alpha) => set(withAlpha(base, alpha))))
	else if (colors) sections.push(idleOpacity('Opacity (needs a colour)'))
	return sections
}

// ─── Alignment ───

/** The alignment picker's columns (horizontal) and rows (vertical), as drawn. */
const alignColumns = [
	{ value: 'left', label: 'left' },
	{ value: 'center', label: 'centre' },
	{ value: 'right', label: 'right' }
] as const
const alignRows = [
	{ value: 'top', label: 'Top' },
	{ value: 'middle', label: 'Middle' },
	{ value: 'bottom', label: 'Bottom' }
] as const

/**
 * A place in the alignment picker.
 * (Picker values are strings, not objects: the picker keeps the keyboard's place by a value's text.)
 */
type AlignChoice = `${NonNullable<CellStyle['align']>} ${NonNullable<CellStyle['valign']>}`

/** A place's two alignments. */
const alignOf = (v: AlignChoice) => {
	const [align, valign] = v.split(' ') as [NonNullable<CellStyle['align']>, NonNullable<CellStyle['valign']>]
	return { align, valign }
}

/**
 * Alignment as the drawing editor shows it: a 3 × 3 grid of text blocks, each a horizontal and vertical
 * alignment together. Absent horizontal alignment (numbers right, text left) shows no choice; picking the
 * current one again goes back to it. Bottom is the default vertical alignment, so it is stored as absent.
 */
export function alignSections(target: StyleTarget): PickerSection<unknown>[] {
	return [
		section<AlignChoice>({
			columns: 3,
			cell: { w: 38, h: 30 },
			options: alignRows.flatMap((row) =>
				alignColumns.map((col) => ({
					value: `${col.value} ${row.value}` as AlignChoice,
					label: `${row.label} ${col.label}`,
					draw: (g: SVGGElement, w: number, h: number) => textLines(g, w, h, col.value, row.value, 7)
				}))
			),
			isOn: (v) => isAligned(target.style(), v),
			pick: (v) => {
				const again = isAligned(target.style(), v)
				const { align, valign } = alignOf(v)
				target.setStyle({ align: again ? undefined : align, valign: valign === 'bottom' ? undefined : valign })
			}
		})
	]
}

/** Whether a style is aligned as a picker place shows. */
const isAligned = (style: CellStyle, v: AlignChoice) => {
	const { align, valign } = alignOf(v)
	return style.align === align && (style.valign ?? 'bottom') === valign
}

// ─── Borders ───

/** The border picker's line choices, thinnest first. */
export const borderLines: readonly { value: BorderSide['style']; label: string }[] = [
	{ value: 'thin', label: 'Thin' },
	{ value: 'medium', label: 'Medium' },
	{ value: 'thick', label: 'Thick' },
	{ value: 'dashed', label: 'Dashed' },
	{ value: 'dotted', label: 'Dotted' },
	{ value: 'double', label: 'Double' }
]

/** The border picker's positions, as Sheets orders them. */
export const borderChoices: readonly { value: BorderChoice; label: string }[] = [
	{ value: 'all', label: 'All borders' },
	{ value: 'outer', label: 'Outer borders' },
	{ value: 'inner', label: 'Inner borders' },
	{ value: 'none', label: 'No borders' },
	{ value: 'top', label: 'Top border' },
	{ value: 'bottom', label: 'Bottom border' },
	{ value: 'left', label: 'Left border' },
	{ value: 'right', label: 'Right border' }
]

/** One line of a border glyph: the four outer edges of a 2 × 2 block of cells, and its two inner lines. */
export type GlyphEdge = 'top' | 'bottom' | 'left' | 'right' | 'innerH' | 'innerV'

/** The lines of a 2 × 2 block a border position draws (the rest of the glyph is drawn faint). */
export function borderEdges(which: BorderChoice): GlyphEdge[] {
	switch (which) {
		case 'all':
			return ['top', 'bottom', 'left', 'right', 'innerH', 'innerV']
		case 'outer':
			return ['top', 'bottom', 'left', 'right']
		case 'inner':
			return ['innerH', 'innerV']
		case 'none':
			return []
		default:
			return [which]
	}
}

/** The pen the border picker draws with: its current line and colour, kept between pickings. */
export interface BorderPen {
	get(): BorderSide
	set(side: BorderSide): void
}

/** A border side with no `color` key when it has none (so files and comparisons stay as before). */
const sideOf = (style: BorderSide['style'], color: string | undefined): BorderSide => (color ? { style, color } : { style })

/**
 * Borders: where (a glyph of a 2 × 2 block with the affected lines drawn in the pen's line and colour),
 * then the line, the colour (`swatchesOf`) and its opacity. A line, colour or opacity becomes the pen for
 * the next borders placed AND redraws the borders the selection already has.
 *
 * → KEY: both, because people place a border first and then pick its colour, expecting it to change (a
 *   pen-only picker left those borders white and thin). Two colours in one range are still possible: the
 *   second colour on a selection of just the cells that should have it.
 *
 * @param colors - The colour tabs' host; without it, the theme's colours only.
 */
export function borderSections(target: StyleTarget, pen: BorderPen, colors?: ColorHost): PickerSection<unknown>[] {
	const repen = (side: BorderSide) => {
		pen.set(side)
		target.restyleBorders(side)
	}
	return [
		section<BorderChoice>({
			columns: 4,
			cell: { w: 45, h: 34 },
			options: borderChoices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawBorderGlyph(g, w, h, borderEdges(c.value), pen.get()) })),
			isOn: () => false,
			pick: (which) => target.setBorders(which, pen.get())
		}),
		section<BorderSide['style']>({
			columns: 3,
			cell: { w: 60, h: 24 },
			options: borderLines.map((l) => ({ value: l.value, label: `${l.label} line`, draw: (g: SVGGElement, w: number, h: number) => drawLine(g, 10, w - 10, h / 2, l.value) })),
			isOn: (v) => pen.get().style === v,
			pick: (style) => repen(sideOf(style, pen.get().color))
		}),
		...swatchesOf(
			{
				unset: { value: '', label: 'Default colour', css: strokeCss('default') },
				css: strokeCss,
				label: (name) => `${name} borders`,
				now: () => parseColor(pen.get().color ?? '').base,
				// A new colour keeps the pen's opacity.
				pick: (color) => repen(sideOf(pen.get().style, penColor(withAlpha(color || 'default', alphaOf(pen.get().color ?? '')))))
			},
			colors
		),
		opacitySection(
			(alpha) => strokeCss(withAlpha(parseColor(pen.get().color ?? 'default').base, alpha)),
			() => alphaOf(pen.get().color ?? ''),
			(alpha) => repen(sideOf(pen.get().style, penColor(withAlpha(parseColor(pen.get().color ?? 'default').base, alpha))))
		)
	]
}

/** A pen colour to keep: the default colour fully opaque is none of its own (so files stay as before). */
const penColor = (value: string): string | undefined => (value === 'default' ? undefined : value)

/** Stroke width, in picker units, of each line style. */
const lineWidths: Record<BorderSide['style'], number> = { thin: 1.25, medium: 2.25, thick: 3.5, dashed: 1.5, dotted: 2, double: 1 }

/**
 * Draws a horizontal line from `x1` to `x2` at `y` in a border line style: dashes, round dots, or two
 * thin lines for `double`. `color` (CSS) overrides the cell's own colour (the accent when chosen).
 */
function drawLine(g: SVGGElement, x1: number, x2: number, y: number, style: BorderSide['style'], color?: string) {
	drawSegment(g, x1, y, x2, y, style, color)
}

/** One straight border line in a style (see `drawLine`), any direction. */
function drawSegment(g: SVGGElement, x1: number, y1: number, x2: number, y2: number, style: BorderSide['style'], color?: string) {
	const attrs: Record<string, string | number> = { 'stroke-width': lineWidths[style] }
	if (style === 'dashed') attrs['stroke-dasharray'] = '4 2.5'
	if (style === 'dotted') attrs['stroke-dasharray'] = '0.1 3.5'
	if (style !== 'dotted') attrs['stroke-linecap'] = 'butt'
	if (color) attrs.style = `stroke: ${color}`
	if (style !== 'double') {
		svgEl('line', { x1, y1, x2, y2, ...attrs }, g)
		return
	}
	// Two thin lines either side of where one would be.
	const dx = y1 === y2 ? 0 : 1.5
	const dy = y1 === y2 ? 1.5 : 0
	for (const s of [-1, 1]) svgEl('line', { x1: x1 + s * dx, y1: y1 + s * dy, x2: x2 + s * dx, y2: y2 + s * dy, ...attrs }, g)
}

/**
 * A border position's glyph: a 2 × 2 block of cells, the `edges` it borders drawn in the pen's line and
 * colour (the theme's text colour for no colour, so they stand out from the faint rest) and the others
 * dotted and faint.
 */
function drawBorderGlyph(g: SVGGElement, w: number, h: number, edges: readonly GlyphEdge[], pen: BorderSide) {
	const size = Math.min(w, h) - 12
	const left = (w - size) / 2
	const top = (h - size) / 2
	const right = left + size
	const bottom = top + size
	const midX = left + size / 2
	const midY = top + size / 2
	const lines: Record<GlyphEdge, [number, number, number, number]> = {
		top: [left, top, right, top],
		bottom: [left, bottom, right, bottom],
		left: [left, top, left, bottom],
		right: [right, top, right, bottom],
		innerH: [left, midY, right, midY],
		innerV: [midX, top, midX, bottom]
	}
	const ink = pen.color ? strokeCss(pen.color) : undefined
	// The faint ones first, so the drawn ones lie over them where they meet.
	for (const edge of Object.keys(lines) as GlyphEdge[]) {
		if (edges.includes(edge)) continue
		const [x1, y1, x2, y2] = lines[edge]
		svgEl('line', { x1, y1, x2, y2, class: 'oxidian-picker-faint', 'stroke-dasharray': '1.5 2', 'stroke-linecap': 'butt' }, g)
	}
	for (const edge of edges) {
		const [x1, y1, x2, y2] = lines[edge]
		drawSegment(g, x1, y1, x2, y2, pen.style === 'double' ? 'medium' : pen.style, ink)
	}
}

// ─── Number formats ───

/** A number format the picker offers, with the number its sample shows. */
interface FormatChoice {
	label: string
	/** Undefined: automatic. */
	format: NumberFormat | undefined
	/** The value the tile's sample shows formatted. */
	sample: number
}

/** The formats the picker offers, each with a sample value (`currency`: the device's, from `localCurrency`). */
export function formatChoices(currency: string): FormatChoice[] {
	return [
		{ label: 'Automatic', format: undefined, sample: 1234.5 },
		{ label: 'Number', format: { kind: 'number', decimals: 2 }, sample: 1234.5 },
		{ label: 'Percent', format: { kind: 'percent', decimals: 2 }, sample: 0.1234 },
		{ label: 'Scientific', format: { kind: 'scientific', decimals: 2 }, sample: 1234.5 },
		{ label: `Currency (${currency})`, format: { kind: 'currency', currency, decimals: 2 }, sample: 1234.5 },
		{ label: 'Date', format: { kind: 'date' }, sample: 46366 },
		{ label: 'Time', format: { kind: 'time' }, sample: 0.6 },
		{ label: 'Date and time', format: { kind: 'datetime' }, sample: 46366.6 },
		{ label: 'Duration', format: { kind: 'duration' }, sample: 1.09375 },
		{ label: 'Plain text', format: { kind: 'text' }, sample: 1234.5 }
	]
}

/** What a format's tile shows: its sample formatted (plain text, which shows typing as it is, as "Abc"). */
export function formatSample(choice: FormatChoice): string {
	return choice.format?.kind === 'text' ? 'Abc' : formatCellValue(choice.sample, choice.format)
}

/** The decimals the picker offers. */
const decimalChoices = [0, 1, 2, 3, 4]

/** The format kinds decimals mean something to; the others show the decimals as for a number. */
const decimalKinds = new Set<NumberFormat['kind']>(['number', 'percent', 'currency', 'scientific'])

/**
 * What a decimals tile shows: a sample in the active cell's kind of format with that many decimals
 * (12.3% for one in a percent cell, 1.2 in a plain number one, its own code for a custom one).
 */
export function decimalSample(format: NumberFormat | undefined, decimals: number): string {
	const code = customCode(format)
	if (code !== undefined && formatCodeDecimals(code) !== undefined) return formatCellValue(1.2345, { kind: 'custom', code: withFormatCodeDecimals(code, decimals) })
	const kind = format && decimalKinds.has(format.kind) ? format.kind : 'number'
	const sample = kind === 'percent' ? 0.12345 : kind === 'scientific' ? 12345 : 1.2345
	return formatCellValue(sample, { ...(kind === format?.kind ? format : {}), kind, decimals, grouping: false })
}

/** A custom format's code, or undefined for any other format. */
const customCode = (format: NumberFormat | undefined) => (format?.kind === 'custom' && typeof format.code === 'string' ? format.code : undefined)

/** Custom codes in the number format picker: the codes offered as tiles, and the editor for a new one. */
export interface CustomFormats {
	/** Codes to offer, most recently used first (`style-menus.ts`: this session's, then the spreadsheet's). */
	codes(): string[]
	/** Opens the editor for a code of one's own (the "Custom…" tile). */
	edit(): void
}

/** The label (and picker value) of the tile opening the custom format editor. */
const customLabel = 'Custom…'

/**
 * A value to show a code's tile with: a date and time for a date code, a time or duration for a time
 * code, text for a text-only one, else 1234.5.
 */
export function customSample(code: string): number | string {
	switch (formatCodeShows(code)) {
		case 'date':
			return 46366.6
		case 'time':
			return 0.6
		case 'elapsed':
			return 1.09375
		case 'text':
			return 'Abc'
		default:
			return 1234.5
	}
}

/**
 * Number formats: tiles each showing a sample in that format (`1,234.50`, `12.34%`, `$1,234.50`, …) and,
 * with `custom`, a "Custom…" tile opening the code editor; under them, the decimals, each showing a
 * sample with that many in the active cell's format; then the custom codes offered, each showing its
 * sample.
 */
export function formatSections(target: StyleTarget, currency: string, custom?: CustomFormats): PickerSection<unknown>[] {
	const choices = formatChoices(currency)
	const codes = custom?.codes() ?? []
	const sections: PickerSection<unknown>[] = [
		// (By label: picker values are strings.)
		section<string>({
			columns: 2,
			cell: { w: 120, h: 26 },
			options: [
				...choices.map((c) => ({ value: c.label, label: c.label, draw: (g: SVGGElement, w: number, h: number) => sampleText(g, w, h, formatSample(c)) })),
				...(custom ? [{ value: customLabel, label: 'Custom format…', draw: (g: SVGGElement, w: number, h: number) => sampleText(g, w, h, customLabel) }] : [])
			],
			isOn: (label) => {
				const kind = target.format()?.kind ?? 'automatic'
				if (label === customLabel) return kind === 'custom' && !codes.includes(customCode(target.format()) ?? '')
				return kind === (choices.find((c) => c.label === label)?.format?.kind ?? 'automatic')
			},
			pick: (label) => (label === customLabel ? custom?.edit() : target.setFormat(choices.find((c) => c.label === label)?.format))
		}),
		section<number>({
			columns: decimalChoices.length,
			cell: { w: 48, h: 26 },
			options: decimalChoices.map((n) => ({
				value: n,
				label: n === 1 ? '1 decimal' : `${n} decimals`,
				draw: (g: SVGGElement, w: number, h: number) => sampleText(g, w, h, decimalSample(target.format(), n))
			})),
			isOn: (n) => {
				const code = customCode(target.format())
				return (code === undefined ? target.format()?.decimals : formatCodeDecimals(code)) === n
			},
			pick: (n) => target.setDecimals(n)
		})
	]
	if (codes.length) {
		sections.push(
			section<string>({
				title: 'Custom formats',
				columns: 2,
				cell: { w: 120, h: 26 },
				options: codes.map((code) => ({
					value: code,
					label: `Custom format ${code}`,
					draw: (g: SVGGElement, w: number, h: number) => {
						const shown = formatCellDisplay(customSample(code), { kind: 'custom', code })
						sampleText(g, w, h, shown.text, shown.color)
					}
				})),
				isOn: (code) => customCode(target.format()) === code,
				pick: (code) => target.setFormat({ kind: 'custom', code })
			})
		)
	}
	return sections
}

/**
 * A sample of formatted text centred in a tile, squeezed to fit when it is long ("12/10/2026, 2:24:00 PM"),
 * in `color` (a theme name or hex, from a custom code's `[Red]`) when given.
 */
function sampleText(g: SVGGElement, w: number, h: number, text: string, color?: string) {
	const room = w - 10
	const label = svgEl('text', { x: w / 2, y: h / 2 + 4, 'text-anchor': 'middle', class: 'oxidian-picker-label oxidian-picker-sample' }, g)
	if (color) label.setAttribute('style', `fill: ${strokeCss(color)}`)
	// (Roughly 6.5 px a character at the picker's 12 px: over that, the text is squeezed to the room.)
	if (text.length * 6.5 > room) {
		label.setAttribute('textLength', String(room))
		label.setAttribute('lengthAdjust', 'spacingAndGlyphs')
	}
	label.textContent = text
}
