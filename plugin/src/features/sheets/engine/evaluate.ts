/*
	──────────────────────────────
	       The one evaluator
	──────────────────────────────
	Walks a syntax tree to a value: every place that reads maths works it out here (a note's calculation, a
	formula, an assignment, `{{…}}`, a cell, a drawing, a plot, a chart; Tasks/One maths language). Google
	Sheets' coercion and error rules are the base; cells, sheets, names and outside values come from an
	`EvalContext`, so the same evaluator runs inside a workbook and at a place in a note
	(`variables/spreadsheet-functions.ts` `noteContext`).

	→ KEY: operators and per-cell functions work on arrays cell by cell (`=A1:A3*2` gives three
	  values), as if every formula were wrapped in Sheets' ARRAYFORMULA; comparisons too (rule 19).
	→ KEY: `+` also joins text, where Sheets would give an error (rule 6): text Sheets reads as a number
	  is added (`"" + 1` is 1, `"$5" + 1` is 6), and other text joins as `&` joins (`"a" + 1` is a1).
	→ KEY: ∞ is a bound, never a number to work with: it compares (`$x < ∞`), and arithmetic with it is an
	  error (`math/infinity.ts`).
	→ KEY: an error is one of Sheets' codes with a plain reason (rule 23), and keeps its code through
	  functions: `ERROR.TYPE(2^1024)` is 6 (#NUM!) wherever it is written.
	→ NOTE: errors propagate left to right: in `=1/0 + #N/A` the `#DIV/0!` wins.
	→ KEY: every function call goes through `callDefinition`, which hands the arguments over as the
	  function's calling convention asks (`definition.ts`).
*/

import { isArithmeticOperator, operate, type ArithmeticOperator } from '../../math/arithmetic'
import { chartNumber } from '../../math/coerce'
import { compareValues as compareRichValues, equalValues } from '../../math/compare'
import { infinityOf, isInfinite } from '../../math/infinity'
import { dateValue, eitherRich, isRich } from '../../math/value'
import { dateRefused, holdsDate } from '../../variables/note-syntax/percentages'
import { notationValue } from '../../variables/value-crossing'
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
	isMulti,
	isRange,
	mapScalars,
	textToNumber,
	toMatrix,
	toNumber,
	toScalar,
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
	/** Exact mode (inside EXACTLY): a function answers through its `exact` implementation where it has one. */
	readonly exact?: boolean
	/**
	 * The value of maths written in a formula (a `maths` node, `=$\frac12$*2`), worked out as typed maths in a cell
	 * is but reading this context's `$variables` (`typed-maths.ts` `formulaMathsValue`). Absent outside a workbook (a note draws its `$…$` as maths and
	 * calculates it its own way), where such a node is an error saying so.
	 * → NOTE: a method of the context rather than an import here: importing `typed-maths.ts` into this module closed
	 *   an import cycle that loaded `variables/query.ts` before a binding it reads at load time (`readsTrees`).
	 */
	maths?(latex: string): Value
}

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
			// `e` and `π` with no named range of that name are the constants (rule 8).
			return ctx.namedRange(node.name) ?? namedConstant(node, ctx) ?? err('#NAME?', `Unknown range name: '${node.name}'.`)
		case 'variable':
			return ctx.variable(node.name)
		case 'external':
			return ctx.reference(node.raw)
		case 'call':
			// A spreadsheet's named range called `π` or `e` wins over the constant written so (rule 8).
			return (node.symbol !== undefined && ctx.namedRange(node.symbol)) || call(node.name, node.args, ctx)
		case 'array':
			return arrayLiteral(node.rows, ctx)
		case 'unary': {
			const operand = evaluate(node.operand, ctx)
			if (node.op === '+') return operand
			return mapScalars([operand], ([value]) => negate(value))
		}
		case 'percent':
			return mapScalars([evaluate(node.operand, ctx)], ([value]) => percentOf(value))
		case 'range': {
			const dynamic = readsDynamicReference(node.left) || readsDynamicReference(node.right)
			return rangeBetween(evaluate(node.left, ctx), evaluate(node.right, ctx), ctx, dynamic)
		}
		case 'binary': {
			const withInfinity = isComparison(node.op) ? comparedWithInfinity(node.op, node.left, node.right, ctx) : null
			if (withInfinity !== null) return withInfinity
			const left = evaluate(node.left, ctx)
			const right = evaluate(node.right, ctx)
			return mapScalars([left, right], ([a, b]) => binary(node.op, a, b))
		}
		case 'equation':
			return err('#VALUE!', 'An equation (==) can only be given to a function that solves it, such as SOLVE')
		case 'value':
			// `∞` stands only in a comparison (`comparedWithInfinity`) or as a bound a function reads from its tree
			// (`infinityArgument`); anywhere else it is no number to work with.
			return isInfinite(node.value) ? err('#VALUE!', infinityHasNoArithmetic) : node.value
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return notationValue(node, evaluate(node.operand, ctx))
		case 'maths':
			return ctx.maths ? ctx.maths(node.latex) : err('#VALUE!', mathsOnlyInCells)
	}
}

