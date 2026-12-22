import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { copyCells, pasteCopied } from './copy'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { fillRange } from './fill'
import {
	columnKeeps,
	columnValues,
	conditionMatches,
	createFilter,
	dataRegion,
	filterHiddenRows,
	filterRange,
	keepRows,
	removeFilter,
	setColumnFilter,
	skipHiddenRows,
	type FilterReader
} from './filter'
import { mergeSheets } from './merge'
import type { ColumnFilter, Spreadsheet } from './model'
import { deleteLines, insertLines, moveLines } from './structure'
import { displayText } from './note-values'

const range = (text: string) => parseRange(text)!

/** A list of fruit with prices and a stock column, a filter over A1:C6. */
function fruit(): Spreadsheet {
	const s = spreadsheetWith({
		A1: 'Fruit',
		B1: 'Price',
		C1: 'Stock',
		A2: 'Apple',
		B2: '3',
		C2: 'yes',
		A3: 'Banana',
		B3: '1.5',
		A4: 'Cherry',
		B4: '12',
		C4: 'yes',
		A5: 'apple pie',
		B5: '30',
		C5: 'no',
		A6: 'Date',
		B6: '7'
	})
	return createFilter(s, 's1', range('A1:C6'))
}

/** How the filter reads the spreadsheet's cells, through a workbook. */
function reader(s: Spreadsheet): FilterReader {
	const workbook = new Workbook(s)
	const shown = displayText(s, workbook)
	return { value: (r, c) => workbook.value('s1', r, c), shown: (r, c) => shown('s1', r, c) }
}

/** The rows a column filter hides on the fruit list. */
function hiddenBy(col: number, filter: ColumnFilter): number[] {
	const s = setColumnFilter(fruit(), 's1', col, filter)
	return [...filterHiddenRows(s.sheets[0], reader(s))].sort((a, b) => a - b)
}

describe('conditions', () => {
	test('text: contains and does not contain, without regard to case', () => {
		expect(conditionMatches({ op: 'contains', value: 'APP' }, 'apple pie', 'apple pie')).toBe(true)
		expect(conditionMatches({ op: 'not-contains', value: 'app' }, 'Banana', 'Banana')).toBe(true)
	})

	test('numbers compare as numbers, read like typing (percent, dates)', () => {
		expect(conditionMatches({ op: 'gt', value: '10' }, 12, '12')).toBe(true)
		expect(conditionMatches({ op: 'gt', value: '10' }, 9, '9')).toBe(false)
		expect(conditionMatches({ op: 'lte', value: '50%' }, 0.5, '50%')).toBe(true)
		expect(conditionMatches({ op: 'gte', value: '2026-12-10' }, 46366, '12/10/2026')).toBe(true)
	})

	test('equals: numbers by value, text by what it shows or holds, without regard to case', () => {
		expect(conditionMatches({ op: 'equals', value: '1.50' }, 1.5, '1.5')).toBe(true)
		expect(conditionMatches({ op: 'equals', value: 'apple' }, 'Apple', 'Apple')).toBe(true)
		expect(conditionMatches({ op: 'not-equals', value: 'apple' }, 'Apple', 'Apple')).toBe(false)
	})

	test('greater or less than on text compares text; on blanks and errors fails', () => {
		expect(conditionMatches({ op: 'lt', value: 'C' }, 'banana', 'banana')).toBe(true)
		expect(conditionMatches({ op: 'gt', value: '1' }, null, '')).toBe(false)
		expect(conditionMatches({ op: 'gt', value: '1' }, { error: '#DIV/0!' }, '#DIV/0!')).toBe(false)
		expect(conditionMatches({ op: 'gt', value: '10' }, 'abc', 'abc')).toBe(false)
	})

	test('empty and not empty', () => {
		expect(conditionMatches({ op: 'empty' }, null, '')).toBe(true)
		expect(conditionMatches({ op: 'empty' }, 0, '0')).toBe(false)
		expect(conditionMatches({ op: 'not-empty' }, 'x', 'x')).toBe(true)
	})

	test('a column keeps a cell that is not ticked off and meets the condition', () => {
		expect(columnKeeps({ hidden: ['Apple'] }, 'Apple', 'Apple')).toBe(false)
		expect(columnKeeps({ hidden: ['Apple'], condition: { op: 'contains', value: 'an' } }, 'Banana', 'Banana')).toBe(true)
	})
})

