/*
	Rich values reaching Sheets' own functions as values: through `$variables` read into cells. Every
	aggregate and range function reads them through one rule (`rangeNumber`): an exact fraction, a date
	or a quantity counts as its number (a quantity by its amount, never radians); a complex number, which
	Sheets would hold as text, is skipped as text is. Quantities in two units can't be added up.
*/

import { describe, expect, test } from 'bun:test'
import { Workbook } from '../sheets/engine/workbook'
import { columnStats, selectionStats } from '../sheets/stats'
import { emptySpreadsheet, isCellError, type CellValue } from '../sheets/model'
import { complex, dateValue, exact, expression, quantity, solutions, type Scalar } from './value'

/** Outside variables the cells read. */
const variables: Record<string, CellValue> = {
	third: exact(1n, 3n),
	half: exact(1n, 2n),
	zero: exact(0n),
	z: complex(3, 4),
	km: quantity(5, 'km'),
	short: quantity(2, 'km'),
	m: quantity(5, 'm'),
	// (Names without digits: `$deg30` would read as the cell DEG30.)
	acute: quantity(30, '°'),
	steep: quantity(60, '°'),
	holiday: dateValue(46380, 'date'),
	e: expression({ type: 'symbol', name: 'x' }),
	roots: solutions([-7, 7])
}

/** What the sheet's cells hold, by address; the formula under test goes in Z1. */
const layout: Record<string, string> = {
	A1: '=$third',
	A2: '1',
	A3: '1',
	B1: '=$z',
	B2: '2',
	C1: '=$km',
	C2: '=$m',
	D1: '=$half',
	D2: '=$third',
	D3: '=$half',
	F1: '=$zero',
	F2: '1',
	G1: '=$z',
	G2: '1',
	G3: '2',
	G4: '5',
	H1: '=$half',
	H2: '2',
	H3: '3',
	I1: '1',
	I2: '2',
	I3: '3',
	J1: '=$holiday',
	K1: '=$km',
	K2: '=$short',
	L1: '0.5'
}

/** The value of `formula` in a sheet laid out as `layout`; an error as its code. */
function calculate(formula: string): Scalar {
	const spreadsheet = emptySpreadsheet()
	spreadsheet.cells = Object.entries({ ...layout, Z1: formula }).map(([cell, input]) => ({ sheet: 's1', cell, input }))
	const workbook = new Workbook(spreadsheet, { variable: (name) => variables[name], reference: () => null })
	const value = workbook.value('s1', 0, 25)
	return isCellError(value) ? value.error : value
}

