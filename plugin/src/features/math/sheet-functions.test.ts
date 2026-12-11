/*
	Rich values reaching Sheets' own functions as values: through `$variables` read into cells. Every
	range function reads them through one rule (`rangeNumber`): an exact fraction, a date or a
	dimensionless quantity counts as its number; a complex number or `5 km`, which Sheets would hold as
	text, is skipped as text is.
*/

import { describe, expect, test } from 'bun:test'
import { Workbook } from '../sheets/engine/workbook'
import { emptySpreadsheet, isCellError, type CellValue } from '../sheets/model'
import { complex, exact, quantity, type Scalar } from './value'

/** Outside variables the cells read. */
const variables: Record<string, CellValue> = {
	third: exact(1n, 3n),
	half: exact(1n, 2n),
	zero: exact(0n),
	z: complex(3, 4),
	km: quantity(5, 'km'),
	m: quantity(5, 'm')
}

/**
 * The value of `formula` in a sheet whose column A holds `$third`, 1, 1; column B `$z`, 2 and a blank; column C
 * `$km`, `$m`; column D `$half`, `$third`, `$half`.
 */
function calculate(formula: string): Scalar {
	const spreadsheet = emptySpreadsheet()
	const inputs: Record<string, string> = { A1: '=$third', A2: '1', A3: '1', B1: '=$z', B2: '2', C1: '=$km', C2: '=$m', D1: '=$half', D2: '=$third', D3: '=$half', E1: formula }
	spreadsheet.cells = Object.entries(inputs).map(([cell, input]) => ({ sheet: 's1', cell, input }))
	const workbook = new Workbook(spreadsheet, { variable: (name) => variables[name], reference: () => null })
	const value = workbook.value('s1', 0, 4)
	return isCellError(value) ? value.error : value
}

describe('the range functions agree on what counts as a number', () => {
	test('an exact fraction in a range counts as its float', () => {
		expect(calculate('=SUM(A1:A3)')).toBeCloseTo(7 / 3, 14)
		expect(calculate('=COUNT(A1:A3)')).toBe(3)
		expect(calculate('=SUMIF(A1:A3, ">0")')).toBeCloseTo(7 / 3, 14)
		expect(calculate('=SUMPRODUCT(A1:A3, A1:A3)')).toBeCloseTo(1 / 9 + 2, 14)
		expect(calculate('=AVERAGEA(A1:A3)')).toBeCloseTo(7 / 9, 14)
		expect(calculate('=MAX(A1:A3)')).toBe(1)
		expect(calculate('=AND(A1:A3)')).toBe(true)
	})

	test('a complex number or a quantity with a unit is skipped, as text would be', () => {
		expect(calculate('=SUM(B1:B3)')).toBe(2)
		expect(calculate('=COUNT(B1:B3)')).toBe(1)
		expect(calculate('=SUM(C1:C2)')).toBe(0)
		expect(calculate('=ISNUMBER(B1)')).toBe(false)
		expect(calculate('=ISNUMBER(A1)')).toBe(true)
	})

	test('a direct argument is still coerced, so a complex one says why it is no number', () => {
		expect(calculate('=SUM($z)')).toBe('#VALUE!')
		expect(calculate('=SQRT($z)')).toBe('#VALUE!')
	})
})

describe('criteria', () => {
	test('a number criterion finds an exact value equal to it, and a rich criterion finds equal values', () => {
		expect(calculate('=COUNTIF(D1:D3, 0.5)')).toBe(2)
		expect(calculate('=COUNTIF(D1:D3, "<0.4")')).toBe(1)
		expect(calculate('=COUNTIF(D1:D3, $half)')).toBe(2)
	})

	test('a rich zero never counts a blank cell', () => {
		expect(calculate('=COUNTIF(B1:B3, $zero)')).toBe(0)
	})
})

describe('lookups and other functions', () => {
	test('MATCH does not find 5 m for 5 km', () => {
		expect(calculate('=MATCH($m, C1:C2, 0)')).toBe(2)
		expect(calculate('=MATCH($km, C1:C2, 0)')).toBe(1)
	})

	test('TEXT, VALUE, N and IF read the number a rich value stands for', () => {
		expect(calculate('=TEXT($third, "0.00")')).toBe('0.33')
		expect(calculate('=VALUE($half)')).toBe(0.5)
		expect(calculate('=N($half)')).toBe(0.5)
		expect(calculate('=IF($third, "yes", "no")')).toBe('yes')
		expect(calculate('=IF($zero, "yes", "no")')).toBe('no')
		expect(calculate('=IF($z, "yes", "no")')).toBe('#VALUE!')
	})

	test('UNIQUE and COUNTUNIQUE tell rich values apart without choking on their bigints', () => {
		expect(calculate('=COUNTUNIQUE(D1:D3)')).toBe(2)
		expect(calculate('=ROWS(UNIQUE(D1:D3))')).toBe(2)
	})
})
