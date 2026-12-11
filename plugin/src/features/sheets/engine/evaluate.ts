/*
	──────────────────────────────
	       Formula evaluation
	──────────────────────────────
	Walks a syntax tree to a value, with Google Sheets' coercion and error rules. Cells, sheets,
	names and outside values come from an `EvalContext`, so the same evaluator runs inside a
	workbook and for a standalone formula in a note.

	→ KEY: operators and per-cell functions work on arrays cell by cell (`=A1:A3*2` gives three
	  values), as if every formula were wrapped in Sheets' ARRAYFORMULA.
	→ NOTE: errors propagate left to right: in `=1/0 + #N/A` the `#DIV/0!` wins.
*/

import { isArithmeticOperator, operate, type ArithmeticOperator } from '../../math/arithmetic'
import { compareValues as compareRichValues, equalValues } from '../../math/compare'
import { eitherRich, isRich } from '../../math/value'
import type { CellRange } from '../address'
import { isCellError, type CellError } from '../model'
import { functionDefinitions } from './functions/registry'
import type { Node } from './parse'
import { referenceRange } from './reference-text'
import {
	compareValues,
	err,
	isRange,
	mapScalars,
	toMatrix,
	toNumber,
	toText,
	transposeMatrix,
	type Matrix,
	type RangeValue,
	type Scalar,
	type Value
} from './values'

/** Where a formula is evaluated, and how it reads cells and outside values. */
export interface EvalContext {
	/** The sheet of the cell being calculated; null for a formula outside any spreadsheet. */
	readonly sheetId: string | null
	/** The row of the cell being calculated (0-based). */
	readonly row: number
	/** The column of the cell being calculated (0-based). */
	readonly col: number
	/** A sheet's id by its name (any case); undefined means the formula's own sheet. An error when there is none. */
	sheet(name: string | undefined): string | CellError
	/** A range's values (whole columns and rows clipped to the used area) as a reference value. */
	range(sheetId: string, range: CellRange): RangeValue
	/**
	 * `range` for a range known only while calculating (OFFSET, INDIRECT, `A1:OFFSET(…)`): the
	 * workbook also records it as something the cell being calculated reads, since the formula
	 * text doesn't say so.
	 */
	dynamicRange(sheetId: string, range: CellRange): RangeValue
	/** Whether the cell at a position holds a formula (ISFORMULA). */
	isFormula(sheetId: string, row: number, col: number): boolean
	/** A named range by name (any case), or undefined when no range has that name. */
	namedRange(name: string): RangeValue | CellError | undefined
	/** `$name`: this spreadsheet's named cell, else an outside variable, else an error. */
	variable(name: string): Value
	/** The inside of a `{{…}}`. */
	reference(raw: string): Value
	/** The current moment, for TODAY and NOW. */
	now(): Date
	/** A random number in [0, 1), for RAND. */
	random(): number
}

/** Sheets' internal operator names, used in its error messages. */
const operatorNames: Record<string, string> = { '+': 'ADD', '-': 'MINUS', '*': 'MULTIPLY', '/': 'DIVIDE', '^': 'POW', '&': 'CONCAT' }

