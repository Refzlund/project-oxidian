/*
	──────────────────────────────
	    Quantities with a unit
	──────────────────────────────
	A number with canonical unit text (`5 km`, `9.81 m/s^2`). Units come from the unit table
	(`math/units/`): adding units of one kind converts (`3 ft + 20 cm` is 111.44 cm), multiplying and
	dividing make new units (`10 kg * 9.81 m/s^2` is 98.1 N), and adding metres to seconds is an error.

	→ KEY: a sum is in the smaller of its two units (`1 km + 5 m` is 1005 m), so no digits are lost
	  and `a + b` is `b + a`. Adopted under the Math goal ([[Unit conversions]]), reversible.
	→ KEY: a product or quotient whose units are all coherent SI units (`kg`, `m`, `s`, `N`, `J`, `W`…)
	  is named when it is one (`kg·m/s^2` is N, `W·s` is J); `km·km` stays `km^2`.
	→ NOTE: angles are the one unit a single Sheets function argument reads without being asked:
	  `SIN(30°)` takes 30° as π/6 radians (`quantityToReal`). Aggregates read the amount, so
	  `SUM(30°, 60°)` is 90 (`engine/values.ts` `rangeNumber`).
*/

import type { CellError } from '../../sheets/model'
import { err } from '../../sheets/engine/values'
import { currencyDecimals } from '../units/currency-units'
import { convertAmount, roundNoise, temperatureOf, unitScale } from '../units/convert'
import { baseDimension, dimensionName, isDimensionless, sameDimension } from '../units/dimension'
import { allNames } from '../units/names'
import { isUnitProblem, noUnit, parseUnit, sameNamed, unitOf, unitPower, type Unit, type UnitPart } from '../units/unit'
import type { TextStyle } from '../text-style'
import { quantity, type Quantity } from '../value'
import { isCellError } from '../../sheets/model'

/** An angle's dimension, which a single Sheets argument reads in radians. */
const angleDimension = baseDimension('angle')

/** Units written right after the number, with no space: `30°`, as an angle is written by hand. */
const closeUnits = new Set(['°', '′', '″'])

/** What follows a quantity's number: ` km`, `°`, or nothing for a dimensionless one. */
export const unitSuffix = (unit: string): string => (unit === '' || closeUnits.has(unit) ? unit : ` ${unit}`)

/**
 * The text of a quantity in a style: `5 km`, `30°`; a dimensionless one is just its number.
 * @param rounded - round an amount of money to its currency's decimals (`1603.25 DKK`): shown and written
 *   answers do, the saved exact text keeps every digit so it reads back as the same value
 */
export function quantityText(value: Quantity, style: TextStyle, rounded = false): string {
	const decimals = rounded ? moneyDecimals(value.unit) : null
	const amount = decimals === null ? value.value : Number(value.value.toFixed(decimals))
	return `${style.number(amount)}${unitSuffix(value.unit)}`
}

/** A lone currency's decimals (`DKK` 2, `JPY` 0), or null for any other unit. */
function moneyDecimals(unit: string): number | null {
	const named = allNames().get(unit)
	return named?.kind === 'unit' && named.named.unit.currency && named.named.prefix === null ? currencyDecimals(unit) : null
}

/** A number then a unit that starts with a letter, `°` or `%`: `5 km`, `30°`, `-2.5 m/s^2` (so `1/0` is no quantity). */
const quantityPattern = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)\s*([\p{L}°%Δµμ′″€£¥₹₩].*)$/u

/**
 * `5 km` back as a quantity, its unit in canonical text when the unit table knows it (`5 kilometres` is
 * `5 km`); null for anything else. A unit the table doesn't know is kept as written, so a value saved by
 * a newer version still reads back.
 */
export function readQuantity(text: string): Quantity | null {
	// A money value's saved entry ends with its rates' day (`… DKK @2026-12-11`, `variables/older-saves.ts`).
	const match = quantityPattern.exec(text.trim().replace(/ @\d{4}-\d{2}-\d{2}$/, ''))
	if (!match) return null
	const unit = parseUnit(match[2])
	if (unit && !isUnitProblem(unit)) return quantity(Number(match[1]), unit.text)
	return /\s/.test(match[2]) ? null : quantity(Number(match[1]), match[2])
}

