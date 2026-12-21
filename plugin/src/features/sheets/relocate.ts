/*
	──────────────────────────────
	   References that follow cells
	──────────────────────────────
	Formula rewrites the engine's `refs.ts` doesn't cover, needed when cells move rather than when
	rows are inserted: cut and paste (references to the moved cells follow them, as in Sheets) and
	deleting a sheet (references to it become `#REF!`).

	→ KEY: works on the engine's tokens, never on raw text, so `"A1"` in a string and `{{Note:A1}}`
	  stay as typed (the same rule as `engine/refs.ts`).
*/

import { inRange, type CellRange } from './address'
import { chartDefinitionOf, isSheetPdfPart, isSheetPlot, type SheetChartData } from './model'
import { rewritePlotCells } from './sheet-plots'
import { expressionTokens } from './engine/input'
import { formatReference, referenceRange, type ReferencePart, type ReferenceText } from './engine/reference-text'

/** A formula's tokens (a template's `{{=…}}` parts' too), or null when the input holds no expression. */
const formulaTokens = expressionTokens

/** The input with some reference tokens replaced (`replace` returns null to keep one). */
function rewriteReferences(input: string, replace: (ref: ReferenceText) => string | null): string {
	const tokens = formulaTokens(input)
	if (!tokens) return input
	let out = ''
	let at = 0
	for (const token of tokens) {
		if (token.kind !== 'reference') continue
		const replacement = replace(token.ref)
		if (replacement === null) continue
		out += input.slice(at, token.start) + replacement
		at = token.end
	}
	return at === 0 ? input : out + input.slice(at)
}

/** Where cells moved: from a range of one sheet to another place. */
export interface Relocation {
	/** The name of the sheet the cells were on. */
	fromSheet: string
	range: CellRange
	/** The name of the sheet they are on now (the same one for a move within a sheet). */
	toSheet: string
	dRow: number
	dCol: number
}

/**
 * A formula after cells were cut and pasted elsewhere: a reference wholly inside the moved range
 * follows the cells, `$` parts too (the cells themselves moved). A reference wholly inside the cells
 * the paste replaced becomes `#REF!` (what it pointed at is gone), as in Sheets. References reaching
 * partly outside stay as they were.
 *
 * @param formulaSheet - The name of the sheet the formula is on now.
 */
export function relocateReferences(input: string, formulaSheet: string, move: Relocation): string {
	const from = move.fromSheet.toLowerCase()
	const to = move.toSheet.toLowerCase()
	const target = landedRange(move)
	return rewriteReferences(input, (ref) => {
		const refSheet = (ref.sheet ?? formulaSheet).toLowerCase()
		const covered = referenceRange(ref)
		const follows = refSheet === from && within(move.range, covered)
		if (!follows) return refSheet === to && within(target, covered) ? '#REF!' : null
		const shift = (part: ReferencePart): ReferencePart => ({
			...part,
			row: part.row === undefined ? undefined : part.row + move.dRow,
			col: part.col === undefined ? undefined : part.col + move.dCol
		})
		const sameSheet = move.toSheet.toLowerCase() === from
		const sheet = sameSheet ? ref.sheet : move.toSheet.toLowerCase() === formulaSheet.toLowerCase() && ref.sheet === undefined ? undefined : move.toSheet
		const next: ReferenceText = { start: shift(ref.start) }
		if (ref.end) next.end = shift(ref.end)
		if (sheet !== undefined) next.sheet = sheet
		return formatReference(next)
	})
}

/** Where a move's cells landed: its range shifted, on the sheet they were pasted on. */
export function landedRange(move: Pick<Relocation, 'range' | 'dRow' | 'dCol'>): CellRange {
	const { range, dRow, dCol } = move
	return { start: { row: range.start.row + dRow, col: range.start.col + dCol }, end: { row: range.end.row + dRow, col: range.end.col + dCol } }
}

/** Whether every cell `covered` names is in `area`. */
const within = (area: CellRange, covered: CellRange) => inRange(area, covered.start) && inRange(area, covered.end)

