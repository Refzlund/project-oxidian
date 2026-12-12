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

import { formatCell, inRange, parseCell, parseSheetRangeReference, type CellRange } from './address'
import type { Workbook } from './engine/workbook'
import { formulaRanges } from './engine/refs'
import { expressionTokens } from './engine/input'
import { referenceRange } from './engine/reference-text'
import { isCellError, type CellData, type CellValue, type SheetChartData, type SheetPlotDefinition, type Spreadsheet } from './model'
import { plotParts, type PlotParts, type PlotResolver } from '../plots/plot-model'
import type { Result } from '../variables/expression'
import type { BraceTarget } from '../variables/brace'
import type { VolatileSource } from '../variables/volatile'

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

/** Where a cell text a plot names (`A2`, `'Sheet 2'!A2`) is, or why it isn't one cell of the spreadsheet. */
function cellAt(text: string, spreadsheet: Spreadsheet, sheetId: string): { sheetId: string; address: string } | string {
	const reference = parseSheetRangeReference(text)
	const sheet = reference?.sheet === undefined ? sheetId : spreadsheet.sheets.find((s) => s.name.toLowerCase() === reference.sheet!.toLowerCase())?.sheet
	const single = reference && reference.range.start.row === reference.range.end.row && reference.range.start.col === reference.range.end.col
	if (!reference || !single) return `${text} isn't one cell, such as A2.`
	return sheet ? { sheetId: sheet, address: formatCell(reference.range.start) } : `There's no sheet "${reference.sheet}".`
}

/**
 * A plot's own copy of the workbook, and the cells it has put values into (`$x in A2`). The stand-ins live
 * HERE, with the copy, not with one figure's resolver: the copy outlives figures (it is kept per plot and
 * spreadsheet version), so every `put` must also undo what an earlier figure, curve or line left in it.
 */
export class StandInCopy {
	/** Cells holding a stand-in value now, by sheet and address: their own input, to go back to. */
	#active = new Map<string, { sheetId: string; address: string; original: string | undefined; value: number }>()

	/**
	 * @param workbook - a workbook of its own (`SheetSession.copyWorkbook`), never the grid's
	 * @param spreadsheet - the spreadsheet it was made from: where each cell's own input is read
	 * @param sheetId - the plot's sheet, where a cell without a sheet name is
	 */
	constructor(
		readonly workbook: Workbook,
		private readonly spreadsheet: Spreadsheet,
		private readonly sheetId: string
	) {}

	/** Why `text` can't take a value (null when it can). Writes nothing. */
	check(text: string): string | null {
		const at = cellAt(text, this.spreadsheet, this.sheetId)
		return typeof at === 'string' ? at : null
	}

	/**
	 * Makes the copy the spreadsheet plus exactly these values: each named cell gets its value (unless it
	 * holds it already), and every cell stood in before and not named now gets its own input back.
	 * @param values - cell text and value; a text that isn't one cell is skipped (`check` reports it)
	 */
	put(values: readonly (readonly [string, number])[]): void {
		const wanted = new Map<string, { sheetId: string; address: string; value: number }>()
		for (const [text, value] of values) {
			const at = cellAt(text, this.spreadsheet, this.sheetId)
			if (typeof at !== 'string') wanted.set(`${at.sheetId}!${at.address}`, { ...at, value })
		}
		for (const [key, held] of this.#active) {
			if (wanted.has(key)) continue
			this.workbook.setInput(held.sheetId, held.address, held.original)
			this.#active.delete(key)
		}
		for (const [key, cell] of wanted) {
			const held = this.#active.get(key)
			if (held?.value === cell.value) continue
			const original = held ? held.original : this.spreadsheet.cells.find((c) => c.sheet === cell.sheetId && c.cell === cell.address)?.input
			this.workbook.setInput(cell.sheetId, cell.address, String(cell.value))
			this.#active.set(key, { ...cell, original })
		}
	}
}

/**
 * What a plot on a sheet reads: this spreadsheet's cells (`{{B2}}`), and, with `copy`, the cells its
 * curves' variables are put in. Named cells (`$a`) are read from the grid's live workbook, as where the
 * sliders start: a stand-in never moves them.
 * @param live - the grid's workbook, read only
 * @param copy - the plot's own copy, for a plot with `$x in`; absent: cells are read from `live`
 * @param sheetId - the plot's sheet, where a cell without a sheet name is
 */