describe('the aggregates and range functions agree on what counts as a number', () => {
	test('an exact fraction in a range counts as its float', () => {
		expect(calculate('=SUM(A1:A3)')).toBeCloseTo(7 / 3, 14)
		expect(calculate('=COUNT(A1:A3)')).toBe(3)
		expect(calculate('=SUMIF(A1:A3, ">0")')).toBeCloseTo(7 / 3, 14)
		expect(calculate('=SUMPRODUCT(A1:A3, A1:A3)')).toBeCloseTo(1 / 9 + 2, 14)
		expect(calculate('=AVERAGEA(A1:A3)')).toBeCloseTo(7 / 9, 14)
		expect(calculate('=MAX(A1:A3)')).toBe(1)
		expect(calculate('=AND(A1:A3)')).toBe(true)
	})

	test('a rich zero in a range is FALSE to AND, as a 0 is', () => {
		expect(calculate('=AND(F1:F2)')).toBe(false)
		expect(calculate('=OR(F1)')).toBe(false)
	})

	test('a complex number is skipped as text: AVERAGEA counts it as 0, SUM and COUNT leave it out', () => {
		expect(calculate('=AVERAGEA(G1:G4)')).toBe(8 / 4)
		expect(calculate('=SUM(B1:B3)')).toBe(2)
		expect(calculate('=COUNT(B1:B3)')).toBe(1)
		expect(calculate('=ISNUMBER(B1)')).toBe(false)
		expect(calculate('=ISNUMBER(A1)')).toBe(true)
	})

	test('regressions and NETWORKDAYS read rich values in their ranges', () => {
		expect(calculate('=SLOPE(H1:H3, I1:I3)')).toBeCloseTo(1.25, 14)
		expect(calculate('=NETWORKDAYS(DATE(2026, 12, 21), DATE(2026, 12, 25), J1)')).toBe(4)
	})

	test('quantities add up by amount in one unit, never in radians; two units are #VALUE!', () => {
		expect(calculate('=SUM($acute, $steep)')).toBe(90)
		expect(calculate('=SUM(K1:K2)')).toBe(7)
		expect(calculate('=AVERAGE(K1:K2, 1)')).toBeCloseTo(8 / 3, 14)
		expect(calculate('=SUM(C1:C2)')).toBe('#VALUE!')
		expect(calculate('=SUMIF(C1:C2, ">0")')).toBe('#VALUE!')
		expect(calculate('=COUNT(C1:C2)')).toBe(2)
	})

	test('a single argument still reads an angle in radians, and a complex one says why it is no number', () => {
		expect(calculate('=SIN($acute)')).toBeCloseTo(0.5, 14)
		expect(calculate('=SQRT($z)')).toBe('#VALUE!')
		expect(calculate('=SUM($z)')).toBe('#VALUE!')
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

describe('lookups, UNIQUE and COUNTUNIQUE agree with `=`', () => {
	test('MATCH finds an exact 1/2 for 0.5, and not 5 m for 5 km', () => {
		expect(calculate('=MATCH(0.5, D1:D3, 0)')).toBe(1)
		expect(calculate('=MATCH($half, L1, 0)')).toBe(1)
		expect(calculate('=MATCH($m, C1:C2, 0)')).toBe(2)
		expect(calculate('=MATCH($km, C1:C2, 0)')).toBe(1)
	})

	test('UNIQUE and COUNTUNIQUE count an exact 1/2 and 0.5 once, and tell 1/2 from 1/3', () => {
		expect(calculate('=COUNTUNIQUE(D1:D3)')).toBe(2)
		expect(calculate('=COUNTUNIQUE(D1:D3, L1)')).toBe(2)
		expect(calculate('=ROWS(UNIQUE({D1:D3; L1}))')).toBe(2)
		expect(calculate('=COUNTUNIQUE(C1:C2, K1)')).toBe(2)
	})
})

describe('information and text functions', () => {
	test('TYPE, ISNUMBER and ISTEXT agree: exact values, quantities and dates are numbers, the other kinds text', () => {
		const kinds: [string, number][] = [
			['$third', 1],
			['$km', 1],
			['$holiday', 1],
			['$z', 2],
			['$e', 2]
		]
		for (const [name, type] of kinds) {
			expect(calculate(`=TYPE(${name})`)).toBe(type)
			expect(calculate(`=ISNUMBER(${name})`)).toBe(type === 1)
			expect(calculate(`=ISTEXT(${name})`)).toBe(type === 2)
		}
	})

	test('a list of solutions is the array it is: TYPE 64, and a function of one value works on each solution', () => {
		expect(calculate('=TYPE($roots)')).toBe(64)
		expect(calculate('=ROWS($roots)')).toBe(2)
		expect(calculate('=INDEX($roots, 2)')).toBe(7)
		expect(calculate('=ABS($roots)')).toBe(7)
		expect(calculate('=ISNUMBER($roots)')).toBe(true)
	})

	test('TEXT, VALUE, N and IF read the number a rich value stands for', () => {
		expect(calculate('=TEXT($third, "0.00")')).toBe('0.33')
		expect(calculate('=VALUE($half)')).toBe(0.5)
		expect(calculate('=N($half)')).toBe(0.5)
		expect(calculate('=IF($third, "yes", "no")')).toBe('yes')
		expect(calculate('=IF($zero, "yes", "no")')).toBe('no')
		expect(calculate('=IF($z, "yes", "no")')).toBe('#VALUE!')
	})
})

describe('the status bar counts what SUM counts', () => {
	test('quantities by amount in one unit; in two units, those cells are left out', () => {
		expect(selectionStats([quantity(30, '°'), quantity(60, '°'), exact(1n, 2n)])).toEqual({ sum: 90.5, average: 90.5 / 3, count: 3 })
		expect(selectionStats([quantity(5, 'km'), quantity(5, 'm'), 2])).toEqual({ sum: 2, average: 2, count: 1 })
		expect(selectionStats([complex(3, 4), 2]).count).toBe(1)
		const stats = columnStats([quantity(5, 'km'), quantity(5, 'm'), 2].map((value) => ({ value, shown: String(value) })))
		expect([stats.numbers, stats.sum, stats.min, stats.max]).toEqual([1, 2, 2, 2])
	})
})