/** Whether `covered` names any cell of `area`. */
const meets = (area: CellRange, covered: CellRange) => covered.start.row <= area.end.row && area.start.row <= covered.end.row && covered.start.col <= area.end.col && area.start.col <= covered.end.col

/**
 * @description Whether a formula reads cells a cut and paste leaves it nowhere to follow to: a reference or a named
 * range over some but not all of the moved cells, or over any cell the paste replaces. Each reference wholly inside the
 * moved cells follows them (`relocateReferences`), and a name over them does too, as the move rewrites the names. For a
 * formula typed elsewhere after the cut was first made, taken through an undo or redo of it (`followedCell`,
 * op-replay.ts, whose NOTE says nothing does so now): the cut's own rewrite leaves the first kind as written, so read where it stands it would show another
 * value, and either way it reads other cells than its typist read.
 * @param formulaSheet - the name of the sheet the formula is on, before the move
 * @param move - the move, its sheets by name
 * @param names - the spreadsheet's named ranges, by their names in lower case, each with its sheet (`namedReference`,
 *   engine/refs.ts)
 * @example readsAcrossMove('=SUM(F1:F3)', 'Sheet 1', { fromSheet: 'Sheet 1', range: B2:B4, toSheet: 'Sheet 1', dRow: 0, dCol: 4 }) // → true
 */
export function readsAcrossMove(input: string, formulaSheet: string, move: Relocation, names: ReadonlyMap<string, ReferenceText> = new Map()): boolean {
	const tokens = formulaTokens(input)
	if (!tokens) return false
	const from = move.fromSheet.toLowerCase()
	const to = move.toSheet.toLowerCase()
	const target = landedRange(move)
	return tokens.some((token) => {
		const ref = token.kind === 'reference' ? token.ref : token.kind === 'name' ? names.get(token.name.toLowerCase()) : undefined
		if (!ref) return false
		const sheet = (ref.sheet ?? formulaSheet).toLowerCase()
		const covered = referenceRange(ref)
		if (sheet === from && within(move.range, covered)) return false
		return (sheet === from && meets(move.range, covered)) || (sheet === to && meets(target, covered))
	})
}

/** A formula with every reference that names no sheet made to name `sheetName` (for a formula moved to another tab). */
export function qualifyReferences(input: string, sheetName: string): string {
	return rewriteReferences(input, (ref) => (ref.sheet === undefined ? formatReference({ ...ref, sheet: sheetName }) : null))
}

/** A formula after a sheet was deleted: references naming it become `#REF!`. */
export function dropSheetReferences(input: string, sheetName: string): string {
	const gone = sheetName.toLowerCase()
	return rewriteReferences(input, (ref) => (ref.sheet?.toLowerCase() === gone ? '#REF!' : null))
}

/**
 * Range text stored outside formulas (a named range's `'Sheet 1'!A1:C4`, a chart's data `A1:C12`)
 * rewritten by a formula rewrite. Null when the rewrite turned it into `#REF!` (nothing left to point at).
 */
export function rewriteRangeText(text: string, rewrite: (formula: string) => string): string | null {
	const next = rewrite(`=${text}`).slice(1)
	return next.includes('#REF!') ? null : next
}

/**
 * A sheet chart with every range it names rewritten by a formula rewrite: a chart's data range, or each
 * cell a plot's lines name (`rewritePlotCells`). A range the rewrite breaks is kept as it was.
 * @returns the chart itself when nothing changed
 */
export function withRewrittenRanges(chart: SheetChartData, rewrite: (formula: string) => string): SheetChartData {
	// A PDF part names no range.
	if (isSheetPdfPart(chart)) return chart
	if (isSheetPlot(chart)) {
		const plot = rewritePlotCells(chart.definition.plot, (text) => rewriteRangeText(text, rewrite))
		return plot === chart.definition.plot ? chart : { ...chart, definition: { ...chart.definition, plot } }
	}
	const definition = chartDefinitionOf(chart)!
	const data = definition.data as { range?: unknown }
	if (typeof data?.range !== 'string') return chart
	const range = rewriteRangeText(data.range, rewrite)
	if (range === null || range === data.range) return chart
	return { ...chart, definition: { ...definition, data: { ...data, range } as typeof definition.data } }
}
