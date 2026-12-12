/*
	──────────────────────────────
	     Converting between units
	──────────────────────────────
	How big a unit is in base units, and an amount moved from one unit to another of the same
	dimension. Temperatures are the exception to "multiply by the ratio": a reading on a scale
	(`100 °F`) converts through the scale's zero, a difference (`Δ°F`) by the degree's size only.

	→ KEY: inside a product or quotient (`J/(kg·°C)`) a degree is always a difference; only a lone
	  reading (`°C`, `°F`) has a zero.
	→ NOTE: answers are rounded to 15 significant digits, as Sheets' CONVERT shows them, so
	  `1 in in cm` is exactly 2.54 rather than 2.5399999999999996.
*/

import { err } from '../../sheets/engine/values'
import { isCellError, type CellError } from '../../sheets/model'
import { euroPer } from './currency'
import { dimensionName, sameDimension } from './dimension'
import type { TemperatureKind } from './table'
import type { Unit } from './unit'

/**
 * Base units in one of a unit: the product of each part's size to its power; a currency's size is today's
 * rate in euros.
 * Side effect: a currency asks for rates when they are missing or due (`currency.ts` `euroPer`).
 * @returns the size, or the error saying why a currency has no rate yet
 */
export function unitScale(unit: Unit): number | CellError {
	let scale = 1
	for (const { named, power } of unit.parts) {
		const size = named.unit.currency ? euroPer(named.unit.symbol) : named.unit.factor * (named.prefix?.scale ?? 1)
		if (isCellError(size)) return size
		scale *= size ** power
	}
	return scale
}

/** A unit that is one temperature to the first power: its kind, degrees per degree Celsius, and reading at 0 °C. */
export interface TemperatureScale {
	readonly kind: TemperatureKind
	/** Degrees of this scale per degree Celsius (°F 1.8, mK 1000). */
	readonly perDegree: number
	/** Its reading at 0 °C (°F 32, K 273.15); 0 for a difference, which has no zero. */
	readonly zero: number
}

/** A unit that is one temperature to the first power, as a scale; null for any other unit. */
export function temperatureOf(unit: Unit): TemperatureScale | null {
	if (unit.parts.length !== 1 || unit.parts[0].power !== 1) return null
	const { unit: def, prefix } = unit.parts[0].named
	if (!def.temperature) return null
	const scale = prefix?.scale ?? 1
	return { kind: def.temperature, perDegree: (def.perDegree ?? 1) / scale, zero: (def.zero ?? 0) / scale }
}

/** Rounds away binary noise, to the 15 significant digits Sheets shows. */
export const roundNoise = (value: number): number => (Number.isFinite(value) && value !== 0 ? Number(value.toPrecision(15)) : value)

/** The error for two units that measure different things. */
export function incompatible(from: Unit, to: Unit): CellError {
	const describe = (unit: Unit) => {
		const what = dimensionName(unit.dimension)
		const name = unit.text === '' ? 'a plain number' : unit.text
		return what && unit.text !== '' ? `${name} is ${what}` : `${name} measures something else`
	}
	return err('#VALUE!', `Can't convert ${from.text || 'a plain number'} to ${to.text || 'a plain number'}: ${describe(from)} and ${describe(to)}.`)
}

/**
 * An amount in one unit, in another unit of the same dimension.
 * @returns the amount, or `#VALUE!` when the units measure different things or a temperature reading would
 *   become a difference (or the other way), or `#N/A` when a currency has no rate yet
 * @example convertAmount(5, km, mi) // 3.10685596118667
 * @example convertAmount(100, °F, °C) // 37.7777777777778
 */
export function convertAmount(value: number, fromUnit: Unit, toUnit: Unit): number | CellError {
	if (!sameDimension(fromUnit.dimension, toUnit.dimension)) return incompatible(fromUnit, toUnit)
	if (fromUnit.text === toUnit.text) return value
	const fromTemperature = temperatureOf(fromUnit)
	const toTemperature = temperatureOf(toUnit)
	if (fromTemperature?.kind === 'reading' || toTemperature?.kind === 'reading') {
		if (fromTemperature?.kind === 'difference' || toTemperature?.kind === 'difference') return readingAndDifference(fromUnit, toUnit)
		// One reading, and an absolute scale or another reading: through Celsius, as Sheets' CONVERT does, so
		// 59 °F is exactly 15 °C (through kelvin it was 15.0000000000001).
		// A product of temperatures (`K·kK/mK`) has no zero to convert a reading through.
		if (!fromTemperature || !toTemperature) return incompatible(fromUnit, toUnit)
		return roundNoise(((value - fromTemperature.zero) / fromTemperature.perDegree) * toTemperature.perDegree + toTemperature.zero)
	}
	const fromSize = unitScale(fromUnit)
	if (isCellError(fromSize)) return fromSize
	const toSize = unitScale(toUnit)
	if (isCellError(toSize)) return toSize
	return roundNoise((value * fromSize) / toSize)
}

/** The error for a temperature reading meeting a difference where one would become the other. */
function readingAndDifference(from: Unit, to: Unit): CellError {
	return err('#VALUE!', `${from.text} and ${to.text} don't convert: one is a temperature reading and the other a difference of degrees (written with Δ).`)
}
