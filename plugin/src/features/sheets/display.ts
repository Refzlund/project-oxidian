/*
	──────────────────────────────
	     How a cell is shown
	──────────────────────────────
	What the grid needs to draw one cell, worked out from its stored line and its calculated value:
	the text, the number format that text follows, which way it lines up, and its look as CSS. Pure
	(no DOM), so the rules are tested with bun.

	→ KEY: a cell without a format of its own shows its value the way it was typed (`12%` stays a
	  percent, `2026-12-10` a date), and a formula the way its result reads (TODAY() a date, `=B2`
	  as B2 is shown), as Sheets does.
	→ KEY: colours are theme names turned into Obsidian's CSS variables (`shared/colors.ts`); fills
	  are tints, as in drawings, so a sheet reads well in light and dark themes alike.
	→ KEY: a named cell (`$test = SUM(B4:B6)`) shows what is written, as a note shows an assignment;
	  ending in ` =` it shows the answer after it (`$test = SUM(B4:B6) = 6`), as a note's calculation
	  does. Its VALUE is still the result: references, charts, sorting, filters, CSV and the note's
	  values section all use that. To show the result in the cell, write `{{$test = SUM(B4:B6)}}`.
	→ NOTE: a named cell whose result is an error shows what is written with the error mark in the
	  corner (the reason on hover), as any error cell has; ending in ` =`, the answer is the error's code.
	→ KEY: typed maths (`$\frac12$`) is the number it works out to (`engine/typed-maths.ts`) but shows as
	  written, drawn typeset: in the grid, copied as text, in CSV and in the values section (`shownValue`).
	  Its number is what references, sorting, filters, raw CSV and xlsx use.
	→ KEY: maths asking for its answer as a note's does (`$1+1=$`, typed maths by `askingLatex`; `$1+1$ =` and
	  `$\frac12$ + 1 =`, calculations by `findQuery`) shows as written, its maths drawn typeset, with the answer
	  after it in a note's answer colour (`ShownText.maths`). Its value is the answer, as a named cell's is: copied
	  as text, in CSV and in the values section it is that value.
*/

import { fillCss, fillTextCss, strokeCss } from '../../shared/colors'
import { parseCell, type CellRange } from './address'
import { expressionText, keptAsText, readLiteral, splitInput, unwrapEmphasis, type InputShape } from './engine/input'
import { wholeMaths } from '../variables/inline'
import { formulaMathsSpans } from '../variables/note-syntax/notations'
import { tokenize } from './engine/tokens'
import { asksTypedAnswer, isTypedFormula } from './engine/typed-maths'
import { isBusy, isCellError, type BorderSide, type BusyError, type CellData, type CellStyle, type CellValue, type ColorName, type NumberFormat } from './model'
import type { JobRef } from '../math/jobs'
import type { Workbook } from './engine/workbook'
import { hasMarkdown } from './markdown-text'
import { plainNumber } from '../math/coerce'
import { isRich } from '../math/value'
import { shownInCell } from '../math/value-text'
import type { CellDisplay } from './number-format'
import { inlineSpans } from '../variables/inline'

/** Re-exported where it always lived, for its importers; it moved so the value core can use it without this module. */
export { hasMarkdown }

/** Functions whose result is a date, a date and time, or a time of day, as Sheets formats them. */
const dateFunctions = new Set(['TODAY', 'DATE', 'EDATE', 'EOMONTH', 'DATEVALUE', 'WORKDAY', 'WORKDAY.INTL'])
const dateTimeFunctions = new Set(['NOW'])
const timeFunctions = new Set(['TIME', 'TIMEVALUE'])

/** Implied formats of typed inputs, by input (reading a literal again on every scroll would add up). */
const literalFormats = new Map<string, NumberFormat | undefined>()

/** The format a typed input implies (`12%` → percent, `$5` → currency), if any. */
export function literalFormat(input: string): NumberFormat | undefined {
	if (literalFormats.has(input)) return literalFormats.get(input)
	const format = readLiteral(input).format
	if (literalFormats.size > 5000) literalFormats.clear()
	literalFormats.set(input, format)
	return format
}

/**
 * The number format a cell shows its value with: its own, if it has a `kind`; else what its typing implies; else what its
 * formula implies (a date function's result is a date; a formula starting with a reference shows the
 * way that cell does, up to a few steps deep).
 *
 * @param cellOf - A cell line of the same sheet, by position, for following references.
 */