export function sheetPlotResolver(live: Workbook, spreadsheet: Spreadsheet, sheetId: string, copy?: StandInCopy): PlotResolver {
	const cells = copy?.workbook ?? live
	/**
	 * The text a `{{…}}` holds, as cells read it: `B2`, or `B2:B3` (which the brace grammar reads as note B2's
	 * property B3); null for a calculation.
	 */
	const textOf = (target: BraceTarget) => (target.kind !== 'property' ? null : 'note' in target && target.note ? `${target.note}:${target.name}` : target.name)
	return {
		variable: (name) => {
			const value = live.namedCells().find((cell) => cell.name.toLowerCase() === name.toLowerCase())?.value
			return value === undefined ? { error: `$${name} isn't a named cell of this spreadsheet` } : cellResult(value)
		},
		reference: (target) => {
			const text = textOf(target)
			if (!text || !parseSheetRangeReference(text)) return { error: 'A plot on a spreadsheet reads its own cells, such as {{B2}}.' }
			const values = cells.rangeByText(text, sheetId)
			if (isCellError(values)) return cellResult(values)
			if (values.length !== 1 || values[0].length !== 1) return { error: `{{${text}}} is several cells; a curve reads one.` }
			return cellResult(values[0][0])
		},
		checkReference: (target) => {
			const text = textOf(target)
			const reference = text ? parseSheetRangeReference(text) : null
			if (!text || !reference) return 'A plot on a spreadsheet reads its own cells, such as {{B2}}.'
			const { start, end } = reference.range
			if (start.row !== end.row || start.col !== end.col) return `{{${text}}} is several cells; a curve reads one.`
			const at = cellAt(text, spreadsheet, sheetId)
			return typeof at === 'string' ? `{{${text}}}: ${at}` : null
		},
		standIn: copy ? (values) => copy.put(values) : undefined,
		checkStandIn: copy ? (cell) => copy.check(cell) : undefined
	}
}

/** Whether a plot's lines put a variable in a cell (`$x in A2`), so it needs a workbook of its own. */
export const needsOwnWorkbook = (plot: string) => plot.split('\n').some((line) => inputLine.test(line))

/** Functions whose cells can't be known from the formula's text. */
const dynamicFunctions = new Set(['INDIRECT', 'OFFSET'])

/**
 * The part of a spreadsheet a plot's cells depend on: the cells its `{{…}}` name and, formula by formula,
 * every cell those read (a spilled cell brings the formula that spilled it). A stand-in copy built from it
 * recalculates only what lies between the cell a value is put in and the cells the plot reads, not every
 * other formula that reads that cell.
 * @param live - the grid's workbook, for which formula spilled into an empty cell
 * @returns the spreadsheet with only those cells; the whole spreadsheet when a formula's cells can't be told
 *   from its text (INDIRECT, OFFSET, a named range or a `$name`), or a whole column or row is read
 */