/** Whether two quantities are the same: equal amounts in the same unit (5 km and 5000 m are not the same value). */
export function quantityEquals(a: Quantity, b: Quantity): boolean {
	return a.unit === b.unit && (a.value === b.value || (Number.isNaN(a.value) && Number.isNaN(b.value)))
}

/*
	──────────────────────────────
	   A quantity's unit, read
	──────────────────────────────
*/

/** A quantity, or a plain number as a dimensionless one, with its unit read. */
interface Measured {
	readonly value: number
	readonly unit: Unit
}

/** An operand with its unit read; an error for unit text the table can't read (a value saved by a newer version). */
function measured(operand: Quantity | number): Measured | CellError {
	if (typeof operand === 'number') return { value: operand, unit: noUnit }
	const unit = parseUnit(operand.unit)
	if (!unit) return err('#VALUE!', `${operand.unit} is not a unit Oxidian knows.`)
	if (isUnitProblem(unit)) return err('#VALUE!', unit.problem)
	return { value: operand.value, unit }
}

/** An answer in a unit: a plain number when the unit cancelled out, else a quantity; `#NUM!` when not finite. */
function inUnit(value: number, unit: Unit): Quantity | number | CellError {
	if (!Number.isFinite(value)) return err('#NUM!', 'The answer is not a real, finite number.')
	return unit.parts.length === 0 ? value : quantity(value, unit.text)
}

/** Both units' names and what they measure, for messages: "km (a length) and s (a time)". */
function described(a: Unit, b: Unit): string {
	const one = (unit: Unit) => {
		const what = dimensionName(unit.dimension)
		return what ? `${unit.text} (${what})` : unit.text
	}
	return `${one(a)} and ${one(b)}`
}

/*
	──────────────────────────────
	          Arithmetic
	──────────────────────────────
*/

/** The operators quantity arithmetic does. */
export type QuantityOperator = '+' | '-' | '*' | '/' | '^' | '%'

/**
 * One operator on a quantity and a plain number or another quantity (a plain number counts as
 * dimensionless). See the module note for what each operator does with units.
 * @returns the answer (a plain number when the units cancel out), or an error: division by zero, units
 *   of different kinds added, a plain number added to a quantity, a power that isn't a plain number, or
 *   a currency with no rate yet
 */
export function quantityOperate(op: QuantityOperator, a: Quantity | number, b: Quantity | number): Quantity | number | CellError {
	const left = measured(a)
	if (isCellError(left)) return left
	const right = measured(b)
	if (isCellError(right)) return right

	switch (op) {
		case '+':
		case '-':
			return sum(op, left, right)
		case '*':
			return product(left, right, 1)
		case '/':
			if (right.value === 0) return err('#DIV/0!', 'Function DIVIDE parameter 2 cannot be zero.')
			return product(left, right, -1)
		case '^':
			return raised(left, right)
		case '%':
			return remainder(left, right)
	}
}

/** `a + b` or `a - b`: in one unit, converting to the smaller of the two (temperatures by their own rules). */
function sum(op: '+' | '-', left: Measured, right: Measured): Quantity | number | CellError {
	const combine = (x: number, y: number) => roundSum(op === '+' ? x + y : x - y, x, y)
	// Before the same-unit shortcut: `25 °C - 15 °C` is a difference, 10 Δ°C, not a reading.
	const temperatures = temperatureSum(op, left, right)
	if (temperatures) return temperatures
	if (left.unit.text === right.unit.text) return inUnit(combine(left.value, right.value), left.unit)

	const verb = op === '+' ? 'added' : 'subtracted'
	if (left.unit.parts.length === 0 || right.unit.parts.length === 0) {
		return err('#VALUE!', `A plain number and a quantity in ${left.unit.text || right.unit.text} can't be ${verb}: give the number a unit.`)
	}
	if (!sameDimension(left.unit.dimension, right.unit.dimension)) return err('#VALUE!', `${described(left.unit, right.unit)} can't be ${verb}.`)

	const leftSize = unitScale(left.unit)
	if (isCellError(leftSize)) return leftSize
	const rightSize = unitScale(right.unit)
	if (isCellError(rightSize)) return rightSize
	const target = rightSize < leftSize ? right.unit : left.unit
	const x = convertAmount(left.value, left.unit, target)
	if (isCellError(x)) return x
	const y = convertAmount(right.value, right.unit, target)
	if (isCellError(y)) return y
	return inUnit(combine(x, y), target)
}