describe('rows a filter hides', () => {
	test('values ticked off hide their rows; the header row is never hidden', () => {
		expect(hiddenBy(0, { hidden: ['Apple', 'Fruit'] })).toEqual([1])
	})

	test('a condition on one column', () => {
		expect(hiddenBy(1, { condition: { op: 'gt', value: '5' } })).toEqual([1, 2])
		expect(hiddenBy(2, { condition: { op: 'empty' } })).toEqual([1, 3, 4])
	})

	test('blanks are a value of their own', () => {
		expect(hiddenBy(2, { hidden: [''] })).toEqual([2, 5])
	})

	test('several columns: a row any of them rejects is hidden', () => {
		let s = setColumnFilter(fruit(), 's1', 0, { condition: { op: 'contains', value: 'a' } })
		s = setColumnFilter(s, 's1', 1, { condition: { op: 'lt', value: '10' } })
		expect([...filterHiddenRows(s.sheets[0], reader(s))].sort()).toEqual([3, 4])
	})

	test('no filter, or a filter with nothing set, hides nothing', () => {
		expect(filterHiddenRows(spreadsheetWith({ A1: '1' }).sheets[0], reader(fruit())).size).toBe(0)
		expect(filterHiddenRows(fruit().sheets[0], reader(fruit())).size).toBe(0)
	})
})

describe('the values a filter column lists', () => {
	test('each shown value once, with its count, numbers by value, then text, blanks last', () => {
		const s = fruit()
		expect(columnValues(s.sheets[0], 2, reader(s))).toEqual([
			{ text: 'no', count: 1 },
			{ text: 'yes', count: 2 },
			{ text: '', count: 2 }
		])
		expect(columnValues(s.sheets[0], 1, reader(s)).map((v) => v.text)).toEqual(['1.5', '3', '7', '12', '30'])
	})

	test('only among the rows the other columns keep', () => {
		const s = setColumnFilter(fruit(), 's1', 2, { hidden: ['no', ''] })
		expect(columnValues(s.sheets[0], 0, reader(s)).map((v) => v.text)).toEqual(['Apple', 'Cherry'])
	})
})

describe('making and changing a filter', () => {
	test('created on a range, a column set and cleared, the filter removed', () => {
		let s = fruit()
		expect(filterRange(s.sheets[0])).toEqual(range('A1:C6'))
		s = setColumnFilter(s, 's1', 1, { hidden: ['3'] })
		expect(s.sheets[0].filter?.columns).toEqual({ '1': { hidden: ['3'] } })
		s = setColumnFilter(s, 's1', 1, { hidden: [] })
		expect(s.sheets[0].filter?.columns).toEqual({})
		s = removeFilter(s, 's1')
		expect(s.sheets[0].filter).toBeUndefined()
	})

	test('the block of data around a cell', () => {
		const s = spreadsheetWith({ B2: 'a', C2: 'b', B3: '1', C3: '2', B4: '3', E9: 'far' })
		const workbook = new Workbook(s)
		const isEmpty = (r: number, c: number) => workbook.value('s1', r, c) === null
		expect(dataRegion({ row: 2, col: 2 }, isEmpty, { rows: 100, cols: 26 })).toEqual(range('B2:C4'))
		expect(dataRegion({ row: 0, col: 0 }, isEmpty, { rows: 100, cols: 26 })).toEqual(range('A1:C4'))
	})

	test('inserting and deleting columns moves the column filters with their columns', () => {
		let s = setColumnFilter(fruit(), 's1', 2, { hidden: ['no'] })
		s = insertLines(s, 's1', 'col', 1, 1)
		expect(s.sheets[0].filter).toEqual({ range: 'A1:D6', columns: { '3': { hidden: ['no'] } } })
		s = deleteLines(s, 's1', 'col', 3, 1)
		expect(s.sheets[0].filter).toEqual({ range: 'A1:C6', columns: {} })
	})

	test('a filter without its columns, as a merge once left it in a note: columns and rows are inserted, deleted and moved as ever', () => {
		const s = fruit()
		const without: Spreadsheet = { ...s, sheets: [{ ...s.sheets[0], filter: { range: 'A1:C6' } as never }] }
		for (const [axis, wider, back] of [['col', 'A1:D6', 'A1:C6'], ['row', 'A1:C7', 'A1:C6']] as const) {
			const inserted = insertLines(without, 's1', axis, 1, 1)
			expect(inserted.sheets[0].filter?.range).toBe(wider)
			expect(deleteLines(inserted, 's1', axis, 1, 1).sheets[0].filter?.range).toBe(back)
			expect(moveLines(without, 's1', axis, 1, 1, 3).sheets[0].filter).toBeDefined()
		}
		expect(setColumnFilter(insertLines(without, 's1', 'col', 1, 1), 's1', 2, { hidden: ['3'] }).sheets[0].filter).toEqual({ range: 'A1:D6', columns: { '2': { hidden: ['3'] } } })
	})

	test('inserting rows inside the range grows it', () => {
		const s = insertLines(fruit(), 's1', 'row', 3, 2)
		expect(s.sheets[0].filter?.range).toBe('A1:C8')
	})
})