export function effectiveFormat(cell: CellData | undefined, cellOf: (row: number, col: number) => CellData | undefined, depth = 0): NumberFormat | undefined {
	if (!cell) return undefined
	// (A format with no `kind`, which a merge could write before `withWholeFormats`, is none: its settings mean
	// nothing without one, and read as the cell's own it hid what the typing implies, a typed `50%` shown as 0.5
	// (review 1-noop, F1).)
	if (cell.format?.kind) return cell.format
	const input = cell.input
	if (!input) return undefined
	const shape = splitInput(input)
	if (shape.kind === 'literal') return literalFormat(input)
	// (A template's value is text.)
	if (shape.kind === 'template' || depth > 3) return undefined

	for (const token of tokenize(expressionText(input, shape), shape.start)) {
		if (token.kind === 'function') {
			if (dateFunctions.has(token.name)) return { kind: 'date' }
			if (dateTimeFunctions.has(token.name)) return { kind: 'datetime' }
			if (timeFunctions.has(token.name)) return { kind: 'time' }
			// SUM(B2:B9) shows like B2; other functions say nothing about their result's format.
			if (!['SUM', 'MIN', 'MAX', 'AVERAGE', 'ROUND', 'ABS', 'SUMIF', 'SUMIFS'].includes(token.name)) return undefined
			continue
		}
		if (token.kind === 'reference') {
			if (token.ref.sheet !== undefined || token.ref.start.row === undefined || token.ref.start.col === undefined) return undefined
			return effectiveFormat(cellOf(token.ref.start.row, token.ref.start.col), cellOf, depth + 1)
		}
		if (token.kind !== 'punctuation' && token.kind !== 'operator') return undefined
	}
	return undefined
}

/** What a cell shows as text (see the header), from its input, value and number format. */
export interface ShownText {
	/** The value in its number format; for a named cell, its input as written (emphasis markers left out). */
	text: string
	/** A named cell or a calculation ending in ` =`, or maths asking (`$1+1=$`): its answer, shown after `text` in a note's answer colour. */
	answer?: string
	/** The colour a custom format's `[Red]`-style tag gives the value. */
	color?: ColorName
	/** The input is shown as written, so it lines up and overflows as text and is read as Markdown only with `maths`. */
	written: boolean
	/**
	 * What is written holds `$…$` maths asking for its answer as a note's does (`$1+1=$`, `$1+1$ =`): it is drawn as
	 * Markdown, so the maths is typeset, with `answer` after it, as a note shows it. Never a named cell's.
	 */
	maths?: true
}

/**
 * What a cell shows: a named cell what is written (and, ending in ` =`, its answer after it); anything
 * else its value in its number format.
 *
 * @example shownText('$test = SUM(B4:B6) =', 6, undefined) // { text: '$test = SUM(B4:B6) =', answer: '6', written: true }
 */
export function shownText(input: string | undefined, value: CellValue, format: NumberFormat | undefined): ShownText {
	const answer = () => (isBusy(value) ? busyText(value) : shownInCell(value, format).text)
	const asking = askingMaths(input, value)
	if (asking !== null) return { text: asking, answer: answer(), written: true, maths: true }
	const shape = splitInput(input)
	if (!input || shape.kind !== 'formula' || (shape.name === undefined && !shape.query) || shape.braced) {
		const { text, color } = isBusy(value) ? { text: busyText(value), color: undefined } : shownValue(input, value, format)
		return color ? { text, color, written: false } : { text, written: false }
	}
	const { start, end } = unwrapEmphasis(input)
	// (`\$test =` is escaped against a note's inline maths; the `\` is no more shown than the emphasis.)
	const text = input.slice(start, end).replace(/^\\(?=\$)/, '')
	if (!shape.asks) return { text, written: true }
	return shape.query && drawsAsReadMaths(input, shape, start, end) ? { text, answer: answer(), written: true, maths: true } : { text, answer: answer(), written: true }
}

/**
 * @description Whether a calculation's written text is drawn as Markdown, its maths typeset (`ShownText.maths`): when
 * the grammar reads maths in it (`formulaMathsSpans`) and every `$…$` Markdown would draw is one of those. Never one
 * whose `$`s are variables or references (`$a+$b =`, `$A$1+$B$1 =`, `$a+$b + $\frac12$ =`), which Markdown would
 * pair into garbled maths. (A named cell's written input is never drawn so: `$x =` would read as an assignment.)
 * @param start - where the written text starts in the input (inside any emphasis)
 * @param end - where it ends
 */
function drawsAsReadMaths(input: string, shape: Extract<InputShape, { kind: 'formula' }>, start: number, end: number): boolean {
	const read = formulaMathsSpans(expressionText(input, shape), shape.start)
	if (read.size === 0) return false
	const written = input.slice(start, end)
	const drawn = inlineSpans(written).filter((span) => written[span.from] === '$')
	return drawn.every((span) => read.get(start + span.from)?.end === start + span.to)
}

