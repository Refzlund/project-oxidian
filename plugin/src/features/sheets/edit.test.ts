import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { copyCells, pasteCopied } from './copy'
import { clearRanges, clipToUsed, linesExtent, mergeCells, pasteBlock, setBorders, setFormat, setHidden, setInput, setSizes, setStyle, unmergeCells } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { fillRange } from './fill'
import { chartDefinitionOf, type Spreadsheet } from './model'
import { moveCells } from './move'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'
import { addSheet, deleteSheet, dropPlace, duplicateSheet, moveSheet, nameProblem, renameSheetTo, setSheetColor, sortedSheets } from './tabs'

/** A sheet's typed inputs by address. */
function inputs(s: Spreadsheet, sheetId = 's1'): Record<string, string> {
	const out: Record<string, string> = {}
	for (const cell of s.cells) if (cell.sheet === sheetId && cell.input) out[cell.cell] = cell.input
	return out
}

const range = (text: string) => parseRange(text)!
const at = (text: string) => range(text).start

describe('typing and styling cells', () => {
	test('an input set and cleared leaves no empty line behind', () => {
		let s = setInput(spreadsheetWith({}), 's1', at('B2'), '12')
		expect(inputs(s)).toEqual({ B2: '12' })
		s = setInput(s, 's1', at('B2'), '')
		expect(s.cells).toEqual([])
	})

	test('styles set field by field; false and undefined remove a field', () => {
		let s = setStyle(spreadsheetWith({ A1: 'x' }), 's1', [range('A1:B1')], { bold: true, color: 'red' })
		expect(s.cells.find((c) => c.cell === 'B1')?.style).toEqual({ bold: true, color: 'red' })
		s = setStyle(s, 's1', [range('A1:B1')], { bold: false, color: undefined })
		expect(s.cells.map((c) => c.cell)).toEqual(['A1'])
		expect(s.cells[0].style).toBeUndefined()
	})

	test('overlapping ranges change a cell once', () => {
		const s = setStyle(spreadsheetWith({}), 's1', [range('A1:B2'), range('B2:C3')], { italic: true })
		expect(s.cells.length).toBe(7)
	})

	test('outer borders go round the range only', () => {
		const s = setBorders(spreadsheetWith({}), 's1', [range('A1:B2')], 'outer')
		const sides = (a: string) => Object.keys(s.cells.find((c) => c.cell === a)?.style?.border ?? {}).sort()
		expect(sides('A1')).toEqual(['left', 'top'])
		expect(sides('B2')).toEqual(['bottom', 'right'])
		expect(setBorders(s, 's1', [range('A1:B2')], 'none').cells).toEqual([])
	})

	test('formats are set and cleared', () => {
		let s = setFormat(spreadsheetWith({ A1: '1' }), 's1', [range('A1')], { kind: 'percent', decimals: 1 })
		expect(s.cells[0].format).toEqual({ kind: 'percent', decimals: 1 })
		s = setFormat(s, 's1', [range('A1')], (f) => (f ? { ...f, decimals: (f.decimals ?? 2) + 1 } : f))
		expect(s.cells[0].format?.decimals).toBe(2)
		expect(setFormat(s, 's1', [range('A1')], undefined).cells[0].format).toBeUndefined()
	})

	test('clearing contents keeps styles; clearing formats keeps what was typed', () => {
		const s = setStyle(spreadsheetWith({ A1: '1', A2: '2' }), 's1', [range('A1:A2')], { bold: true })
		const contents = clearRanges(s, 's1', [range('A1')], 'contents')
		expect(contents.cells.find((c) => c.cell === 'A1')).toEqual({ sheet: 's1', cell: 'A1', style: { bold: true } })
		const formats = clearRanges(s, 's1', [range('A:A')], 'formats')
		expect(formats.cells.every((c) => !c.style)).toBe(true)
		expect(inputs(formats)).toEqual({ A1: '1', A2: '2' })
	})

	test('clearing formats takes off the Markdown look round the whole cell, keeping what’s inside', () => {
		const s = spreadsheetWith({ A1: '**~~5~~**', A2: '*=SUM(1,2)*', A3: '**Total** for May' })
		const formats = clearRanges(s, 's1', [range('A1:A3')], 'formats')
		// (Emphasis inside the text is the text's own, like a note's: it stays.)
		expect(inputs(formats)).toEqual({ A1: '5', A2: '=SUM(1,2)', A3: '**Total** for May' })
	})

	test('whole columns are cut down to the area in use', () => {
		const used = range('A1:D50')
		expect(clipToUsed([range('C:C')], used, { rows: 1000, cols: 26 })).toEqual([range('C1:C50')])
		expect(clipToUsed([range('B2:C3')], used, { rows: 1000, cols: 26 })).toEqual([range('B2:C3')])
	})

	test('sizes and hidden lines', () => {
		let s = setSizes(spreadsheetWith({}), 's1', 'col', [0, 2], 150)
		expect(s.sheets[0].cols).toEqual({ '0': 150, '2': 150 })
		s = setSizes(s, 's1', 'col', [0, 2], undefined)
		expect(s.sheets[0].cols).toBeUndefined()
		s = setHidden(s, 's1', 'row', [3, 1], true)
		expect(s.sheets[0].hiddenRows).toEqual([1, 3])
	})
})

