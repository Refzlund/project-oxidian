/*
	Units in note maths ([[Unit conversions]]): the task note's examples, the `in` keyword and the other
	name rules as text reads them, currencies before and after their amount, precedence, and which prose
	stays prose.
*/

import { afterEach, describe, expect, test } from 'bun:test'
import { readEcbRates, setRates } from '../../math/units/currency'
import { ecbDailyXml } from '../../math/units/ecb-fixture'
import { evaluateNote } from '../evaluate'
import { evaluate, formatValue, parseStrict, readsAsNoteMaths, type Result } from '../expression'
import { findQuery } from '../query'
import { scan } from '../scan'
import { answerNotice, answerText } from '../render'
import { unitHover } from '../unit-hover'

/** A note's answers by their calculation, as a note shows them, or `error: …`. */
function answers(note: string): Record<string, string> {
	const found = scan(note)
	const evaluation = evaluateNote(found, { external: () => ({ error: 'No such note' }), isThisNote: () => false })
	return Object.fromEntries(evaluation.answers.map((answer) => [answer.query.expression, shown(answer.result)]))
}

/** A result as a note shows it, or `error: …`. */
const shown = (result: Result): string => ('value' in result ? formatValue(result.value) : `error: ${result.error}`)

/** One expression's value as shown. */
function value(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	return shown(evaluate(node, { variable: (name) => ({ error: `$${name} is not assigned above this line` }), reference: () => ({ error: 'No reference' }) }))
}

afterEach(() => setRates(null))

describe("the task note's examples", () => {
	test('each answers as the note says', () => {
		setRates(readEcbRates(ecbDailyXml, Date.now()))
		const note = [
			'5 km to mi =',
			'2 cups in mL =',
			'100 °F to °C =',
			'3 ft + 20 cm =',
			'10 kg * 9.81 m/s^2 =',
			'1.5 GiB in MB =',
			'250 USD in DKK =',
			'3 weeks in days ='
		].join('\n')
		expect(answers(note)).toEqual({
			'5 km to mi': '3.10685596119 mi',
			'2 cups in mL': '473.176473 mL',
			'100 °F to °C': '37.7777777778 °C',
			'3 ft + 20 cm': '111.44 cm',
			'10 kg * 9.81 m/s^2': '98.1 N',
			'1.5 GiB in MB': '1610.612736 MB',
			// Money is shown to its currency's decimals: 250 / 1.05 × 7.46.
			'250 USD in DKK': '1776.19 DKK',
			'3 weeks in days': '21 d'
		})
	})

	test('a currency with no rates yet answers nothing, and says "no rates yet" in its place', () => {
		expect(answers('250 USD in DKK =')['250 USD in DKK']).toStartWith('error: No currency rates yet')
		const [answer] = evaluateNote(scan('Total 250 USD in DKK ='), { external: () => ({ error: 'none' }), isThisNote: () => false }).answers
		expect(answerText(answer)).toBeNull()
		expect(answerNotice(answer)).toBe(' no rates yet')
		const [other] = evaluateNote(scan('5 m + 2 s ='), { external: () => ({ error: 'none' }), isThisNote: () => false }).answers
		// Any other failure shows the muted "?", its reason on hover (`answerNotice`).
		expect(answerNotice(other)).toBe(' ?')
	})

	test('a variable keeps its unit through later lines', () => {
		expect(answers('**$d = 5 km**\n$d * 2 =\n$d in m =\n$d + 300 m =\n$d / 2 h =')).toEqual({
			'$d * 2': '10 km',
			'$d in m': '5000 m',
			'$d + 300 m': '5300 m',
			'$d / 2 h': '2.5 km/h'
		})
	})
})

