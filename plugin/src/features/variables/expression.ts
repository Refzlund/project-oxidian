import { isArithmeticOperator, operate } from '../math/arithmetic'
import { bindingOf } from '../math/functions/formula-of'
import { derivativeNotation } from '../math/functions/ode-system'
import type { JobRef } from '../math/jobs'
import { chartNumber, plainForm } from '../math/coerce'
import { infinityOf, isInfinite } from '../math/infinity'
import { eitherRich, isRich } from '../math/value'
import { noteNumber, noteText } from '../math/value-text'
import { binary as engineBinary } from '../sheets/engine/evaluate'
import { childNodes, type Node } from '../sheets/engine/parse'
import type { Scalar } from '../sheets/engine/values'
import { isCellError } from '../sheets/model'
import { braceTarget, isInlineCalculation, type BraceTarget, type InlineCalculation } from './brace'
import type { NotationNode } from './note-syntax/grammar'
import { noteEvaluator, noteTokens, parseNoteMaths } from './note-syntax/notations'
import type { ReferenceTarget } from './reference'
import { callFunction, elementwise, isFunction, noteArray, readsTrees } from './spreadsheet-functions'

/**
 * A value, or why there isn't one. `from` is the note a value was read from, and
 * `property` the property it came from, so it can be shown in context (e.g. as an image).
 * An error with a `job` is an answer still being worked out (`math/jobs.ts`); `error` says so.
 */
export type Result = { value: unknown; from?: string; property?: string } | { error: string; job?: JobRef }

/** A result's pending job: set when the answer arrives later, null for a value or any other error. */
export const pendingJob = (result: Result): JobRef | null => ('error' in result && result.job) || null

export interface Resolver {
	/** A variable of the note being evaluated, as of this point in the note. */
	variable(name: string): Result
	/** A `{{...}}` reference used inside an expression. */
	reference(target: ReferenceTarget): Result
	/**
	 * A `{{=…}}` formula or `{{$x = …}}` assignment used inside an expression, worked out at the
	 * expression's place. Without it (a resolver that has no place in a note), one is an error.
	 */
	calculation?(target: InlineCalculation): Result
	/**
	 * Whether `$name` has a value here (an error counts as one). A function that reads trees (SIMPLIFY,
	 * SOLVE) takes a `$name` without one as an unknown (Math Q1). Without it, every name counts as assigned.
	 */
	isAssigned?(name: string): boolean
	/**
	 * Exact mode: the calculation is inside EXACTLY, so the functions it calls answer through their `exact`
	 * implementations (`math/functions/exact-impls.ts`). Absent: they answer as usual.
	 */
	readonly exact?: boolean
}

/** Values that parse as maths but are meant as text: dates (2026-12-08, 08/12/2026) and numbers with leading zeros (01234). */
const looksLikeText = [/^\d{4}-\d{1,2}-\d{1,2}$/, /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/, /^0\d+$/]

/** The comparison operators, as in Sheets (`=` is not one here: in a note it asks for the answer). */
const comparisons = new Set(['<', '<=', '>', '>=', '<>'])

/**
 * Whether text is made only of note maths' pieces (numbers, variables, references, quoted text, TRUE and
 * FALSE, function names with their `(`, operators and brackets), in any order: maths being typed, such as
 * `$a +` or `SUM(`, passes; LaTeX (`f(x)`, `\mathbb{R}`) and words don't.
 */
export function readsAsNoteMaths(text: string): boolean {
	return noteTokens(text) !== null
}

/**
 * Parses an assignment's right-hand side. Anything that isn't a valid expression
 * (e.g. `Arthur`, `Hello world`) is plain text.
 */
export function parseExpression(text: string): Node {
	return parseStrict(text) ?? { type: 'string', value: text.trim(), start: 0, end: text.length }
}

/**
 * Parses text that must be maths: returns null for anything else (words, dates, `01234`).
 * Used to find calculations inside ordinary sentences. The tree is the spreadsheet engine's, with note
 * maths' own `%` as op `mod` (see `note-syntax/`).
 */
export function parseStrict(text: string): Node | null {
	if (looksLikeText.some((pattern) => pattern.test(text.trim()))) return null
	return parseNoteMaths(text, readsTrees)
}

