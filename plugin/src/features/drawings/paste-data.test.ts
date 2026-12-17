import { describe, expect, test } from 'bun:test'
import { chartElementFromRows, chartFromRows, parseDelimited, perLineLayout, splitLines } from './paste-data'

describe('reading pasted data as a table', () => {
	test('CSV with quoted commas, escaped quotes and a line break inside quotes', () => {
		const csv = 'Name,Note,Amount\n"Smith, J","said ""hi""\nand left",12.5\nLee,plain,-3\n'
		expect(parseDelimited(csv)).toEqual([
			['Name', 'Note', 'Amount'],
			['Smith, J', 'said "hi"\nand left', 12.5],
			['Lee', 'plain', -3]
		])
	})

	test('CSV reads thousands separators only inside quotes', () => {
		expect(parseDelimited('Item,Cost\nRoof,"1,234.5"\nDoor,99')).toEqual([
			['Item', 'Cost'],
			['Roof', 1234.5],
			['Door', 99]
		])
		// Unquoted, `1,234` is two cells: this row is wider than the header, so it's no table.
		expect(parseDelimited('Item,Cost\nRoof,1,234\nDoor,99')).toBeNull()
	})

	test('TSV with thousands separators, Windows line breaks and a trailing empty line', () => {
		expect(parseDelimited('Year\tSales\tCosts\r\n2023\t1,200\t950.25\r\n2024\t12,345,678\t\r\n')).toEqual([
			['Year', 'Sales', 'Costs'],
			[2023, 1200, 950.25],
			[2024, 12345678, null]
		])
		// Badly grouped digits stay text.
		expect(parseDelimited('A\tB\nx\t1,2345\ny\t4')).toEqual([
			['A', 'B'],
			['x', '1,2345'],
			['y', 4]
		])
	})

	test('decimal commas, as a Danish or German sheet copies them, are read when the data shows one (or uses ;)', () => {
		// A decimal comma anywhere in tab-separated data: `1.250` is then one thousand two hundred and fifty.
		expect(parseDelimited('Item\tCost\nRoof\t1.250\nDoor\t12,5')).toEqual([
			['Item', 'Cost'],
			['Roof', 1250],
			['Door', 12.5]
		])
		// Semicolons: a decimal-comma CSV (mutant: `;` never taken as a separator).
		expect(parseDelimited('Item;Cost\nRoof;1.234,5\nDoor;99')).toEqual([
			['Item', 'Cost'],
			['Roof', 1234.5],
			['Door', 99]
		])
		// No sign of a decimal comma: a point is a decimal point, as before.
		expect(parseDelimited('Item\tCost\nRoof\t1.250\nDoor\t3')).toEqual([
			['Item', 'Cost'],
			['Roof', 1.25],
			['Door', 3]
		])
	})

	test('prose with commas is not a table', () => {
		expect(parseDelimited('Hello, world\nHow are you, today')).toBeNull()
		expect(parseDelimited('Just one line, with 2 commas, and 3 numbers 4')).toBeNull()
		expect(parseDelimited('no separators at all\n1 2 3')).toBeNull()
	})

	test('ragged rows are not a table', () => {
		expect(parseDelimited('a,b,c\n1,2,3\n4,5')).toBeNull()
		expect(parseDelimited('a\tb\n1\t2\t3')).toBeNull()
	})

	test('a number only in the first row or column is not enough', () => {
		// Numbered labels down the side, text everywhere else.
		expect(parseDelimited('1,apple\n2,pear')).toBeNull()
		expect(parseDelimited('x,1\ny,2')).toEqual([
			['x', 1],
			['y', 2]
		])
	})

	test('an unclosed quote, or text after a closing quote, is not CSV', () => {
		expect(parseDelimited('a,"b\n1,2')).toBeNull()
		expect(parseDelimited('a,"b"x\n1,2')).toBeNull()
	})
})

describe('the chart a pasted table makes', () => {
	test('years in order make a line chart with column names', () => {
		const rows = [
			['Year', 'Sales'],
			[2022, 10],
			[2023, 14],
			[2024, 9]
		]
		expect(chartFromRows(rows)).toEqual({ type: 'line', data: { rows }, headers: true })
	})

	test('dates and months in order make lines too; out of order or mixed, columns', () => {
		expect(chartFromRows([['Day', 'n'], ['2024-01-05', 1], ['2024-01-09', 2]]).type).toBe('line')
		expect(chartFromRows([['Month', 'n'], ['Jan', 1], ['February', 2], ['Mar.', 3]]).type).toBe('line')
		expect(chartFromRows([['Year', 'n'], [2024, 1], [2022, 2]]).type).toBe('column')
		expect(chartFromRows([['When', 'n'], [2024, 1], ['2025-01', 2]]).type).toBe('column')
		expect(chartFromRows([['Fruit', 'n'], ['Apples', 1], ['Pears', 2]]).type).toBe('column')
	})

	test('a first row with a number in it is data, not column names', () => {
		const rows = [
			['a', 1],
			['b', 2]
		]
		expect(chartFromRows(rows)).toEqual({ type: 'column', data: { rows }, headers: false })
		// A blank corner cell over the labels still makes a header row.
		expect(chartFromRows([[null, 'Q1'], ['North', 4]]).headers).toBe(true)
	})

	test('years without a header row are read from the first row on', () => {
		expect(chartFromRows([[2020, 1], [2021, 2]])).toEqual({ type: 'line', data: { rows: [[2020, 1], [2021, 2]] }, headers: false })
	})

	test('as an element: the default chart size, centred where it lands', () => {
		const rows = [['k', 'v'], ['a', 1]]
		expect(chartElementFromRows('c1234567', rows, { x: 500, y: 300 })).toEqual({
			id: 'c1234567',
			type: 'chart',
			x: 320,
			y: 180,
			w: 360,
			h: 240,
			chart: { type: 'column', data: { rows }, headers: true }
		})
	})
})

describe('one text per line', () => {
	test('lines are trimmed and blank ones dropped', () => {
		expect(splitLines('  first \r\n\nsecond\r  \n third')).toEqual(['first', 'second', 'third'])
		expect(splitLines(' \n ')).toEqual([])
	})

	test('texts stack downwards from where the paste lands', () => {
		expect(perLineLayout(['a', 'b', 'c'], { x: 10, y: 20 }, 32)).toEqual([
			{ x: 10, y: 20 },
			{ x: 10, y: 52 },
			{ x: 10, y: 84 }
		])
	})
})