describe('how far a sheet’s cell lines reach', () => {
	test('styled cells without input count; other sheets don’t', () => {
		const s = setStyle(spreadsheetWith({ A1: '1', 'Sheet 2!J40': 'x' }, ['Sheet 2']), 's1', [range('C7')], { bold: true })
		expect(linesExtent(s, 's1')).toEqual({ rows: 7, cols: 3 })
		expect(linesExtent(s, 's2')).toEqual({ rows: 40, cols: 10 })
		expect(linesExtent(s, 's3')).toEqual({ rows: 0, cols: 0 })
	})

	test('worked out once per spreadsheet (the grid asks several times per key), again for a changed one', () => {
		const s = spreadsheetWith({ A1: '1', B2: '2' })
		const first = linesExtent(s, 's1')
		expect(linesExtent(s, 's1')).toBe(first)
		const changed = setInput(s, 's1', at('D9'), '3')
		expect(linesExtent(changed, 's1')).toEqual({ rows: 9, cols: 4 })
		expect(linesExtent(s, 's1')).toBe(first)
	})
})

describe('merging', () => {
	test('only the top-left cell keeps its input; overlapping merges are replaced', () => {
		let s = mergeCells(spreadsheetWith({ A1: 'a', B1: 'b', A2: 'c' }), 's1', [range('A1:B2')])
		expect(inputs(s)).toEqual({ A1: 'a' })
		expect(s.sheets[0].merges).toEqual(['A1:B2'])
		s = mergeCells(s, 's1', [range('B2:C3')])
		expect(s.sheets[0].merges).toEqual(['B2:C3'])
		expect(unmergeCells(s, 's1', [range('C3')]).sheets[0].merges).toBeUndefined()
	})
})