/**
 * Typed maths asking for its answer with an `=` of its own (`$1+1=$`, `asksTypedAnswer`) as written, while it has
 * one: its number, a job working it out, or the error it makes (shown as its answer, as a named cell's error is).
 * Null otherwise (`$f(x)=$` is no calculation: it is text, shown as such).
 */
function askingMaths(input: string | undefined, value: CellValue): string | null {
	if (typeof value !== 'number' && !isBusy(value) && !isCellError(value)) return null
	return asksTypedAnswer(input) ? typedMaths(input) : null
}

/**
 * A cell's value as the text it shows: typed maths that works out to a number as written (`$\frac12$`,
 * drawn typeset), anything else in its number format.
 * @param input - the cell's input as written
 * @param format - the format the cell shows its value in (`effectiveFormat`)
 * @param locale - a BCP 47 tag for separators and date order; default the device's
 */
export function shownValue(input: string | undefined, value: CellValue, format: NumberFormat | undefined, locale?: string): CellDisplay {
	// (Maths asking for its answer is that answer as text, as a calculation's cell is.)
	const maths = typeof value === 'number' && !asksTypedAnswer(input) ? typedMaths(input) : null
	return maths === null ? shownInCell(value, format, locale) : { text: maths }
}

/**
 * The formula a cell's input is wholly made of (`$\frac12$`, `**$$x^2$$**`), as written inside any emphasis
 * round it; null for any other input, a formula kept as text by a leading `'` included, and a typed formula
 * (`$\operatorname{SOLVE}(x^2=4, x)$`, `isTypedFormula`), which shows its answer as a `=` formula does.
 */
export function typedMaths(input: string | undefined): string | null {
	if (!input || splitInput(input).kind !== 'literal' || isTypedFormula(input)) return null
	const { start, end } = unwrapEmphasis(input)
	const written = input.slice(start, end).trim()
	return wholeMaths(written) === null ? null : written
}

/**
 * What a cell whose answer is still being worked out shows, as a note's answer does: nothing in the
 * job's first moments, then "working…", and "gave up" past the time limit (its Try again is the grid's).
 */
export function busyText(value: BusyError): string {
	if (value.job?.state === 'gave-up') return 'gave up'
	return value.job?.quiet ? '' : 'working…'
}

/** A cell's job to show as pending (muted, with Try again once it gave up), or null: no job, or one still quiet. */
export function shownJob(value: CellValue): JobRef | null {
	return isBusy(value) && value.job && !value.job.quiet ? value.job : null
}

/**
 * Which way a cell's content lines up: its own alignment, else numbers right, TRUE/FALSE centred, text and errors
 * left (as in Sheets). Rich values that stand for a number (exact fractions, quantities, dates) line up as numbers.
 */
export function horizontalAlign(style: CellStyle | undefined, value: CellValue): 'left' | 'center' | 'right' {
	if (style?.align) return style.align
	if (typeof value === 'number' || (isRich(value) && plainNumber(value) !== null)) return 'right'
	if (typeof value === 'boolean') return 'center'
	return 'left'
}

/**
 * An error's text for hovering: the code and why (`#DIV/0!: Division by zero`). None for an answer still
 * being worked out, which is no error (yet); one that gave up says why.
 */
export function errorReason(value: CellValue): string | null {
	if (isBusy(value)) return value.job?.state === 'gave-up' ? (value.message ?? null) : null
	if (!isCellError(value)) return null
	return value.message ? `${value.error}: ${value.message}` : value.error
}

/**
 * Whether a cell's text goes through Markdown: when it holds some (`hasMarkdown`) or maths (`holdsMaths`), and
 * its input isn't kept as text by a leading `'` (`'__init__`, `'**x**` show exactly that; emphasis round the
 * whole input still draws, `**'x**`). The `'` is the one way to have a cell show its text as written, so its
 * value stays exact.
 * @param input - the cell's input as written
 * @param text - what the cell shows
 */
export function shownAsMarkdown(input: string | undefined, text: string): boolean {
	return !keptAsText(input) && (hasMarkdown(text) || holdsMaths(text))
}

/**
 * Whether the grid draws a cell's text as Markdown (`shownAsMarkdown`): text, typed maths shown as written
 * whatever its number, and maths asking for its answer (`ShownText.maths`). Never a named cell's written input:
 * `$x =` would read as a note's assignment.
 * @param input - the cell's input as written
 * @param shown - what the cell shows (`shownText`)
 */