/** Evaluates a syntax tree in a context. Never throws for formula problems: they come back as error values. */
export function evaluate(node: Node, ctx: EvalContext): Value {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
			return node.value
		case 'error':
			return err(node.code)
		case 'empty':
			return null
		case 'reference': {
			const sheetId = ctx.sheet(node.ref.sheet)
			if (isCellError(sheetId)) return sheetId
			return ctx.range(sheetId, referenceRange(node.ref))
		}
		case 'name':
			return ctx.namedRange(node.name) ?? err('#NAME?', `Unknown range name: '${node.name}'.`)
		case 'variable':
			return ctx.variable(node.name)
		case 'external':
			return ctx.reference(node.raw)
		case 'call':
			return call(node.name, node.args, ctx)
		case 'array':
			return arrayLiteral(node.rows, ctx)
		case 'unary': {
			const operand = evaluate(node.operand, ctx)
			if (node.op === '+') return operand
			return mapScalars([operand], ([value]) => negate(value))
		}
		case 'percent':
			return mapScalars([evaluate(node.operand, ctx)], ([value]) => {
				if (isRich(value)) return operate('/', value, 100)
				const number = toNumber(value, 'UNARY_PERCENT')
				return isCellError(number) ? number : number / 100
			})
		case 'range': {
			const dynamic = readsDynamicReference(node.left) || readsDynamicReference(node.right)
			return rangeBetween(evaluate(node.left, ctx), evaluate(node.right, ctx), ctx, dynamic)
		}
		case 'binary': {
			const left = evaluate(node.left, ctx)
			const right = evaluate(node.right, ctx)
			return mapScalars([left, right], ([a, b]) => binary(node.op, a, b))
		}
	}
}

/**
 * The smallest range covering two references on one sheet (`A1:INDEX(…)`).
 * @param dynamic - an end comes from OFFSET or INDIRECT, so the workbook couldn't box the range
 *   from the formula text and must record it while calculating
 */
function rangeBetween(left: Value, right: Value, ctx: EvalContext, dynamic: boolean): Value {
	if (isCellError(left)) return left
	if (isCellError(right)) return right
	if (!isRange(left) || !isRange(right)) return err('#VALUE!', 'The range operator : needs a reference on both sides.')
	if (left.sheetId !== right.sheetId) return err('#VALUE!', 'The range operator : needs both references on the same sheet.')
	const start = { row: Math.min(left.range.start.row, right.range.start.row), col: Math.min(left.range.start.col, right.range.start.col) }
	const end = { row: Math.max(left.range.end.row, right.range.end.row), col: Math.max(left.range.end.col, right.range.end.col) }
	return dynamic ? ctx.dynamicRange(left.sheetId, { start, end }) : ctx.range(left.sheetId, { start, end })
}

/** Whether a formula part calls a function whose reference is known only while calculating (OFFSET, INDIRECT). */
function readsDynamicReference(node: Node): boolean {
	switch (node.type) {
		case 'call':
			return functionDefinitions.get(node.name)?.dynamicReference === true || node.args.some(readsDynamicReference)
		case 'array':
			return node.rows.some((row) => row.some(readsDynamicReference))
		case 'unary':
		case 'percent':
			return readsDynamicReference(node.operand)
		case 'range':
		case 'binary':
			return readsDynamicReference(node.left) || readsDynamicReference(node.right)
		default:
			return false
	}
}

/** Calls a function by name, checking its argument count. */
function call(name: string, args: Node[], ctx: EvalContext): Value {
	const definition = functionDefinitions.get(name)
	if (!definition) return err('#NAME?', `Unknown function: '${name}'.`)
	if (args.length < definition.minArgs || args.length > definition.maxArgs) {
		return err('#N/A', `Wrong number of arguments to ${name}. Expected ${expectedCount(definition.minArgs, definition.maxArgs)} arguments, but got ${args.length} arguments.`)
	}
	if (definition.lazy) return definition.impl(args.map((arg) => () => evaluate(arg, ctx)), ctx)
	return definition.impl(
		args.map((arg) => evaluate(arg, ctx)),
		ctx
	)
}

/** "1", "between 1 and 3" or "at least 1", for argument-count messages. */
function expectedCount(min: number, max: number): string {
	if (min === max) return String(min)
	if (max === Number.POSITIVE_INFINITY) return `at least ${min}`
	return `between ${min} and ${max}`
}

/** `-value`; a rich value keeps its kind (`-1/3` stays exact, `-5 km` a quantity). */
function negate(value: Scalar): Scalar {
	if (isRich(value)) return operate('*', -1, value)
	const number = toNumber(value, 'UMINUS')
	if (isCellError(number)) return number
	return number === 0 ? 0 : -number
}

