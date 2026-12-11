import { describe, expect, test } from 'bun:test'
import type { ChartDefinition } from './definition'
import {
	addSeries,
	addTypedColumn,
	addTypedRow,
	automaticSeries,
	chooseSeries,
	columnNames,
	dataKind,
	numericColumns,
	removeSeries,
	removeTypedColumn,
	removeTypedRow,
	setTypedCell,
	switchDataKind,
	typedCell,
	typedCellText,
	updateSeries,
	withAxisTitle,
	withField,
	withSeriesColor,
	withSeriesOpacity
} from './editor-model'

const rows: ChartDefinition = { type: 'column', data: { rows: [['M', 'A', 'B'], ['Jan', 1, 2]] } }

describe('fields', () => {
	test('a field set back to empty or its default is removed', () => {
		expect(withField(rows, 'title', 'Hi').title).toBe('Hi')
		expect('title' in withField({ ...rows, title: 'Hi' }, 'title', '')).toBe(false)
		expect('legend' in withField({ ...rows, legend: 'top' }, 'legend', 'bottom', 'bottom')).toBe(false)
		expect('headers' in withField(rows, 'headers', true, true)).toBe(false)
		expect(withField(rows, 'headers', false, true).headers).toBe(false)
	})

	test('never changes the definition it was given', () => {
		const before = JSON.stringify(rows)
		withField(rows, 'title', 'x')
		setTypedCell(rows, 0, 0, 'z')
		removeTypedColumn({ ...rows, series: [{ column: 2 }] }, 1)
		expect(JSON.stringify(rows)).toBe(before)
	})

	test('axis titles drop `axes` when both are empty', () => {
		const one = withAxisTitle(rows, 'y', 'DKK')
		expect(one.axes).toEqual({ y: 'DKK' })
		expect('axes' in withAxisTitle(one, 'y', '')).toBe(false)
	})
})

describe('data kinds', () => {
	test('dataKind', () => {
		expect(dataKind({ rows: [] })).toBe('rows')
		expect(dataKind({ table: 't' })).toBe('table')
		expect(dataKind({ range: '' })).toBe('range')
	})

	test('switching picks the first table, and switching back finds the rows set aside', () => {
		const table = switchDataKind(rows, 'table', ['costs', 'other'])
		expect(table.data).toEqual({ table: 'costs' })
		expect(switchDataKind(rows, 'range').data).toEqual({ range: '' })
		expect(switchDataKind(table, 'rows', [], rows.data).data).toBe(rows.data)
		expect(switchDataKind(table, 'rows').data).toEqual({ rows: [['Label', 'Value'], ['A', 1]] })
		expect(switchDataKind(rows, 'rows')).toBe(rows)
	})
})

describe('columns', () => {
	const table = { rows: [['Month', 'Rent', ''], ['Jan', 3, 'x'], ['Feb', '4', null]] }

	test('names: letter and header, or Column letter', () => {
		expect(columnNames(table, true)).toEqual(['A: Month', 'B: Rent', 'Column C'])
		expect(columnNames(table, false)).toEqual(['Column A', 'Column B', 'Column C'])
		expect(columnNames(null, true)).toEqual([])
	})

	test('the columns holding numbers under the header', () => {
		expect(numericColumns(table, true)).toEqual([1])
		expect(numericColumns({ rows: [[1, 'a']] }, false)).toEqual([0])
	})
})

