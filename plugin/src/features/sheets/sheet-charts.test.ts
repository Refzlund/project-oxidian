import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { guessChart } from './chart-guess'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { valuesSection } from './format'
import { chartDefinitionOf, type CellValue, type SheetChartData, type Spreadsheet } from './model'
import {
	addChart,
	anchorAt,
	chartArea,
	chartNameProblem,
	chartTable,
	draggedInput,
	freeChartName,
	isPlainNumber,
	removeChart,
	selectedTableCells,
	tableCell,
	updateChart
} from './sheet-charts'
import { deleteLines, insertLines, moveLines } from './structure'
import { duplicateSheet, renameSheetTo } from './tabs'

const range = (text: string) => parseRange(text)!

/** A chart on a sheet reading a range, anchored at a cell. */
const chart = (id: string, data: string, cell = 'E2', sheet = 's1', name?: string): SheetChartData => ({
	chart: id,
	...(name ? { name } : {}),
	sheet,
	anchor: { cell, dx: 4, dy: 2, width: 480, height: 300 },
	definition: { type: 'column', title: 'Spending', data: { range: data } }
})

const dataOf = (s: Spreadsheet, id = 'c1') => (chartDefinitionOf(s.charts.find((c) => c.chart === id)!)!.data as { range: string }).range
const anchorOf = (s: Spreadsheet, id = 'c1') => s.charts.find((c) => c.chart === id)!.anchor.cell

describe('guessing a chart from the selection', () => {
	test('a header row, text labels and number columns: a column chart titled by its series', () => {
		const values: CellValue[][] = [
			['Month', 'Rent', 'Food'],
			['Jan', 900, 300],
			['Feb', 900, 320]
		]
		const guess = guessChart(values, range('A1:C3'))
		expect(guess.headers).toBe(true)
		expect(guess.definition).toEqual({ title: 'Rent and Food', type: 'column', data: { range: 'A1:C3' } })
	})

	test('one series: titled by it, without a legend', () => {
		const guess = guessChart([['Month', 'Spending'], ['Jan', 3], ['Feb', 4]], range('B2:C4'))
		expect(guess.definition).toEqual({ title: 'Spending', type: 'column', data: { range: 'B2:C4' }, legend: 'none' })
	})

	test('dates as labels make a line chart; two number columns a scatter; more, a line chart', () => {
		const dates = guessChart([['Day', 'Steps'], [46000, 5], [46001, 7]], range('A1:B3'), (c) => c === 0)
		expect(dates.definition.type).toBe('line')
		expect(guessChart([['x', 'y'], [1, 2], [2, 4]], range('A1:B3')).definition.type).toBe('scatter')
		expect(guessChart([['x', 'a', 'b'], [1, 2, 3], [2, 4, 6]], range('A1:C3')).definition.type).toBe('line')
	})

	test('long text labels make a line chart', () => {
		const values: CellValue[][] = [['Day', 'n'], ...Array.from({ length: 40 }, (_, i): CellValue[] => [`d${i}`, i])]
		expect(guessChart(values, range('A1:B41')).definition.type).toBe('line')
	})

	test('no header row: numbers from the first row, and the title says Chart', () => {
		const guess = guessChart([['Jan', 3], ['Feb', 4]], range('A1:B2'))
		expect(guess.headers).toBe(false)
		expect(guess.definition.headers).toBe(false)
		expect(guess.definition.title).toBe('Chart')
	})

	test('one column on its own is its own labels and series', () => {
		const guess = guessChart([['Sales'], [3], [5]], range('D1:D3'))
		expect(guess.definition.series).toEqual([{ column: 0 }])
		expect(guess.definition.type).toBe('column')
	})

	test('many series: two named and how many more', () => {
		const guess = guessChart([['m', 'a', 'b', 'c', 'd'], ['x', 1, 2, 3, 4]], range('A1:E2'))
		expect(guess.definition.title).toBe('a, b and 2 more')
	})
})

