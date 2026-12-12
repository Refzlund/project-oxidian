/*
	──────────────────────────────
	   Spreadsheet functions in notes
	──────────────────────────────
	Runs the spreadsheet engine for notes: function calls inside note maths (`ROUND($total, 2)`)
	and whole `=` formulas, which follow Sheets' rules ("One formula language", points 1–4).
	Values cross between the two worlds here and nowhere else.

	→ KEY: a note has no cells. A function's arguments, `$variables` and `{{references}}` all come
	  from the note's resolver, as of the formula's place in the note.
	→ KEY: a function in note maths gets its arguments through `callDefinition` (the engine's one call
	  path), with a binder that works each argument out by note rules: as values, thunks or trees, as the
	  function asks. A `$x` nothing assigns is an unknown to a function that reads trees (Math Q1).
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
import { dateValue, isRich } from '../math/value'
import { isCellShaped } from '../sheets/address'
import { busyError, busyIn, cellErrorFromText, isCellError, type CellError, type CellValue } from '../sheets/model'
import { callDefinition, evaluate as evaluateFormulaNode, stackArray, type EvalContext } from '../sheets/engine/evaluate'
import type { Binder } from '../sheets/engine/functions/definition'
import { functionDefinitions } from '../sheets/engine/functions/registry'
import { childNodes, parseFormula, type Node as FormulaNode } from '../sheets/engine/parse'
import { tokenize } from '../sheets/engine/tokens'
import { err, isRange, mapScalars, simplify, toMatrix, type Scalar, type Value } from '../sheets/engine/values'
import { evaluate as evaluateNoteNode, resolveBrace, type Resolver, type Result } from './expression'
import { braceTarget, type InlineCalculation } from './brace'
import { variableNameSource } from './reference'
import { noteNow, noteRandom } from './volatile'

const variableName = new RegExp(`^${variableNameSource}$`, 'u')

/**
 * Calls a spreadsheet function from note maths, its arguments worked out by note rules as the function
 * asks: all before the call, only those it reads (`IFERROR(1 / 0, 0)` is 0), or not at all for a
 * function that reads the trees (`call: 'nodes'`).
 * @param name - the function's name, any case
 * @param args - the argument trees as written
 * @param resolver - the note's values at the calculation's place
 * @returns the function's value, or an error: "No function FOO", a wrong argument count, or the
 *   function's own error (an argument's error passes through, as in Sheets)
 */
export function callFunction(name: string, args: FormulaNode[], resolver: Resolver): Result {
	const upper = name.toUpperCase()
	const definition = functionDefinitions.get(upper)
	if (!definition) return { error: `No function ${upper}` }

	const context = noteContext(
		{
			variable: () => err('#NAME?', 'A function argument has no variables of its own.'),
			reference: () => err('#REF!', 'A function argument has no references of its own.')
		},
		'note',
		resolver.exact
	)
	const watch = jobWatch()
	return asNoteDate(upper, pendingIfWaiting(fromEngineValue(watching(watch, () => callDefinition(definition, args, noteBinder(resolver), context))), watch))
}

/**
 * The functions whose answer is a date (as a Sheets serial), and which part of one: in note maths they answer
 * a date, so `TODAY() =` shows 2026-12-12 and `2026-12-24 - TODAY()` is the days between ([[Unit
 * conversions]]). `=` formulas keep Sheets' serials.
 */
const noteDateFunctions: Readonly<Record<string, 'date' | 'datetime'>> = {
	TODAY: 'date',
	NOW: 'datetime',
	DATE: 'date',
	DATEVALUE: 'date',
	EDATE: 'date',
	EOMONTH: 'date',
	WORKDAY: 'date',
	'WORKDAY.INTL': 'date'
}

/** A date function's serial answer as a date value; any other result as it is. */
function asNoteDate(name: string, result: Result): Result {
	const part = noteDateFunctions[name]
	if (!part || !('value' in result) || typeof result.value !== 'number' || !Number.isFinite(result.value)) return result
	return { ...result, value: dateValue(result.value, part) }
}

/** How note maths works out a function's arguments: by note rules, through the note's resolver. */
function noteBinder(resolver: Resolver): Binder {
	return {
		variable: (name) => (resolver.isAssigned?.(name) === false ? undefined : toEngineValue(resolver.variable(name), '#NAME?')),
		value: (node) => toEngineValue(evaluateNoteNode(node, resolver)),
		exactly: (node) => toEngineValue(evaluateNoteNode(node, exactResolver(resolver))),
		withUnknowns: (names) => noteBinder(unknownsResolver(resolver, names))
	}
}

