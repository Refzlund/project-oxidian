/*
	──────────────────────────────
	   Maths at a place in a note
	──────────────────────────────
	Works a note's maths out with the one evaluator (`sheets/engine/evaluate.ts`; Tasks/One maths language):
	calculations (`$total * 2 =`), formulas (`=SUM(1, 2)`), assignments, `{{…}}` and the function calls in any
	of them, all by the same rules. A note is just a place with no cells: its `$variables` and
	`{{references}}` come from the note's resolver, as of the maths' place in the note.

	→ KEY: a leading `=` changes nothing but one thing (rule 7): a top-level `=` compares after it (`=$a=3`),
	  where without it the `=` asks for the answer, assigns, or makes an equation to solve.
	→ KEY: a function gets its arguments through `callDefinition` (the engine's one call path): as values,
	  thunks or trees, as the function asks. A `$x` nothing assigns is an unknown to a function that reads
	  trees (Math Q1).
	→ KEY: a calculation that met a pending answer at all (asked a job, or read a pending value) is pending,
	  whatever its functions did with it: `COUNT(MATHJS.EVALUATE("x"), 5)` skips the error and would say 1,
	  then 2 once the answer arrived (`math/jobs.ts`, `watching`). Values cross to the note's form and back in
	  `value-crossing.ts`.
	→ NOTE: RAND and NOW read the note's seeded source (`volatile.ts`), so evaluating the note again
	  for an answer that arrived asks for the same jobs.
*/

import { jobWatch, watching, type JobWatch } from '../math/jobs'
import { isCellError } from '../sheets/model'
import { evaluate as evaluateNode, type EvalContext } from '../sheets/engine/evaluate'
import { functionDefinitions } from '../sheets/engine/functions/registry'
import type { Node as FormulaNode } from '../sheets/engine/parse'
import { err, mapScalars, type Scalar } from '../sheets/engine/values'
import { isCalculation, resolveBrace, type Resolver, type Result } from './expression'
import { braceTarget } from './brace'
import { readMaths, type ReadOptions } from './note-syntax/notations'
import { fromEngineValue, toEngineValue } from './value-crossing'
import { noteNow, noteRandom } from './volatile'

/**
 * A tree's value at a place in a note, by the one evaluator: the note's variables and references through
 * `resolver`, and pending when it met an answer still being worked out (see the KEY above).
 */
export function evaluateInNote(node: FormulaNode, resolver: Resolver): Result {
	const watch = jobWatch()
	return pendingIfWaiting(fromEngineValue(watching(watch, () => evaluateNode(node, noteContext(resolver)))), watch)
}

/**
 * Calls a function from a note, its argument trees worked out at the note's place as the function asks.
 * @param name - the function's name, any case
 * @param args - the argument trees as written
 * @returns the function's value, or an error: an unknown function (`#NAME?`), a wrong argument count, or the
 *   function's own error (an argument's error passes through, as in Sheets)
 */
export function callFunction(name: string, args: FormulaNode[], resolver: Resolver): Result {
	return evaluateInNote({ type: 'call', name: name.toUpperCase(), args, start: 0, end: 0 }, resolver)
}

/**
 * An operator over lists or arrays, element by element as Sheets works them, the smaller stretched over the
 * larger (`{1, 2} * 2` is `{2, 4}`, `{1, 2} + {3; 4}` a 2×2). An element's error stays in its place, as in an
 * array literal. The notations' evaluators work a list out through it (`note-syntax/note-values.ts`).
 * @param operands - the operator's values, at least one a list or array
 * @param operate - the operator on one element of each
 */
export function elementwise(operands: unknown[], operate: (elements: Scalar[]) => Result): Result {
	const values = operands.map((value) => toEngineValue({ value }))
	return fromEngineValue(
		mapScalars(values, (elements) => {
			const error = elements.find(isCellError)
			if (error) return error
			return toEngineValue(operate(elements)) as Scalar
		})
	)
}