/**
 * A sum or difference rounded to the digits its operands carry: 15 significant digits of the larger, as
 * Sheets keeps them, so `300 K - 293.15 K` is 6.85 rather than 6.850000000000023 (rounding the answer alone
 * to 15 digits keeps that noise once most digits cancel).
 */
function roundSum(result: number, x: number, y: number): number {
	const scale = Math.max(Math.abs(x), Math.abs(y))
	if (!Number.isFinite(result) || result === 0 || scale === 0) return result
	const decimals = 15 - Math.ceil(Math.log10(scale))
	return decimals < 0 || decimals > 100 ? roundNoise(result) : Number(result.toFixed(decimals))
}

/** The difference unit of a temperature reading's scale: `°C` gives `Δ°C`. */
const differenceOf = (reading: Unit): Unit | null => {
	const unit = parseUnit(`Δ${reading.text}`)
	return unit && !isUnitProblem(unit) ? unit : null
}

/**
 * A sum where a temperature reading takes part (`temperatureOf` kind `reading`: °C, °F). Null when neither
 * side is one, so the sum is an ordinary one (differences and absolute scales add like any unit).
 * - reading ± difference (or kelvin, read as degrees): a reading, the degrees moved into its scale's size;
 * - reading − reading: a difference in the left scale (`25 °C - 59 °F` is 10 Δ°C);
 * - absolute − reading: the reading moved onto the absolute scale first (`300 K - 20 °C` is 6.85 K);
 * - reading + reading, or a difference minus a reading: refused, as they mean nothing.
 */
function temperatureSum(op: '+' | '-', left: Measured, right: Measured): Quantity | number | CellError | null {
	const l = temperatureOf(left.unit)
	const r = temperatureOf(right.unit)
	if (l?.kind !== 'reading' && r?.kind !== 'reading') return null
	if (!l || !r) return null

	if (l.kind === 'reading' && r.kind === 'reading') {
		if (op === '+') return err('#VALUE!', `Two temperature readings can't be added: add a difference of degrees instead (Δ${right.unit.text}).`)
		const difference = differenceOf(left.unit)
		const subtracted = convertAmount(right.value, right.unit, left.unit)
		if (!difference || isCellError(subtracted)) return err('#VALUE!', `${left.unit.text} and ${right.unit.text} can't be subtracted.`)
		return inUnit(roundSum(left.value - subtracted, left.value, subtracted), difference)
	}
	// A difference (or an absolute scale, read as degrees) moved into the reading's degree size.
	if (l.kind === 'reading') {
		const degrees = (right.value * l.perDegree) / r.perDegree
		return inUnit(roundSum(op === '+' ? left.value + degrees : left.value - degrees, left.value, degrees), left.unit)
	}
	if (op === '+') return inUnit(roundSum(right.value + (left.value * r.perDegree) / l.perDegree, right.value, left.value), right.unit)
	if (l.kind === 'absolute') {
		const subtracted = convertAmount(right.value, right.unit, left.unit)
		return isCellError(subtracted) ? subtracted : inUnit(roundSum(left.value - subtracted, left.value, subtracted), left.unit)
	}
	return err('#VALUE!', `A temperature reading (${right.unit.text}) can't be subtracted from a difference of degrees.`)
}

