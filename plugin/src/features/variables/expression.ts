import { bindingOf } from '../math/functions/formula-of'
import { derivativeNotation } from '../math/functions/ode-system'
import type { JobRef } from '../math/jobs'
import { chartNumber, plainForm } from '../math/coerce'
import { isInfinite } from '../math/infinity'
import { isRich } from '../math/value'
import { noteNumber, noteText } from '../math/value-text'
import { childNodes, type Node } from '../sheets/engine/parse'
import { isCellError, type CellError } from '../sheets/model'
import { braceTarget, isInlineCalculation, type BraceTarget, type InlineCalculation } from './brace'
import { noteTokens, readMaths, type MathsPlace } from './note-syntax/notations'
import type { ReferenceTarget } from './reference'
import { evaluateInNote, isFunction, readsTrees } from './spreadsheet-functions'

/**
 * A value, or why there isn't one. `from` is the note a value was read from, and
 * `property` the property it came from, so it can be shown in context (e.g. as an image).
 * An error with a `job` is an answer still being worked out (`math/jobs.ts`); `error` says so. An error's
 * `code` is its Sheets code (`#DIV/0!`, `#NAME?`…; rule 23), kept as it crosses into functions and cells.
 */
export type Result = { value: unknown; from?: string; property?: string } | { error: string; job?: JobRef; code?: CellError['error'] }

/** A result's pending job: set when the answer arrives later, null for a value or any other error. */
export const pendingJob = (result: Result): JobRef | null => ('error' in result && result.job) || null

/** What a spreadsheet note's cell gives until the note's text is read (`sheets/cells-service.ts`); a calculation with the cell fails with it. */
export const sheetLoading = 'Loading the spreadsheet…'

/** Whether a result becomes another one by itself: an answer being worked out (not one that gave up), or a spreadsheet being read. */
export const isArriving = (result: Result): boolean => 'error' in result && (result.job ? result.job.state === 'working' : result.error.includes(sheetLoading))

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

/**
 * The comparison operators, as in Sheets. `=` compares only inside brackets or arguments (`($a = 3)`), or after a
 * leading `=` (rule 7); a top-level ` = ` in a note asks for the answer.
 */
const comparisons = new Set(['=', '<', '<=', '>', '>=', '<>'])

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
 * Used to find calculations inside ordinary sentences. The tree is the spreadsheet engine's (see `note-syntax/`).
 * @param place - in a note (the default) or a spreadsheet's cell, which also reads cells and named ranges
 */
export function parseStrict(text: string, place: MathsPlace = 'note'): Node | null {
	if (looksLikeText.some((pattern) => pattern.test(text.trim()))) return null
	return readMaths(text, { readsTrees, place }).node
}

/**
 * Whether a node is a calculation (an operator, variable, reference, call or unit conversion), not just a
 * lone number, quantity, TRUE/FALSE, text, error value or other value: a lone value asks nothing (rule 24); an
 * array literal is one when an element is (`{$a, 2}`, not `{1, 2}`).
 */
export function isCalculation(node: Node): boolean {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
		case 'error':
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
 * An expression's value at a place in a note, by the one evaluator (`sheets/engine/evaluate.ts`): the same
 * rules as a cell's formula, a drawing's or a chart's (Tasks/One maths language).
 *
 * → NOTE: a lone `$variable` or `{{…}}` is the value the note holds as it is: a list stays the list it is, and
 * the note and property it came from (`from`, `property`) stay with it, so an image shows in place.
 */
export function evaluate(node: Node, resolver: Resolver): Result {
	if (node.type === 'variable') return resolver.variable(node.name)
	if (node.type === 'external') {
		const target = node.target ?? braceTarget(node.raw)
		return target ? resolveBrace(target, resolver) : { error: `Not a reference: {{${node.raw}}}`, code: '#REF!' }
	}
	return evaluateInNote(node, resolver)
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
	// Text is quoted, a `"` in it written `""` (rule 10), so the literal reads back with it as text.
	const element = (cell: unknown) => (typeof cell === 'string' ? `"${cell.replaceAll('"', '""')}"` : formatValue(cell))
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