/** How a formula in a note (text starting with `=`) is read: from after its `=`, where a top-level `=` compares. */
const formulaReading = (formula: string): ReadOptions => ({ readsTrees, comparesAtTop: true, from: formula.startsWith('=') ? 1 : 0 })

/**
 * Evaluates a formula written in a note (text starting with `=`): the same maths as a calculation, but for a
 * top-level `=`, which compares (rule 7). `$name` and `{{…}}` (and `Budget:A4:A6` without braces) are read
 * through the resolver. A formula that is maths only in a spreadsheet's grammar, reading a cell or a named
 * range (`{{=A1 + 1}}`, `{{=xyz}}`), is worked out in the note, which has neither, so its error says that
 * rather than that it doesn't parse.
 * @param formula - the formula text, starting with its `=`
 * @param resolver - the note's variables and references as seen at the formula's place
 * @returns the formula's value (a range result is a 2D array), or why there is none
 */
export function evaluateFormula(formula: string, resolver: Resolver): Result {
	const reading = readMaths(formula, formulaReading(formula))
	if (reading.node) return evaluateInNote(reading.node, resolver)
	const inSheet = readMaths(formula, { ...formulaReading(formula), place: 'sheet' })
	if (inSheet.node) return evaluateInNote(inSheet.node, resolver)
	return { error: reading.why ?? 'Formula parse error.', code: '#ERROR!' }
}

/** A formula's result, or pending with the first job it met when it met one (see the section above). */
function pendingIfWaiting(result: Result, watch: JobWatch): Result {
	if (!watch.first || ('error' in result && result.job)) return result
	return { error: watch.first.message, job: watch.first.job }
}

/**
 * Whether `=` text in a note is a formula asking for its answer: it is maths, and more than a lone value
 * (`=4`, `=TRUE` and `={1, 2}` ask nothing, as `4 =` doesn't; rule 24). A note has no cells and no named
 * ranges, so a bare word or a cell address (`x =y`, `Meeting =10:30`, `set it to =B2`) is prose, as the
 * grammar reads it in a note.
 */
export function isFormula(formula: string): boolean {
	const node = readMaths(formula, formulaReading(formula)).node
	return node !== null && isCalculation(node)
}

/**
 * Whether an assignment's value starting with `=` is a formula (`**$tax = =10%**`): it is maths, as
 * `isFormula` asks. Unlike formulas in text, a lone value is one: the assignment gives it to the variable.
 */
export function isFormulaValue(formula: string): boolean {
	return readMaths(formula, formulaReading(formula)).node !== null
}

/** Whether a function of this name exists, in any case. */
export const isFunction = (name: string) => functionDefinitions.has(name.toUpperCase())

/** Whether the function of this upper-case name reads its arguments as trees (`call: 'nodes'`), so `==` may stand in them. */
export const readsTrees = (name: string) => functionDefinitions.get(name)?.call === 'nodes'

/** Where a note's maths reads outside values: only its variables and references; it has no cells, sheets or names. */
function noteContext(resolver: Resolver): EvalContext {
	const noCells = 'A note has no cells to refer to.'
	return {
		...(resolver.exact && { exact: true }),
		isUnknown: (name) => resolver.isAssigned?.(name) === false,
		sheetId: null,
		row: 0,
		col: 0,
		sheet: (name) => err('#REF!', name === undefined ? noCells : `Unresolved sheet name '${name}'.`),
		range: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[err('#REF!', noCells)]] }),
		dynamicRange: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[err('#REF!', noCells)]] }),
		isFormula: () => false,
		namedRange: () => undefined,
		variable: (name) => toEngineValue(resolver.variable(name), '#NAME?'),
		reference: (raw) => {
			const target = braceTarget(raw)
			if (!target) return err('#REF!', `Not a reference: {{${raw}}}`)
			return toEngineValue(resolveBrace(target, resolver))
		},
		now: noteNow,
		random: noteRandom
	}
}