/** Why maths written in a formula has no value outside a spreadsheet's cells (`EvalContext.maths`). */
const mathsOnlyInCells = 'Maths between $ signs is worked out in a spreadsheet cell only'

/**
 * Why ∞ has no answer outside a comparison. Without it, `∞ + 1` would join the two as text, as `+` does with
 * text, and `SUM(∞, -∞)` would answer NaN.
 */
const infinityHasNoArithmetic = '∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'

/** Whether an operator compares. */
const isComparison = (op: string) => op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>='

/** The constant a bare `e`, `π` or `pi` (any case) is where no named range has that name; undefined for any other name. */
function namedConstant(node: Extract<Node, { type: 'name' }>, ctx: EvalContext): Value | undefined {
	if (node.name === 'e') return call('EXP', [{ type: 'number', value: 1, start: node.start, end: node.end }], ctx)
	if (node.name === 'π' || node.name.toLowerCase() === 'pi') return call('PI', [], ctx)
	return undefined
}

/** `value%`: a hundredth of it, element by element; a percentage of a date is refused (`percentages.ts`). */
function percentOf(value: Scalar): Scalar {
	if (holdsDate(value)) return err('#VALUE!', dateRefused)
	if (isRich(value)) return operate('/', value, 100)
	const number = operandNumber(value)
	return isCellError(number) ? number : number / 100
}

/** A value as words in a message: a list's elements one after another (`1, 4, 9`), as a note shows a list. */
function writtenOut(value: Value): string {
	const elements = isMulti(value) ? toMatrix(value).flat() : [toScalar(value)]
	return elements.map((element) => String(toText(element))).join(', ')
}

/**
 * A comparison with `∞` written on a side (`$x < ∞`, `-∞ <= $d`), or null when neither side is one. The other
 * side is compared by the number it stands for, so a quantity compares by its amount and a date by its serial;
 * text, TRUE/FALSE and lists have no place beside ∞.
 */
