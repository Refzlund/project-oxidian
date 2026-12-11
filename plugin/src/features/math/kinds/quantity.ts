/*
	──────────────────────────────
	    Quantities with a unit
	──────────────────────────────
	A number with canonical unit text (`5 km`, `9.81 m/s^2`). The value core adds quantities of the
	same unit and scales them by plain numbers; everything that needs to know how two units relate
	(`5 km + 2 mi`, `km * km`, comparing km with mi) waits for the Unit conversions task, and until
	then is a `#VALUE!` that says so (`pendingConversion`).

	→ NOTE: angles are the one unit a single Sheets function argument reads without conversion tables:
	  `SIN(30°)` takes 30° as π/6 radians (`quantityToReal`). Aggregates read the amount, so
	  `SUM(30°, 60°)` is 90 (`engine/values.ts` `rangeNumber`).
*/

import type { CellError } from '../../sheets/model'
import { err } from '../../sheets/engine/values'
import type { TextStyle } from '../text-style'
import { quantity, type Quantity } from '../value'

/** Units written right after the number, with no space: `30°`, as an angle is written by hand. */
const closeUnits = new Set(['°', '′', '″'])

/** What follows a quantity's number: ` km`, `°`, or nothing for a dimensionless one. */
export const unitSuffix = (unit: string): string => (unit === '' || closeUnits.has(unit) ? unit : ` ${unit}`)

/** The text of a quantity in a style: `5 km`, `30°`; a dimensionless one is just its number. */
export function quantityText(value: Quantity, style: TextStyle): string {
	return `${style.number(value.value)}${unitSuffix(value.unit)}`
}

/** A number then a unit that starts with a letter, `°` or `%`: `5 km`, `30°`, `-2.5 m/s^2` (so `1/0` is no quantity). */
const quantityPattern = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)\s*([\p{L}°%]\S*)$/u

/** `5 km` back as a quantity; null for anything else. The unit is taken as written, not checked. */
export function readQuantity(text: string): Quantity | null {
	const match = quantityPattern.exec(text.trim())
	return match ? quantity(Number(match[1]), match[2]) : null
}

/** Whether two quantities are the same: equal amounts in the same unit (5 km and 5000 m are not the same value). */
export function quantityEquals(a: Quantity, b: Quantity): boolean {
	return a.unit === b.unit && (a.value === b.value || (Number.isNaN(a.value) && Number.isNaN(b.value)))
}

/**
 * Two quantities in order, by amount, when they have the same unit; otherwise the pending-conversion
 * error, as their order depends on how the units relate.
 */
export function compareQuantities(a: Quantity, b: Quantity): number | CellError {
	if (a.unit !== b.unit) return pendingConversion(a.unit, b.unit)
	return a.value === b.value ? 0 : a.value < b.value ? -1 : 1
}

/** How many radians one of each angle unit is. */
const radiansPer: Record<string, number> = { '°': Math.PI / 180, deg: Math.PI / 180, rad: 1, grad: Math.PI / 200 }

/**
 * A quantity where a Sheets function wants a plain number: a dimensionless amount as it is, an angle in
 * radians (`SIN(30°)`), anything else `#VALUE!` naming the unit.
 * @param fn - the function or operator name, for the message
 * @param position - the 1-based parameter position, for the message
 */
export function quantityToReal(value: Quantity, fn: string, position: number): number | CellError {
	if (value.unit === '') return value.value
	const factor = radiansPer[value.unit]
	if (factor !== undefined) return value.value * factor
	return err('#VALUE!', `Function ${fn} parameter ${position} expects a number, but ${value.value} ${value.unit} has the unit ${value.unit}.`)
}

/** The operators quantity arithmetic does. */
export type QuantityOperator = '+' | '-' | '*' | '/' | '^' | '%'

/**
 * One operator on a quantity and a plain number or another quantity: same-unit `+` and `-`, scaling
 * by a number (`*`, and `/` by a number), and the ratio of two same-unit quantities (a plain number).
 * A plain number counts as dimensionless.
 * @returns the answer, or an error: division by zero, adding a bare number to a quantity with a unit,
 *   or anything that needs unit conversion (`pendingConversion`)
 */
export function quantityOperate(op: QuantityOperator, a: Quantity | number, b: Quantity | number): Quantity | number | CellError {
	const left = typeof a === 'number' ? a : a.value
	const right = typeof b === 'number' ? b : b.value
	const leftUnit = typeof a === 'number' ? '' : a.unit
	const rightUnit = typeof b === 'number' ? '' : b.unit

	switch (op) {
		case '+':
		case '-':
			if (leftUnit !== rightUnit) {
				const bare = typeof a === 'number' || typeof b === 'number'
				return bare ? err('#VALUE!', `A plain number and a quantity in ${leftUnit || rightUnit} can't be ${op === '+' ? 'added' : 'subtracted'}: give the number a unit.`) : pendingConversion(leftUnit, rightUnit)
			}
			return quantity(op === '+' ? left + right : left - right, leftUnit)
		case '*':
			if (leftUnit === '' || rightUnit === '') return quantity(left * right, leftUnit || rightUnit)
			break
		case '/':
			if (right === 0) return err('#DIV/0!', 'Function DIVIDE parameter 2 cannot be zero.')
			if (rightUnit === '') return quantity(left / right, leftUnit)
			if (leftUnit === rightUnit) return left / right
			break
		case '^':
		case '%':
			// Only a dimensionless amount has a power or a remainder without unit algebra.
			if (leftUnit !== '' || rightUnit !== '') break
			if (op === '%' && right === 0) return err('#DIV/0!', 'Function MOD parameter 2 cannot be zero.')
			return quantity(op === '^' ? left ** right : left % right, '')
	}
	return pendingConversion(leftUnit, rightUnit)
}

/** The error for work that needs to know how two units relate, until the Unit conversions task lands. */
export function pendingConversion(left: string, right: string): CellError {
	const units = left === right ? left : [left, right].filter(Boolean).join(' and ')
	return err('#VALUE!', `Calculating with ${units || 'these units'} this way needs unit conversion, which isn't available yet.`)
}
