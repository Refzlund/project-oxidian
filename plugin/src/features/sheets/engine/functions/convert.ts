/*
	──────────────────────────────
	          CONVERT
	──────────────────────────────
	Google Sheets' CONVERT with its unit codes (case-sensitive, as in Sheets): the units its help
	page lists by category, Excel's alternative spellings of them (`s`, `mn`, `L`, `cel`…), metric
	prefixes (`kg`, `cm`, `kPa`) and binary prefixes for bits and bytes (`Kibyte`), and any length
	squared or cubed (`cm^2`, `ft3`).

	→ NOTE: not formula.js: its table reads "C" as coulomb (so `CONVERT(32, "C", "F")` is #N/A
	  where Sheets gives 89.6), its electronvolt is 1.602 J instead of 1.602e-19 J, its
	  astronomical unit 1.5e-11 m, its pica and Pica swapped, and "h" both hour and horsepower.
	→ Results are rounded to 15 significant digits, as Sheets shows them, so
	  `CONVERT(1, "in", "cm")` is exactly 2.54.
	→ KEY: a code Sheets doesn't know is looked up in Oxidian's unit table instead (`math/units/`), so
	  every unit note maths reads converts in formulas and cells too: `CONVERT(1, "bar", "psi")`,
	  `CONVERT(250, "USD", "DKK")` (by the day's rates). Sheets answers #N/A there, so only an error
	  becomes an answer; every code Sheets knows keeps Sheets' meaning and size, even beside a table
	  unit (`"oz"` is a fluid ounce here, `"h"` horsepower, `"cal"` the IT calorie: `convertUnit`), and
	  codes stay case-sensitive. Adopted under the Math goal ([[Unit conversions]]), reversible.
	→ NOTE: a quantity as the value (`=CONVERT($d, "km", "mi")` with `$d` 5 km) is first converted to
	  the start unit; the answer is a plain number, as Sheets' functions answer.
*/

import { convertAmount } from '../../../math/units/convert'
import { isUnitProblem, parseUnit, unitOf as unitFromParts, type Unit as TableUnit } from '../../../math/units/unit'
import { isRich } from '../../../math/value'
import { isCellError, type CellError } from '../../model'
import { err, toNumber, toText, type Scalar } from '../values'
import { finite, lifted } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** What a unit measures; only units of the same quantity convert. */
type Quantity =
	| 'mass'
	| 'length'
	| 'time'
	| 'pressure'
	| 'force'
	| 'energy'
	| 'power'
	| 'magnetism'
	| 'temperature'
	| 'volume'
	| 'area'
	| 'information'
	| 'speed'

/** One unit: its quantity, its size in that quantity's base unit, and whether it takes prefixes. */
interface Unit {
	quantity: Quantity
	/** The unit in base units (kg, m, s, Pa, N, J, W, T, kelvin, m³, m², bit, m/s). */
	factor: number
	/** Takes a metric prefix (`k`, `m`…), or binary ones for `bit` and `byte`. */
	prefixable: boolean
}

/** Inches in metres, for the derived lengths. */
const inch = 0.0254