export function plotPrecedents(spreadsheet: Spreadsheet, live: Workbook, sheetId: string, plot: string): Spreadsheet {
	const sheetIdOf = (name: string | undefined, own: string) => (name === undefined ? own : spreadsheet.sheets.find((s) => s.name.toLowerCase() === name.toLowerCase())?.sheet)
	const bySheet = new Map<string, { cell: CellData; row: number; col: number }[]>()
	const byKey = new Map<string, CellData>()
	for (const cell of spreadsheet.cells) {
		const at = parseCell(cell.cell)
		if (!at) continue
		bySheet.set(cell.sheet, [...(bySheet.get(cell.sheet) ?? []), { cell, row: at.row, col: at.col }])
		byKey.set(`${cell.sheet}!${at.row},${at.col}`, cell)
	}
	const kept = new Set<CellData>()
	const queue: CellData[] = []
	const keep = (cell: CellData | undefined) => {
		if (cell && !kept.has(cell)) {
			kept.add(cell)
			queue.push(cell)
		}
	}
	/** Keeps the cells of a range; false when it can't (no such sheet, or a whole column or row). */
	const keepRange = (sheet: string | undefined, range: CellRange): boolean => {
		if (!sheet) return false
		const area = (range.end.row - range.start.row + 1) * (range.end.col - range.start.col + 1)
		if (area > 100_000) return false
		for (const entry of bySheet.get(sheet) ?? []) if (inRange(range, entry)) keep(entry.cell)
		for (let row = range.start.row; row <= range.end.row; row++) {
			for (let col = range.start.col; col <= range.end.col; col++) {
				if (byKey.has(`${sheet}!${row},${col}`)) continue
				const source = live.spillSource(sheet, row, col)
				if (source) keep(byKey.get(`${sheet}!${source.row},${source.col}`))
			}
		}
		return true
	}

	for (const [, inner] of plot.matchAll(braces)) {
		const reference = parseSheetRangeReference(inner)
		if (reference && !keepRange(sheetIdOf(reference.sheet, sheetId), reference.range)) return spreadsheet
	}
	while (queue.length) {
		const cell = queue.pop()!
		if (!cell.input?.startsWith('=')) continue
		const tokens = expressionTokens(cell.input)
		if (!tokens) return spreadsheet
		for (const token of tokens) {
			if (token.kind === 'name' || token.kind === 'variable' || (token.kind === 'function' && dynamicFunctions.has(token.name))) return spreadsheet
			if (token.kind === 'reference' && !keepRange(sheetIdOf(token.ref.sheet, cell.sheet), referenceRange(token.ref))) return spreadsheet
		}
	}
	return { ...spreadsheet, cells: spreadsheet.cells.filter((cell) => kept.has(cell)) }
}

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
	// (No title naming the cells: the legend's `y = {{B2}}` does, and follows inserted rows as a title wouldn't.)
	return `y = {{${cell}}}\n$x in ${quoted}${formatCell(input.range.start)}\n$x from -10 to 10`
}

/**
 * What "Insert plot" puts on the sheet for the active cell: on a formula cell, that formula plotted
 * ("Plot this formula"), or why it can't be (it reads no single cell to vary); on any other cell, a sine.
 * @param cell - the active cell (`B2`)
 * @param input - what was typed in it
 */
export function insertedPlot(cell: string, input: string | undefined): { lines: string } | { problem: string } {
	if (!input?.startsWith('=')) return { lines: defaultSheetPlot }
	const lines = formulaPlot(cell, input)
	return lines ? { lines } : { problem: `${cell}'s formula reads no single cell to plot it over, such as A2.` }
}

/** What working a plot on a sheet out needs from its spreadsheet's session. */
export interface SheetPlotSource {
	spreadsheet: Spreadsheet
	/** The grid's live workbook, read but never changed. */
	workbook: Workbook
	/** A new workbook of a spreadsheet (by default this one as it is now): `SheetSession.copyWorkbook`. */
	copyWorkbook(spreadsheet?: Spreadsheet): Workbook
	/**
	 * What RAND and NOW read in its plots, by place (`SheetSession.volatileAt`): the same until the
	 * spreadsheet changes, so the redraw each arriving answer causes asks for the same jobs. Absent: the
	 * real ones.
	 */
	volatileAt?(place: string): VolatileSource
}

/** A plot's own stand-in copy, made from only the cells it depends on (`plotPrecedents`). */
export function standInCopy(source: SheetPlotSource, chart: SheetChartData & { definition: SheetPlotDefinition }): StandInCopy {
	const part = plotPrecedents(source.spreadsheet, source.workbook, chart.sheet, chart.definition.plot)
	return new StandInCopy(source.copyWorkbook(part), source.spreadsheet, chart.sheet)
}

/**
 * A plot on a sheet, worked out: its figure, sliders and problems, reading the spreadsheet's cells.
 * @param chart - the plot (its definition's `plot` is its lines; `sheet` is where its cells are by default)
 * @param overrides - its sliders that have moved
 * @param copy - the plot's own stand-in copy, when it puts values in cells; absent: a new one is made
 */
export function sheetPlotParts(source: SheetPlotSource, chart: SheetChartData & { definition: SheetPlotDefinition }, overrides: Readonly<Record<string, number>> = {}, copy?: () => StandInCopy): PlotParts {
	const plot = chart.definition.plot
	const own = needsOwnWorkbook(plot) ? (copy ?? (() => standInCopy(source, chart)))() : undefined
	const volatileAt = source.volatileAt ? (place: string) => source.volatileAt!(`${chart.chart} ${place}`) : undefined
	return plotParts(plot, sheetPlotResolver(source.workbook, source.spreadsheet, chart.sheet, own), overrides, volatileAt)
}