describe('the in keyword', () => {
	test('in converts; after a number with no unit following, it is the inch', () => {
		expect(value('5 km in mi')).toBe('3.10685596119 mi')
		expect(value('3 in in cm')).toBe('7.62 cm')
		expect(value('12 in')).toBe('12 in')
		expect(value('3 in to cm')).toBe('7.62 cm')
		// A unit after `in` makes it the keyword, so the 5 has no unit to convert.
		expect(value('5 in mi')).toBe('error: 5 has no unit to convert from: write one after the number, as in 5 km in mi')
	})

	test('never inside a word or a $variable', () => {
		const vars = { width: 3, min: 2, in: 4, into: 5 }
		const calc = (text: string) => {
			const node = parseStrict(text)
			return node
				? shown(
						evaluate(node, {
							variable: (name) => (name in vars ? { value: vars[name as keyof typeof vars] } : { error: 'none' }),
							reference: () => ({ error: 'none' })
						})
					)
				: 'not maths'
		}
		expect(calc('$width * 2')).toBe('6')
		expect(calc('$min + $in')).toBe('6')
		expect(calc('$into * 2')).toBe('10')
		expect(calc('$width in cm')).toBe('error: 3 has no unit to convert from: write one after the number, as in 5 km in cm')
		expect(readsAsNoteMaths('begin 5')).toBe(false)
		expect(readsAsNoteMaths('5 km into mi')).toBe(false)
		expect(readsAsNoteMaths('5 km inmi')).toBe(false)
		expect(readsAsNoteMaths('5 kmin mi')).toBe(false)
	})

	test('in binds loosest: the whole sum is converted', () => {
		expect(value('2 km + 300 m in mi')).toBe('1.42915374215 mi')
		expect(value('1 + 2 in m')).toBe('error: 3 has no unit to convert from: write one after the number, as in 5 km in m')
	})

	test('a list converts element by element', () => {
		expect(value('{1 km, 2 km} in m')).toBe('1000 m, 2000 m')
	})
})

describe('units after a number', () => {
	test('a unit binds tighter than anything; a fraction with no spaces before one is one number', () => {
		expect(value('2 * 3 m')).toBe('6 m')
		expect(value('-5 °C in °F')).toBe('23 °F')
		expect(value('1/2 cup in tbsp')).toBe('8 tbsp')
		expect(value('1 / 2 s')).toBe('0.5 s^-1')
		// The unit takes the 3, not 2^3: write (2^3) * 1 m for 8 m.
		expect(value('2^3 m')).toBe('error: A power must be a plain number, not m.')
	})

	test('only a number takes a unit', () => {
		expect(parseStrict('(2 + 3) km')).toBeNull()
		expect(parseStrict('$x km')).toBeNull()
		expect(value('5km + 2 m')).toBe('5002 m')
	})

	test('kinds that differ, a plain number with a quantity, and an ambiguous name are errors that say so', () => {
		expect(value('5 m + 2 s')).toBe("error: m (a length) and s (a time) can't be added.")
		expect(value('5 km + 2')).toBe("error: A plain number and a quantity in km can't be added: give the number a unit.")
		expect(value('2 ton in kg')).toBe('error: ton could be the US short ton or the UK long ton: write ton_US or ton_UK')
	})

	test('temperatures: a reading converts through its zero, a difference by its size', () => {
		expect(value('20 °C + 9 Δ°F')).toBe('25 °C')
		expect(value('0 °C in K')).toBe('273.15 K')
		expect(value('59 °F in °C')).toBe('15 °C')
		// A reading minus a reading is a difference of degrees, whichever scales; two readings never add.
		expect(value('25 °C - 15 °C')).toBe('10 Δ°C')
		expect(value('(25 °C - 15 °C) in Δ°F')).toBe('18 Δ°F')
		expect(value('(25 °C - 15 °C) in K')).toBe('10 K')
		expect(value('25 °C - 59 °F')).toBe('10 Δ°C')
		expect(value('300 K - 20 °C')).toBe('6.85 K')
		expect(value('20 °C + 30 °C')).toStartWith("error: Two temperature readings can't be added")
		expect(value('5 Δ°C - 20 °C')).toStartWith("error: A temperature reading (°C) can't be subtracted from a difference")
	})

	test('angles: SIN reads one in radians, and they convert', () => {
		expect(value('SIN(30°)')).toBe('0.5')
		expect(value('90° in rad')).toBe('1.57079632679 rad')
		expect(value('30°')).toBe('30°')
	})
})

