/*
	The unit table against the task's list ([[Unit conversions]], "At least the Windows Calculator set"):
	every unit in it reads, converts to the value the calculator gives, and goes back again; and the name
	rules of the task note hold.
*/

import { describe, expect, test } from 'bun:test'
import { sheetsUnitCodes } from '../../sheets/engine/functions/convert'
import { isCellError } from '../../sheets/model'
import { convertAmount } from './convert'
import { dimensionName } from './dimension'
import { allNames, shadowedNames } from './names'
import { isUnitProblem, parseUnit, type Unit } from './unit'

/** A unit that must read. */
function unit(text: string): Unit {
	const reading = parseUnit(text)
	if (!reading || isUnitProblem(reading)) throw new Error(`${text} doesn't read as a unit: ${JSON.stringify(reading)}`)
	return reading
}

/** An amount converted, which must succeed. */
function convert(value: number, from: string, to: string): number {
	const answer = convertAmount(value, unit(from), unit(to))
	if (isCellError(answer)) throw new Error(`${value} ${from} in ${to}: ${answer.message}`)
	return answer
}

/** Whether two numbers agree to 12 significant digits. */
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b))

/**
 * Each kind of the task's table: every unit in it as `[amount, unit, expected amount, other unit]`, the
 * expected figures being the units' definitions (as Windows Calculator and Sheets use them).
 */
