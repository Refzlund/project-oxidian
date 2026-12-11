/*
	──────────────────────────────
	   Spreadsheet functions in notes
	──────────────────────────────
	Runs the spreadsheet engine for notes: function calls inside note maths (`ROUND($total, 2)`)
	and whole `=` formulas, which follow Sheets' rules ("One formula language", points 1–4).
	Values cross between the two worlds here and nowhere else.

	→ KEY: a note has no cells. A function's arguments, `$variables` and `{{references}}` all come
	  from the note's resolver, as of the formula's place in the note.
	→ NOTE: a note value that is a list becomes one row, and a 2D list (a range from
	  `{{Budget:A1:C4}}`) stays a range, so `SUM({{scores}})` and `SUM({{Budget:A4:A6}})` both add up.
	→ KEY: an answer still being worked out crosses both ways with its job: a note's pending result
	  is the engine's `#BUSY!`, and a `#BUSY!` anywhere in the engine's value (a matrix element, a
	  solution, an interval's end) makes the note's result pending: a note value never holds one.
	→ KEY: and a formula that met a pending answer at all (asked a job, or read a pending value) is
	  pending, whatever its functions did with it: `COUNT(MATHJS.EVALUATE("x"), 5)` skips the error and
	  would say 1, then 2 once the answer arrived (`math/jobs.ts`, `watching`).
	→ NOTE: RAND and NOW read the note's seeded source (`volatile.ts`), so evaluating the note again
	  for an answer that arrived asks for the same jobs.
*/

import { jobWatch, notePending, watching, type JobWatch } from '../math/jobs'
import { isRich } from '../math/value'
import { isCellShaped } from '../sheets/address'
import { busyError, busyIn, cellErrorFromText, isCellError, type CellError, type CellValue } from '../sheets/model'
import { evaluate as evaluateFormulaNode, type EvalContext } from '../sheets/engine/evaluate'
import { functionDefinitions } from '../sheets/engine/functions/registry'
import { parseFormula, type Node as FormulaNode } from '../sheets/engine/parse'
import { tokenize } from '../sheets/engine/tokens'
import { err, isRange, simplify, toMatrix, type Value } from '../sheets/engine/values'
import { resolveBrace, type Resolver, type Result } from './expression'
import { braceTarget } from './brace'
import { variableNameSource } from './reference'
import { noteNow, noteRandom } from './volatile'

const variableName = new RegExp(`^${variableNameSource}$`, 'u')

/**
 * Calls a spreadsheet function with arguments evaluated by note rules. Arguments are evaluated
 * only when the function reads them, so `IFERROR(1 / 0, 0)` is 0.
 * @param name - the function's name, any case
 * @param args - each argument's value, computed on demand
 * @returns the function's value, or an error: "No function FOO", a wrong argument count, or the
 *   function's own error (an argument's error passes through, as in Sheets)
 */
export function callFunction(name: string, args: (() => Result)[]): Result {
	const upper = name.toUpperCase()
	if (!functionDefinitions.has(upper)) return { error: `No function ${upper}` }

	// Each argument is an outside value to the engine, numbered by position, so the engine's own
	// argument count check and lazy arguments (IF, IFERROR) apply unchanged.
	const placeholder = (index: number): FormulaNode => ({ type: 'external', raw: String(index), start: 0, end: 0 })
	const call: FormulaNode = { type: 'call', name: upper, args: args.map((_, i) => placeholder(i)), start: 0, end: 0 }
	const context = noteContext({
		variable: () => err('#NAME?', 'A function argument has no variables of its own.'),
		reference: (raw) => toEngineValue(args[Number(raw)]())
	})
	const watch = jobWatch()
	return pendingIfWaiting(fromEngineValue(watching(watch, () => evaluateFormulaNode(call, context))), watch)
}

/**
 * Evaluates a `=` formula written in a note, by Sheets' rules: `%` is percent, `&` joins text,
 * comparisons work. `$name` and `{{…}}` (and `Budget:A4:A6` without braces) are read through the
 * resolver.
 * @param formula - the formula text, starting with its `=`
 * @param resolver - the note's variables and references as seen at the formula's place
 * @returns the formula's value (a range result is a 2D array), or why there is none
 */
export function evaluateFormula(formula: string, resolver: Resolver): Result {
	const cell = cellShapedVariable(formula)
	if (cell) return { error: `${cell} is a cell; write {{$${cell}}} for a variable of that name` }

	const parsed = parseFormula(formula)
	if (!parsed.ok) return fromEngineValue(parsed.error)
	const context = noteContext({
		variable: (name) => toEngineValue(resolver.variable(name), '#NAME?'),
		reference: (raw) => {
			const target = braceTarget(raw)
			if (!target) return err('#REF!', `Not a reference: {{${raw}}}`)
			return toEngineValue(resolveBrace(target, resolver))
		}
	})
	const watch = jobWatch()
	return pendingIfWaiting(fromEngineValue(watching(watch, () => evaluateFormulaNode(parsed.node, context))), watch)
}

/** A formula's result, or pending with the first job it met when it met one (see the section above). */
function pendingIfWaiting(result: Result, watch: JobWatch): Result {
	if (!watch.first || ('error' in result && result.job)) return result
	return { error: watch.first.message, job: watch.first.job }
}

