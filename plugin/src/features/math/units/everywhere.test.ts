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
import { quantity } from '../value'
import { readEcbRates, setRates } from './currency'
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

	test('a first save writes the number; text an older Oxidian wrote over it later is left as it is', () => {
		const final = new Map([['d', { value: quantity(5, 'km') }]])
		// An older version saved the assignment as text; this one saves the number and the quantity (Q6).
		expect(nextVariables({ variables: { $d: '5 km' }, exact: undefined }, final)).toEqual({ variables: { $d: 5 }, exact: { $d: '5 km' } })
		// The older version then rewrote `variables` alone: leaving its text stops the two rewriting each other.
		expect(nextVariables({ variables: { $d: '5 km' }, exact: { $d: '5 km' } }, final)).toBeNull()
		// Once the value changes, the newer version writes it.
		const changed = new Map([['d', { value: quantity(6, 'km') }]])
		expect(nextVariables({ variables: { $d: '5 km' }, exact: { $d: '5 km' } }, changed)).toEqual({ variables: { $d: 6 }, exact: { $d: '6 km' } })
	})
})