export function drawnAsMarkdown(input: string | undefined, value: CellValue, shown: ShownText): boolean {
	if (shown.written) return shown.maths === true && shownAsMarkdown(input, shown.text)
	const isText = typeof value === 'string' || (typeof value === 'number' && typedMaths(input) !== null)
	return isText && shownAsMarkdown(input, shown.text)
}

/**
 * Whether the grid draws a workbook cell's text as Markdown: as `drawnAsMarkdown` says, but never risky text read
 * from another note, however a formula passed it on (`=A1`, `=UPPER(A1)`, a range, a named cell): those words
 * are drawn as written (`Workbook.readsOutsideText`). A quote cell's stored words are always drawn as Markdown,
 * which shows them as the PDF has them, unless a `'` keeps them as written (`quote-words.ts`).
 * @param cell - the cell's stored line (its input, and its `source` when it is a quote cell)
 */
export function cellDrawnAsMarkdown(
	workbook: Pick<Workbook, 'readsOutsideText'>,
	sheetId: string,
	row: number,
	col: number,
	cell: { input?: string; source?: unknown } | undefined,
	value: CellValue,
	shown: ShownText
): boolean {
	const input = cell?.input
	const markdown = typeof cell?.source === 'string' ? !!input && !keptAsText(input) : drawnAsMarkdown(input, value, shown)
	return markdown && !workbook.readsOutsideText(sheetId, row, col)
}

/**
 * Whether cell text holds maths where Obsidian reads it: `$…$` as in a note's line (`inlineSpans`, so prices
 * such as `$5 and $6` aren't), or `$$…$$`. Markdown draws it: the maths editor's static drawing while that is
 * on, Obsidian's own otherwise. (Not in `hasMarkdown`, which also decides what the value core and Flash Fill
 * treat as Markdown.)
 * @param text - what the cell shows
 */
export function holdsMaths(text: string): boolean {
	if (!text.includes('$')) return false
	return /\$\$[^$]+\$\$/.test(text) || inlineSpans(text).some((span) => text[span.from] === '$')
}

/** Pixels of each border style. */
const borderWidths: Record<BorderSide['style'], number> = { thin: 1, medium: 2, thick: 3, dashed: 1, dotted: 1, double: 3 }

/** CSS for one border side. */
function borderCss(side: BorderSide): string {
	const style = side.style === 'thin' || side.style === 'medium' || side.style === 'thick' ? 'solid' : side.style
	return `${borderWidths[side.style] ?? 1}px ${style} ${strokeCss(side.color ?? 'default')}`
}

/**
 * @description The colour a cell's text is drawn in: its own, else black or white on a solid `#hex` fill,
 *   whichever reads on it as drawn in the theme shown (`fillTextCss`); undefined for the theme's text colour.
 *
 * → KEY: the theme's text is light in a dark theme and dark in a light one, so on a bright yellow or a deep
 *   blue fill one of the two can't be read. A theme colour's fill is a light tint the theme's text reads on,
 *   and keeps it; so does a fill under half opacity.
 */
export function cellInk(style: CellStyle | undefined): string | undefined {
	if (style?.color) return strokeCss(style.color)
	return style?.fill ? fillTextCss(style.fill) : undefined
}

/**
 * A cell's look as inline CSS: weight, slant, lines, text colour (`cellInk`), fill (a tint for theme
 * colours, drawn as a background image) and borders. Alignment and wrapping are left to classes. Empty for
 * a plain cell.
 *
 * → A text colour that comes from the fill is marked `--oxidian-fill-ink`, so a highlight in the cell is
 *   drawn solid with black text (`styles.css`): its own see-through background over the fill would be a
 *   third colour, which the fill's text colour wasn't chosen for.
 */
export function cellCss(style: CellStyle | undefined): string {
	if (!style) return ''
	const parts: string[] = []
	if (style.bold) parts.push('font-weight: var(--bold-weight, 700)')
	if (style.italic) parts.push('font-style: italic')
	const lines = [style.underline ? 'underline' : '', style.strike ? 'line-through' : ''].filter(Boolean)
	if (lines.length) parts.push(`text-decoration-line: ${lines.join(' ')}`)
	const ink = cellInk(style)
	if (ink) parts.push(`color: ${ink}`)
	if (ink && !style.color) parts.push('--oxidian-fill-ink: 1')
	// An image, so it lies over a merged cell's opaque background (which hides the gridlines under it).
	if (style.fill && style.fill !== 'none') parts.push(`background-image: linear-gradient(${fillCss(style.fill)}, ${fillCss(style.fill)})`)
	for (const side of ['top', 'right', 'bottom', 'left'] as const) {
		const border = style.border?.[side]
		if (border) parts.push(`border-${side}: ${borderCss(border)}`)
	}
	return parts.join('; ')
}