describe('inserting and deleting rows and columns', () => {
	test('a row inserted above moves cells, and formulas on every sheet follow', () => {
		const s = spreadsheetWith({ A1: '1', A2: '2', A3: '=SUM(A1:A2)', 'Data!A1': "='Sheet 1'!A2" }, ['Data'])
		const next = insertLines(s, 's1', 'row', 1, 1)
		expect(inputs(next)).toEqual({ A1: '1', A3: '2', A4: '=SUM(A1:A3)' })
		expect(inputs(next, 's2')).toEqual({ A1: "='Sheet 1'!A3" })
	})

	test('a deleted row takes its cells; references to them become #REF!', () => {
		const s = spreadsheetWith({ A1: '1', A2: '2', B1: '=A2', B3: '=SUM(A1:A3)' })
		const next = deleteLines(s, 's1', 'row', 1, 1)
		expect(inputs(next)).toEqual({ A1: '1', B1: '=#REF!', B2: '=SUM(A1:A2)' })
	})

	test('merges, sizes, hidden lines, the frozen area and named ranges follow', () => {
		const s: Spreadsheet = {
			...spreadsheetWith({}),
			sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0, merges: ['B2:C3', 'A5:B5'], rows: { '1': 40, '4': 30 }, hiddenRows: [4], frozenRows: 2 }],
			names: [{ name: 'Total', range: "'Sheet 1'!A4:A6" }]
		}
		const inserted = insertLines(s, 's1', 'row', 0, 2)
		expect(inserted.sheets[0]).toMatchObject({ merges: ['B4:C5', 'A7:B7'], rows: { '3': 40, '6': 30 }, hiddenRows: [6], frozenRows: 4 })
		expect(inserted.names[0].range).toBe("'Sheet 1'!A6:A8")
		const deleted = deleteLines(s, 's1', 'row', 4, 1)
		expect(deleted.sheets[0].merges).toEqual(['B2:C3'])
		expect(deleted.sheets[0].hiddenRows).toBeUndefined()
		expect(deleteLines(s, 's1', 'row', 0, 3).sheets[0].frozenRows).toBeUndefined()
	})

	test('a named range whose rows are all deleted is kept, pointing at #REF!', () => {
		const s: Spreadsheet = { ...spreadsheetWith({}), names: [{ name: 'Total', range: "'Sheet 1'!A4:A6" }, { name: 'Part', range: "'Sheet 1'!A1:A6" }] }
		const deleted = deleteLines(s, 's1', 'row', 3, 3)
		expect(deleted.names).toEqual([{ name: 'Total', range: '#REF!' }, { name: 'Part', range: "'Sheet 1'!A1:A3" }])
	})

	test('columns work the same way', () => {
		const s = spreadsheetWith({ A1: '1', B1: '2', C1: '=A1+B1' })
		expect(inputs(insertLines(s, 's1', 'col', 1, 1))).toEqual({ A1: '1', C1: '2', D1: '=A1+C1' })
		expect(inputs(deleteLines(s, 's1', 'col', 0, 1))).toEqual({ A1: '2', B1: '=#REF!+A1' })
	})

	test('a chart moves with its anchor and its data range follows', () => {
		const s: Spreadsheet = {
			...spreadsheetWith({}),
			charts: [{ chart: 'c1', sheet: 's1', anchor: { cell: 'D5', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'bar', data: { range: 'A1:B4' } } as never }]
		}
		const next = insertLines(s, 's1', 'row', 0, 1)
		expect(next.charts[0].anchor.cell).toBe('D6')
		expect((chartDefinitionOf(next.charts[0])!.data as { range: string }).range).toBe('A2:B5')
	})
})

