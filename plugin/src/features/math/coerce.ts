/*
	──────────────────────────────
	   Rich values as plain values
	──────────────────────────────
	What a rich value turns into where only a plain value will do. Each place has its own rule, as the
	design's coercion table says:

	| kind                 | single Sheets argument          | aggregates, chart, stats, sort, filter | saved in `variables` |
	|----------------------|---------------------------------|----------------------------------------|----------------------|
	| exact                | float                           | float                                  | float                |
	| complex              | `re` if `im` is 0, else #VALUE! | gap (counts and sorts as text)         | `3+4i`               |
	| quantity             | dimensionless, or an angle in radians | its amount, in its own unit      | its amount           |
	| date                 | serial                          | serial                                 | `2026-12-24`         |
	| expression, interval | #VALUE!                         | gap (counts and sorts as text)         | its text             |
	| solutions            | the column of its items         | the column of its items                | its list             |

	→ KEY: a list of solutions reaches every function as the array it is, a solution a row (`engine/values.ts`
	  `asArgument`), and a cell spills it; a numeric aggregate refuses one with a complex solution rather than skip
	  it (`complexSolutions`). Only an operator (`math/arithmetic.ts`) and a function that works out
	  its own arguments (IF's condition, here) still take it as one value: its one item, or `#VALUE!` saying to
	  pick one with INDEX.

	→ KEY: only a single argument reads an angle in radians (`SIN(30°)`); the aggregates read every
	  quantity by its amount (`SUM(30°, 60°)` is 90) and refuse amounts in two units (`engine/values.ts`
	  `rangeNumber`, `unitConflict`).
*/

import { err } from '../sheets/engine/values'
import type { CellError } from '../sheets/model'
import { complexToReal } from './kinds/complex'
import { dateText } from './kinds/date'
import { exactToNumber } from './kinds/exact'
import { quantityToReal } from './kinds/quantity'
import { exactText, noteText } from './value-text'
import { isRich, type Rich, type Scalar } from './value'

/**
 * A rich value where a Sheets function or an operator wants a number (`values.ts` `toNumber`).
 * @param fn - the function or operator name, for the error message (`SIN`, `ADD`)
 * @param position - the 1-based parameter position, for the error message
 */
export function richToNumber(value: Rich, fn: string, position: number): number | CellError {
	switch (value.kind) {
		case 'exact':
			return exactToNumber(value)
		case 'complex':
			return complexToReal(value, exactText(value), fn, position)
		case 'quantity':
			return quantityToReal(value, fn, position)
		case 'date':
			return value.serial
		case 'solutions': {
			if (value.items.length !== 1) {
				return err('#VALUE!', `Function ${fn} parameter ${position} expects one number, but ${exactText(value)} holds ${value.items.length} solutions. Pick one with INDEX.`)
			}
			const [item] = value.items
			if (typeof item === 'number') return item
			if (isRich(item)) return richToNumber(item, fn, position)
			return err('#VALUE!', `Function ${fn} parameter ${position} expects number values. But the solution ${exactText(value)} is not a number.`)
		}
		case 'expression':
		case 'interval':
			return err('#VALUE!', `Function ${fn} parameter ${position} expects number values. But ${exactText(value)} is ${value.kind === 'expression' ? 'an expression' : 'an interval'} and cannot be coerced to a number.`)
	}
}

/**
 * The number a rich value stands for where a number is read and nothing may fail: a chart's point,
 * the status bar's sum, column stats, and the number rank of sort and filter. Null for the kinds that
 * have none, which a chart leaves as a gap and sort and filter treat as text.
 */
export function plainNumber(value: Rich): number | null {
	switch (value.kind) {
		case 'exact':
			return exactToNumber(value)
		case 'quantity':
			return value.value
		case 'date':
			return value.serial
		default:
			return null
	}
}

/**
 * A value as a number for charts and stats: a plain number as it is (finite only), a rich value by
 * `plainNumber`, anything else null.
 */
export function chartNumber(value: unknown): number | null {
	const number = typeof value === 'number' ? value : isRich(value) ? plainNumber(value) : null
	return number !== null && Number.isFinite(number) ? number : null
}

/**
 * The value a rich value is saved as in the `variables` property, which Bases and other notes read
 * plainly: a number wherever there is one (1/3 as 0.333…, `5 km` as 5), else text (`3+4i`,
 * `2026-12-24`, `$x^2 + 1`), and a list of solutions as its list. The full form is saved apart, in
 * `variables exact` (saving task, F2).
 */
export function plainForm(value: Rich): number | string | unknown[] {
	switch (value.kind) {
		case 'exact':
			return exactToNumber(value)
		case 'quantity':
			return value.value
		case 'complex':
			return exactText(value)
		case 'date':
			return dateText(value)
		case 'solutions':
			return value.items.map((item: Scalar) => (isRich(item) ? plainForm(item) : item))
		case 'expression':
		case 'interval':
			return noteText(value)
	}
}
