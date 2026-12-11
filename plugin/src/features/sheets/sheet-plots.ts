/*
	──────────────────────────────
	    Function plots on a sheet
	──────────────────────────────
	A plot floats on a sheet as a chart does (it is one of `Spreadsheet.charts`, with a plot definition:
	`isSheetPlot`), and reads the spreadsheet's cells: `{{B2}}` in its lines is B2's value, `$a` a named
	cell's. With `$x in A2`, the curves are worked out with `$x` put into A2, so `y = {{B2}}` plots B2's
	formula over a range of A2 ("Plot this formula").

	→ KEY: putting a value into a cell never touches the spreadsheet or the grid's workbook: it happens in
	  a COPY (`new Workbook` from the same spreadsheet), which recalculates only what reads that cell.
	→ KEY: the cells a plot names follow inserted and deleted rows and columns, moves and renamed tabs, as
	  a chart's range does (`rewritePlotCells`, used through `sheet-charts.ts`'s `withRewrittenRanges`).
*/

import { formatCell, parseSheetRangeReference } from './address'
import type { Workbook } from './engine/workbook'
import { formulaRanges } from './engine/refs'
import { isCellError, type CellValue, type SheetChartData, type SheetPlotDefinition, type Spreadsheet } from './model'
import { plotParts, type PlotParts, type PlotResolver } from '../plots/plot-model'
import type { Result } from '../variables/expression'

/** A new plot's lines when nothing is picked: a sine, ready to change. */
export const defaultSheetPlot = 'y = SIN($x)\n$x from -2*PI() to 2*PI()'

/** `{{…}}` in a plot's lines. */
const braces = /\{\{([^{}]+)\}\}/g
/** A `$x in A2` line: the prefix up to the cell, and the cell. */
const inputLine = /^(\s*\\?\$[\p{L}_][\p{L}\p{N}_]*\s+in\s+)(.+?)(\s*)$/iu

/**
 * A plot's lines with every cell or range of this spreadsheet they name rewritten: each `{{…}}` that is a
 * range (`{{B2}}`, `{{'Sheet 2'!B2:C4}}`) and each `$x in` cell. Others (`{{Budget:B2}}`, `{{$a}}`) stay.
 * @param rewrite - a range's new text, or null to keep it as it was (a range the change deletes)
 */
export function rewritePlotCells(plot: string, rewrite: (range: string) => string | null): string {
	const rewritten = (text: string) => (parseSheetRangeReference(text) ? (rewrite(text.trim()) ?? text) : text)
	return plot
		.split('\n')
		.map((line) => {
			const input = inputLine.exec(line)
			if (input) return input[1] + rewritten(input[2]) + input[3]
			return line.replace(braces, (whole, inner: string) => (parseSheetRangeReference(inner) ? `{{${rewritten(inner)}}}` : whole))
		})
		.join('\n')
}

/** A cell's value as a plot reads it: numbers as they are, an empty cell as 0 (as formulas read it), an error as one. */
function cellResult(value: CellValue): Result {
	if (isCellError(value)) return { error: value.message ? `${value.error} ${value.message}` : value.error }
	return { value: value ?? 0 }
}

/**
 * What a plot on a sheet reads: this spreadsheet's cells (`{{B2}}`) and named cells (`$a`), from
 * `workbook`, and, when `workbook` is a copy of its own, cells to put the curves' variables in.
 * @param workbook - the grid's live workbook (read only) for a plot without `$x in`; a copy for one with it
 * @param sheetId - the plot's sheet, where a cell without a sheet name is
 * @param canStandIn - whether `workbook` is the plot's own copy, which `standIn` may change
 */