describe('chart names', () => {
	test('free names: the title when free and usable, else numbered', () => {
		let s = spreadsheetWith({})
		expect(freeChartName(s)).toBe('Chart 1')
		expect(freeChartName(s, 'Spending [eur]')).toBe('Spending eur')
		s = addChart(s, chart('c1', 'A1:B3', 'E2', 's1', 'Spending'))
		expect(freeChartName(s, 'spending')).toBe('spending 2')
	})

	test('a name must be usable in a link and unique, whatever the capitals', () => {
		const s = addChart(spreadsheetWith({}), chart('c1', 'A1:B3', 'E2', 's1', 'Spending'))
		expect(chartNameProblem(s, null, ' ')).toBe('A chart needs a name.')
		expect(chartNameProblem(s, null, 'a#b')).toContain('can’t contain')
		expect(chartNameProblem(s, null, 'SPENDING')).toContain('already')
		expect(chartNameProblem(s, 'c1', 'SPENDING')).toBeNull()
	})

	test('a duplicated sheet’s charts get names of their own', () => {
		const s = addChart(spreadsheetWith({}), chart('c1', 'A1:B3', 'E2', 's1', 'Spending'))
		const copy = duplicateSheet(s, 's1', () => 0.5).spreadsheet
		expect(copy.charts.map((c) => c.name)).toEqual(['Spending', 'Copy of Spending'])
	})

	test('the values section names a chart whose name differs from its title', () => {
		let s = addChart(spreadsheetWith({}), chart('c1', 'A1:B3', 'E2', 's1', 'Spending'))
		s = addChart(s, { ...chart('c2', 'A1:B3', 'E2', 's1', 'Out'), definition: { type: 'line', title: 'Money out', data: { range: 'A1:B3' } } })
		const section = valuesSection(s, () => '', () => null)
		expect(section).toContain('Chart: Spending (A1:B3)')
		expect(section).toContain('Chart Out: Money out (A1:B3)')
	})
})

describe('changing charts', () => {
	test('update and remove by id; nothing changed gives the same spreadsheet', () => {
		const s = addChart(spreadsheetWith({}), chart('c1', 'A1:B3'))
		expect(updateChart(s, 'c1', (c) => c)).toBe(s)
		expect(updateChart(s, 'nope', (c) => ({ ...c, name: 'x' }))).toBe(s)
		expect(updateChart(s, 'c1', (c) => ({ ...c, name: 'x' })).charts[0].name).toBe('x')
		expect(removeChart(s, 'c1').charts).toEqual([])
		expect(removeChart(s, 'nope')).toBe(s)
	})

	test('a box placed by its top-left corner: the cell under it and the offset inside it', () => {
		const lines = { colAt: (x: number) => Math.floor(x / 100), colStart: (c: number) => c * 100, rowAt: (y: number) => Math.floor(y / 24), rowStart: (r: number) => r * 24 }
		expect(anchorAt(250.4, 50, { width: 300.2, height: 200 }, lines)).toEqual({ cell: 'C3', dx: 50, dy: 2, width: 300, height: 200 })
		expect(anchorAt(-20, -5, { width: 100, height: 80 }, lines)).toEqual({ cell: 'A1', dx: 0, dy: 0, width: 100, height: 80 })
	})
})

describe('a chart’s data', () => {
	test('a range on the chart’s own sheet, or on the sheet it names', () => {
		const s = spreadsheetWith({}, ['Data'])
		expect(chartArea(s, chart('c1', 'B2:C9', 'E2', 's2'))).toEqual({ sheetId: 's2', range: range('B2:C9') })
		expect(chartArea(s, chart('c1', 'Data!A1:B2'))).toEqual({ sheetId: 's2', range: range('A1:B2') })
		expect(chartArea(s, chart('c1', 'Nowhere!A1:B2'))).toEqual({ error: 'There’s no sheet called “Nowhere”.' })
		expect('error' in chartArea(s, chart('c1', ''))).toBe(true)
	})

	test('values as the chart reads them: errors are gaps, numbers formatted as their column', () => {
		const workbook = new Workbook(spreadsheetWith({ A1: 'Item', B1: 'Cost', A2: 'Rent', B2: '$900', A3: 'Bad', B3: '=1/0' }))
		const values = workbook.range('s1', range('A1:B3'))
		const table = chartTable(values, (row, col) => (row === 1 && col === 1 ? { kind: 'currency', currency: 'USD' } : undefined), 'en-US')
		expect(table.rows).toEqual([['Item', 'Cost'], ['Rent', 900], ['Bad', null]])
		expect(table.format!(1234.5, 1)).toBe('$1,234.50')
		expect(table.format!(3, 0)).toBe('3')
	})

	test('a point’s cell, and the selected cells as the chart’s table cells', () => {
		const area = { sheetId: 's1', range: range('B2:D5') }
		expect(tableCell(area, 1, 2)).toEqual({ row: 2, col: 3 })
		expect(selectedTableCells(area, 's1', [range('C3:E3')])).toEqual([
			{ row: 1, column: 1 },
			{ row: 1, column: 2 }
		])
		expect(selectedTableCells(area, 's2', [range('C3')])).toEqual([])
		expect(selectedTableCells(area, 's1', [range('A:Z')], 5)).toHaveLength(5)
	})
})