/** How far each side of an outline sits in from its range's edge, in pixels. */
export interface EdgeInsets {
	top: number
	right: number
	bottom: number
	left: number
}

/**
 * How far the selection and active-cell outlines sit inside a range so the borders on its edges stay
 * visible: per side, the widest border a cell draws on that edge of the range (0 where none does).
 *
 * Cell borders are drawn inside the cell's own box, and the outlines lie over the cells; drawn on the
 * range's edge, the active cell's 2px frame hid a freshly placed border completely (it looked like the
 * frame's colour, not the border's). Sheets draws its selection inside the borders for the same reason.
 *
 * @param range - The outlined range (a merge for a merged active cell).
 * @param borders - The sheet's bordered cells, from `indexBorders` (built once per spreadsheet: the
 *   outlines move on every key press, and reading 100k cell addresses each time took 16–30 ms; only the
 *   range's own rows are looked at).
 * @param extentOf - The range a cell covers: its merge, or the cell alone. A merge's border lies on the
 *   merge's edge, which is the range's edge even when the cell holding it isn't on it.
 */
export function outlineInsets(range: CellRange, borders: BorderIndex, extentOf: (at: { row: number; col: number }) => CellRange): EdgeInsets {
	const insets: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 }
	const cells = borders.byRow
	// Only the range's rows are looked at: the first at or after its top row, found by halving.
	let low = 0
	let high = cells.length
	while (low < high) {
		const middle = (low + high) >>> 1
		if (cells[middle].at.row < range.start.row) low = middle + 1
		else high = middle
	}
	for (let i = low; i < cells.length && cells[i].at.row <= range.end.row; i++) {
		const { at, border } = cells[i]
		if (at.col < range.start.col || at.col > range.end.col) continue
		const extent = extentOf(at)
		const widest = (side: keyof EdgeInsets, onEdge: boolean) => {
			const line = border[side]
			if (line && onEdge) insets[side] = Math.max(insets[side], borderWidths[line.style] ?? 1)
		}
		widest('top', extent.start.row === range.start.row)
		widest('bottom', extent.end.row === range.end.row)
		widest('left', extent.start.col === range.start.col)
		widest('right', extent.end.col === range.end.col)
	}
	return insets
}

/** A cell with borders, its address read once. */
export interface BorderedCell {
	at: { row: number; col: number }
	border: NonNullable<CellStyle['border']>
}

/** A sheet's bordered cells, for `outlineInsets`. */
export interface BorderIndex {
	/** Sorted by row, so a range's rows are found without reading the others. */
	readonly byRow: readonly BorderedCell[]
}

/** The bordered cells among `cells`, with their positions (cells whose address doesn't parse are left out). */
export function indexBorders(cells: Iterable<CellData>): BorderIndex {
	const out: BorderedCell[] = []
	for (const cell of cells) {
		const border = cell.style?.border
		if (!border) continue
		const at = positionOf(cell)
		if (at) out.push({ at, border })
	}
	return { byRow: out.sort((a, b) => a.at.row - b.at.row) }
}

/** A rectangle on the grid, in pixels. */
export interface Rect {
	x: number
	y: number
	width: number
	height: number
}

/**
 * A range's rectangle moved in past the borders on its edges (`insets`, from `outlineInsets`), never
 * below zero in size: where the selection and active-cell frames are drawn.
 * → GOTCHA: a cell's box stops 1px short of its right and bottom edges (the gridline, `Pane.svelte`), so
 *   a border on those sides lies 1px further in than its width says.
 */
export function insetRect(rect: Rect, insets: EdgeInsets): Rect {
	const right = insets.right ? insets.right + 1 : 0
	const bottom = insets.bottom ? insets.bottom + 1 : 0
	return {
		x: rect.x + insets.left,
		y: rect.y + insets.top,
		width: Math.max(0, rect.width - insets.left - right),
		height: Math.max(0, rect.height - insets.top - bottom)
	}
}

/** The fill handle: a 7px square centred on the bottom-right corner of the selection's frame (from `insetRect`). */
export function fillHandleRect(frame: Rect): Rect {
	return { x: frame.x + frame.width - 4, y: frame.y + frame.height - 4, width: 7, height: 7 }
}

/** A cell line's position, or null for an address that doesn't parse. */
export function positionOf(cell: CellData): { row: number; col: number } | null {
	const at = parseCell(cell.cell)
	return at ? { row: at.row, col: at.col } : null
}