describe('filters merge column by column', () => {
	test('two devices filtering different columns both keep theirs', () => {
		const base = fruit()
		const ours = setColumnFilter(base, 's1', 0, { hidden: ['Apple'] })
		const theirs = setColumnFilter(base, 's1', 2, { condition: { op: 'not-empty' } })
		const merged = mergeSheets(base, ours, theirs)
		expect(merged.spreadsheet.sheets[0].filter).toEqual({ range: 'A1:C6', columns: { '0': { hidden: ['Apple'] }, '2': { condition: { op: 'not-empty' } } } })
		expect(merged.conflicts).toEqual([])
	})

	test('a filter made on one side alone, no choice in it yet, stays as it was made; made on both, it has the choices of both', () => {
		const [base, made] = [removeFilter(fruit(), 's1'), fruit()]
		for (const merged of [mergeSheets(base, made, setInput(base, 's1', { row: 1, col: 3 }, 'x')), mergeSheets(base, setInput(base, 's1', { row: 1, col: 3 }, 'x'), made)]) {
			expect(merged.spreadsheet.sheets[0]).toEqual(made.sheets[0])
			expect([merged.conflicts, merged.spreadsheet.cells.length]).toEqual([[], base.cells.length + 1])
		}
		const both = mergeSheets(base, setColumnFilter(made, 's1', 0, { hidden: ['Apple'] }), setColumnFilter(made, 's1', 2, { hidden: ['no'] }))
		expect(both.spreadsheet.sheets[0].filter).toEqual({ range: 'A1:C6', columns: { '0': { hidden: ['Apple'] }, '2': { hidden: ['no'] } } })
		expect(mergeSheets(base, made, made).spreadsheet.sheets[0].filter).toEqual({ range: 'A1:C6', columns: {} })
	})

	test('a filter removed on one side and untouched on the other is gone', () => {
		const base = fruit()
		const merged = mergeSheets(base, removeFilter(base, 's1'), base)
		expect(merged.spreadsheet.sheets[0].filter).toBeUndefined()
	})

	test('removed on one side while the other changed a column: removed, never left without a range', () => {
		const base = setColumnFilter(fruit(), 's1', 0, { hidden: ['Apple'] })
		const theirs = setColumnFilter(base, 's1', 1, { hidden: ['3'] })
		const merged = mergeSheets(base, removeFilter(base, 's1'), theirs)
		expect(merged.spreadsheet.sheets[0].filter).toBeUndefined()
	})

	test('the same column changed both ways: ours, reported', () => {
		const base = fruit()
		const merged = mergeSheets(base, setColumnFilter(base, 's1', 0, { hidden: ['Apple'] }), setColumnFilter(base, 's1', 0, { hidden: ['Date'] }))
		expect(merged.spreadsheet.sheets[0].filter?.columns).toEqual({ '0': { hidden: ['Apple'] } })
		expect(merged.conflicts).toEqual(['sheet s1'])
	})
})