describe('series', () => {
	test('automatic series: number columns but the labels', () => {
		expect(automaticSeries({ ...rows, x: 1 }, 3)).toEqual([{ column: 0 }, { column: 2 }])
		expect(automaticSeries(rows, 3, [1])).toEqual([{ column: 1 }])
		expect(chooseSeries(rows, 3, [1, 2]).series).toEqual([{ column: 1 }, { column: 2 }])
	})

	test('adding one reads the first column not yet drawn', () => {
		const one = addSeries({ ...rows, series: [{ column: 1 }] }, 3)
		expect(one.series).toEqual([{ column: 1 }, { column: 2 }])
		// All drawn: the last column again.
		expect(addSeries(one, 3).series?.at(-1)).toEqual({ column: 2 })
		// From automatic: what was drawn stays, plus one more.
		expect(addSeries(rows, 4, [1]).series).toEqual([{ column: 1 }, { column: 2 }])
	})

	test('changing and removing; the last one gone means automatic again', () => {
		const two: ChartDefinition = { ...rows, series: [{ column: 1, name: 'A' }, { column: 2 }] }
		expect(updateSeries(two, 0, { name: '', color: 'red' }).series?.[0]).toEqual({ column: 1, color: 'red' })
		expect(updateSeries(two, 5, { name: 'x' })).toBe(two)
		expect(removeSeries(two, 0).series).toEqual([{ column: 2 }])
		expect('series' in removeSeries(removeSeries(two, 0), 0)).toBe(false)
	})

	test('a series’ opacity: faded, kept across colour picks, gone with automatic', () => {
		const one: ChartDefinition = { ...rows, series: [{ column: 1 }] }
		// An automatic colour has nothing to fade.
		expect(withSeriesOpacity(one, 0, 40)).toBe(one)
		const red = withSeriesColor(one, 0, 'red')
		const faded = withSeriesOpacity(red, 0, 40)
		expect(faded.series?.[0].color).toBe('red/40')
		expect(withSeriesColor(faded, 0, 'blue').series?.[0].color).toBe('blue/40')
		// Full opacity is the bare colour, as written before opacity existed.
		expect(withSeriesOpacity(faded, 0, 100).series?.[0].color).toBe('red')
		expect(withSeriesColor(faded, 0, undefined).series?.[0]).toEqual({ column: 1 })
	})
})

describe('typed rows', () => {
	test('a typed cell is a number only when it reads back the same', () => {
		expect(typedCell('12')).toBe(12)
		expect(typedCell('-1.5')).toBe(-1.5)
		expect(typedCell('1.')).toBe('1.')
		expect(typedCell('01')).toBe('01')
		expect(typedCell('$rent')).toBe('$rent')
		expect(typedCell('')).toBeNull()
		expect(typedCellText(null)).toBe('')
		expect(typedCellText(3)).toBe('3')
	})

	test('setting a cell grows the rows to reach it', () => {
		expect(setTypedCell(rows, 3, 1, '5').data).toEqual({ rows: [['M', 'A', 'B'], ['Jan', 1, 2], [], [null, 5]] })
	})

	test('adding a row and a column', () => {
		expect(addTypedRow(rows).data).toEqual({ rows: [['M', 'A', 'B'], ['Jan', 1, 2], [null, null, null]] })
		expect(addTypedColumn(rows).data).toEqual({ rows: [['M', 'A', 'B', 'Series 3'], ['Jan', 1, 2, null]] })
		expect(addTypedColumn({ ...rows, headers: false }).data).toEqual({ rows: [['M', 'A', 'B', null], ['Jan', 1, 2, null]] })
	})

	test('removing a row', () => {
		expect(removeTypedRow(rows, 0).data).toEqual({ rows: [['Jan', 1, 2]] })
	})

	test('removing a column renumbers the labels and the series after it', () => {
		const chart: ChartDefinition = { ...rows, x: 2, series: [{ column: 0 }, { column: 1 }] }
		const next = removeTypedColumn(chart, 1)
		expect(next.data).toEqual({ rows: [['M', 'B'], ['Jan', 2]] })
		expect(next.x).toBe(1)
		expect(next.series).toEqual([{ column: 0 }])
		expect('x' in removeTypedColumn({ ...rows, x: 1 }, 1)).toBe(false)
		expect('series' in removeTypedColumn({ ...rows, series: [{ column: 1 }] }, 1)).toBe(false)
	})
})
