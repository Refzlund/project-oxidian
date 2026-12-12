/*
	──────────────────────────────
	    Information functions
	──────────────────────────────
	Questions about a value's type. The IS functions never fail: an error in is a FALSE (or TRUE)
	out.

	→ KEY: except an answer still being worked out (`#BUSY!`, see `math/jobs.ts`): every function
	  here passes it on, as its question has no answer yet. Answered now, ISERROR would say TRUE and
	  then flip to FALSE when the answer arrived.
*/

import { isRich } from '../../../math/value'
import { isBusy, isCellError, type CellError } from '../../model'
import { err, isMulti, isRange, rangeNumber, toScalar, type Scalar, type Value } from '../values'
import { lifted } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** A per-cell type test as a function definition; a pending answer passes through (see above). */
const test = (signature: string, description: string, predicate: (value: Scalar) => boolean) =>
	define('Info', signature, description, lifted(([value]) => (isBusy(value) ? value : predicate(value))))

/** ERROR.TYPE's number for each error code; any other error is 8. */
const errorNumbers: Partial<Record<CellError['error'], number>> = {
	'#NULL!': 1,
	'#DIV/0!': 2,
	'#VALUE!': 3,
	'#REF!': 4,
	'#NAME?': 5,
	'#NUM!': 6,
	'#N/A': 7
}

/**
 * Whether a value is text to ISTEXT and TYPE: text, or a rich value with no number (a complex number, an
 * expression, solutions, an interval), which Sheets would hold as text. Exact values, quantities and dates are
 * numbers, as ISNUMBER (`rangeNumber`) says.
 */
const readsAsText = (value: Scalar): boolean => typeof value === 'string' || (isRich(value) && rangeNumber(value) === null)

/** TYPE: 1 number (or blank), 2 text, 4 boolean, 16 error, 64 an array or a range of several cells. */
function typeOf(args: Value[]): Value {
	const value = args[0]
	if (isMulti(value)) return 64
	const scalar = toScalar(value)
	if (isBusy(scalar)) return scalar
	if (isCellError(scalar)) return 16
	if (readsAsText(scalar)) return 2
	if (typeof scalar === 'boolean') return 4
	return 1
}

/** The information functions. */
export const infoFunctions: FunctionDefinition[] = [
	test('ISBLANK(value)', 'Returns TRUE when a cell is empty.', (value) => value === null),
	test('ISNUMBER(value)', 'Returns TRUE when a value is a number (dates included).', (value) => rangeNumber(value) !== null),
	test('ISTEXT(value)', 'Returns TRUE when a value is text.', readsAsText),
	test('ISLOGICAL(value)', 'Returns TRUE when a value is TRUE or FALSE.', (value) => typeof value === 'boolean'),
	test('ISERROR(value)', 'Returns TRUE when a value is any error.', isCellError),
	test('ISERR(value)', 'Returns TRUE when a value is an error other than #N/A.', (value) => isCellError(value) && value.error !== '#N/A'),
	test('ISNA(value)', 'Returns TRUE when a value is the #N/A error.', (value) => isCellError(value) && value.error === '#N/A'),
	define('Info', 'NA()', 'Returns the #N/A error ("value not available").', () => err('#N/A', 'Value not available.')),
	define('Info', 'ISREF(value)', 'Returns TRUE when a value is a reference to cells.', (args) => isRange(args[0])),
	define('Info', 'ISFORMULA(cell)', 'Returns TRUE when a cell holds a formula.', (args, ctx) => {
		const reference = args[0]
		if (!isRange(reference)) return err('#N/A', 'Function ISFORMULA parameter 1 expects a cell reference.')
		const { start } = reference.range
		return ctx.isFormula(reference.sheetId, start.row, start.col)
	}),
	define('Info', 'TYPE(value)', 'Returns a value\'s type: 1 number, 2 text, 4 boolean, 16 error, 64 array.', typeOf),
	define('Info', 'ERROR.TYPE(reference)', 'Returns the number of an error (1 #NULL!, 2 #DIV/0!, 3 #VALUE!, 4 #REF!, 5 #NAME?, 6 #NUM!, 7 #N/A, 8 other).', lifted(([value]) => {
		if (isBusy(value)) return value
		return isCellError(value) ? (errorNumbers[value.error] ?? 8) : err('#N/A', 'Function ERROR.TYPE parameter 1 is not an error.')
	})),
	define('Info', 'N(value)', 'Returns a value as a number: numbers as they are, TRUE as 1, anything else 0.', lifted(([value]) => {
		if (typeof value === 'number' || isCellError(value)) return value
		return value === true ? 1 : (rangeNumber(value) ?? 0)
	}))
]