describe('the fill handle', () => {
	test('two numbers continue their trend; one number is copied', () => {
		const s = spreadsheetWith({ A1: '1', A2: '3', B1: '5' })
		const next = fillRange(s, 's1', range('A1:B2'), range('A1:B5'))
		expect(inputs(next)).toMatchObject({ A3: '5', A4: '7', A5: '9', B3: '5', B5: '5' })
	})

	test('dates count on by a day, and text ending in a number counts on', () => {
		const s = spreadsheetWith({ A1: '2026-12-30', B1: 'Q1', C1: 'Item 09' })
		const next = fillRange(s, 's1', range('A1:C1'), range('A1:C3'))
		expect(inputs(next)).toMatchObject({ A2: '2026-12-31', A3: '2027-01-01', B3: 'Q3', C2: 'Item 10' })
	})

	test('formulas shift as when copied; filling up runs backwards', () => {
		const s = spreadsheetWith({ B3: '=A3*2', C3: '10', C4: '20' })
		expect(inputs(fillRange(s, 's1', range('B3'), range('B3:B5')))).toMatchObject({ B4: '=A4*2', B5: '=A5*2' })
		expect(inputs(fillRange(s, 's1', range('C3:C4'), range('C1:C4')))).toMatchObject({ C1: '-10', C2: '0' })
	})

	test('percentages keep being typed as percentages; styles come along', () => {
		const s = setStyle(spreadsheetWith({ A1: '10%', A2: '20%' }), 's1', [range('A2')], { bold: true })
		const next = fillRange(s, 's1', range('A1:A2'), range('A1:A4'))
		expect(inputs(next)).toMatchObject({ A3: '30%', A4: '40%' })
		expect(next.cells.find((c) => c.cell === 'A4')?.style).toEqual({ bold: true })
	})

	test('a series reads inside Markdown emphasis and keeps it: bold numbers, dates and counted text count on bold', () => {
		const s = spreadsheetWith({ A1: '**1**', A2: '**2**', B1: '**10%**', B2: '20%', D1: '*2026-12-30*', E1: '__Q1__' })
		expect(inputs(fillRange(s, 's1', range('A1:B2'), range('A1:B4')))).toMatchObject({ A3: '**3**', A4: '**4**', B3: '**30%**', B4: '40%' })
		expect(inputs(fillRange(s, 's1', range('D1:E1'), range('D1:E3')))).toMatchObject({ D3: '*2027-01-01*', E3: '__Q3__' })
	})

	test('without series (Ctrl+D) numbers are copied', () => {
		const s = spreadsheetWith({ A1: '1', A2: '2' })
		expect(inputs(fillRange(s, 's1', range('A1:A2'), range('A1:A4'), { series: false }))).toMatchObject({ A3: '1', A4: '2' })
	})

	test('dragging back into the selection clears what is left out', () => {
		const s = spreadsheetWith({ A1: '1', A2: '2', A3: '3' })
		expect(inputs(fillRange(s, 's1', range('A1:A3'), range('A1')))).toEqual({ A1: '1' })
	})
})

describe('copy and paste inside a sheet', () => {
	const values = (s: Spreadsheet) => {
		const book = new Workbook(s)
		return (row: number, col: number) => String(book.value('s1', row, col) ?? '')
	}

	test('formulas shift to where they are pasted, with styles and merges', () => {
		let s = spreadsheetWith({ A1: '1', B1: '=A1*2' })
		s = setStyle(s, 's1', [range('B1')], { italic: true })
		s = mergeCells(s, 's1', [range('C1:D1')])
		const copied = copyCells(s, 's1', range('A1:D1'), [range('C1:D1')], values(s))
		const pasted = pasteCopied(s, copied, 's1', at('A3'))
		expect(inputs(pasted)).toMatchObject({ A3: '1', B3: '=A3*2' })
		expect(pasted.cells.find((c) => c.cell === 'B3')?.style).toEqual({ italic: true })
		expect(pasted.sheets[0].merges).toEqual(['C1:D1', 'C3:D3'])
	})

	test('values only pastes what the cells show', () => {
		const s = spreadsheetWith({ A1: '2', B1: '=A1*2' })
		const copied = copyCells(s, 's1', range('B1'), [], values(s))
		expect(inputs(pasteCopied(s, copied, 's1', at('C1'), 'values'))).toMatchObject({ C1: '4' })
	})

	test('a copy repeats over a selection that is a multiple of its size', () => {
		const s = spreadsheetWith({ A1: '=ROW()' })
		const copied = copyCells(s, 's1', range('A1'), [], values(s))
		expect(inputs(pasteCopied(s, copied, 's1', at('B1'), 'all', range('B1:B3')))).toMatchObject({ B1: '=ROW()', B3: '=ROW()' })
	})

	test('text from outside is pasted as typed, a single value fills a selection', () => {
		const s = pasteBlock(spreadsheetWith({}), 's1', at('A1'), [[{ input: 'x' }]], range('A1:B2'))
		expect(inputs(s)).toEqual({ A1: 'x', B1: 'x', A2: 'x', B2: 'x' })
	})
})