/** Units by code; each row lists the codes that name the unit. */
const unitRows: [codes: string[], quantity: Quantity, factor: number, prefixable?: boolean][] = [
	[['g'], 'mass', 0.001, true],
	[['u'], 'mass', 1.66053886282828e-27, true],
	[['grain'], 'mass', 6.479891e-5],
	[['ozm'], 'mass', 0.028349523125],
	[['lbm'], 'mass', 0.45359237],
	[['stone'], 'mass', 6.35029318],
	[['sg'], 'mass', (0.45359237 * 9.80665) / 0.3048],
	[['cwt', 'shweight'], 'mass', 45.359237],
	[['uk_cwt', 'lcwt', 'hweight'], 'mass', 50.80234544],
	[['ton'], 'mass', 907.18474],
	[['uk_ton', 'LTON', 'brton'], 'mass', 1016.0469088],

	[['m'], 'length', 1, true],
	[['ang'], 'length', 1e-10, true],
	[['Picapt', 'Pica'], 'length', inch / 72],
	[['pica'], 'length', inch / 6],
	[['in'], 'length', inch],
	[['ft'], 'length', 12 * inch],
	[['yd'], 'length', 36 * inch],
	[['ell'], 'length', 1.143],
	[['mi'], 'length', 1609.344],
	[['survey_mi'], 'length', 6336000 / 3937],
	[['Nmi'], 'length', 1852],
	[['ly'], 'length', 9460730472580800, true],
	[['parsec', 'pc'], 'length', 30856775814671900, true],

	[['sec', 's'], 'time', 1, true],
	[['min', 'mn'], 'time', 60],
	[['hr'], 'time', 3600],
	[['day', 'd'], 'time', 86400],
	[['yr'], 'time', 31557600],

	[['Pa', 'p'], 'pressure', 1, true],
	[['mmHg'], 'pressure', 133.322, true],
	[['Torr'], 'pressure', 101325 / 760],
	[['psi'], 'pressure', 6894.757293168361],
	[['atm', 'at'], 'pressure', 101325, true],

	[['dyn', 'dy'], 'force', 1e-5, true],
	[['pond'], 'force', 0.00980665, true],
	[['N'], 'force', 1, true],
	[['lbf'], 'force', 4.4482216152605],

	[['eV', 'ev'], 'energy', 1.602176634e-19, true],
	[['e'], 'energy', 1e-7, true],
	[['J'], 'energy', 1, true],
	[['flb'], 'energy', 0.3048 * 4.4482216152605],
	[['c'], 'energy', 4.184, true],
	[['cal'], 'energy', 4.1868, true],
	[['BTU', 'btu'], 'energy', 1055.05585262],
	[['Wh', 'wh'], 'energy', 3600, true],
	[['HPh', 'hh'], 'energy', 745.69987158227022 * 3600],

	[['W', 'w'], 'power', 1, true],
	[['PS'], 'power', 735.49875],
	[['HP', 'h'], 'power', 745.69987158227022],

	[['ga'], 'magnetism', 1e-4, true],
	[['T'], 'magnetism', 1, true],

	[['tsp'], 'volume', 4.92892159375e-6],
	[['tspm'], 'volume', 5e-6],
	[['tbs'], 'volume', 3 * 4.92892159375e-6],
	[['oz'], 'volume', 6 * 4.92892159375e-6],
	[['cup'], 'volume', 48 * 4.92892159375e-6],
	[['pt', 'us_pt'], 'volume', 96 * 4.92892159375e-6],
	[['uk_pt'], 'volume', 5.6826125e-4],
	[['qt'], 'volume', 192 * 4.92892159375e-6],
	[['uk_qt'], 'volume', 2 * 5.6826125e-4],
	[['gal'], 'volume', 3.785411784e-3],
	[['uk_gal'], 'volume', 4.54609e-3],
	[['l', 'L', 'lt'], 'volume', 1e-3, true],
	[['bushel'], 'volume', 0.03523907016688],
	[['barrel'], 'volume', 42 * 3.785411784e-3],
	[['MTON'], 'volume', 40 * (12 * inch) ** 3],
	[['GRT', 'regton'], 'volume', 100 * (12 * inch) ** 3],

	[['ar'], 'area', 100],
	[['Morgen'], 'area', 2500],
	[['uk_acre'], 'area', 4046.8564224],
	[['us_acre'], 'area', 43560 * (1200 / 3937) ** 2],
	[['ha'], 'area', 10000],

	[['bit'], 'information', 1, true],
	[['byte'], 'information', 8, true],

	[['m/hr', 'm/h'], 'speed', 1 / 3600, true],
	[['mph'], 'speed', 0.44704],
	[['kn'], 'speed', 1852 / 3600],
	[['admkn'], 'speed', 1853.184 / 3600],
	[['m/s', 'm/sec'], 'speed', 1, true]
]

/** Each code Sheets' CONVERT knows without a prefix, with what it measures and its size, for the tests that compare it with the unit table. */
export function sheetsUnitCodes(): ReadonlyMap<string, { quantity: string; factor: number }> {
	const codes = new Map<string, { quantity: string; factor: number }>()
	for (const [code, unit] of units) codes.set(code, { quantity: unit.quantity, factor: unit.factor })
	for (const [code, scale] of Object.entries(temperatures)) codes.set(code, { quantity: 'temperature', factor: scale.perDegree })
	return codes
}

/** Every unit by each of its codes. */
const units = new Map<string, Unit>(
	unitRows.flatMap(([codes, quantity, factor, prefixable = false]) => codes.map((code) => [code, { quantity, factor, prefixable }] as const))
)

/** Metric prefixes, longest first so `da` wins over `d`. */
const metricPrefixes: [string, number][] = [
	['da', 1e1], ['Y', 1e24], ['Z', 1e21], ['E', 1e18], ['P', 1e15], ['T', 1e12], ['G', 1e9], ['M', 1e6], ['k', 1e3], ['h', 1e2],
	['d', 1e-1], ['c', 1e-2], ['m', 1e-3], ['u', 1e-6], ['µ', 1e-6], ['n', 1e-9], ['p', 1e-12], ['f', 1e-15], ['a', 1e-18], ['z', 1e-21], ['y', 1e-24]
]