/** Coherent SI units: size 1 in base units, so a product of them is named without a factor. */
const coherentNames = ['N', 'J', 'W', 'Pa', 'V', 'Ω', 'm', 'kg', 's', 'A', 'K']

/** The coherent unit a product of coherent units is, when it is one (`kg·m/s^2` is N); null otherwise. */
function namedCoherent(unit: Unit): Unit | null {
	if (unit.parts.length < 2) return null
	const coherent = unit.parts.every(({ named }) => !named.unit.currency && named.unit.temperature !== 'reading' && named.unit.factor * (named.prefix?.scale ?? 1) === 1)
	if (!coherent) return null
	for (const name of coherentNames) {
		const candidate = parseUnit(name)
		if (candidate && !isUnitProblem(candidate) && sameDimension(candidate.dimension, unit.dimension)) return { ...candidate, notes: unit.notes }
	}
	return null
}

/**
 * `a * b` (`power` 1) or `a / b` (`power` -1): powers of equal units add up, and a unit of the same kind as
 * one already there is converted into it (`km * m` is `km^2`), so a quotient of one kind is a plain number.
 */
function product(left: Measured, right: Measured, power: 1 | -1): Quantity | number | CellError {
	let value = power === 1 ? left.value * right.value : left.value / right.value
	const parts: UnitPart[] = [...left.unit.parts]
	for (const part of right.unit.parts) {
		const added = part.power * power
		const same = parts.findIndex((existing) => sameNamed(existing.named, part.named))
		const kin = same === -1 ? parts.findIndex((existing) => convertsInto(existing, part)) : -1
		if (same !== -1) {
			parts[same] = { named: parts[same].named, power: parts[same].power + added }
		} else if (kin !== -1) {
			const into = parts[kin]
			const ratio = convertAmount(1, unitOf([{ named: part.named, power: 1 }]), unitOf([{ named: into.named, power: 1 }]))
			if (isCellError(ratio)) return ratio
			value *= ratio ** added
			parts[kin] = { named: into.named, power: into.power + added }
		} else {
			parts.push({ named: part.named, power: added })
		}
	}
	const unit = unitOf(parts, [...left.unit.notes, ...right.unit.notes])
	return inUnit(roundNoise(value), namedCoherent(unit) ?? unit)
}

/**
 * Whether a part of the right operand converts into a part already in the product: the same kind of unit
 * (two lengths), never a currency (that needs the day's rate, which a product shouldn't quietly use) and
 * never a temperature reading.
 */
function convertsInto(existing: UnitPart, part: UnitPart): boolean {
	const a = existing.named.unit
	const b = part.named.unit
	if (a.currency || b.currency || a.temperature === 'reading' || b.temperature === 'reading') return false
	return sameDimension(a.dimension, b.dimension)
}

/** `a ^ n`: a plain power, or each unit's power multiplied, which must stay whole (`(4 m^2)^0.5` is 2 m). */
function raised(left: Measured, right: Measured): Quantity | number | CellError {
	if (right.unit.parts.length > 0) return err('#VALUE!', `A power must be a plain number, not ${right.unit.text}.`)
	if (left.value === 0 && right.value < 0) return err('#DIV/0!', 'Function POW parameter 1 cannot be zero when parameter 2 is negative.')
	if (left.unit.parts.length === 0) return inUnit(left.value ** right.value, noUnit)
	const powers = left.unit.parts.map((part) => part.power * right.value)
	if (!powers.every(Number.isInteger)) return err('#VALUE!', `${left.unit.text} to the power ${right.value} isn't a unit: the powers of its units must stay whole numbers.`)
	return inUnit(roundNoise(left.value ** right.value), unitPower(left.unit, right.value))
}

/** `a % b`: the remainder in the left unit, the right converted into it first. */
function remainder(left: Measured, right: Measured): Quantity | number | CellError {
	const divisor = right.unit.parts.length === 0 ? right.value : convertAmount(right.value, right.unit, left.unit)
	if (isCellError(divisor)) return divisor
	if (divisor === 0) return err('#DIV/0!', 'Function MOD parameter 2 cannot be zero.')
	return inUnit(roundNoise(left.value % divisor), left.unit)
}