describe('copying and filling skip filtered rows', () => {
	test('a copy leaves out the hidden rows; pasted, the rows below close up', () => {
		const s = fruit()
		const copied = copyCells(s, 's1', range('A1:B6'), [], () => '')
		const visible = skipHiddenRows(copied, new Set([2, 4]))
		expect(visible.range).toEqual(range('A1:B4'))
		expect(visible.rows.map((row) => row[0]?.input)).toEqual(['Fruit', 'Apple', 'Cherry', 'Date'])
		const pasted = pasteCopied(spreadsheetWith({}), visible, 's1', { row: 0, col: 4 })
		expect(pasted.cells.filter((c) => c.cell.startsWith('E')).map((c) => `${c.cell}=${c.input}`)).toEqual(['E1=Fruit', 'E2=Apple', 'E3=Cherry', 'E4=Date'])
	})

	test('pasted, each kept row’s formulas shift by how far that row moved, not by one offset for the copy', () => {
		const s = spreadsheetWith({ A1: '1', A2: '2', A3: '3', A4: '4', A5: '5', B1: '=A1*2', B2: '=A2*2', B3: '=A3*2', B4: '=A4*2', B5: '=$A$5+A5' })
		// Row 2 hidden; pasted at D10, so B3 lands on row 11, B4 on 12 and B5 on 13.
		const visible = skipHiddenRows(copyCells(s, 's1', range('A1:B5'), [], () => ''), new Set([1]))
		const pasted = pasteCopied(spreadsheetWith({}), visible, 's1', { row: 9, col: 3 })
		const inputs = Object.fromEntries(pasted.cells.filter((c) => c.cell.startsWith('E')).map((c) => [c.cell, c.input]))
		expect(inputs).toEqual({ E10: '=D10*2', E11: '=D11*2', E12: '=D12*2', E13: '=$A$5+D13' })
		// Each formula reads the number pasted beside it ($A$5 stays absolute, and is empty where pasted).
		const workbook = new Workbook(pasted)
		expect([9, 10, 11, 12].map((row) => workbook.value('s1', row, 4))).toEqual([2, 6, 8, 5])
	})

	test('a copy skipping rows twice keeps each row’s first place; a repeat over a bigger area shifts each tile', () => {
		const s = spreadsheetWith({ A1: '1', A2: '2', A3: '3', A4: '4', B1: '=A1', B2: '=A2', B3: '=A3', B4: '=A4' })
		const once = skipHiddenRows(copyCells(s, 's1', range('A1:B4'), [], () => ''), new Set([0]))
		const twice = skipHiddenRows(once, new Set([1]))
		expect(twice.sourceRows).toEqual([1, 3])
		const pasted = pasteCopied(spreadsheetWith({}), twice, 's1', { row: 0, col: 4 }, 'all', range('E1:F4'))
		const inputs = Object.fromEntries(pasted.cells.filter((c) => c.cell.startsWith('F')).map((c) => [c.cell, c.input]))
		expect(inputs).toEqual({ F1: '=E1', F2: '=E2', F3: '=E3', F4: '=E4' })
	})

	test('merges crossing a dropped row are left out of the copy; the others move up', () => {
		const copied = { ...copyCells(fruit(), 's1', range('A1:B6'), [], () => ''), merges: [range('A2:A3'), range('A4:B5')] }
		expect(skipHiddenRows(copied, new Set([2])).merges).toEqual([range('A3:B4')])
	})

	test('nothing hidden: the same copy', () => {
		const copied = copyCells(fruit(), 's1', range('A1:B6'), [], () => '')
		expect(skipHiddenRows(copied, new Set([20]))).toBe(copied)
	})

	test('a fill kept out of the hidden rows leaves them as they were', () => {
		const before = setInput(fruit(), 's1', { row: 1, col: 3 }, 'x')
		const filled = fillRange(before, 's1', range('D2'), range('D2:D6'), { series: false })
		const kept = keepRows(before, filled, 's1', new Set([2, 4]), { start: 3, end: 3 })
		const column = Object.fromEntries(kept.cells.filter((c) => c.cell.startsWith('D')).map((c) => [c.cell, c.input]))
		expect(column).toEqual({ D2: 'x', D4: 'x', D6: 'x' })
	})

	test('cells in hidden rows outside the columns changed are left alone too', () => {
		const before = fruit()
		const cleared = { ...before, cells: before.cells.filter((c) => c.cell !== 'A3' && c.cell !== 'B3') }
		const kept = keepRows(before, cleared, 's1', new Set([2]), { start: 0, end: 0 })
		expect(kept.cells.some((c) => c.cell === 'A3')).toBe(true)
		expect(kept.cells.some((c) => c.cell === 'B3')).toBe(false)
	})
})