const kinds: Record<string, [number, string, number, string][]> = {
	volume: [
		[1, 'mL', 1, 'cm^3'],
		[1, 'L', 1000, 'mL'],
		[1, 'm^3', 1000, 'L'],
		[1, 'in^3', 16.387064, 'mL'],
		[1, 'ft^3', 28.316846592, 'L'],
		[1, 'yd^3', 764.554857984, 'L'],
		[1, 'tsp', 4.92892159375, 'mL'],
		[1, 'tbsp', 14.78676478125, 'mL'],
		[1, 'fl oz', 29.5735295625, 'mL'],
		[1, 'cup', 236.5882365, 'mL'],
		[1, 'pt', 473.176473, 'mL'],
		[1, 'qt', 946.352946, 'mL'],
		[1, 'gal', 3.785411784, 'L'],
		[1, 'tsp_UK', 5.91938802083, 'mL'],
		[1, 'tbsp_UK', 17.7581640625, 'mL'],
		[1, 'fl oz_UK', 28.4130625, 'mL'],
		[1, 'pt_UK', 568.26125, 'mL'],
		[1, 'qt_UK', 1136.5225, 'mL'],
		[1, 'gal_UK', 4.54609, 'L']
	],
	length: [
		[1, 'Å', 0.1, 'nm'],
		[1, 'nm', 0.001, 'µm'],
		[1, 'microns', 1000, 'nm'],
		[1, 'mm', 0.1, 'cm'],
		[1, 'cm', 0.01, 'm'],
		[1, 'km', 1000, 'm'],
		[1, 'in', 2.54, 'cm'],
		[1, 'ft', 0.3048, 'm'],
		[1, 'yd', 0.9144, 'm'],
		[1, 'mi', 1.609344, 'km'],
		[1, 'nmi', 1852, 'm']
	],
	mass: [
		[1, 'ct', 200, 'mg'],
		[1, 'mg', 0.1, 'cg'],
		[1, 'cg', 0.1, 'dg'],
		[1, 'dg', 0.1, 'g'],
		[1, 'dag', 10, 'g'],
		[1, 'hg', 100, 'g'],
		[1, 'kg', 1000, 'g'],
		[1, 't', 1000, 'kg'],
		[1, 'oz', 28.349523125, 'g'],
		[1, 'lb', 453.59237, 'g'],
		[1, 'st', 14, 'lb'],
		[1, 'ton_US', 2000, 'lb'],
		[1, 'ton_UK', 2240, 'lb']
	],
	temperature: [
		[100, '°F', 37.7777777777778, '°C'],
		[0, '°C', 273.15, 'K'],
		[-40, '°C', -40, '°F'],
		[0, 'K', -459.67, '°F']
	],
	energy: [
		[1, 'eV', 1.602176634e-19, 'J'],
		[1, 'kJ', 1000, 'J'],
		[1, 'cal', 4.184, 'J'],
		[1, 'kcal', 4184, 'J'],
		[1, 'ft·lbf', 1.3558179483314, 'J'],
		[1, 'BTU', 1055.05585262, 'J'],
		[1, 'kWh', 3.6, 'MJ']
	],
	area: [
		[1, 'mm^2', 0.01, 'cm^2'],
		[1, 'cm^2', 1e-4, 'm^2'],
		[1, 'km^2', 100, 'ha'],
		[1, 'in^2', 6.4516, 'cm^2'],
		[1, 'ft^2', 0.09290304, 'm^2'],
		[1, 'yd^2', 0.83612736, 'm^2'],
		[1, 'mi^2', 640, 'ac'],
		[1, 'ha', 10000, 'm^2'],
		[1, 'ac', 4046.8564224, 'm^2']
	],
	speed: [
		[1, 'cm/s', 0.036, 'km/h'],
		[1, 'm/s', 3.6, 'km/h'],
		[1, 'ft/s', 0.3048, 'm/s'],
		[1, 'mph', 1.609344, 'km/h'],
		[1, 'kn', 1.852, 'km/h'],
		[1, 'Mach', 340.3, 'm/s']
	],
	time: [
		[1, 'ms', 1000, 'µs'],
		[1, 's', 1000, 'ms'],
		[1, 'min', 60, 's'],
		[1, 'h', 60, 'min'],
		[1, 'd', 24, 'h'],
		[1, 'wk', 7, 'd'],
		[1, 'yr', 365.25, 'd']
	],
	power: [
		[1, 'kW', 1000, 'W'],
		[1, 'hp', 745.69987158227, 'W'],
		[1, 'ft·lbf/min', 0.0225969658055233, 'W'],
		[1, 'BTU/min', 17.5842642103333, 'W']
	],
	data: [
		[1, 'nibble', 4, 'bit'],
		[1, 'B', 8, 'bit'],
		[1, 'kB', 1000, 'B'],
		[1, 'KiB', 1024, 'B'],
		[1, 'kbit', 1000, 'bit'],
		[1, 'Kibit', 1024, 'bit'],
		[1, 'MB', 1000, 'kB'],
		[1, 'MiB', 1024, 'KiB'],
		[1, 'GB', 1000, 'MB'],
		[1, 'GiB', 1024, 'MiB'],
		[1, 'TB', 1000, 'GB'],
		[1, 'TiB', 1024, 'GiB'],
		[1, 'PB', 1000, 'TB'],
		[1, 'PiB', 1024, 'TiB'],
		[1, 'EB', 1000, 'PB'],
		[1, 'EiB', 1024, 'PiB'],
		[1, 'ZB', 1000, 'EB'],
		[1, 'ZiB', 1024, 'EiB'],
		[1, 'YB', 1000, 'ZB'],
		[1, 'YiB', 1024, 'ZiB'],
		[1, 'Gbit', 125, 'MB'],
		[1, 'Gibit', 128, 'MiB']
	],
	pressure: [
		[1, 'kPa', 1000, 'Pa'],
		[1, 'bar', 100, 'kPa'],
		[1, 'atm', 101325, 'Pa'],
		[1, 'atm', 760, 'mmHg'],
		[1, 'psi', 6.894757293168, 'kPa']
	],
	angle: [
		[180, '°', Math.PI, 'rad'],
		[400, 'grad', 360, '°']
	]
}

