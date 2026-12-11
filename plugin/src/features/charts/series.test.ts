import { describe, expect, test } from 'bun:test'
import type { ChartDefinition, ChartTable } from './definition'
import { cellNumber, chartName, dataTable, describeChart, formatValue, palette, pieSlices, resolveChart, stackValues, type ResolvedChart } from './series'

const rows = [
	['Month', 'Sales', 'Notes', 'Costs'],
	['Jan', 3, 'ok', 2],
	['Feb', '5', null, 'n/a'],
	['Mar', 2, 'x', 4]
]

/** A definition over `rows`, with overrides. */
const define = (extra: Partial<ChartDefinition> = {}): ChartDefinition => ({ type: 'column', data: { rows: [] }, ...extra })

/** Resolves and asserts it worked. */
function resolved(definition: ChartDefinition, table: ChartTable = { rows }): ResolvedChart {
	const result = resolveChart(definition, table)
	if (result.kind === 'error') throw new Error(`expected a chart, got: ${result.message}`)
	return result
}

/** Resolves and asserts it failed, returning the message. */
function failed(definition: ChartDefinition, table: ChartTable): string {
	const result = resolveChart(definition, table)
	if (result.kind !== 'error') throw new Error('expected an error')
	return result.message
}

describe('cellNumber', () => {
	test('numbers and numeric text are numbers; everything else is a gap', () => {
		expect(cellNumber(3)).toBe(3)
		expect(cellNumber(' 12.5 ')).toBe(12.5)
		expect(cellNumber(0)).toBe(0)
		expect(cellNumber('')).toBeNull()
		expect(cellNumber('n/a')).toBeNull()
		expect(cellNumber(true)).toBeNull()
		expect(cellNumber(null)).toBeNull()
		expect(cellNumber(undefined)).toBeNull()
		expect(cellNumber(Number.NaN)).toBeNull()
		expect(cellNumber(Infinity)).toBeNull()
	})
})

describe('resolveChart', () => {
	test('with headers: names from the header row, labels from column 0, only numeric columns by default', () => {
		const chart = resolved(define())
		expect(chart.categories).toEqual(['Jan', 'Feb', 'Mar'])
		expect(chart.series.map((s) => s.name)).toEqual(['Sales', 'Costs'])
		expect(chart.series.map((s) => s.column)).toEqual([1, 3])
		expect(chart.firstRow).toBe(1)
	})

	test('non-numbers become gaps, never zeros', () => {
		const chart = resolved(define())
		expect(chart.series[0].values).toEqual([3, 5, 2])
		expect(chart.series[1].values).toEqual([2, null, 4])
	})

	test('without headers: every row is data, and names are stand-ins', () => {
		const table = { rows: [['Jan', 3], ['Feb', 4]] }
		const chart = resolved(define({ headers: false }), table)
		expect(chart.firstRow).toBe(0)
		expect(chart.categories).toEqual(['Jan', 'Feb'])
		expect(chart.series[0].name).toBe('Series 1')
		expect(chart.series[0].values).toEqual([3, 4])
	})

	test('written series keep their order, names and colours; a text column may be chosen on purpose', () => {
		const chart = resolved(define({ series: [{ column: 3, name: 'Spend', color: 'red' }, { column: 2 }, { column: 1 }] }))
		expect(chart.series.map((s) => s.name)).toEqual(['Spend', 'Notes', 'Sales'])
		expect(chart.series.map((s) => s.color)).toEqual(['red', palette[0], palette[1]])
		expect(chart.series[1].values).toEqual([null, null, null])
	})

	test('colours: the palette in turn, skipping written ones; an unknown colour falls back to the palette', () => {
		const chart = resolved(define({ series: [{ column: 1, color: '#ff0000' }, { column: 3, color: 'chartreuse' }] }))
		expect(chart.series.map((s) => s.color)).toEqual(['#ff0000', 'accent'])
		const many = resolved(define({ headers: false }), { rows: [Array.from({ length: 11 }, (_, i) => i)] })
		expect(many.series.map((s) => s.color)).toEqual([...palette, 'accent'])
	})

	test('the labels column can be any column', () => {
		const chart = resolved(define({ x: 3, series: [{ column: 1 }] }))
		expect(chart.categories).toEqual(['2', 'n/a', '4'])
		expect(chart.xName).toBe('Costs')
	})

	test('labels use the sheet format for numbers, and plain text otherwise (years keep no separator)', () => {
		const table = { rows: [['Year', 'v'], [2024, 1], [2025, 2]] }
		expect(resolved(define(), table).categories).toEqual(['2024', '2025'])
		const formatted = resolved(define(), { ...table, format: (v, c) => `${c}:${v}` })
		expect(formatted.categories).toEqual(['0:2024', '0:2025'])
		expect(formatted.format?.(3, 1)).toBe('1:3')
	})

	test('combo: first series columns, the rest lines, unless written', () => {
		expect(resolved(define({ type: 'combo' })).series.map((s) => s.as)).toEqual(['column', 'line'])
		expect(resolved(define({ type: 'combo', series: [{ column: 1, as: 'line' }, { column: 3, as: 'column' }] })).series.map((s) => s.as)).toEqual(['line', 'column'])
		expect(resolved(define({ type: 'line' })).series.map((s) => s.as)).toEqual(['line', 'line'])
		expect(resolved(define({ type: 'bar' })).series.map((s) => s.as)).toEqual(['column', 'column'])
	})

	test('stacking only applies to bars, columns, areas and combos', () => {
		expect(resolved(define({ stacked: true })).stacked).toBe(true)
		expect(resolved(define({ type: 'area', stacked: true })).stacked).toBe(true)
		expect(resolved(define({ type: 'line', stacked: true })).stacked).toBe(false)
	})

	test('defaults: legend at the bottom, no labels, no titles', () => {
		const chart = resolved(define())
		expect(chart.legend).toBe('bottom')
		expect(chart.labels).toBe(false)
		expect(chart.title).toBeNull()
		expect(chart.axes).toEqual({ x: null, y: null })
	})

	test('ragged rows read missing cells as gaps', () => {
		const chart = resolved(define(), { rows: [['L', 'a', 'b'], ['x', 1], ['y', 2, 3]] })
		expect(chart.series[1].values).toEqual([null, 3])
	})

	test('trailing empty rows are dropped; empty rows inside stay as gaps, keeping row numbers', () => {
		const chart = resolved(define(), { rows: [['L', 'a'], ['x', 1], [null, null], ['z', 3], [null, ''], []] })
		expect(chart.categories).toEqual(['x', '', 'z'])
		expect(chart.series[0].values).toEqual([1, null, 3])
	})

	test('errors read as sentences', () => {
		expect(failed(define(), { rows: [] })).toBe("There's no data to chart.")
		expect(failed(define(), { rows: [[null], []] })).toBe("There's no data to chart.")
		expect(failed(define(), { rows: [['a', 'b']] })).toBe('The data has a header row but no values under it.')
		expect(failed(define({ x: 4 }), { rows })).toBe('The labels column (column 5) is outside the data, which has 4 columns.')
		expect(failed(define({ series: [{ column: 1 }, { column: 9 }] }), { rows })).toBe('Series 2 reads column 10, but the data has 4 columns.')
		expect(failed(define(), { rows: [['a', 'b'], ['x', 'y']] })).toBe('No column of the data holds numbers to chart.')
		expect(failed(define({ type: 'pie' }), { rows: [['a', 'b'], ['x', -1], ['y', 0]] })).toBe('A pie needs at least one positive number.')
		expect(failed(define({ type: 'scatter' }), { rows })).toBe('A scatter chart needs numbers in its x column (column 1).')
	})

	test('scatter reads the x column as numbers', () => {
		const chart = resolved(define({ type: 'scatter' }), { rows: [['x', 'y'], [1, 2], ['3', 4], ['?', 5]] })
		expect(chart.xValues).toEqual([1, 3, null])
	})
})

