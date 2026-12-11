import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { chartNamed, resolveEmbedTarget, shownArea } from './embed-target'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { SheetChartData, Spreadsheet } from './model'

/** A chart line on a sheet, named, reading a range. */
const chart = (id: string, name: string | undefined, sheet = 's1', title?: string): SheetChartData => ({
	chart: id,
	...(name === undefined ? {} : { name }),
	sheet,
	anchor: { cell: 'E1', dx: 0, dy: 0, width: 300, height: 200 },
	definition: { type: 'column', title, data: { range: 'A1:B4' } }
})

/** A spreadsheet with "Sheet 1" and "Q1" sheets, a named range "Summary" and a chart "Spending". */
function budget(): Spreadsheet {
	const s = spreadsheetWith({ A1: 'x' }, ['Q1', 'Sheet 2'], [{ name: 'Summary', range: "'Sheet 2'!A1:C4" }])
	s.charts = [chart('c1', 'Spending', 's2')]
	return s
}

const range = (text: string) => parseRange(text)!

describe('what an embed subpath shows', () => {
	test('no subpath: the first sheet, whole', () => {
		expect(resolveEmbedTarget(budget(), '')).toEqual({ kind: 'cells', sheetId: 's1', range: null })
		expect(resolveEmbedTarget(budget(), '#')).toEqual({ kind: 'cells', sheetId: 's1', range: null })
	})

	test('a sheet by name, whatever the capitals', () => {
		expect(resolveEmbedTarget(budget(), '#sheet 2')).toEqual({ kind: 'cells', sheetId: 's3', range: null })
	})

	test('a sheet whose name reads as a cell is the sheet, not the cell', () => {
		expect(resolveEmbedTarget(budget(), '#Q1')).toEqual({ kind: 'cells', sheetId: 's2', range: null })
	})

	test('a named range: its cells on its sheet', () => {
		expect(resolveEmbedTarget(budget(), '#summary')).toEqual({ kind: 'cells', sheetId: 's3', range: range('A1:C4') })
	})

	test('a chart by its name', () => {
		const target = resolveEmbedTarget(budget(), '#Spending')
		expect(target.kind).toBe('chart')
		expect(target.kind === 'chart' && target.chart.chart).toBe('c1')
	})

	test('a range on the first sheet, or on the sheet it names', () => {
		expect(resolveEmbedTarget(budget(), '#A1:C8')).toEqual({ kind: 'cells', sheetId: 's1', range: range('A1:C8') })
		expect(resolveEmbedTarget(budget(), "#'Sheet 2'!B2:C3")).toEqual({ kind: 'cells', sheetId: 's3', range: range('B2:C3') })
	})

	test('order: a sheet before a named range before a chart before a range', () => {
		const s = budget()
		s.names.push({ name: 'Clash', range: 'A1' })
		s.charts.push(chart('c2', 'Clash'), chart('c3', 'Sheet 2'), chart('c4', 'A1'))
		expect(resolveEmbedTarget(s, '#Clash')).toEqual({ kind: 'cells', sheetId: 's1', range: range('A1') })
		expect(resolveEmbedTarget(s, '#Sheet 2').kind).toBe('cells')
		const a1 = resolveEmbedTarget(s, '#A1')
		expect(a1.kind === 'chart' && a1.chart.chart).toBe('c4')
	})

	test('anything else is the note text’s heading or block', () => {
		expect(resolveEmbedTarget(budget(), '#Notes on the budget')).toEqual({ kind: 'text', subpath: '#Notes on the budget' })
		expect(resolveEmbedTarget(budget(), '#^abc123')).toEqual({ kind: 'text', subpath: '#^abc123' })
	})

	test('a named range pointing nowhere, or a range on a missing sheet, says so', () => {
		const s = budget()
		s.names.push({ name: 'Gone', range: '#REF!' })
		expect(resolveEmbedTarget(s, '#Gone').kind).toBe('missing')
		expect(resolveEmbedTarget(s, '#Nowhere!A1:B2').kind).toBe('missing')
	})
})

describe('charts by name', () => {
	test('by name; a chart without one answers to its title', () => {
		const s = budget()
		s.charts.push(chart('c9', undefined, 's1', 'Rent'))
		expect(chartNamed(s, 'spending')?.chart).toBe('c1')
		expect(chartNamed(s, 'Rent')?.chart).toBe('c9')
		expect(chartNamed(s, 'Nothing')).toBeNull()
	})

	test('a named chart does not answer to its title', () => {
		const s = budget()
		s.charts = [chart('c1', 'Spending', 's1', 'Money out')]
		expect(chartNamed(s, 'Money out')).toBeNull()
	})
})

describe('the area an embed shows', () => {
	test('the used area, at least one cell', () => {
		expect(shownArea(null, { rows: 4, cols: 3 })).toEqual(range('A1:C4'))
		expect(shownArea(null, { rows: 0, cols: 0 })).toEqual(range('A1'))
	})

	test('a range as asked, even past the data; whole rows and columns stop at the data', () => {
		expect(shownArea(range('B2:D20'), { rows: 4, cols: 3 })).toEqual(range('B2:D20'))
		expect(shownArea(range('B:C'), { rows: 7, cols: 3 })).toEqual(range('B1:C7'))
		expect(shownArea(range('2:3'), { rows: 7, cols: 5 })).toEqual(range('A2:E3'))
	})
})