describe('the task table: every unit converts to the calculator figure and back', () => {
	for (const [kind, rows] of Object.entries(kinds)) {
		test(kind, () => {
			const wrong: string[] = []
			for (const [amount, from, expected, to] of rows) {
				const there = convert(amount, from, to)
				const back = convert(there, to, from)
				if (!close(there, expected) || !close(back, amount)) wrong.push(`${amount} ${from} → ${there} ${to} → ${back} ${from} (expected ${expected})`)
			}
			expect(wrong).toEqual([])
		})
	}

	test('each kind is what its units measure', () => {
		const names = Object.fromEntries(Object.entries(kinds).map(([kind, rows]) => [kind, dimensionName(unit(rows[0][1]).dimension)]))
		expect(names).toEqual({
			volume: 'a volume',
			length: 'a length',
			mass: 'a mass',
			temperature: 'a temperature',
			energy: 'an energy',
			area: 'an area',
			speed: 'a speed',
			time: 'a time',
			power: 'a power',
			data: 'an amount of data',
			pressure: 'a pressure',
			angle: 'an angle'
		})
	})

	test('units of different kinds are refused, saying what each measures', () => {
		const answer = convertAmount(1, unit('km'), unit('s'))
		expect(isCellError(answer) && answer.message).toBe("Can't convert km to s: km is a length and s is a time.")
	})
})

describe('reading unit expressions', () => {
	test('products, quotients and powers are written canonically', () => {
		const texts = ['kg*m/s^2', 'kg·m/s²', 'J/(kg·K)', 'J/kg/K', 'J/kg·K', 's⁻¹', 'm²', 'ft3', 'sq ft', 'square metres', 'cubic feet', 'cu in', 'kph', 'cc']
		expect(texts.map((text) => unit(text).text)).toEqual([
			'kg·m/s^2',
			'kg·m/s^2',
			'J/(kg·K)',
			'J/(kg·K)',
			'J/(kg·K)',
			's^-1',
			'm^2',
			'ft^3',
			'ft^2',
			'm^2',
			'ft^3',
			'in^3',
			'km/h',
			'cm^3'
		])
	})

	test('full names, plurals and prefixed names read as their symbols', () => {
		const words = [
			'kilometres',
			'kilometers',
			'metre',
			'feet',
			'inches',
			'milligrams',
			'kilowatt-hours',
			'gibibytes',
			'degrees Celsius',
			'fluid ounces',
			'nautical miles',
			'pounds',
			'hours'
		]
		expect(words.map((text) => unit(text).text)).toEqual(['km', 'km', 'm', 'ft', 'in', 'mg', 'kWh', 'GiB', '°C', 'fl oz', 'nmi', 'lb', 'h'])
	})

	test('nothing else is read: an unknown name, a space inside, a dangling operator', () => {
		expect(['apples', 'km h', 'km/', 'km*', '(km', 'kmh2x'].map((text) => parseUnit(text))).toEqual([null, null, null, null, null, null])
		expect(parseUnit('')).toEqual(expect.objectContaining({ text: '', parts: [] }))
	})
})