function comparedWithInfinity(op: string, leftNode: Node, rightNode: Node, ctx: EvalContext): Value | null {
	const infinite = [infinityOf(leftNode), infinityOf(rightNode)]
	if (infinite[0] === null && infinite[1] === null) return null
	const sides: number[] = []
	for (const [i, node] of [leftNode, rightNode].entries()) {
		const known = infinite[i]
		if (known !== null) {
			sides.push(known)
			continue
		}
		const value = evaluate(node, ctx)
		if (isCellError(value)) return value
		const scalar = isMulti(value) ? null : toScalar(value)
		if (isCellError(scalar)) return scalar
		const number = scalar === null || typeof scalar === 'boolean' ? null : typeof scalar === 'number' ? scalar : isRich(scalar) ? chartNumber(scalar) : textToNumber(scalar)
		if (number === null || Number.isNaN(number)) return err('#VALUE!', `∞ compares only with a number: ${writtenOut(value)}`)
		sides.push(number)
	}
	return compare(op, sides[0] === sides[1] ? 0 : sides[0] < sides[1] ? -1 : 1)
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

/** How a call's arguments are worked out, in a note, a formula or a cell alike: by the one evaluator, in its context. */
function formulaBinder(ctx: EvalContext): Binder {
	let binder = binders.get(ctx)
	if (!binder) {
		binder = {
			variable: (name) => (ctx.isUnknown?.(name) ? undefined : ctx.variable(name)),
			value: (node) => evaluate(node, ctx),
			exactly: (node) => evaluate(node, inExactMode(ctx)),
			decimally: (node) => evaluate(node, outsideExactMode(ctx)),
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
	return ctx.exact ? ctx : withExact(ctx, true)
}

/** The same context outside exact mode (`Binder.decimally`), even inside EXACTLY; as it is where it already is. */
function outsideExactMode(ctx: EvalContext): EvalContext {
	return ctx.exact ? withExact(ctx, false) : ctx
}

/** A proxy of a context whose `exact` is `exact`, its methods called on the original (see `inExactMode`). */
function withExact(ctx: EvalContext, exact: boolean): EvalContext {
	return new Proxy(ctx, {
		get(target, key) {
			if (key === 'exact') return exact
			const member = Reflect.get(target, key, target)
			return typeof member === 'function' ? member.bind(target) : member
		}
	})
}

/**
 * Calls a function with its argument trees, handing them over as its calling convention asks: values
 * worked out left to right, thunks, or the trees themselves with the binder.
 * @param bind - works out an argument's value and a `$name`'s, in the call's context
 * @returns the function's value, or `#N/A` naming the expected count when there are too few or too many arguments
 */
export function callDefinition(definition: FunctionDefinition, args: Node[], bind: Binder, ctx: EvalContext): Value {
	const { name, minArgs, maxArgs } = definition
	if (args.length < minArgs || args.length > maxArgs) {
		return err('#N/A', `Wrong number of arguments to ${name}. Expected ${expectedCount(minArgs, maxArgs)} arguments, but got ${args.length} arguments.`)
	}
	switch (definition.call) {
		case 'values': {
			const impl = (ctx.exact && definition.exact) || definition.impl
			// A list of solutions reaches every function as the array it is (`asArgument`).
			return asDate(
				name,
				impl(
					args.map((arg) => asArgument(bind.value(arg))),
					ctx
				)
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

/**
 * The functions whose answer is a date (as a Sheets serial), and which part of one: they answer a date
 * everywhere (rule 20), so `TODAY() =` shows 2026-12-12, `2026-12-24 - TODAY()` is the days between, and a cell
 * shows it in its date format. A date calculates as its serial does (`DATE(2026, 12, 24) + 1` is the next day).
 */
const dateFunctions: Readonly<Record<string, 'date' | 'datetime'>> = {
	TODAY: 'date',
	NOW: 'datetime',
	DATE: 'date',
	DATEVALUE: 'date',
	EDATE: 'date',
	EOMONTH: 'date',
	WORKDAY: 'date',
	'WORKDAY.INTL': 'date'
}

/** A date function's serial answer as a date value, element by element; any other answer as it is. */
function asDate(name: string, value: Value): Value {
	const part = dateFunctions[name]
	if (!part) return value
	return mapScalars([value], ([serial]) => (typeof serial === 'number' && Number.isFinite(serial) ? dateValue(serial, part) : serial))
}

/** "1", "between 1 and 3" or "at least 1", for argument-count messages. */
function expectedCount(min: number, max: number): string {
	if (min === max) return String(min)
	if (max === Number.POSITIVE_INFINITY) return `at least ${min}`
	return `between ${min} and ${max}`
}

/** `-value`; a rich value keeps its kind (`-1/3` stays exact, `-5 km` a quantity), and ∞ is -∞. */
function negate(value: Scalar): Scalar {
	if (isInfinite(value)) return -value
	if (isRich(value)) return operate('*', -1, value)
	const number = operandNumber(value)
	if (isCellError(number)) return number
	return number === 0 ? 0 : -number
}

/**
 * A plain operand as an operator reads it: as Sheets reads it (`"5"`, `"$5"`, `"50%"` and `""` are numbers,
 * TRUE and FALSE 1 and 0, a blank 0), with a plain reason for text that is no number.
 */
function operandNumber(value: Scalar): number | CellError {
	if (typeof value !== 'string') return toNumber(value)
	return textToNumber(value) ?? err('#VALUE!', `Not a number: ${value}`)
}

/** Whether `+` joins its operands as text (rule 6): a side is text Sheets reads as no number, where Sheets errs. */
const joinsText = (a: Scalar, b: Scalar) => (typeof a === 'string' && textToNumber(a) === null) || (typeof b === 'string' && textToNumber(b) === null)

/** One operator applied to two values. Errors on the left win. */
export function binary(op: string, a: Scalar, b: Scalar): Scalar {
	if (isCellError(a)) return a
	if (isCellError(b)) return b
	if (op === '&' || (op === '+' && joinsText(a, b) && !isInfinite(a) && !isInfinite(b))) {
		const left = toText(a)
		const right = toText(b)
		if (isCellError(left)) return left
		if (isCellError(right)) return right
		return left + right
	}
	if (isComparison(op)) return eitherRich(a, b) ? compareRich(op, a, b) : compare(op, compareValues(a, b))
	if (isInfinite(a) || isInfinite(b)) return err('#VALUE!', infinityHasNoArithmetic)
	if (eitherRich(a, b) && isArithmeticOperator(op)) return operateRich(op, a, b)

	const left = operandNumber(a)
	if (isCellError(left)) return left
	const right = operandNumber(b)
	if (isCellError(right)) return right
	const value = arithmetic(op, left, right)
	if (isCellError(value) || Number.isFinite(value)) return value
	return err('#NUM!', 'Not a finite number')
}

/** Arithmetic on two plain numbers; division by zero (and zero to a negative power) is `#DIV/0!`. */
function arithmetic(op: string, left: number, right: number): number | CellError {
	switch (op) {
		case '+':
			return left + right
		case '-':
			return left - right
		case '*':
			return left * right
		case '/':
			return right === 0 ? err('#DIV/0!', 'Division by zero') : left / right
		case '^':
			return left === 0 && right < 0 ? err('#DIV/0!', 'Division by zero') : left ** right
	}
	return err('#ERROR!', `Unknown operator ${op}`)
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
	const left = isRich(a) ? a : operandNumber(a)
	if (isCellError(left)) return left
	const right = isRich(b) ? b : operandNumber(b)
	if (isCellError(right)) return right
	const value = operate(op, left, right)
	// (The value core names the function; an operator's division by zero says so plainly, as the plain path does.)
	return isCellError(value) && value.error === '#DIV/0!' ? err('#DIV/0!', 'Division by zero') : value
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
 * is reached: a row that doesn't fit stops before the rows after it are worked out.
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
