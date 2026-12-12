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
	→ KEY: every function call, from a `=` formula or from note maths, goes through `callDefinition`,
	  which hands the arguments over as the function's calling convention asks (`definition.ts`).
*/

import { isArithmeticOperator, operate, type ArithmeticOperator } from '../../math/arithmetic'
import { compareValues as compareRichValues, equalValues } from '../../math/compare'
import { eitherRich, isRich } from '../../math/value'
import type { CellRange } from '../address'
import { isCellError, type CellError } from '../model'
import type { Binder, FunctionDefinition } from './functions/definition'
import { functionDefinitions } from './functions/registry'
import { childNodes, type Node } from './parse'
import { referenceRange } from './reference-text'
import {
	asArgument,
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
	/**
	 * Whether `$name` has no value at all at this place, so a function that reads trees (`call: 'nodes'`)
	 * takes it as an unknown (Math Q1). Absent: every `$name` is read through `variable`, so one assigned
	 * nowhere is its error there too.
	 */
	isUnknown?(name: string): boolean
	/**
	 * `note` while note maths calls a function (`ROUND($a, 2) =`), whose answer may be a rich value; absent
	 * in a `=` formula, Sheets' dialect, where a function's `sheetsForm` answers in Sheets' terms.
	 */
	readonly dialect?: 'note'
	/** Exact mode (inside EXACTLY): a function answers through its `exact` implementation where it has one. */
	readonly exact?: boolean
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
		case 'equation':
			return err('#VALUE!', 'An equation (==) can only be given to a function that solves it.')
		case 'value':
			return node.value
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			// Only note maths writes these; a formula that holds one was built by hand, not parsed.
			return err('#ERROR!', 'This notation is read only in note maths, not in formulas.')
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
	if (node.type === 'call' && functionDefinitions.get(node.name)?.dynamicReference === true) return true
	return childNodes(node).some(readsDynamicReference)
}

/** Calls a function by name in a formula. */
function call(name: string, args: Node[], ctx: EvalContext): Value {
	const definition = functionDefinitions.get(name)
	if (!definition) return err('#NAME?', `Unknown function: '${name}'.`)
	return callDefinition(definition, args, formulaBinder(ctx), ctx)
}

/** Each context's binder, made once: a formula with many calls shares it. */
const binders = new WeakMap<EvalContext, Binder>()

/** How a `=` formula works out a call's arguments: by Sheets' rules, in its context. */
function formulaBinder(ctx: EvalContext): Binder {
	let binder = binders.get(ctx)
	if (!binder) {
		binder = {
			variable: (name) => (ctx.isUnknown?.(name) ? undefined : ctx.variable(name)),
			value: (node) => evaluate(node, ctx),
			exactly: (node) => evaluate(node, inExactMode(ctx)),
			withUnknowns: (names) => formulaBinder(withUnknownNames(ctx, names))
		}
		binders.set(ctx, binder)
	}
	return binder
}

/**
 * The same context with `names` unknowns nothing assigns: what a function that binds them reads where they
 * are its own (`Binder.withUnknowns`). A proxy, as in `inExactMode`, so a context that is a class keeps its
 * methods' own fields.
 */
function withUnknownNames(ctx: EvalContext, names: readonly string[]): EvalContext {
	return new Proxy(ctx, {
		get(target, key) {
			if (key === 'isUnknown') return (name: string) => names.includes(name) || target.isUnknown?.(name) === true
			if (key === 'variable') {
				return (name: string) => (names.includes(name) ? err('#NAME?', `$${name} is the unknown of the function it is in, so it has no value here.`) : target.variable(name))
			}
			const member = Reflect.get(target, key, target)
			return typeof member === 'function' ? member.bind(target) : member
		}
	})
}

/**
 * The same context in exact mode (inside EXACTLY), so each function it calls answers through its `exact`
 * implementation. A proxy rather than a copy: a workbook's context may be a class whose methods read its own
 * fields, which a spread object would lose; each method is called on the original.
 */
function inExactMode(ctx: EvalContext): EvalContext {
	if (ctx.exact) return ctx
	return new Proxy(ctx, {
		get(target, key) {
			if (key === 'exact') return true
			const member = Reflect.get(target, key, target)
			return typeof member === 'function' ? member.bind(target) : member
		}
	})
}

/**
 * Calls a function with its argument trees, handing them over as its calling convention asks: values
 * worked out left to right, thunks, or the trees themselves with the binder. Note maths calls this too
 * (`variables/spreadsheet-functions.ts`), with a binder that works arguments out by note rules.
 * @param bind - works out an argument's value and a `$name`'s, in the caller's dialect
 * @returns the function's value, or `#N/A` naming the expected count when there are too few or too many arguments
 */
export function callDefinition(definition: FunctionDefinition, args: Node[], bind: Binder, ctx: EvalContext): Value {
	const { name, minArgs, maxArgs } = definition
	if (args.length < minArgs || args.length > maxArgs) {
		return err('#N/A', `Wrong number of arguments to ${name}. Expected ${expectedCount(minArgs, maxArgs)} arguments, but got ${args.length} arguments.`)
	}
	switch (definition.call) {
		case 'values': {
			const impl = (ctx.exact && definition.exact) || (ctx.dialect !== 'note' && definition.sheetsForm) || definition.impl
			// A list of solutions reaches every function as the array it is (`asArgument`).
			return impl(
				args.map((arg) => asArgument(bind.value(arg))),
				ctx
			)
		}
		case 'thunks':
			return definition.impl(
				args.map((arg) => () => bind.value(arg)),
				ctx
			)
		case 'nodes':
			return definition.impl(args, bind, ctx)
	}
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
	return stackArray(rows, (element) => evaluate(element, ctx))
}

/**
 * An array literal's value from its element trees (see `arrayLiteral`), each worked out by `valueOf` as it
 * is reached: a row that doesn't fit stops before the rows after it are worked out. Note maths' `{…}`
 * uses it with note rules, so both dialects stack alike.
 */
export function stackArray(rows: Node[][], valueOf: (element: Node) => Value): Value {
	const stacked: Matrix = []
	for (const row of rows) {
		const parts = row.map((element) => toMatrix(asArgument(valueOf(element))))
		const height = parts[0].length
		// An element that is one error, an answer still being worked out among them, has no size yet: it stands for the array.
		const failed = parts.find((part) => part.length === 1 && part[0].length === 1 && isCellError(part[0][0]))
		if (failed && parts.some((part) => part.length !== height)) return failed[0][0]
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