describe('stackValues', () => {
	test('positives pile up from zero, negatives pile down on their own', () => {
		expect(stackValues([[1, 2], [3, -1], [2, -2]])).toEqual([
			[[0, 1], [0, 2]],
			[[1, 4], [-1, 0]],
			[[4, 6], [-3, -1]]
		])
	})

	test('a gap takes no height', () => {
		expect(stackValues([[1, null], [2, 5]])).toEqual([
			[[0, 1], [0, 0]],
			[[1, 3], [0, 5]]
		])
	})

	test('nothing to stack', () => {
		expect(stackValues([])).toEqual([])
	})
})

describe('pieSlices', () => {
	const pie = resolved(define({ type: 'pie' }), { rows: [['k', 'v'], ['a', 1], ['b', 3], ['c', null], ['d', -2], ['e', 4]] })

	test('shares add up to one; gaps, zeros and negatives make no slice', () => {
		const slices = pieSlices(pie)
		expect(slices.map((s) => s.index)).toEqual([0, 1, 4])
		expect(slices.map((s) => s.share)).toEqual([0.125, 0.375, 0.5])
		expect(slices.map((s) => s.label)).toEqual(['a', 'b', 'e'])
	})

	test('hidden slices leave the total, and slices keep their colour by row', () => {
		const slices = pieSlices(pie, new Set([4]))
		expect(slices.map((s) => s.share)).toEqual([0.25, 0.75])
		expect(slices.map((s) => s.color)).toEqual([palette[0], palette[1]])
		expect(pieSlices(pie).find((s) => s.index === 4)?.color).toBe(palette[4])
	})
})

describe('words about a chart', () => {
	test('the name is the title, or the kind of chart', () => {
		expect(chartName({ type: 'pie', title: ' Votes ' })).toBe('Votes')
		expect(chartName({ type: 'combo' })).toBe('Column and line chart')
	})

	test('the description is the written one, or made from the data', () => {
		expect(describeChart(resolved(define()))).toBe('Column chart of Sales and Costs by Month, 3 rows.')
		expect(describeChart(resolved(define({ type: 'pie' })))).toBe('Pie chart of Sales by Month, 3 rows.')
		expect(describeChart(resolved(define({ description: 'Sales rose.' })))).toBe('Sales rose.')
		expect(describeChart(resolved(define({ series: [{ column: 1 }, { column: 2 }, { column: 3 }] })))).toBe('Column chart of Sales, Notes and Costs by Month, 3 rows.')
	})

	test('the data table holds every value as the chart shows it', () => {
		expect(dataTable(resolved(define()), 'en-US')).toEqual({
			headers: ['Month', 'Sales', 'Costs'],
			rows: [
				['Jan', '3', '2'],
				['Feb', '5', '—'],
				['Mar', '2', '4']
			]
		})
	})

	test('values use the sheet format when there is one', () => {
		const chart = resolved(define(), { rows, format: (v, c) => `${v}@${c}` })
		expect(formatValue(chart, 2, 3)).toBe('2@3')
		expect(formatValue(resolved(define()), 1234.567, 1, 'en-US')).toBe('1,234.57')
	})
})