/**
 * Whether a node is a calculation (an operator, variable, reference, call or unit conversion), not just a
 * lone number, quantity, TRUE/FALSE, text or value; an array literal is one when an element is (`{$a, 2}`,
 * not `{1, 2}`).
 */
export function isCalculation(node: Node): boolean {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
		case 'value':
			return false
		case 'array':
			return node.rows.some((row) => row.some(isCalculation))
		// A lone quantity (`5 km`) is a value, as a lone number is: "I ran 5 km =" asks for nothing.
		case 'unit':
			return isCalculation(node.operand)
		default:
			return true
	}
}

/**
 * Whether an expression compares anywhere outside a function's arguments (`$a < 3`, `($a <> $b) + 1`).
 * Such an expression is TRUE or FALSE, never one side of an equation to solve.
 */
export function hasComparison(node: Node): boolean {
	switch (node.type) {
		case 'binary':
			return comparisons.has(node.op) || hasComparison(node.left) || hasComparison(node.right)
		case 'unary':
			return hasComparison(node.operand)
		default:
			return false
	}
}

/**
 * Whether an expression calls a function that doesn't exist (`Smith(2020)`): in a sentence, that is prose. A
 * `D(…)` in the equations of ODE or DSOLVE is notation they read, not a call (`derivativeNotation`).
 */
export function callsUnknownFunction(node: Node): boolean {
	return callsUnknown(node, false)
}

/** `callsUnknownFunction`, inside equations that write derivatives as `D(…)` when `inEquations` holds. */
function callsUnknown(node: Node, inEquations: boolean): boolean {
	if (node.type !== 'call') return childNodes(node).some((child) => callsUnknown(child, inEquations))
	if (!isFunction(node.name) && !(inEquations && node.name === 'D')) return true
	const equations = derivativeNotation.get(node.name)
	return node.args.some((arg, index) => callsUnknown(arg, inEquations || index === equations))
}

/**
 * @description The variables an expression reads from outside it (`variablesOf`), leaving out the names a function
 * binds of its own where they are its own (`formula-of.ts` `bindingOf`): in `INTEGRAL($t^2, $t, 0, $a)` only
 * `$a`, in `ODE(-$k * $y, $y, $t, 0, 1, $T)` `$k` and `$T`.
 * @param bound - the names an enclosing call binds here
 */
export function freeVariablesOf(node: Node, isOwn: (target: ReferenceTarget) => boolean, into = new Set<string>(), bound: ReadonlySet<string> = new Set()): Set<string> {
	if (node.type === 'variable') {
		if (!bound.has(node.name)) into.add(node.name)
		return into
	}
	const binding = node.type === 'call' ? bindingOf(node) : null
	if (!binding) {
		if (node.type === 'external') return variablesOf(node, isOwn, into)
		for (const child of childNodes(node)) freeVariablesOf(child, isOwn, into, bound)
		return into
	}
	const inner = new Set([...bound, ...binding.own])
	;(node as Node & { type: 'call' }).args.forEach((arg, i) => {
		// The names themselves are no reads; where they are the call's own they aren't the caller's.
		if (binding.names(i)) return
		freeVariablesOf(arg, isOwn, into, binding.scoped(i) ? inner : bound)
	})
	return into
}

/** The variables an expression reads: `$x`, and `{{$x}}` / `{{ThisNote$x}}` references for which `isOwn` is true. */
export function variablesOf(node: Node, isOwn: (target: ReferenceTarget) => boolean, into = new Set<string>()): Set<string> {
	if (node.type === 'variable') into.add(node.name)
	else if (node.type === 'external') {
		if (node.target?.kind === 'variable' && isOwn(node.target)) into.add(node.target.name)
	} else for (const child of childNodes(node)) variablesOf(child, isOwn, into)
	return into
}

/**
 * An expression's value by note rules (`%` is the remainder, `+` joins text); functions run in the
 * spreadsheet engine, which hands each its arguments as it asks (values, thunks or trees).
 */