/** Binary prefixes, for `bit` and `byte` only. */
const binaryPrefixes: [string, number][] = [
	['Yi', 2 ** 80], ['Zi', 2 ** 70], ['Ei', 2 ** 60], ['Pi', 2 ** 50], ['Ti', 2 ** 40], ['Gi', 2 ** 30], ['Mi', 2 ** 20], ['ki', 2 ** 10], ['Ki', 2 ** 10]
]

/** A code as a unit: exact codes first, then prefixed ones, then lengths squared or cubed. */
function unitOf(code: string): Unit | null {
	const exact = units.get(code)
	if (exact) return exact

	for (const [prefix, scale] of [...binaryPrefixes, ...metricPrefixes]) {
		if (!code.startsWith(prefix)) continue
		const rest = code.slice(prefix.length)
		const unit = units.get(rest)
		const binary = binaryPrefixes.some(([p]) => p === prefix)
		if (!unit?.prefixable) continue
		if (binary && unit.quantity !== 'information') continue
		return { ...unit, factor: unit.factor * scale }
	}

	const power = /^(.+?)\^?([23])$/.exec(code)
	if (power) {
		const length = unitOf(power[1])
		if (length?.quantity === 'length') {
			const exponent = Number(power[2])
			return { quantity: exponent === 2 ? 'area' : 'volume', factor: length.factor ** exponent, prefixable: false }
		}
	}
	return null
}

/**
 * A temperature scale: degrees Celsius times `perDegree`, plus `zero` (the reading at 0 °C).
 * → Between two absolute scales (kelvin, prefixed kelvin, Rankine) a reading is only rescaled;
 *   between any others it goes through Celsius. Through kelvin, CONVERT(-47.2, "F", "C") came out
 *   -43.9999999999999 instead of -44; through Celsius, CONVERT(1, "mK", "K") came out
 *   0.000999999999976 instead of 0.001.
 */
interface TemperatureScale {
	/** Degrees of this scale per degree Celsius. */
	perDegree: number
	/** The reading at 0 °C. */
	zero: number
	/** Zero means absolute zero (kelvin, Rankine), so two such scales differ only in size. */
	absolute: boolean
}

/** Temperature codes by name. */
const temperatures: Record<string, TemperatureScale> = {
	C: { perDegree: 1, zero: 0, absolute: false },
	cel: { perDegree: 1, zero: 0, absolute: false },
	F: { perDegree: 9 / 5, zero: 32, absolute: false },
	fah: { perDegree: 9 / 5, zero: 32, absolute: false },
	K: { perDegree: 1, zero: 273.15, absolute: true },
	kel: { perDegree: 1, zero: 273.15, absolute: true },
	Rank: { perDegree: 9 / 5, zero: 491.67, absolute: true },
	Reau: { perDegree: 4 / 5, zero: 0, absolute: false }
}

/** A temperature code (`C`, `F`, `K`, or kelvin with a metric prefix like `mK`) as its scale, or null. */
function temperatureOf(code: string): TemperatureScale | null {
	if (Object.hasOwn(temperatures, code)) return temperatures[code]
	const prefix = metricPrefixes.find(([symbol]) => `${symbol}K` === code)
	if (!prefix) return null
	return { perDegree: 1 / prefix[1], zero: 273.15 / prefix[1], absolute: true }
}

/** A reading converted from one temperature scale to another. */
function convertTemperature(value: number, from: TemperatureScale, to: TemperatureScale): number {
	if (from.absolute && to.absolute) return (value * to.perDegree) / from.perDegree
	return ((value - from.zero) / from.perDegree) * to.perDegree + to.zero
}

/** `#N/A` for a unit code CONVERT doesn't know, or two units that measure different things. */
const invalidUnits = (from: string, to: string) => err('#N/A', `Function CONVERT parameter 2 and 3 ('${from}', '${to}') are not compatible units.`)

/** A unit text of Oxidian's table, read exactly as written (Sheets' codes are case-sensitive); null when it isn't one. */
function tableUnit(code: string): TableUnit | null {
	const unit = parseUnit(code, false)
	return unit && !isUnitProblem(unit) && unit.parts.length > 0 ? unit : null
}

/** The table's unit for the base unit of each of Sheets' quantities, which their factors are given in. */
const baseUnits: Record<Quantity, string | null> = {
	mass: 'kg',
	length: 'm',
	time: 's',
	pressure: 'Pa',
	force: 'N',
	energy: 'J',
	power: 'W',
	magnetism: null,
	temperature: null,
	volume: 'm^3',
	area: 'm^2',
	information: 'bit',
	speed: 'm/s'
}