export function sheetPlotResolver(workbook: Workbook, spreadsheet: Spreadsheet, sheetId: string, canStandIn: boolean): PlotResolver {
	const named = () => new Map(workbook.namedCells().map((cell) => [cell.name.toLowerCase(), cell.value]))
	/** A stand-in's cell, once found, by its text. */
	const cells = new Map<string, { sheetId: string; address: string } | string>()
	const cellOf = (text: string) => {
		let found = cells.get(text)
		if (found === undefined) {
			const reference = parseSheetRangeReference(text)
			const sheet = reference?.sheet === undefined ? sheetId : spreadsheet.sheets.find((s) => s.name.toLowerCase() === reference.sheet!.toLowerCase())?.sheet
			const single = reference && reference.range.start.row === reference.range.end.row && reference.range.start.col === reference.range.end.col
			found = !reference || !single ? `${text} isn't one cell, such as A2.` : !sheet ? `There's no sheet "${reference.sheet}".` : { sheetId: sheet, address: formatCell(reference.range.start) }
			cells.set(text, found)
		}
		return found
	}
	return {
		variable: (name) => {
			const value = named().get(name.toLowerCase())
			return value === undefined ? { error: `$${name} isn't a named cell of this spreadsheet` } : cellResult(value)
		},
		reference: (target) => {
			const text = target.kind === 'property' && !('note' in target && target.note) ? target.name : null
			if (!text || !parseSheetRangeReference(text)) return { error: 'A plot on a spreadsheet reads its own cells, such as {{B2}}.' }
			const values = workbook.rangeByText(text, sheetId)
			if (isCellError(values)) return cellResult(values)
			if (values.length !== 1 || values[0].length !== 1) return { error: `{{${text}}} is several cells; a curve reads one.` }
			return cellResult(values[0][0])
		},
		standIn: canStandIn
			? (cell, value) => {
					const at = cellOf(cell)
					if (typeof at === 'string') return at
					workbook.setInput(at.sheetId, at.address, String(value))
					return null
				}
			: undefined
	}
}

/** Whether a plot's lines put a variable in a cell (`$x in A2`), so it needs a workbook of its own. */
export const needsOwnWorkbook = (plot: string) => plot.split('\n').some((line) => inputLine.test(line))

/**
 * "Plot this formula": lines plotting a formula cell over its first single-cell input, such as
 * `y = {{B2}}` with `$x in A2` for `=A2^2 - 2` in B2.
 * @param cell - the formula's cell, on the plot's sheet (`B2`)
 * @param formula - its input, `=` included
 * @returns the lines, or null when the formula reads no single cell to vary
 */
export function formulaPlot(cell: string, formula: string): string | null {
	const input = formulaRanges(formula).find((r) => r.range.start.row === r.range.end.row && r.range.start.col === r.range.end.col)
	if (!input) return null
	const sheet = input.sheet
	const quoted = sheet === undefined ? '' : /^[\p{L}_][\p{L}\p{N}_]*$/u.test(sheet) ? `${sheet}!` : `'${sheet.replace(/'/g, "''")}'!`
	return `title: ${cell}${formula.startsWith('=') ? ` ${formula}` : ''}\ny = {{${cell}}}\n$x in ${quoted}${formatCell(input.range.start)}\n$x from -10 to 10`
}

/** What working a plot on a sheet out needs from its spreadsheet's session. */
export interface SheetPlotSource {
	spreadsheet: Spreadsheet
	/** The grid's live workbook, read but never changed. */
	workbook: Workbook
	/** A new workbook of the spreadsheet as it is now (`SheetSession.copyWorkbook`). */
	copyWorkbook(): Workbook
}

/**
 * A plot on a sheet, worked out: its figure, sliders and problems, reading the spreadsheet's cells.
 * @param chart - the plot (its definition's `plot` is its lines; `sheet` is where its cells are by default)
 * @param overrides - its sliders that have moved
 * @param copy - the plot's own copy of the workbook, when it puts values in cells; absent: a new one is made
 */
export function sheetPlotParts(source: SheetPlotSource, chart: SheetChartData & { definition: SheetPlotDefinition }, overrides: Readonly<Record<string, number>> = {}, copy?: () => Workbook): PlotParts {
	const plot = chart.definition.plot
	const own = needsOwnWorkbook(plot)
	const workbook = own ? (copy ?? (() => source.copyWorkbook()))() : source.workbook
	return plotParts(plot, sheetPlotResolver(workbook, source.spreadsheet, chart.sheet, own), overrides)
}
