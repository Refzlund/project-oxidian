/*
	──────────────────────────────
	   Values between a note and the evaluator
	──────────────────────────────
	A note holds its values as results (`expression.ts` `Result`: a value, or an error with its reason); the one
	evaluator (`sheets/engine/evaluate.ts`) works on the spreadsheet engine's values. They cross here and
	nowhere else, both ways, so a list, an error and an answer still being worked out mean the same on each side.

	→ KEY: an error keeps its Sheets code both ways (rule 23): a note's error result carries `code`, and an
	  engine error becomes a result with its reason and that code, so `ERROR.TYPE($a)` is 6 when `$a` is
	  `2^1024`, whatever lies between.
	→ KEY: an answer still being worked out crosses with its job: a note's pending result is the engine's
	  `#BUSY!`, and a `#BUSY!` anywhere in an engine value (a matrix element, a solution, an interval's end)
	  makes the note's result pending: a note value never holds one.
	→ NOTE: a note value that is a list becomes one row, and a 2D list (a range from `{{Budget:A1:C4}}`) stays
	  a range, so `SUM({{scores}})` and `SUM({{Budget:A4:A6}})` both add up.
*/

import { notePending } from '../math/jobs'
import { isRich } from '../math/value'
import { busyError, busyIn, cellErrorFromText, isCellError, type CellError, type CellValue } from '../sheets/model'
import { err, isRange, simplify, toMatrix, type Value } from '../sheets/engine/values'
import type { NotationNode } from './note-syntax/grammar'
import { noteEvaluator } from './note-syntax/notations'
import type { Result } from './expression'

/**
 * A note value as the engine reads it: numbers, text, booleans and blanks as they are; a list as one
 * row; a 2D list (a range) as a range; anything else as its text. A note error becomes an engine error.
 * @param code - the error code a note error without one of its own gets; division by zero always gets `#DIV/0!`
 */
export function toEngineValue(result: Result, code: CellError['error'] = '#VALUE!'): Value {
	if ('error' in result) {
		if (result.job) {
			notePending(result.job, result.error)
			return busyError(result.job, result.error)
		}
		if (result.code) return err(result.code, result.error)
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
 * reason and code. A value with an answer still being worked out anywhere in it is pending as a whole, so the
 * note hears when that answer arrives, and saving keeps what is stored meanwhile. A list whose every element
 * is the same error is that error, reason and all, so `2 ± ∞` says why rather than `#VALUE!, #VALUE!`.
 */
export function fromEngineValue(value: Value): Result {
	const simple = isRange(value) || Array.isArray(value) ? simplify(toMatrix(value)) : value
	const busy = busyIn(simple)
	if (busy) return busy.job ? { error: busy.message ?? busy.error, job: busy.job } : { error: busy.message ?? busy.error, code: busy.error }
	const error = isCellError(simple) ? simple : sharedError(simple)
	if (error) return { error: error.message ?? error.error, code: error.error }
	return { value: simple }
}

/** The one error every element of a list is, when they are all the same error (code and reason); otherwise none. */
function sharedError(value: Value): CellError | undefined {
	if (!Array.isArray(value)) return undefined
	const cells = value.flat()
	const first = cells[0]
	if (!isCellError(first)) return undefined
	const same = cells.every((cell) => isCellError(cell) && cell.error === first.error && cell.message === first.message)
	return same ? first : undefined
}

/**
 * A notation-only node (`5 km`, `√16`, `5!`, `5 km to mi`) worked out by the notation that makes it, on the
 * engine's values: its operand's value crosses to the note's form, the notation works it out, and the answer
 * crosses back. An operand's error is the answer, as for any operator.
 * @param operand - the operand's value, worked out already
 */
export function notationValue(node: NotationNode, operand: Value): Value {
	if (isCellError(operand)) return operand
	const value = fromEngineValue(operand)
	if ('error' in value) return toEngineValue(value)
	const evaluator = noteEvaluator(node)
	if (!evaluator) return err('#ERROR!', `Maths can't work out ${notationName(node)} yet`)
	return toEngineValue(evaluator.value(value.value, node))
}

/** A notation-only node's notation, for the message when no notation works it out: `the postfix !`, `units`. */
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
