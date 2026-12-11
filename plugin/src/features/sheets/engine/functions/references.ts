/*
	──────────────────────────────
	   References built at runtime
	──────────────────────────────
	OFFSET and INDIRECT return references whose cells are known only while calculating, and
	ADDRESS writes a reference as text (for INDIRECT, typically).

	→ KEY: OFFSET and INDIRECT read their target through `ctx.dynamicRange`, never `ctx.range`. The
	  workbook records what that resolved to as a dependency of the calculating cell; reading it
	  any other way would leave the cell stale when its target changes (see `workbook.ts`).
	→ NOTE: OFFSET's first argument only gives a position, so a plain reference there adds no
	  dependency (`positionOnlyArguments` in `workbook.ts`): `B2 =OFFSET(B2,-1,0)+A2` is a running
	  total, not a cycle. Its resolved target is tracked like any dynamic read.
	→ NOTE: they are not volatile. Recording the resolved range makes edits to the target
	  recalculate them exactly, so they cost nothing on unrelated edits or `refreshExternal`; the
	  price is one range registration per calculation of a cell that uses them.
*/

import { columnName, maxCols, maxRows, quoteSheetName, type CellRange } from '../../address'
import { isCellError, type CellError } from '../../model'
import type { EvalContext } from '../evaluate'
import { referenceRange } from '../reference-text'
import { tokenize } from '../tokens'
import { err, isRange, toBoolean, toNumber, toText, type Value } from '../values'
import { booleanArg, failed, lifted, numberArg, textArg } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** `#REF!` for a reference that runs off the grid. */
const outOfBounds = (name: string) => err('#REF!', `${name} evaluates to an out of bounds range.`)

/** Whether an area lies on the grid. */
const onGrid = (range: CellRange) => range.start.row >= 0 && range.start.col >= 0 && range.end.row < maxRows && range.end.col < maxCols

/** OFFSET: the reference `rows` down and `cols` right of another, `height` × `width` (the original size when left out). */
function offset(args: Value[], ctx: EvalContext): Value {
	const reference = args[0]
	if (isCellError(reference)) return reference
	if (!isRange(reference)) return err('#VALUE!', 'Function OFFSET parameter 1 expects a cell reference.')
	const { start, end } = reference.range
	const numbers: number[] = []
	const fallbacks = [0, 0, end.row - start.row + 1, end.col - start.col + 1]
	for (let i = 0; i < fallbacks.length; i++) {
		// An omitted height or width (`OFFSET(A1, 1, 1, , 2)`) keeps the original size.
		const given = i + 1 < args.length && args[i + 1] !== null
		const number = given ? numberArg(args, i + 1, fallbacks[i], 'OFFSET') : fallbacks[i]
		if (failed(number)) return number
		numbers.push(Math.trunc(number))
	}
	const [rows, cols, height, width] = numbers
	if (height < 1) return err('#REF!', `Function OFFSET parameter 4 value is ${height}. It should be greater than or equal to 1.`)
	if (width < 1) return err('#REF!', `Function OFFSET parameter 5 value is ${width}. It should be greater than or equal to 1.`)
	const target = {
		start: { row: start.row + rows, col: start.col + cols },
		end: { row: start.row + rows + height - 1, col: start.col + cols + width - 1 }
	}
	return onGrid(target) ? ctx.dynamicRange(reference.sheetId, target) : outOfBounds('OFFSET')
}

/** `#REF!` for INDIRECT text that isn't a reference. */
const notAReference = (text: string) => err('#REF!', `Function INDIRECT parameter 1 value is '${text}'. It is not a valid cell/range reference.`)

/** An A1 reference, `'Sheet name'!A1:B2`, `A:A` or a named range, resolved to its sheet and area. */
function resolveA1(text: string, ctx: EvalContext): { sheetId: string; range: CellRange } | CellError {
	const tokens = tokenize(text)
	const token = tokens[0]
	if (tokens.length !== 1) return notAReference(text)
	if (token.kind === 'name') {
		const named = ctx.namedRange(token.name)
		if (named === undefined) return notAReference(text)
		return isCellError(named) ? named : { sheetId: named.sheetId, range: named.range }
	}
	if (token.kind !== 'reference') return notAReference(text)
	const sheetId = ctx.sheet(token.ref.sheet)
	return isCellError(sheetId) ? sheetId : { sheetId, range: referenceRange(token.ref) }
}

/** One R1C1 coordinate: `R5` (absolute, 1-based), `R[-1]` (relative) or `R` (this row). */
function r1c1Part(written: string | undefined, current: number): number {
	if (written === undefined || written === '') return current
	if (written.startsWith('[')) return current + Number(written.slice(1, -1))
	return Number(written) - 1
}