describe('the name rules of the task note', () => {
	/** What a name reads as: its unit's full name, its problem, or null. */
	const meaning = (text: string) => {
		const reading = parseUnit(text)
		if (!reading) return null
		if (isUnitProblem(reading)) return reading.problem
		const [part] = reading.parts
		return reading.parts.length === 1 && part.power === 1 ? `${part.named.prefix?.name ?? ''}${part.named.unit.name}` : reading.text
	}

	test('ft, kt, pt and ct are foot, knot, pint and carat, never a prefixed tonne', () => {
		expect(['ft', 'kt', 'pt', 'ct'].map(meaning)).toEqual(['foot', 'knot', 'US pint', 'carat'])
	})

	test('m is the metre, min the minute, h the hour, t the tonne; c and G are prefixes only', () => {
		expect(['m', 'min', 'h', 't', 'c', 'G'].map(meaning)).toEqual(['metre', 'minute', 'hour', 'tonne', null, null])
	})

	test('gallons, pints, quarts, cups, fluid ounces and spoons are US unless written _UK; there is no UK cup', () => {
		expect(['gal', 'gal_US', 'gal_UK', 'cup', 'fl oz', 'fl oz_UK', 'tsp', 'tbsp_UK'].map(meaning)).toEqual([
			'US gallon',
			'US gallon',
			'UK gallon',
			'US cup',
			'US fluid ounce',
			'UK fluid ounce',
			'US teaspoon',
			'UK tablespoon'
		])
		expect(meaning('cup_UK')).toContain('There is no UK cup')
		expect(unit('gal').notes).toEqual(['gal is the US gallon; write gal_UK for the UK one'])
	})

	test('oz is mass and fl oz volume; ton asks for US or UK', () => {
		expect(dimensionName(unit('oz').dimension)).toBe('a mass')
		expect(dimensionName(unit('fl oz').dimension)).toBe('a volume')
		expect(meaning('ton')).toBe('ton could be the US short ton or the UK long ton: write ton_US or ton_UK')
	})

	test('kB is 1000 bytes and KiB 1024; a case-only difference is read with a note naming the safe spelling', () => {
		expect(convert(1, 'kB', 'B')).toBe(1000)
		expect(convert(1, 'KiB', 'B')).toBe(1024)
		expect(unit('KB').text).toBe('kB')
		expect(unit('KB').notes).toEqual(['KB was read as kB (kilobyte); write kB to be sure'])
		expect(unit('mB').text).toBe('MB')
		expect(unit('Kg').text).toBe('kg')
	})

	test('cal is the thermochemical calorie and kcal (or Cal, with a note) the food calorie', () => {
		expect(convert(1, 'cal', 'J')).toBe(4.184)
		expect(convert(1, 'kcal', 'J')).toBe(4184)
		expect(unit('Cal').text).toBe('kcal')
		expect(unit('Cal').notes).toEqual(['Cal was read as kcal, the food calorie; write kcal to be sure'])
	})

	test('° alone is an angle, °C and °F temperatures; a Δ is a difference of degrees', () => {
		expect(dimensionName(unit('°').dimension)).toBe('an angle')
		expect(dimensionName(unit('°C').dimension)).toBe('a temperature')
		expect(convert(9, 'Δ°F', 'Δ°C')).toBe(5)
		expect(convert(1, 'Δ°C', 'K')).toBe(1)
		const reading = convertAmount(1, unit('°C'), unit('Δ°C'))
		expect(isCellError(reading) && reading.message).toContain('one is a temperature reading and the other a difference')
	})

	test('a degree inside a compound unit is a difference', () => {
		expect(convert(1, 'J/(kg·°C)', 'J/(kg·K)')).toBe(1)
		expect(convert(1, 'J/(kg·°F)', 'J/(kg·K)')).toBe(1.8)
	})

	test('kr is Danish kroner, said on hover; Mach is said to be at sea level', () => {
		expect(unit('kr').text).toBe('DKK')
		expect(unit('kr').notes[0]).toContain('Danish kroner')
		expect(unit('Mach').notes).toEqual(['Mach 1 is the speed of sound at sea level, 340.3 m/s'])
	})

	test("SI prefixes on SI units (mA, GW, µs, with the Greek mu too), but never atto, Sheets' plain u, or milli on data", () => {
		expect(['mA', 'GW', 'µs', 'μs', 'kHz', 'MΩ', 'hPa'].map((text) => unit(text).text)).toEqual(['mA', 'GW', 'µs', 'µs', 'kHz', 'MΩ', 'hPa'])
		expect(['am', 'us', 'um'].map((text) => parseUnit(text))).toEqual([null, null, null])
		// `mbit` is no millibit: like `mB`, it is read as the one unit it can mean, with a note.
		expect(unit('mbit').notes).toEqual(['mbit was read as Mbit (megabit); write Mbit to be sure'])
	})

	test('no name means two units: every clash between a prefixed name and another unit is decided for the unit', () => {
		expect(shadowedNames()).toEqual([])
		expect(allNames().size).toBeGreaterThan(1000)
	})
})