/*
	──────────────────────────────
	   Comparing and coercing
	──────────────────────────────
*/

/**
 * Two quantities in order: the right converted into the left's unit, compared at 15 digits.
 * @returns negative, 0 or positive; or an error when the units measure different things or a currency has
 *   no rate yet
 */
export function compareQuantities(a: Quantity, b: Quantity): number | CellError {
	if (a.unit === b.unit) return a.value === b.value ? 0 : a.value < b.value ? -1 : 1
	const left = measured(a)
	if (isCellError(left)) return left
	const right = measured(b)
	if (isCellError(right)) return right
	if (!sameDimension(left.unit.dimension, right.unit.dimension)) return err('#VALUE!', `${described(left.unit, right.unit)} can't be compared.`)
	const converted = convertAmount(right.value, right.unit, left.unit)
	if (isCellError(converted)) return converted
	const x = roundNoise(left.value)
	const y = roundNoise(converted)
	return x === y ? 0 : x < y ? -1 : 1
}

/**
 * A quantity where a Sheets function wants a plain number: a dimensionless amount as it is, an angle in
 * radians (`SIN(30°)`), anything else `#VALUE!` naming the unit.
 * @param fn - the function or operator name, for the message
 * @param position - the 1-based parameter position, for the message
 */
export function quantityToReal(value: Quantity, fn: string, position: number): number | CellError {
	if (value.unit === '') return value.value
	const unit = parseUnit(value.unit)
	if (unit && !isUnitProblem(unit) && isDimensionless(unit.dimension)) return value.value
	// An angle in radians, unrounded: SIN(30°) must see π/6 to the last digit, not 15 of them.
	if (unit && !isUnitProblem(unit) && sameDimension(unit.dimension, angleDimension)) {
		const scale = unitScale(unit)
		return isCellError(scale) ? scale : value.value * scale
	}
	return err('#VALUE!', `Function ${fn} parameter ${position} expects a number, but ${value.value} ${value.unit} has the unit ${value.unit}.`)
}

/** A duration in days (`3 weeks` is 21), for date arithmetic; null for a quantity that isn't a time. */
export function quantityInDays(value: Quantity): number | null {
	const unit = parseUnit(value.unit)
	const day = parseUnit('d')
	if (!unit || isUnitProblem(unit) || !day || isUnitProblem(day) || !sameDimension(unit.dimension, day.dimension)) return null
	const amount = convertAmount(value.value, unit, day)
	return isCellError(amount) ? null : amount
}

/**
 * A quantity's amount in base units, for the total order sort and MATCH use (`5 km` as 5000): a temperature
 * reading in kelvin, a currency by its own amount (its size moves with the rates, and an order shouldn't),
 * a unit the table can't read by its amount.
 */
export function orderAmount(value: Quantity): number {
	const unit = parseUnit(value.unit)
	if (!unit || isUnitProblem(unit) || unit.parts.some((part) => part.named.unit.currency)) return value.value
	const kelvin = parseUnit('K')
	if (temperatureOf(unit)?.kind === 'reading' && kelvin && !isUnitProblem(kelvin)) {
		const amount = convertAmount(value.value, unit, kelvin)
		return isCellError(amount) ? value.value : amount
	}
	const scale = unitScale(unit)
	return isCellError(scale) ? value.value : value.value * scale
}

/**
 * The error for an aggregate (SUM, AVERAGE…) or a comparison that met amounts in two units, or an amount
 * with a unit and a plain number: their amounts can't be put together as plain numbers.
 */
export function unitsDiffer(left: string, right: string): CellError {
	const units = left === right ? left : [left, right].filter(Boolean).join(' and ')
	const fix = left && right ? 'convert them to one unit first (with in in a note, or CONVERT in a formula)' : 'give the plain number a unit'
	return err('#VALUE!', `Amounts in ${units || 'these units'} can't be used together this way: ${fix}.`)
}
