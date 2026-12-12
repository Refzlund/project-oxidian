/*
	Units in every place the Math epic's "Works everywhere" table names, beyond note calculations
	(`variables/note-syntax/units.test.ts`): `=` formulas in a note, spreadsheet cells (CONVERT with every
	unit, a quantity a cell reads), charts, and saving, including the guard against an older Oxidian and a
	newer one rewriting each other's save.

	Drawings' texts run the note's own calculations (`drawings/text.ts` takes `answerText` from the note's
	evaluation), so the note tests cover them.
*/

import { afterEach, describe, expect, test } from 'bun:test'
import { calc } from '../../sheets/engine/workbook-fixture'
import { isCellError } from '../../sheets/model'
import type { Resolver } from '../../variables/expression'
import { nextVariables } from '../../variables/frontmatter'
import { exactEntry, savedVariable } from '../../variables/saved-values'
import { evaluateFormula } from '../../variables/spreadsheet-functions'
import { chartNumber } from '../coerce'
import { shownInCell } from '../value-text'
import { dateValue, quantity } from '../value'
import { onRatesNeeded, readEcbRates, setRates } from './currency'
import { ecbDailyXml } from './ecb-fixture'

/** A note where `$d` is 5 km. */
const note: Resolver = {
	variable: (name) => (name === 'd' ? { value: quantity(5, 'km') } : { error: `$${name} is not assigned above this line` }),
	reference: () => ({ error: 'No reference' })
}

afterEach(() => setRates(null))

describe('`=` formulas in a note', () => {
	test('a quantity calculates, and CONVERT takes it, answering a plain number as Sheets does', () => {
		expect(evaluateFormula('=$d * 2', note)).toEqual({ value: quantity(10, 'km') })
		expect(evaluateFormula('=CONVERT($d, "km", "mi")', note)).toEqual({ value: 3.10685596118667 })
		expect(evaluateFormula('=CONVERT($d, "m", "km")', note)).toEqual({ value: 5 })
	})
})

describe('spreadsheet cells: CONVERT', () => {
	test("every code Sheets knows keeps Sheets' meaning, case-sensitive", () => {
		expect(calc('=CONVERT(1, "oz", "ml")')).toBe(29.5735295625)
		expect(calc('=CONVERT(1, "h", "W")')).toBe(745.69987158227)
		expect(calc('=CONVERT(1, "cal", "J")')).toBe(4.1868)
		expect(calc('=CONVERT(1, "KM", "m")')).toEqual(expect.objectContaining({ error: '#N/A' }))
	})

	test('a unit Sheets lacks converts by the unit table, where Sheets answers #N/A', () => {
		expect(calc('=CONVERT(1, "bar", "kPa")')).toBe(100)
		expect(calc('=CONVERT(1, "nibble", "bit")')).toBe(4)
		expect(calc('=CONVERT(1, "ct", "g")')).toBe(0.2)
		expect(calc('=CONVERT(1, "Mach", "km/h")')).toBe(1225.08)
		expect(calc('=CONVERT(1, "gal_UK", "L")')).toBe(4.54609)
		expect(calc('=CONVERT(180, "°", "rad")')).toBe(3.14159265358979)
		expect(calc('=CONVERT(1, "bar", "s")')).toEqual(expect.objectContaining({ error: '#N/A' }))
	})

	test("a code Sheets knows keeps Sheets' meaning beside a unit only the table knows", () => {
		// The IT calorie whatever it meets, and `oz` a fluid ounce, so never carats.
		expect(calc('=CONVERT(1, "cal", "erg")')).toBe(41868000)
		expect(calc('=CONVERT(1, "oz", "ct")')).toEqual(expect.objectContaining({ error: '#N/A' }))
		expect(calc('=CONVERT(100, "C", "°F")')).toBe(212)
		expect(calc('=CONVERT(1, "lbm", "ct")')).toBe(2267.96185)
	})

	test("currencies convert by the day's rates; with none yet, #N/A says why", () => {
		const none = calc('=CONVERT(250, "USD", "DKK")')
		expect(isCellError(none) && none.message).toContain('No currency rates yet')
		setRates(readEcbRates(ecbDailyXml, Date.now()))
		expect(calc('=CONVERT(250, "USD", "DKK")')).toBe(1776.19047619048)
	})
})

describe('a quantity in a cell, a chart and the status bar', () => {
	test('a cell shows its number in the cell format plus its unit, money in its currency format', () => {
		expect(shownInCell(quantity(5, 'km'), undefined).text).toBe('5 km')
		expect(shownInCell(quantity(1776.190476, 'DKK'), undefined, 'en-US').text).toBe('DKK\u00a01,776.19')
	})

	test('a chart plots its amount', () => {
		expect(chartNumber(quantity(5, 'km'))).toBe(5)
	})
})