describe('currencies', () => {
	test('before the amount ($5, €20, USD 5, kr 100) or after it (5 USD, 20 €, 100 kr)', () => {
		setRates(readEcbRates(ecbDailyXml, Date.now()))
		expect(['$5', '€20', 'USD 5', 'kr 100', '£3', '5 USD', '20 €', '100 kr', '100 kr.'].map(value)).toEqual([
			'5 USD',
			'20 EUR',
			'5 USD',
			'100 DKK',
			'3 GBP',
			'5 USD',
			'20 EUR',
			'100 DKK',
			'100 DKK'
		])
		expect(value('$5 + $3')).toBe('8 USD')
		expect(value('€20 in USD')).toBe('21 USD')
		expect(value('1000 JPY in EUR')).toBe('6.25 EUR')
	})

	test('$ before a name is still a variable, and a code is only read before a number', () => {
		expect(parseStrict('$five')).toEqual(expect.objectContaining({ type: 'variable' }))
		expect(parseStrict('USD')).toBeNull()
		expect(parseStrict('USD(5)')).toEqual(expect.objectContaining({ type: 'call' }))
		expect(parseStrict('TRY 5')).toEqual(expect.objectContaining({ type: 'unit', unit: 'TRY' }))
		expect(parseStrict('ALL 5')).toBeNull()
	})
})

describe('which lines ask for a calculation', () => {
	test("a conversion does, a lone quantity doesn't (as a lone number doesn't)", () => {
		expect(findQuery('Distance: 5 km in mi =')?.expression).toBe('5 km in mi')
		expect(findQuery('I ran 5 km =')).toBeNull()
		expect(findQuery('3 in =')).toBeNull()
		expect(findQuery('costs $5 + $3 =')?.expression).toBe('$5 + $3')
	})

	test('a single letter, st or pt straight after a number is a word, so assignments of them stay text', () => {
		const note = [
			'**$place = 1st**',
			'**$res = 4K**',
			'**$pencil = 2B**',
			'**$apt = 3A**',
			'**$font = 12pt**',
			'**$h = 24h**',
			'**$meet = 5 pm**',
			'**$late = 5 PM**'
		].join('\n')
		const evaluation = evaluateNote(scan(note), { external: () => ({ error: 'none' }), isThisNote: () => false })
		expect(evaluation.assignments.map((a) => ('value' in a.result ? a.result.value : a.result))).toEqual([
			'1st',
			'4K',
			'2B',
			'3A',
			'12pt',
			'24h',
			'5 pm',
			'5 PM'
		])
		// Nor is a name read only without regard to case, a bare-digit power or an unusual prefix, glued.
		const more = ['**$auth = 2FA**', '**$console = 3DS**', '**$area = 6ft2**', '**$t = 3ds**'].join('\n')
		const evaluated = evaluateNote(scan(more), { external: () => ({ error: 'none' }), isThisNote: () => false })
		expect(evaluated.assignments.map((a) => ('value' in a.result ? a.result.value : a.result))).toEqual(['2FA', '3DS', '6ft2', '3ds'])
		expect(['10ms', '4KiB', '100mL', '5cm'].map(value)).toEqual(['10 ms', '4 KiB', '100 mL', '5 cm'])
		// With a space, or as a symbol of two letters or more, they are units.
		expect(['24 h', '4 K', '5km', '2GB', '30°', '20€'].map(value)).toEqual(['24 h', '4 K', '5 km', '2 GB', '30°', '20 EUR'])
	})

	test('prose with numbers and words stays prose', () => {
		for (const line of ['1 in 3 people agree =', 'We need 5 apples =', 'Born in 1990 =', 'from 2 to 5 =', 'grade 5 C =', 'Meet at 10 am ='])
			expect(findQuery(line)).toBeNull()
	})
})

describe('what hovering an answer says', () => {
	test('how ambiguous names were read, and the rates of a currency answer', () => {
		expect(unitHover('2 gal in L')).toBe('gal is the US gallon; write gal_UK for the UK one')
		expect(unitHover('1 KB in bit')).toBe('KB was read as kB (kilobyte); write kB to be sure')
		expect(unitHover('5 km in mi')).toBeNull()
		expect(unitHover('250 USD in DKK', '2026-12-12')).toBeNull()
		setRates(readEcbRates(ecbDailyXml, Date.now()))
		expect(unitHover('250 USD in DKK', '2026-12-12')).toBe('Rates of 2026-12-11 from the European Central Bank')
		expect(unitHover('100 kr in EUR', '2026-12-12')).toBe(
			'kr is read as Danish kroner (DKK); write SEK or NOK for Swedish or Norwegian kroner\nRates of 2026-12-11 from the European Central Bank'
		)
	})
})
