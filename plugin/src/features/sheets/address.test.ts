import { describe, expect, test } from 'bun:test'
import { columnIndex, columnName, formatCell, formatRange, isCellShaped, maxCols, maxRows, parseCell, parseRange, parseSheetRangeReference, quoteSheetName } from './address'

describe('columns', () => {
	test('names and indexes round-trip', () => {
		for (const [index, name] of [[0, 'A'], [25, 'Z'], [26, 'AA'], [51, 'AZ'], [52, 'BA'], [701, 'ZZ'], [702, 'AAA']] as const) {
			expect(columnName(index)).toBe(name)
			expect(columnIndex(name)).toBe(index)
		}
	})
	test('lower case is accepted; out of range and non-letters are not', () => {
		expect(columnIndex('ab')).toBe(27)
		expect(columnIndex('ZZZZ')).toBeNull()
		expect(columnIndex('A1')).toBeNull()
		expect(columnIndex(columnName(maxCols - 1))).toBe(maxCols - 1)
		expect(columnIndex(columnName(maxCols))).toBeNull()
	})
})

describe('cells', () => {
	test('parses fixed parts', () => {
		expect(parseCell('B3')).toEqual({ row: 2, col: 1, absCol: false, absRow: false })
		expect(parseCell('$B$3')).toEqual({ row: 2, col: 1, absCol: true, absRow: true })
		expect(parseCell('b$3')).toEqual({ row: 2, col: 1, absCol: false, absRow: true })
	})
	test('rejects non-cells', () => {
		for (const text of ['B0', 'B', '3', 'tax', 'B3x', '', 'ABCD1', `A${maxRows + 1}`]) expect(parseCell(text)).toBeNull()
	})
	test('formats', () => {
		expect(formatCell({ row: 0, col: 0 })).toBe('A1')
		expect(formatCell({ row: 9, col: 27, absCol: true, absRow: false })).toBe('$AB10')
	})
})

describe('ranges', () => {
	test('cells, normalised corners, whole columns and rows', () => {
		expect(parseRange('C4:A1')).toEqual({ start: { row: 0, col: 0 }, end: { row: 3, col: 2 } })
		expect(parseRange('$A$1:$B$2')).toEqual({ start: { row: 0, col: 0 }, end: { row: 1, col: 1 } })
		expect(parseRange('B5')).toEqual({ start: { row: 4, col: 1 }, end: { row: 4, col: 1 } })
		expect(parseRange('A:C')).toEqual({ start: { row: 0, col: 0 }, end: { row: maxRows - 1, col: 2 } })
		expect(parseRange('2:5')).toEqual({ start: { row: 1, col: 0 }, end: { row: 4, col: maxCols - 1 } })
		expect(parseRange('A1:B2:C3')).toBeNull()
		expect(parseRange('Budget')).toBeNull()
	})
	test('formats back', () => {
		for (const text of ['A1:C4', 'B5', 'A:C', '2:5']) expect(formatRange(parseRange(text)!)).toBe(text)
	})
})

describe('sheet references', () => {
	test('plain, quoted and absent sheet names', () => {
		expect(parseSheetRangeReference('A6')).toEqual({ range: parseRange('A6')!, text: 'A6' })
		expect(parseSheetRangeReference("'Sheet 2'!A1:B3")?.sheet).toBe('Sheet 2')
		expect(parseSheetRangeReference("'Bob''s'!A1")?.sheet).toBe("Bob's")
		expect(parseSheetRangeReference('Data!$B$2')?.sheet).toBe('Data')
	})
	test('property names stay properties', () => {
		expect(parseSheetRangeReference('Picture')).toBeNull()
		expect(parseSheetRangeReference('rate')).toBeNull()
	})
	test('quoting', () => {
		expect(quoteSheetName('Data')).toBe('Data')
		expect(quoteSheetName('Sheet 2')).toBe("'Sheet 2'")
		expect(quoteSheetName('A1')).toBe("'A1'")
		expect(quoteSheetName("Bob's")).toBe("'Bob''s'")
	})
	test('cell-shaped names', () => {
		expect(isCellShaped('Q1')).toBe(true)
		expect(isCellShaped('FY2025')).toBe(true)
		expect(isCellShaped('tax')).toBe(false)
		expect(isCellShaped('total_2')).toBe(false)
	})
})