export function evaluate(node: Node, resolver: Resolver): Result {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
			return { value: node.value }
		case 'value':
			// `∞` stands only in a comparison (`comparedWithInfinity`); anywhere else it is no number to work with.
			return isInfinite(node.value) ? { error: infinityHasNoArithmetic } : { value: node.value }
		case 'variable':
			return resolver.variable(node.name)
		case 'external': {
			const target = node.target ?? braceTarget(node.raw)
			return target ? resolveBrace(target, resolver) : { error: `Not a reference: {{${node.raw}}}` }
		}
		case 'call':
			return callFunction(node.name, node.args, resolver)
		case 'array':
			return noteArray(node.rows, resolver)
		case 'equation':
			return { error: 'An equation (==) can only be given to a function that solves it, such as SOLVE' }
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert': {
			const operand = evaluate(node.operand, resolver)
			if ('error' in operand) return operand
			const evaluator = noteEvaluator(node)
			return evaluator ? evaluator.value(operand.value, node) : { error: `Note maths can't work out ${notationName(node)} yet` }
		}
		case 'error':
		case 'reference':
		case 'name':
		case 'range':
		case 'percent':
		case 'empty':
			// Formula notation the note parser never makes (a cell, a named range, `50%`).
			return { error: 'Not note maths' }
		case 'unary': {
			const operand = evaluate(node.operand, resolver)
			if ('error' in operand) return operand
			if (Array.isArray(operand.value)) return elementwise([operand.value], ([value]) => unaryValue(node.op, value))
			return unaryValue(node.op, operand.value)
		}
		case 'binary': {
			const withInfinity = comparisons.has(node.op) ? comparedWithInfinity(node.op, node.left, node.right, resolver) : null
			if (withInfinity) return withInfinity
			const left = evaluate(node.left, resolver)
			if ('error' in left) return left
			const right = evaluate(node.right, resolver)
			if ('error' in right) return right
			// Arithmetic on a list or array works element by element, as in Sheets (`{1, 2} + 1` is `{2, 3}`;
			// Math Q8), never on the text of the whole list: `{1, 2} + 1` once joined into `1, 21`. Two cases
			// keep what they meant before F4, as only a wrong old answer may change (Math Q10): with text on
			// either side, `+` joins the whole list as text (`"Scores: " + $list` is `Scores: 1, 2, 3`) and any
			// other operator is the error it was; and a comparison is an error, as a list has no order.
			if (elementByElement(node.op, left.value, right.value)) {
				return elementwise([left.value, right.value], ([a, b]) => binaryValue(node.op, a, b))
			}
			return binaryValue(node.op, left.value, right.value)
		}
	}
}

/**
 * Whether a binary operator works on its operands element by element: one is a list or array, neither is
 * text, and the operator is arithmetic, not a comparison. A list's own text elements still join in their
 * place (`{1, "a"} + 1` is `2, a1`), as `+` joins a text and a number.
 */
function elementByElement(op: string, left: unknown, right: unknown): boolean {
	if (comparisons.has(op) || typeof left === 'string' || typeof right === 'string') return false
	return Array.isArray(left) || Array.isArray(right)
}

/** `-value` or `+value` by note rules, for one value (`elementwise` hands over a list's elements one by one). */
function unaryValue(op: '-' | '+', value: unknown): Result {
	if (isInfinite(value)) return { value: op === '-' ? -value : value }
	if (isRich(value)) return op === '-' ? richResult(operate('*', -1, value)) : { value }
	const n = arithmeticNumber(value)
	if (n === null) return { error: `Not a number: ${formatValue(value)}` }
	return { value: op === '-' ? -n : n }
}

/** A binary operator by note rules (`%` the remainder, `+` joining text), for one value on each side. */
function binaryValue(nodeOp: string, left: unknown, right: unknown): Result {
	if (comparisons.has(nodeOp)) return compareValues(nodeOp, left, right)
	if (isInfinite(left) || isInfinite(right)) return { error: infinityHasNoArithmetic }
	// The value core and the messages call the remainder by its symbol.
	const op = nodeOp === 'mod' ? '%' : nodeOp
	if (eitherRich(left, right)) return richBinary(op, left, right)

	const a = arithmeticNumber(left)
	const b = arithmeticNumber(right)
	if (op === '+' && (a === null || b === null)) return { value: formatValue(left) + formatValue(right) }
	if (a === null) return { error: `Not a number: ${formatValue(left)}` }
	if (b === null) return { error: `Not a number: ${formatValue(right)}` }
	if ((op === '/' || op === '%') && b === 0) return { error: 'Division by zero' }
	const value = arithmetic(op, a, b)
	if (value === null) return { error: `Unknown operator ${op}` }
	return Number.isFinite(value) ? { value } : { error: 'Not a finite number' }
}