describe('cut and paste', () => {
	test('moved cells keep their formulas, and references to them follow', () => {
		const s = spreadsheetWith({ A1: '5', B1: '=A1*2', C1: '=A1+B1', D1: '=SUM(A1:B1)' })
		const next = moveCells(s, 's1', range('A1:B1'), 's1', at('A5'))
		expect(inputs(next)).toEqual({ A5: '5', B5: '=A5*2', C1: '=A5+B5', D1: '=SUM(A5:B5)' })
	})

	test('moved to another tab, references name it', () => {
		const s = spreadsheetWith({ A1: '5', B1: '=A1+C1', C1: '1' }, ['Data'])
		const next = moveCells(s, 's1', range('A1:B1'), 's2', at('A1'))
		expect(inputs(next, 's2')).toEqual({ A1: '5', B1: "=Data!A1+'Sheet 1'!C1" })
	})

	test('references to the cells the paste replaced become #REF!, names too', () => {
		const s: Spreadsheet = {
			...spreadsheetWith({ A1: '5', C1: '7', D1: '=C1+A1', D2: '=SUM(C1:C2)' }),
			names: [{ name: 'Over', range: "'Sheet 1'!C1" }]
		}
		const next = moveCells(s, 's1', range('A1'), 's1', at('C1'))
		expect(inputs(next)).toEqual({ C1: '5', D1: '=#REF!+C1', D2: '=SUM(C1:C2)' })
		expect(next.names[0].range).toBe('#REF!')
	})
})

describe('tabs', () => {
	test('a new sheet gets a free name and a fresh id', () => {
		const { spreadsheet, sheetId } = addSheet(spreadsheetWith({}), () => 0.5)
		expect(sortedSheets(spreadsheet).map((s) => s.name)).toEqual(['Sheet 1', 'Sheet 2'])
		expect(sheetId).not.toBe('s1')
	})

	test('renaming updates formulas, named ranges and chart data', () => {
		let s = spreadsheetWith({ 'Data!A1': '1', A1: '=Data!A1*2' }, ['Data'])
		s = { ...s, names: [{ name: 'Totals', range: 'Data!A1:A3' }] }
		const next = renameSheetTo(s, 's2', 'Q1 numbers')
		expect(inputs(next)).toEqual({ A1: "='Q1 numbers'!A1*2" })
		expect(next.names[0].range).toBe("'Q1 numbers'!A1:A3")
		expect(() => renameSheetTo(s, 's2', 'sheet 1')).toThrow('already')
		expect(nameProblem(s, 's2', 'A#B')).not.toBeNull()
	})

	test('deleting a sheet turns references to it into #REF!; the last sheet stays', () => {
		const s = spreadsheetWith({ A1: '=Data!A1+1', 'Data!A1': '1' }, ['Data'])
		const next = deleteSheet(s, 's2')
		expect(inputs(next)).toEqual({ A1: '=#REF!+1' })
		expect(next.sheets.length).toBe(1)
		expect(deleteSheet(next, 's1')).toBe(next)
	})

	test('duplicating copies cells after the original; reordering and colouring', () => {
		const s = spreadsheetWith({ A1: '=B1', 'Data!A1': 'x' }, ['Data'])
		const { spreadsheet: copy, sheetId } = duplicateSheet(s, 's1', () => 0.25)
		expect(sortedSheets(copy).map((t) => t.name)).toEqual(['Sheet 1', 'Copy of Sheet 1', 'Data'])
		expect(inputs(copy, sheetId)).toEqual({ A1: '=B1' })
		const moved = moveSheet(copy, 's2', 0)
		expect(sortedSheets(moved).map((t) => t.name)).toEqual(['Data', 'Sheet 1', 'Copy of Sheet 1'])
		expect(setSheetColor(moved, 's2', 'red').sheets.find((t) => t.sheet === 's2')?.color).toBe('red')
	})
})