describe('dragging a value', () => {
	test('only a cell holding a typed number may change; formulas, names and text may not', () => {
		expect(isPlainNumber('12', 12)).toBe(true)
		expect(isPlainNumber('1,234.5', 1234.5)).toBe(true)
		expect(isPlainNumber('25%', 0.25)).toBe(true)
		expect(isPlainNumber('=A1*2', 4)).toBe(false)
		expect(isPlainNumber('$rate = 0.25', 0.25)).toBe(false)
		expect(isPlainNumber('$5', 5)).toBe(false)
		expect(isPlainNumber('2026-12-10', 46366)).toBe(false)
		expect(isPlainNumber(undefined, 3)).toBe(false)
		expect(isPlainNumber('abc', 'abc')).toBe(false)
	})

	test('the new input keeps a percentage a percentage', () => {
		expect(draggedInput('25%', 0.3)).toBe('30%')
		expect(draggedInput('12', 13.5)).toBe('13.5')
		expect(draggedInput('0.1', 0.1 + 0.2)).toBe('0.3')
	})

	test('a number in Markdown emphasis may be dragged, and keeps its emphasis', () => {
		expect(isPlainNumber('**12**', 12)).toBe(true)
		expect(isPlainNumber('*~~25%~~*', 0.25)).toBe(true)
		expect(isPlainNumber('**=A1*2**', 4)).toBe(false)
		expect(draggedInput('**12**', 13.5)).toBe('**13.5**')
		expect(draggedInput('*~~25%~~*', 0.3)).toBe('*~~30%~~*')
		expect(draggedInput(' __7__ ', 8)).toBe(' __8__ ')
	})
})

describe('charts under row and column changes', () => {
	const base = () => addChart(spreadsheetWith({ A1: 'x' }, ['Data']), chart('c1', 'A1:C4', 'E2'))

	test('inserting rows above moves the anchor and the data range down', () => {
		const s = insertLines(base(), 's1', 'row', 0, 2)
		expect(anchorOf(s)).toBe('E4')
		expect(dataOf(s)).toBe('A3:C6')
	})

	test('inserting rows inside the range grows it; deleting them shrinks it', () => {
		let s = insertLines(base(), 's1', 'row', 2, 3)
		expect(dataOf(s)).toBe('A1:C7')
		s = deleteLines(s, 's1', 'row', 2, 3)
		expect(dataOf(s)).toBe('A1:C4')
	})

	test('inserting a column left of the chart moves it right; inside the data, the range widens', () => {
		const s = insertLines(base(), 's1', 'col', 1, 1)
		expect(anchorOf(s)).toBe('F2')
		expect(dataOf(s)).toBe('A1:D4')
	})

	test('deleting the anchor’s row puts the chart on the next row; deleting all its data keeps the range as it was', () => {
		let s = deleteLines(base(), 's1', 'row', 1, 1)
		expect(anchorOf(s)).toBe('E2')
		s = deleteLines(base(), 's1', 'row', 0, 10)
		expect(dataOf(s)).toBe('A1:C4')
	})

	test('rows changed on another sheet move a range naming it, not the chart', () => {
		let s = addChart(spreadsheetWith({}, ['Data']), chart('c1', 'Data!A1:B4', 'E2'))
		s = insertLines(s, 's2', 'row', 0, 1)
		expect(dataOf(s)).toBe('Data!A2:B5')
		expect(anchorOf(s)).toBe('E2')
	})

	test('moving rows: a range over them follows', () => {
		const s = moveLines(base(), 's1', 'row', 0, 4, 10)
		expect(dataOf(s)).toBe('A11:C14')
	})

	test('renaming a sheet renames it in a range naming it', () => {
		const s = renameSheetTo(addChart(spreadsheetWith({}, ['Data']), chart('c1', 'Data!A1:B4')), 's2', 'Costs')
		expect(dataOf(s)).toBe('Costs!A1:B4')
	})
})