/** One operator applied to two values, Sheets style. Errors on the left win. */
export function binary(op: string, a: Scalar, b: Scalar): Scalar {
	if (isCellError(a)) return a
	if (isCellError(b)) return b
	if (op === '&') {
		const left = toText(a)
		const right = toText(b)
		if (isCellError(left)) return left
		if (isCellError(right)) return right
		return left + right
	}
	if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
		return eitherRich(a, b) ? compareRich(op, a, b) : compare(op, compareValues(a, b))
	}
	if (eitherRich(a, b) && isArithmeticOperator(op)) return operateRich(op, a, b)

	const name = operatorNames[op]
	const left = toNumber(a, name, 1)
	if (isCellError(left)) return left
	const right = toNumber(b, name, 2)
	if (isCellError(right)) return right
	switch (op) {
		case '+':
			return left + right
		case '-':
			return left - right
		case '*':
			return left * right
		case '/':
			return right === 0 ? err('#DIV/0!', 'Function DIVIDE parameter 2 cannot be zero.') : left / right
		case '^': {
			if (left === 0 && right < 0) return err('#DIV/0!', 'Function POW parameter 1 cannot be zero when parameter 2 is negative.')
			const value = left ** right
			return Number.isFinite(value) ? value : err('#NUM!', 'Function POW caused a number that is not real or too large.')
		}
	}
	return err('#ERROR!', `Unknown operator ${op}.`)
}

/*
	──────────────────────────────
	        Rich operands
	──────────────────────────────
	When either side is a rich value (an exact fraction, a complex number…), the value core does the
	work; the plain side is first read as a number by Sheets' rules, so `"5" + $third` works as
	`"5" + 1` does.
*/

/** An arithmetic operator with at least one rich operand, through `math/arithmetic.ts`. */
function operateRich(op: ArithmeticOperator, a: Scalar, b: Scalar): Scalar {
	const name = operatorNames[op] ?? op
	const left = isRich(a) ? a : toNumber(a, name, 1)
	if (isCellError(left)) return left
	const right = isRich(b) ? b : toNumber(b, name, 2)
	if (isCellError(right)) return right
	return operate(op, left, right)
}

/** A comparison with at least one rich operand: `=` and `<>` by equality, the others by order, which may refuse. */
function compareRich(op: string, a: Scalar, b: Scalar): Scalar {
	if (op === '=' || op === '<>') {
		const equal = equalValues(a, b)
		return isCellError(equal) ? equal : op === '=' ? equal : !equal
	}
	const order = compareRichValues(a, b)
	return isCellError(order) ? order : compare(op, order)
}

/** A comparison operator's answer from a comparison result. */
function compare(op: string, order: number): boolean {
	switch (op) {
		case '=':
			return order === 0
		case '<>':
			return order !== 0
		case '<':
			return order < 0
		case '>':
			return order > 0
		case '<=':
			return order <= 0
		default:
			return order >= 0
	}
}

/**
 * `{1,2;3,4}`: elements side by side within a row (they must be equally tall), rows stacked
 * (they must be equally wide). Elements may be arrays or ranges, as in `{A1:A3, B1:B3}`.
 */
function arrayLiteral(rows: Node[][], ctx: EvalContext): Value {
	const stacked: Matrix = []
	for (const row of rows) {
		const parts = row.map((element) => toMatrix(evaluate(element, ctx)))
		const height = parts[0].length
		if (parts.some((part) => part.length !== height)) {
			return err('#VALUE!', `Function ARRAY_ROW parameter 2 has mismatched row size. Expected: ${height}. Actual: ${parts.find((part) => part.length !== height)?.length}.`)
		}
		const joined = transposeMatrix(parts.flatMap(transposeMatrix))
		if (stacked.length > 0 && stacked[0].length !== joined[0].length) {
			return err('#VALUE!', `Function ARRAY_COL parameter 2 has mismatched column size. Expected: ${stacked[0].length}. Actual: ${joined[0].length}.`)
		}
		stacked.push(...joined)
	}
	return stacked
}
