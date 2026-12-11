/*
	──────────────────────────────
	   formula.js results as cells
	──────────────────────────────
	formula.js (https://github.com/formulajs/formulajs, MIT, © Formulajs) supplies several
	implementations. Its functions return a JavaScript `Error` whose message is the error code;
	this turns that, or a number, into a cell value.

	→ NOTE: only functions measured against Google Sheets' (or, where Sheets publishes none,
	  an independent reference's) answers are used; the ones that measured wrong are
	  re-implemented, each with a note at its replacement.
*/

import type { CellError } from '../../model'
import { err, type Scalar } from '../values'
import { finite } from './arguments'

/** The error codes formula.js can return that are also cell error codes. */
const errorCodes = new Set<string>(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'])

/**
 * A formula.js result as a cell value: its errors become ours (`#NUM!` when unrecognised), a
 * number must be finite, and anything else is `#NUM!`.
 * @param name - the function, for the message
 */
export function fromFormulajs(result: unknown, name: string): Scalar {
	if (result instanceof Error) {
		const code = errorCodes.has(result.message) ? (result.message as CellError['error']) : '#NUM!'
		return err(code, `${name} could not find a result for these arguments.`)
	}
	return typeof result === 'number' ? finite(result, name) : err('#NUM!', `${name} could not find a result for these arguments.`)
}