/**
 * The same resolver with `names` unknowns nothing assigns: what a function that binds them reads where they
 * are its own (`Binder.withUnknowns`), so `D($x^3, $x)` below `**$x = 2**` differentiates in x. Built member
 * by member, as `exactResolver` is.
 */
function unknownsResolver(resolver: Resolver, names: readonly string[]): Resolver {
	const { calculation, isAssigned } = resolver
	return {
		variable: (name) => (names.includes(name) ? { error: `$${name} is the unknown of the function it is in, so it has no value here` } : resolver.variable(name)),
		reference: (target) => resolver.reference(target),
		...(calculation && { calculation: (target: InlineCalculation) => calculation.call(resolver, target) }),
		// (Without `isAssigned` a resolver counts every name as assigned.)
		isAssigned: (name) => !names.includes(name) && (isAssigned ? isAssigned.call(resolver, name) : true),
		...(resolver.exact && { exact: true })
	}
}

/**
 * The same resolver in exact mode (inside EXACTLY): the note's values as they are, and each function the
 * calculation calls answers through its `exact` implementation. Built member by member, as a resolver may
 * be a class whose methods read its own fields.
 */
function exactResolver(resolver: Resolver): Resolver {
	if (resolver.exact) return resolver
	const { calculation, isAssigned } = resolver
	return {
		variable: (name) => resolver.variable(name),
		reference: (target) => resolver.reference(target),
		...(calculation && { calculation: (target: InlineCalculation) => calculation.call(resolver, target) }),
		...(isAssigned && { isAssigned: (name: string) => isAssigned.call(resolver, name) }),
		exact: true
	}
}

/**
 * An operator over lists or arrays by note rules, element by element as Sheets works them, the smaller
 * stretched over the larger (`{1, 2} * 2` is `{2, 4}`, `{1, 2} + {3; 4}` a 2×2). An element's error stays
 * in its place, as in an array literal.
 * @param operands - the operator's values, at least one a list or array
 * @param operate - the operator on one element of each, by note rules
 */
export function elementwise(operands: unknown[], operate: (elements: Scalar[]) => Result): Result {
	const values = operands.map((value) => toEngineValue({ value }))
	return fromEngineValue(
		mapScalars(values, (elements) => {
			const error = elements.find(isCellError)
			if (error) return error
			const result = operate(elements)
			return 'error' in result ? (toEngineValue(result) as CellError) : toScalar(result.value)
		})
	)
}

/**
 * The value of a `{…}` array literal in note maths: its elements worked out by note rules, then stacked
 * as a formula's are (`stackArray`), so `{1, 2; 3, 4}` is the same 2×2 in both dialects.
 */
export function noteArray(rows: FormulaNode[][], resolver: Resolver): Result {
	return fromEngineValue(stackArray(rows, (element) => toEngineValue(evaluateNoteNode(element, resolver))))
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
		},
		isUnknown: (name) => resolver.isAssigned?.(name) === false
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

/** Whether the function of this upper-case name reads its arguments as trees (`call: 'nodes'`), so `==` may stand in them. */
export const readsTrees = (name: string) => functionDefinitions.get(name)?.call === 'nodes'

/**
 * Whether a formula's tree holds a bare word (a named range) or a cell written without `$` (`B2`, `10:30`),
 * anywhere in it: an equation's sides (`=QUOTE(total == 3)`) included.
 */
function readsProse(node: FormulaNode): boolean {
	if (node.type === 'name') return true
	if (node.type === 'reference') return !node.ref.start.absCol
	return childNodes(node).some(readsProse)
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

/**
 * Where a note's formula reads outside values: only variables and references; it has no cells, sheets or names.
 * @param dialect - `note` for a function called from note maths; absent for a `=` formula, Sheets' dialect
 * @param exact - the call is inside EXACTLY (`Resolver.exact`), so it answers through its `exact` implementation
 */
function noteContext(values: Pick<EvalContext, 'variable' | 'reference' | 'isUnknown'>, dialect?: 'note', exact?: boolean): EvalContext {
	const noCells = 'A note has no cells to refer to.'
	return {
		...(dialect && { dialect }),
		...(exact && { exact }),
		...(values.isUnknown && { isUnknown: values.isUnknown }),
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
export function toEngineValue(result: Result, code: CellError['error'] = '#VALUE!'): Value {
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