/** An R1C1 reference (`R2C3`, `R[1]C[-1]:R5C5`, with an optional sheet), relative to the calculating cell. */
function resolveR1C1(text: string, ctx: EvalContext): { sheetId: string; range: CellRange } | CellError {
	const part = '(\\[-?\\d+\\]|\\d+)?'
	const pattern = new RegExp(`^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?R${part}C${part}(?:(:)R${part}C${part})?$`, 'i')
	const match = pattern.exec(text)
	if (!match) return notAReference(text)
	const sheetName = match[1]?.replace(/''/g, "'") ?? match[2]
	const sheetId = ctx.sheet(sheetName)
	if (isCellError(sheetId)) return sheetId
	const first = { row: r1c1Part(match[3], ctx.row), col: r1c1Part(match[4], ctx.col) }
	const second = match[5] === undefined ? first : { row: r1c1Part(match[6], ctx.row), col: r1c1Part(match[7], ctx.col) }
	const range = {
		start: { row: Math.min(first.row, second.row), col: Math.min(first.col, second.col) },
		end: { row: Math.max(first.row, second.row), col: Math.max(first.col, second.col) }
	}
	return onGrid(range) ? { sheetId, range } : outOfBounds('INDIRECT')
}

/** INDIRECT: the reference written in a text, in A1 notation (or R1C1 when `is_A1_notation` is FALSE). */
function indirect(args: Value[], ctx: EvalContext): Value {
	const text = textArg(args, 0)
	if (failed(text)) return text
	const a1 = booleanArg(args, 1, true, 'INDIRECT')
	if (failed(a1)) return a1
	const target = a1 ? resolveA1(text.trim(), ctx) : resolveR1C1(text.trim(), ctx)
	if (isCellError(target)) return target
	return ctx.dynamicRange(target.sheetId, target.range)
}

/** One coordinate of ADDRESS in R1C1: `R5`, or `R[5]` relative to A1 (as Sheets writes it). */
const r1c1Coordinate = (letter: 'R' | 'C', number: number, absolute: boolean) => (absolute ? `${letter}${number}` : `${letter}[${number}]`)

/** ADDRESS: a cell reference as text, absolute or relative per part, A1 or R1C1, with an optional sheet. */
const address = lifted(([rowValue, colValue, modeValue, a1Value, sheetValue]) => {
	const row = toNumber(rowValue, 'ADDRESS', 1)
	if (isCellError(row)) return row
	const col = toNumber(colValue, 'ADDRESS', 2)
	if (isCellError(col)) return col
	const mode = modeValue === undefined || modeValue === null ? 1 : toNumber(modeValue, 'ADDRESS', 3)
	if (isCellError(mode)) return mode
	const a1 = a1Value === undefined || a1Value === null ? true : toBoolean(a1Value, 'ADDRESS', 4)
	if (isCellError(a1)) return a1
	const sheet = sheetValue === undefined || sheetValue === null ? '' : toText(sheetValue)
	if (isCellError(sheet)) return sheet

	const r = Math.trunc(row)
	const c = Math.trunc(col)
	const m = Math.trunc(mode)
	if (r < 1 || r > maxRows) return err('#VALUE!', `Function ADDRESS parameter 1 value is ${r}. It should be between 1 and ${maxRows}.`)
	if (c < 1 || c > maxCols) return err('#VALUE!', `Function ADDRESS parameter 2 value is ${c}. It should be between 1 and ${maxCols}.`)
	if (m < 1 || m > 4) return err('#VALUE!', `Function ADDRESS parameter 3 value is ${m}. Valid values are between 1 and 4 inclusive.`)
	const absoluteRow = m === 1 || m === 2
	const absoluteCol = m === 1 || m === 3
	const cell = a1
		? `${absoluteCol ? '$' : ''}${columnName(c - 1)}${absoluteRow ? '$' : ''}${r}`
		: `${r1c1Coordinate('R', r, absoluteRow)}${r1c1Coordinate('C', c, absoluteCol)}`
	return sheet === '' ? cell : `${quoteSheetName(sheet)}!${cell}`
})

/** The functions that build references. */
export const referenceFunctions: FunctionDefinition[] = [
	define('Lookup', 'OFFSET(cell_reference, offset_rows, offset_columns, [height], [width])', 'Returns a reference shifted a number of rows and columns from another, optionally resized.', offset, { dynamicReference: true }),
	define('Lookup', 'INDIRECT(cell_reference_as_string, [is_A1_notation])', 'Returns the reference written in a text, such as "B2", "\'Sheet 2\'!A1:C3" or a named range.', indirect, { dynamicReference: true }),
	define('Lookup', 'ADDRESS(row, column, [absolute_relative_mode], [use_a1_notation], [sheet])', 'Returns a cell reference as text, such as "$B$3".', address)
]