describe('saving', () => {
	test('`variables` holds the number, `variables exact` the quantity, money with every digit', () => {
		expect(exactEntry(quantity(5, 'km'))).toBe('5 km')
		expect(exactEntry(quantity(1776.190476190476, 'DKK'))).toBe('1776.190476190476 DKK')
		expect(savedVariable(5, '5 km')).toEqual(quantity(5, 'km'))
		expect(savedVariable(5, '5 kilometres')).toEqual(quantity(5, 'km'))
		expect(savedVariable(5, '5 fl oz')).toEqual(quantity(5, 'fl oz'))
	})

	test('a note no older version saved gets the number and the quantity (Math Q6)', () => {
		const final = new Map([['d', { value: quantity(5, 'km') }]])
		expect(nextVariables({ variables: undefined, exact: undefined }, final)).toEqual({ variables: { $d: 5 }, exact: { $d: '5 km' } })
	})

	test("what an older Oxidian saved for the same value is left as it is, so two devices don't rewrite each other", () => {
		const same = (stored: unknown, value: unknown, exact?: Record<string, unknown>) =>
			nextVariables({ variables: { $v: stored }, exact }, new Map([['v', { value }]]))
		// Before `variables exact` existed, and with it (an older build drops the exact entry of a text value).
		expect(same('5 km', quantity(5, 'km'))).toBeNull()
		expect(same('5 km', quantity(5, 'km'), {})).toBeNull()
		expect(same('5 kilometres', quantity(5, 'km'))).toBeNull()
		expect(same('10 km / 2 km', 5)).toBeNull()
		// `TODAY()`, which an older version saved as its serial.
		expect(same(46368, dateValue(46368, 'date'))).toBeNull()
		// A value that changed is written, and so is a hand edit that isn't the older version's text.
		expect(same('5 km', quantity(6, 'km'))).toEqual({ variables: { $v: 6 }, exact: { $v: '6 km' } })
		expect(same('banana', quantity(5, 'km'), { $v: '5 km' })).toEqual({ variables: { $v: 5 }, exact: null })
		// Text that means the value but holds no unit is a hand edit too, not an older version's save.
		expect(same('6', 6)).toEqual({ variables: { $v: 6 }, exact: null })
		expect(same(46367, dateValue(46368, 'date'))).toEqual({ variables: { $v: '2026-12-12' }, exact: { $v: '2026-12-12' } })
	})

	test("**Save variables again** replaces what an older Oxidian saved, and still leaves a newer device's rates alone", () => {
		const upgrade = { upgradeOlderSaves: true }
		const again = (stored: unknown, value: unknown, exact?: Record<string, unknown>) =>
			nextVariables({ variables: { $v: stored }, exact }, new Map([['v', { value }]]), upgrade)
		expect(again('5 km', quantity(5, 'km'))).toEqual({ variables: { $v: 5 }, exact: { $v: '5 km' } })
		expect(again('10 km / 2 km', 5)).toEqual({ variables: { $v: 5 }, exact: null })
		expect(again(46368, dateValue(46368, 'date'))).toEqual({ variables: { $v: '2026-12-12' }, exact: { $v: '2026-12-12' } })
		// Saved the new way already: nothing to write.
		expect(again(5, quantity(5, 'km'), { $v: '5 km' })).toBeNull()
		// Rates of another day are a newer device's save, not an older version's: still left alone.
		const five = new Map([['x', { value: quantity(5, 'DKK') }]])
		expect(nextVariables({ variables: { $x: 5 }, exact: { $x: '5 DKK @2026-12-11' } }, five, upgrade)).toBeNull()
	})

	test('a stamp alone is never rewritten: a device without rates leaves a stamped entry, and one with rates an unstamped one', () => {
		const five = new Map([['x', { value: quantity(5, 'DKK') }]])
		const stamped = { variables: { $x: 5 }, exact: { $x: '5 DKK @2026-12-11' } }
		expect(nextVariables(stamped, five)).toBeNull()
		setRates(readEcbRates(ecbDailyXml, Date.now()))
		expect(nextVariables({ variables: { $x: 5 }, exact: { $x: '5 DKK' } }, five)).toBeNull()
		expect(nextVariables({ variables: { $x: 5 }, exact: { $x: '5 DKK @2026-12-01' } }, five)).toBeNull()
	})

	test("money keeps its rate: stamped with its rates' day, and left to a device with newer rates", () => {
		const money = new Map([['c', { value: quantity(1776.190476190476, 'DKK') }]])
		expect(nextVariables({ variables: undefined, exact: undefined }, money)).toEqual({
			variables: { $c: 1776.19047619 },
			exact: { $c: '1776.190476190476 DKK' }
		})
		setRates(readEcbRates(ecbDailyXml, Date.now()))
		expect(nextVariables({ variables: undefined, exact: undefined }, money)).toEqual({
			variables: { $c: 1776.19047619 },
			exact: { $c: '1776.190476190476 DKK @2026-12-11' }
		})
		expect(savedVariable(1776.19047619, '1776.190476190476 DKK @2026-12-11')).toEqual(quantity(1776.190476190476, 'DKK'))
		// Another device saved it with the rates of a later day: this one leaves it, and asks for rates.
		let asked = 0
		onRatesNeeded(() => asked++)
		const newer = { variables: { $c: 1780 }, exact: { $c: '1780 DKK @2026-12-12' } }
		expect(nextVariables(newer, money)).toBeNull()
		expect(asked).toBe(1)
		onRatesNeeded(null)
		// Saved with the same day's rates and since edited: written.
		const sameDay = { variables: { $c: 1770 }, exact: { $c: '1770 DKK @2026-12-11' } }
		expect(nextVariables(sameDay, money)).toEqual({ variables: { $c: 1776.19047619 }, exact: { $c: '1776.190476190476 DKK @2026-12-11' } })
		// Saved with older rates: this device, being newer, writes its own.
		const older = { variables: { $c: 1770 }, exact: { $c: '1770 DKK @2026-12-10' } }
		expect(nextVariables(older, money)).toEqual({ variables: { $c: 1776.19047619 }, exact: { $c: '1776.190476190476 DKK @2026-12-11' } })
	})
})
