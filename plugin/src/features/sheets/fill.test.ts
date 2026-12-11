import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { setFormat, setStyle } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { fillRange, seriesCellLimit, seriesDialog } from './fill'
import type { Spreadsheet } from './model'

/** A sheet's typed inputs by address. */
function inputs(s: Spreadsheet): Record<string, string> {
	const out: Record<string, string> = {}
	for (const cell of s.cells) if (cell.sheet === 's1' && cell.input) out[cell.cell] = cell.input
	return out
}

const range = (text: string) => parseRange(text)!
const cell = (s: Spreadsheet, address: string) => s.cells.find((c) => c.sheet === 's1' && c.cell === address)

describe('the fill handle with the new series', () => {
	test('each column continues its own kind: months, weekdays, quarters, ordinals, month-dates', () => {
		const s = spreadsheetWith({ A1: 'Nov', B1: 'Fri', C1: 'Q3 2026', D1: '11th', E1: '1.', F1: '2026-01-31', F2: '2026-02-28' })
		const next = fillRange(s, 's1', range('A1:E1'), range('A1:E4'))
		expect(inputs(next)).toMatchObject({ A2: 'Dec', A3: 'Jan', B3: 'Sun', C2: 'Q4 2026', C3: 'Q1 2027', D2: '12th', D4: '14th', E3: '3.' })
		expect(inputs(fillRange(s, 's1', range('F1:F2'), range('F1:F4')))).toMatchObject({ F3: '2026-03-31', F4: '2026-04-30' })
	})

	test('filling up runs a list backwards through the wrap', () => {
		const s = spreadsheetWith({ A3: 'Jan' })
		expect(inputs(fillRange(s, 's1', range('A3'), range('A1:A3')))).toMatchObject({ A1: 'Nov', A2: 'Dec' })
	})

	test('emphasis and style come along with a name series', () => {
		const s = setStyle(spreadsheetWith({ A1: '**jan.**' }), 's1', [range('A1')], { color: 'red' })
		const next = fillRange(s, 's1', range('A1'), range('A1:A5'))
		expect(inputs(next)).toMatchObject({ A2: '**feb.**', A5: '**maj**' })
		expect(cell(next, 'A5')?.style).toEqual({ color: 'red' })
	})

	test('the user’s lists and languages reach the series', () => {
		const s = spreadsheetWith({ A1: 'Low', B1: 'Mo' })
		const next = fillRange(s, 's1', range('A1:B1'), range('A1:B3'), { lists: [['Low', 'Medium', 'High']], languages: ['de'] })
		expect(inputs(next)).toMatchObject({ A2: 'Medium', A3: 'High', B2: 'Di', B3: 'Mi' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2')))).toMatchObject({ A2: 'Low', B2: 'Mo' })
	})
})

describe('fill modes', () => {
	test('copy repeats, as `series: false` does; `mode` wins over `series`', () => {
		const s = spreadsheetWith({ A1: 'Jan', B1: '2026-01-01' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2'), { mode: 'copy' }))).toMatchObject({ A2: 'Jan', B2: '2026-01-01' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2'), { series: false }))).toMatchObject({ A2: 'Jan', B2: '2026-01-01' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2'), { series: false, mode: 'series' }))).toMatchObject({ A2: 'Feb', B2: '2026-01-02' })
	})

	test('date modes reach each date column; a text column keeps its guess', () => {
		const s = spreadsheetWith({ A1: '2026-12-11', B1: 'Q1' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B3'), { mode: 'weekdays' }))).toMatchObject({ A2: '2026-12-14', A3: '2026-12-15', B2: 'Q2' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2'), { mode: 'months' }))).toMatchObject({ A2: '2027-01-11' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2'), { mode: 'years' }))).toMatchObject({ A2: '2027-12-11' })
		expect(inputs(fillRange(s, 's1', range('A1:B1'), range('A1:B2'), { mode: 'days' }))).toMatchObject({ A2: '2026-12-12' })
	})

	test('linear and growth on numbers', () => {
		const s = spreadsheetWith({ A1: '2', A2: '4', A3: '8', B1: '5' })
		expect(inputs(fillRange(s, 's1', range('A1:A3'), range('A1:A4'), { mode: 'growth' }))).toMatchObject({ A4: '16' })
		expect(inputs(fillRange(s, 's1', range('A1:A3'), range('A1:A4'), { mode: 'linear' }))).toMatchObject({ A4: '10.6666666667' })
		expect(inputs(fillRange(s, 's1', range('B1'), range('B1:B3'), { mode: 'linear' }))).toMatchObject({ B2: '6', B3: '7' })
	})

	test('formatting only: the target keeps its content, in the source’s style, format and emphasis', () => {
		let s = spreadsheetWith({ A1: '**10**', A2: '*old*', A3: '=B1' })
		s = setStyle(s, 's1', [range('A1')], { fill: 'yellow' })
		s = setFormat(s, 's1', [range('A1')], { kind: 'percent', decimals: 0 })
		const next = fillRange(s, 's1', range('A1'), range('A1:A4'), { mode: 'formatsOnly' })
		expect(inputs(next)).toEqual({ A1: '**10**', A2: '**old**', A3: '**=B1**' })
		expect(cell(next, 'A2')?.style).toEqual({ fill: 'yellow' })
		expect(cell(next, 'A4')?.format).toEqual({ kind: 'percent', decimals: 0 })
		expect(cell(next, 'A4')?.input).toBeUndefined()
	})

	test('without formatting: the series in the target’s own look, the source’s emphasis and style left behind', () => {
		let s = spreadsheetWith({ A1: '**Q1**', A3: '_x_', B1: '=C1' })
		s = setStyle(s, 's1', [range('A1:B1')], { bold: true })
		s = setStyle(s, 's1', [range('A3')], { color: 'blue' })
		const next = fillRange(s, 's1', range('A1:B1'), range('A1:B3'), { mode: 'withoutFormats' })
		expect(inputs(next)).toMatchObject({ A2: 'Q2', A3: '_Q3_', B2: '=C2', B3: '=C3' })
		expect(cell(next, 'A2')?.style).toBeUndefined()
		expect(cell(next, 'A3')?.style).toEqual({ color: 'blue' })
	})

	test('without formatting copies a bold formula without its bold', () => {
		const s = spreadsheetWith({ A1: '**=B1*2**' })
		expect(inputs(fillRange(s, 's1', range('A1'), range('A1:A2'), { mode: 'withoutFormats' }))).toMatchObject({ A2: '=B2*2' })
	})
})

describe('the Series dialog', () => {
	test('linear by a step over a selected range, each column from its first cell', () => {
		const s = spreadsheetWith({ A1: '1', B1: '10' })
		const next = seriesDialog(s, 's1', range('A1:B4'), { step: 2, type: 'linear' })
		expect(inputs(next)).toMatchObject({ A2: '3', A4: '7', B2: '12', B4: '16' })
	})

	test('a stop value ends the series inside the range, and grows a lone cell to it', () => {
		const s = spreadsheetWith({ A1: '1', A5: 'keep' })
		expect(inputs(seriesDialog(s, 's1', range('A1:A5'), { step: 1, stop: 3, type: 'linear' }))).toEqual({ A1: '1', A2: '2', A3: '3', A5: 'keep' })
		expect(inputs(seriesDialog(spreadsheetWith({ A1: '1' }), 's1', range('A1'), { step: 3, stop: 10, type: 'linear' }))).toEqual({ A1: '1', A2: '4', A3: '7', A4: '10' })
		expect(inputs(seriesDialog(spreadsheetWith({ A1: '10' }), 's1', range('A1'), { step: -4, stop: 0, type: 'linear' }))).toEqual({ A1: '10', A2: '6', A3: '2' })
	})

	test('growth multiplies; a stop behind the series stops it at once', () => {
		expect(inputs(seriesDialog(spreadsheetWith({ A1: '1' }), 's1', range('A1'), { step: 2, stop: 20, type: 'growth' }))).toEqual({ A1: '1', A2: '2', A3: '4', A4: '8', A5: '16' })
		expect(inputs(seriesDialog(spreadsheetWith({ A1: '5' }), 's1', range('A1:A3'), { step: 1, stop: 0, type: 'linear' }))).toEqual({ A1: '5' })
	})

	test('dates by unit, along a row', () => {
		const s = spreadsheetWith({ A1: '2026-01-31' })
		expect(inputs(seriesDialog(s, 's1', range('A1:D1'), { step: 1, type: 'date', unit: 'month' }))).toMatchObject({ B1: '2026-02-28', C1: '2026-03-31', D1: '2026-04-30' })
		expect(inputs(seriesDialog(s, 's1', range('A1:C1'), { step: 1, type: 'date', unit: 'weekday' }))).toMatchObject({ B1: '2026-02-02', C1: '2026-02-03' })
		expect(inputs(seriesDialog(s, 's1', range('A1'), { step: 7, stop: 46_081, type: 'date', along: 'right' }))).toEqual({ A1: '2026-01-31', B1: '2026-02-07', C1: '2026-02-14', D1: '2026-02-21', E1: '2026-02-28' })
	})

	test('seeds that don’t fit are left alone: text, a number for date units, a date for growth', () => {
		const s = spreadsheetWith({ A1: 'x', B1: '5', C1: '2026-01-01' })
		expect(seriesDialog(s, 's1', range('A1:A3'), { step: 1, type: 'linear' })).toBe(s)
		expect(seriesDialog(s, 's1', range('B1:B3'), { step: 1, type: 'date' })).toBe(s)
		expect(seriesDialog(s, 's1', range('C1:C3'), { step: 2, type: 'growth' })).toBe(s)
		expect(inputs(seriesDialog(s, 's1', range('C1:C2'), { step: 2, type: 'linear' }))).toMatchObject({ C2: '2026-01-03' })
	})

	test('the seed’s look comes along; a step that never moves doesn’t grow to a stop', () => {
		const s = setStyle(spreadsheetWith({ A1: '**10%**' }), 's1', [range('A1')], { color: 'red' })
		const next = seriesDialog(s, 's1', range('A1:A2'), { step: 0.05, type: 'linear' })
		expect(inputs(next)).toMatchObject({ A2: '**15%**' })
		expect(cell(next, 'A2')?.style).toEqual({ color: 'red' })
		expect(inputs(seriesDialog(spreadsheetWith({ A1: '1' }), 's1', range('A1'), { step: 0, stop: 9, type: 'linear' }))).toEqual({ A1: '1' })
	})

	test('a stop never reached grows only to the limit', () => {
		const next = seriesDialog(spreadsheetWith({ A1: '100' }), 's1', range('A1'), { step: 0.5, stop: 0, type: 'growth' })
		expect(next.cells).toHaveLength(seriesCellLimit + 1)
	})
})