/**
 * Whether `=` text in a note is a formula: it parses by Sheets' rules, is more than a lone number or
 * text (`=4` isn't asking anything), and reads nothing a note can't have. A note has no named ranges and
 * no cells, so a bare word or a plain cell address can only be prose (`x =y`, `Meeting =10:30`, `set it
 * to =B2`), never part of a working formula. A `$Q1` stays a formula, so it can say how to read the variable.
 */
export function isFormula(formula: string): boolean {
	const parsed = parseFormula(formula)
	return parsed.ok && parsed.node.type !== 'number' && parsed.node.type !== 'string' && !readsProse(parsed.node)
}

/**
 * Whether an assignment's value starting with `=` is a formula (`**$tax = =10%**`): it parses by Sheets'
 * rules and reads nothing a note can't have, as `isFormula` asks. Unlike formulas in text, a lone number
 * or text is one: the assignment gives it to the variable.
 */
export function isFormulaValue(formula: string): boolean {
	const parsed = parseFormula(formula)
	return parsed.ok && !readsProse(parsed.node)
}

/** Whether a function of this name exists, in any case. */
export const isFunction = (name: string) => functionDefinitions.has(name.toUpperCase())

/** Whether a formula's tree holds a bare word (a named range) or a cell written without `$` (`B2`, `10:30`). */
function readsProse(node: FormulaNode): boolean {
	switch (node.type) {
		case 'name':
			return true
		case 'reference':
			return !node.ref.start.absCol
		case 'call':
			return node.args.some(readsProse)
		case 'array':
			return node.rows.some((row) => row.some(readsProse))
		case 'unary':
		case 'percent':
			return readsProse(node.operand)
		case 'range':
		case 'binary':
			return readsProse(node.left) || readsProse(node.right)
		default:
			return false
	}
}

/**
 * The first `$Q1`-style name in a formula (without its `$`), which reads as a cell there and not as
 * a variable ("One formula language", point 4). Null when there is none.
 */
function cellShapedVariable(formula: string): string | null {
	for (const token of tokenize(formula, formula.startsWith('=') ? 1 : 0)) {
		if (token.kind !== 'reference' || token.ref.end) continue
		const name = token.text.replace(/^\\?\$/, '')
		if (name !== token.text && variableName.test(name) && isCellShaped(name)) return name
	}
	return null
}

/** Where a note's formula reads outside values: only variables and references; it has no cells, sheets or names. */
function noteContext(values: Pick<EvalContext, 'variable' | 'reference'>): EvalContext {
	const noCells = 'A note has no cells to refer to.'
	return {
		sheetId: null,
		row: 0,
		col: 0,
		sheet: (name) => err('#REF!', name === undefined ? noCells : `Unresolved sheet name '${name}'.`),
		range: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[err('#REF!', noCells)]] }),
		dynamicRange: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[err('#REF!', noCells)]] }),
		isFormula: () => false,
		namedRange: () => undefined,
		variable: values.variable,
		reference: values.reference,
		now: noteNow,
		random: noteRandom
	}
}

/**
 * A note value as the engine reads it: numbers, text, booleans and blanks as they are; a list as one
 * row; a 2D list (a range) as a range; anything else as its text. A note error becomes an engine error.
 * @param code - the error code a note error gets; division by zero always gets `#DIV/0!`
 */
function toEngineValue(result: Result, code: CellError['error'] = '#VALUE!'): Value {
	if ('error' in result) {
		if (result.job) {
			notePending(result.job, result.error)
			return busyError(result.job, result.error)
		}
		// A spreadsheet's error cell (`{{Lookup:A1}}` holding `#N/A`) keeps its own code.
		const cellError = cellErrorFromText(result.error)
		if (cellError) return err(cellError.error, cellError.message)
		return err(result.error === 'Division by zero' ? '#DIV/0!' : code, result.error)
	}
	const { value } = result
	if (Array.isArray(value)) {
		if (value.length === 0) return null
		const rows = value.every(Array.isArray) ? (value as unknown[][]) : [value]
		if (rows.some((row) => row.length === 0)) return null
		const width = Math.max(...rows.map((row) => row.length))
		return rows.map((row) => Array.from({ length: width }, (_, i) => toScalar(row[i])))
	}
	return toScalar(value)
}

/** One note value as one engine value; a rich value is one already (and has bigints `JSON.stringify` throws on). */
function toScalar(value: unknown): CellValue {
	if (value === undefined || value === null) return null
	if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value
	if (isCellError(value) || isRich(value)) return value
	return JSON.stringify(value)
}

/**
 * An engine value as a note value: a range or array as a 2D array (1×1 as its one value); an error as its
 * reason. A value with an answer still being worked out anywhere in it is pending as a whole, so the note
 * hears when that answer arrives, and saving keeps what is stored meanwhile.
 */
function fromEngineValue(value: Value): Result {
	const simple = isRange(value) || Array.isArray(value) ? simplify(toMatrix(value)) : value
	const busy = busyIn(simple)
	if (busy) return busy.job ? { error: busy.message ?? busy.error, job: busy.job } : { error: busy.message ?? busy.error }
	if (isCellError(simple)) return { error: simple.message ?? simple.error }
	return { value: simple }
}