describe("Sheets' CONVERT codes name the same units", () => {
	/**
	 * Codes that mean something else in note maths (CONVERT keeps Sheets' meaning for them), or that notes
	 * leave unread because they are words or single letters prose uses.
	 */
	const different: Record<string, string> = {
		oz: 'a fluid ounce in CONVERT, the mass ounce in notes (the task note: oz is mass)',
		h: 'horsepower in CONVERT, the hour in notes',
		cal: 'the IT calorie (4.1868 J) in CONVERT, the thermochemical one in notes (Windows)',
		ton: 'the US ton in CONVERT; notes ask for ton_US or ton_UK',
		C: 'Celsius in CONVERT; a lone C after a number stays prose in notes (write °C)',
		F: 'Fahrenheit in CONVERT; write °F in notes',
		c: 'a calorie in CONVERT; c is the centi prefix in notes',
		e: 'erg in CONVERT; e is left for the constant in notes',
		p: 'pascal in CONVERT; p is the pico prefix in notes',
		u: 'the atomic mass unit in CONVERT; not read in notes',
		T: 'tesla in CONVERT; not read in notes',
		at: 'an atmosphere in CONVERT; "at" is a word',
		ga: 'gauss in CONVERT; not read in notes',
		pond: 'not read in notes',
		sg: 'the slug; not read in notes',
		w: 'the watt in both; listed because notes read only the alias form',
		Pica: 'typographic units; not read in notes',
		Picapt: 'typographic units; not read in notes',
		pica: 'typographic units; not read in notes',
		pc: 'the parsec, written parsec in notes',
		Morgen: 'not read in notes',
		ar: 'the are; "ar" is a word in Danish',
		us_acre: 'the US survey acre; not read in notes',
		bushel: 'not read in notes',
		barrel: 'not read in notes',
		tspm: 'the metric teaspoon; not read in notes',
		MTON: 'measurement ton; not read in notes',
		GRT: 'register ton; not read in notes',
		regton: 'register ton; not read in notes',
		admkn: 'the admiralty knot; not read in notes',
		Reau: 'Réaumur; not read in notes',
		'm/hr': 'read as a quotient in notes (m/hr)',
		'm/h': 'read as a quotient in notes',
		'm/s': 'read as a quotient in notes',
		'm/sec': 'read as a quotient in notes',
		day: 'the day in both (notes read it as a word)',
		d: 'the day in both',
		yr: 'the year in both',
		mn: 'the minute in both',
		hr: 'the hour in both',
		sec: 'the second in both',
		ly: 'the light-year in both',
		parsec: 'the parsec in both',
		dy: 'the dyne in both',
		HP: 'horsepower in both',
		PS: 'metric horsepower in both',
		hh: 'horsepower-hour in both',
		HPh: 'horsepower-hour in both',
		flb: 'foot-pound in both',
		wh: 'watt-hour in both',
		ev: 'electronvolt in both'
	}

	test('every code either reads as the same unit in notes or is listed with the reason it differs', () => {
		const disagree: string[] = []
		for (const [code, sheets] of sheetsUnitCodes()) {
			if (code in different) continue
			const reading = parseUnit(code, false)
			if (!reading || isUnitProblem(reading)) {
				disagree.push(`${code}: not read in notes`)
				continue
			}
			// Temperatures compare by degrees per degree Celsius (their zeros are checked by the conversions above).
			const size = sheets.quantity === 'temperature' ? 1 / reading.parts[0].named.unit.factor : convertAmount(1, reading, unit(baseOf[sheets.quantity]))
			if (typeof size !== 'number' || Math.abs(size - sheets.factor) > 1e-5 * sheets.factor) disagree.push(`${code}: ${size} against Sheets' ${sheets.factor}`)
		}
		expect(disagree).toEqual([])
	})

	test('the listed codes really are codes CONVERT knows, so the list stays honest', () => {
		const codes = sheetsUnitCodes()
		expect(Object.keys(different).filter((code) => !codes.has(code))).toEqual([])
	})
})

/** The base unit of each of CONVERT's quantities, in which its factors are given. */
const baseOf: Record<string, string> = {
	mass: 'kg',
	length: 'm',
	time: 's',
	pressure: 'Pa',
	force: 'N',
	energy: 'J',
	power: 'W',
	magnetism: 'T',
	volume: 'm^3',
	area: 'm^2',
	information: 'bit',
	speed: 'm/s'
}