/** Sheets' temperature codes as the table writes them (Réaumur has no counterpart). */
const temperatureUnits: Record<string, string> = { C: '°C', cel: '°C', F: '°F', fah: '°F', K: 'K', kel: 'K', Rank: '°R' }

/**
 * What a CONVERT code means, as a unit of the table: a code Sheets knows by Sheets' meaning and size (`"oz"` a
 * fluid ounce, `"cal"` the IT calorie), any other by the table's. Null when neither knows it, or Sheets' unit
 * has no counterpart there (gauss, tesla, Réaumur).
 */
function convertUnit(code: string): TableUnit | null {
	if (Object.hasOwn(temperatures, code)) return Object.hasOwn(temperatureUnits, code) ? tableUnit(temperatureUnits[code]) : null
	const sheets = temperatureOf(code) ? null : unitOf(code)
	if (!sheets) return tableUnit(code)
	const base = baseUnits[sheets.quantity]
	const baseUnit = base === null ? null : tableUnit(base)
	if (!baseUnit) return null
	return unitFromParts([{ named: { unit: { symbol: code, name: code, dimension: baseUnit.dimension, factor: sheets.factor }, prefix: null }, power: 1 }])
}

/**
 * CONVERT through Oxidian's unit table, for codes Sheets doesn't know (see the module note); a code Sheets
 * knows keeps Sheets' meaning (`convertUnit`), so `"cal"` is the same calorie whatever it is converted to.
 * @returns the answer, or null when a code means nothing to either (CONVERT's own #N/A then)
 */
function convertByTable(value: number, from: string, to: string): Scalar | null {
	const fromUnit = convertUnit(from)
	const toUnit = convertUnit(to)
	if (!fromUnit || !toUnit) return null
	const answer = convertAmount(value, fromUnit, toUnit)
	if (isCellError(answer)) return answer.error === '#N/A' ? answer : invalidUnits(from, to)
	return finite(Number(answer.toPrecision(15)), 'CONVERT')
}

/** CONVERT's value: a number, or a quantity converted to the start unit (`CONVERT($d, "km", "mi")`). */
function startValue(value: Scalar, from: string): number | CellError {
	if (!isRich(value) || value.kind !== 'quantity' || value.unit === '') return toNumber(value, 'CONVERT', 1)
	const own = parseUnit(value.unit)
	const start = convertUnit(from)
	if (!own || isUnitProblem(own) || !start) return err('#VALUE!', `Function CONVERT parameter 1 is ${value.value} ${value.unit}, which can't be read in ${from}.`)
	return convertAmount(value.value, own, start)
}

/** CONVERT for one value: a number between two units of the same quantity. */
const convert = lifted(([valueArg, fromArg, toArg]): Scalar => {
	const from = toText(fromArg)
	const to = toText(toArg)
	if (isCellError(from)) return startValueError(valueArg) ?? from
	if (isCellError(to)) return startValueError(valueArg) ?? to
	const value = startValue(valueArg, from)
	if (isCellError(value)) return value

	const fromTemperature = temperatureOf(from)
	const toTemperature = temperatureOf(to)
	const fromUnit = fromTemperature ? null : unitOf(from)
	const toUnit = toTemperature ? null : unitOf(to)
	// Sheets knows neither code, or one of them: Oxidian's table may know both.
	if ((!fromTemperature && !fromUnit) || (!toTemperature && !toUnit)) return convertByTable(value, from, to) ?? invalidUnits(from, to)

	if (fromTemperature || toTemperature) {
		if (!fromTemperature || !toTemperature) return invalidUnits(from, to)
		return finite(Number(convertTemperature(value, fromTemperature, toTemperature).toPrecision(15)), 'CONVERT')
	}
	if (!fromUnit || !toUnit || fromUnit.quantity !== toUnit.quantity) return invalidUnits(from, to)
	return finite(Number(((value * fromUnit.factor) / toUnit.factor).toPrecision(15)), 'CONVERT')
})

/** The value argument's own error, which Sheets reports before a bad unit (`CONVERT("a", 1/0, …)` is #VALUE!). */
function startValueError(value: Scalar): CellError | null {
	const number = toNumber(value, 'CONVERT', 1)
	return isCellError(number) ? number : null
}

/** CONVERT. */
export const convertFunctions: FunctionDefinition[] = [
	define('Engineering', 'CONVERT(value, start_unit, end_unit)', 'Converts a number from one unit of measure to another, such as "in" to "cm" or "C" to "F".', convert)
]