describe('sorting', () => {
	test('rows sort by a column, the header stays, formulas move with their rows, blanks last', () => {
		const s = spreadsheetWith({ A1: 'Name', B1: 'Score', A2: 'b', B2: '2', C2: '=B2*10', A3: 'a', B3: '', A4: 'c', B4: '1', C4: '=B4*10' })
		const book = new Workbook(s)
		const next = sortRange(s, 's1', range('A1:C4'), [{ col: 1 }], true, (row, col) => book.value('s1', row, col))
		expect(inputs(next)).toEqual({ A1: 'Name', B1: 'Score', A2: 'c', B2: '1', C2: '=B2*10', A3: 'b', B3: '2', C3: '=B3*10', A4: 'a' })
	})

	test('descending, and text without regard to case', () => {
		const s = spreadsheetWith({ A1: 'b', A2: 'C', A3: 'a' })
		const book = new Workbook(s)
		const next = sortRange(s, 's1', range('A1:A3'), [{ col: 0, descending: true }], false, (row, col) => book.value('s1', row, col))
		expect(inputs(next)).toEqual({ A1: 'C', A2: 'b', A3: 'a' })
	})
})

describe('moving rows', () => {
	test('a row moved down takes its cells; references follow', () => {
		const s = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', B1: '=A1', C5: '=A3' })
		const down = moveLines(s, 's1', 'row', 0, 1, 2)
		expect(inputs(down)).toEqual({ A1: 'b', A2: 'c', A3: 'a', B3: '=A3', C5: '=A2' })
		const up = moveLines(s, 's1', 'row', 2, 1, 0)
		expect(inputs(up)).toEqual({ A1: 'c', A2: 'a', A3: 'b', B2: '=A2', C5: '=A1' })
	})

	test('moved rows take their heights and hidden flags; the rows between keep theirs', () => {
		const s: Spreadsheet = {
			...spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c' }),
			sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0, rows: { '0': 50, '1': 30 }, hiddenRows: [0] }]
		}
		const down = moveLines(s, 's1', 'row', 0, 1, 2)
		expect(down.sheets[0]).toMatchObject({ rows: { '0': 30, '2': 50 }, hiddenRows: [2] })
		const up = moveLines(down, 's1', 'row', 2, 1, 0)
		expect(up.sheets[0]).toMatchObject({ rows: { '0': 50, '1': 30 }, hiddenRows: [0] })
	})

	test('several rows and columns move with their sizes; the lines they pass keep theirs', () => {
		const s: Spreadsheet = {
			...spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', A4: 'd', A5: '=SUM(A1:A2)' }),
			sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0, rows: { '0': 50, '1': 60, '2': 30 }, hiddenRows: [1], cols: { '0': 80, '2': 120 }, hiddenCols: [2] }]
		}
		const down = moveLines(s, 's1', 'row', 0, 2, 2)
		expect(inputs(down)).toEqual({ A1: 'c', A2: 'd', A3: 'a', A4: 'b', A5: '=SUM(A3:A4)' })
		expect(down.sheets[0]).toMatchObject({ rows: { '0': 30, '2': 50, '3': 60 }, hiddenRows: [3] })
		const right = moveLines(s, 's1', 'col', 0, 1, 2)
		expect(right.sheets[0]).toMatchObject({ cols: { '1': 120, '2': 80 }, hiddenCols: [1] })
	})
})

test('a dragged tab goes to the gap the pointer is in', () => {
	const middles = [50, 150, 250]
	expect(dropPlace(middles, 10, 2)).toBe(0)
	expect(dropPlace(middles, 200, 0)).toBe(1)
	expect(dropPlace(middles, 400, 0)).toBe(2)
	expect(dropPlace(middles, 120, 1)).toBe(1)
})

test('one number on its own is copied, whatever its format; only text counts on', () => {
	for (const typed of ['1.5', '-3', '9:00', '$5', '1,200', '12%']) {
		const s = spreadsheetWith({ A1: typed })
		expect(inputs(fillRange(s, 's1', range('A1'), range('A1:A3')))).toEqual({ A1: typed, A2: typed, A3: typed })
	}
})