/**
 * Why ∞ has no answer outside a comparison. Without it, `∞ + 1` joined the two as text, as `+` does with any
 * value that isn't a number, and `SUM(∞, -∞)` answered NaN.
 */
const infinityHasNoArithmetic = '∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'

/**
 * A comparison with `∞` on a side (`$x < ∞`, `-∞ <= $d`), or null when neither side is one. The other side is
 * compared by the number it stands for, so a quantity compares by its amount and a date by its serial; text,
 * TRUE/FALSE and lists have no place beside ∞.
 */
function comparedWithInfinity(op: string, leftNode: Node, rightNode: Node, resolver: Resolver): Result | null {
	const infinite = [infinityOf(leftNode), infinityOf(rightNode)]
	if (infinite[0] === null && infinite[1] === null) return null
	const sides: number[] = []
	for (const [i, node] of [leftNode, rightNode].entries()) {
		const known = infinite[i]
		if (known !== null) {
			sides.push(known)
			continue
		}
		const result = evaluate(node, resolver)
		if ('error' in result) return result
		const number = typeof result.value === 'boolean' ? null : toNumber(result.value)
		if (number === null) return { error: `∞ compares only with a number: ${formatValue(result.value)}` }
		sides.push(number)
	}
	const [a, b] = sides
	const answers: Record<string, boolean> = { '<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b, '<>': a !== b }
	return { value: answers[op] }
}

/** A note-only node's notation, for the message when no notation works it out: `the postfix !`, `units`. */
function notationName(node: NotationNode): string {
	switch (node.type) {
		case 'prefix':
		case 'postfix':
			return `the ${node.type} ${node.op}`
		case 'unit':
			return 'units'
		case 'convert':
			return 'unit conversion'
	}
}

/** A value as arithmetic reads it: a number (see `toNumber`), or TRUE and FALSE as 1 and 0, as in Sheets. */
function arithmeticNumber(value: unknown): number | null {
	return typeof value === 'boolean' ? Number(value) : toNumber(value)
}

/**
 * A comparison's answer, TRUE or FALSE, by Sheets' rules (`compareValues` in the spreadsheet engine): text
 * compares without regard to case, and numbers come before text, and text before TRUE and FALSE. As
 * everywhere in note maths, text that is exactly a number counts as that number (a property `"5"`).
 * A list or a range has no order: comparing one is an error. A rich value goes to the engine as it is, which
 * may refuse (complex numbers have no order).
 */
function compareValues(op: string, left: unknown, right: unknown): Result {
	const list = [left, right].find((value) => typeof value === 'object' && value !== null && !isRich(value))
	if (list !== undefined) return { error: `Can't compare ${formatValue(list)}` }
	const scalar = (value: unknown): Scalar => {
		if (isRich(value)) return value
		if (typeof value === 'string') return toNumber(value) ?? value
		return typeof value === 'number' || typeof value === 'boolean' ? value : null
	}
	const value = engineBinary(op, scalar(left), scalar(right))
	if (typeof value === 'boolean') return { value }
	return isCellError(value) ? richResult(value) : { error: `Unknown operator ${op}` }
}

/*
	──────────────────────────────
	        Rich operands
	──────────────────────────────
	An operator with a rich value on either side (an exact fraction, a complex number…) is worked out by
	the value core (`math/arithmetic.ts`). The plain side is read by note rules first, so `+` still
	joins text: `"Total: " + $third` is `Total: 1/3`.
*/

/** A binary operator with at least one rich operand, by note rules. */
function richBinary(op: string, left: unknown, right: unknown): Result {
	const a = isRich(left) ? left : arithmeticNumber(left)
	const b = isRich(right) ? right : arithmeticNumber(right)
	if (op === '+' && (a === null || b === null)) return { value: formatValue(left) + formatValue(right) }
	if (a === null) return { error: `Not a number: ${formatValue(left)}` }
	if (b === null) return { error: `Not a number: ${formatValue(right)}` }
	if (!isArithmeticOperator(op)) return { error: `Unknown operator ${op}` }
	return richResult(operate(op, a, b))
}

/**
 * The value core's answer as a note result: a value, or an error with its reason. Division by zero keeps the
 * note's own wording, which `spreadsheet-functions.ts` turns back into `#DIV/0!`.
 */
function richResult(value: Scalar): Result {
	if (!isCellError(value)) return { value }
	if (value.error === '#DIV/0!') return { error: 'Division by zero' }
	return { error: value.message ?? value.error }
}

function arithmetic(op: string, a: number, b: number): number | null {
	switch (op) {
		case '+':
			return a + b
		case '-':
			return a - b
		case '*':
			return a * b
		case '/':
			return a / b
		case '%':
			return a % b
		case '^':
			return a ** b
	}
	return null
}

/**
 * Numbers, and text that is exactly a number, count as numbers. A rich value counts as the number it stands
 * for where one is read plainly (an exact value's float, a quantity's amount, a date's serial; `math/coerce.ts`).
 */
export function toNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value === 'string' && /^\s*[-+]?(\d+(\.\d+)?|\.\d+)([eE][-+]?\d+)?\s*$/.test(value)) return Number(value)
	if (isRich(value)) return chartNumber(value)
	return null
}

/**
 * How a value is shown in a note. Rounds away floating-point noise (0.1 + 0.2 → 0.3), writes TRUE and
 * FALSE as Sheets does, so `{{$done}}` and the answer to `$done =` read the same, and shows a rich value in its
 * note form (`1/3`, `5 + 1i`; `math/value-text.ts`), and ∞ as `∞`, so it reads back.
 */
export function formatValue(value: unknown): string {
	if (value === null || value === undefined) return ''
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
	if (isInfinite(value)) return value > 0 ? '∞' : '-∞'
	if (typeof value === 'number') return noteNumber(value)
	if (Array.isArray(value)) return value.map(formatValue).join(', ')
	if (isCellError(value)) return value.error
	if (isRich(value)) return noteText(value)
	if (typeof value === 'object') return JSON.stringify(value)
	return String(value)
}

/**
 * How a value shows as a calculation's answer (after its `=`, in a note or a drawing): as `formatValue` shows it,
 * except a matrix of more than one row and more than one column, which shows as the array literal that reads back
 * as the same matrix (`{1, 2; 3, 4}`), as flattening it into `1, 2, 3, 4` loses its shape. A list, one row or one
 * column, keeps its familiar `1, 2, 3` (Math Q10: an answer changes only where the old one was wrong), and so
 * does a list of lists of different lengths, which no literal can hold.
 * @example formatAnswer([[1, 2], [3, 4]]) // '{1, 2; 3, 4}'
 */
export function formatAnswer(value: unknown): string {
	const isGrid = Array.isArray(value) && value.length > 1 && value.every((row) => Array.isArray(row) && row.length > 1 && row.length === value[0].length)
	if (!isGrid) return formatValue(value)
	const rows = value as unknown[][]
	// Text is quoted (its `"` and `\` escaped, as note maths reads them) so the literal reads back with it as text.
	const element = (cell: unknown) => (typeof cell === 'string' ? `"${cell.replace(/["\\]/g, '\\$&')}"` : formatValue(cell))
	return `{${rows.map((row) => row.map(element).join(', ')).join('; ')}}`
}

/**
 * The value stored in frontmatter: numbers as numbers (rounded like `formatValue`), error cells as their
 * error text (`#DIV/0!`, as a property can't hold an error), lists item by item, a rich value as its plain
 * form (1/3 as 0.333333333333, `5 km` as 5; `math/coerce.ts` `plainForm`), everything else as is.
 */
export function storedValue(value: unknown): unknown {
	if (typeof value === 'number' && Number.isFinite(value)) return Number(value.toPrecision(12))
	if (isCellError(value)) return value.error
	if (Array.isArray(value)) return value.map(storedValue)
	if (isRich(value)) return storedValue(plainForm(value))
	return value
}

/** A `{{…}}`'s value through `resolver`: a reference's, or a calculation's where the resolver can work one out. */
export function resolveBrace(target: BraceTarget, resolver: Resolver): Result {
	if (!isInlineCalculation(target)) return resolver.reference(target)
	return resolver.calculation?.(target) ?? { error: 'A {{…}} calculation can only be worked out in a note' }
}
