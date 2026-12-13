/*
	──────────────────────────────
	   Cell comments through edits
	──────────────────────────────
	One test per path that writes cell lines, from the design's table ("Comments (design)", In
	spreadsheets) and the implementation plan's sheets table. Release 1 writes no comments: every path
	keeps the `comments` a cell already has, moves them with it, or (clear all, deleted rows) drops them,
	which leaves their threads detached.
*/

import { describe, expect, test } from 'bun:test'
import { parseCell, parseRange } from './address'
import { copyCells, pasteCopied } from './copy'
import { clearRanges, hasContent, mergeCells, pasteBlock, setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { fillRange, seriesDialog } from './fill'
import { writeFlashFill } from './flash-fill-wiring'
import { findPattern, replaceAll } from './find-replace'
import { serializeSheet } from './format'
import type { CellComment, CellData, Spreadsheet } from './model'
import { moveCells } from './move'
import { removeDuplicateRows } from './remove-duplicates'
import { sortRange } from './sort'
import { applySplit, planSplit } from './split-text'
import { deleteLines, insertLines } from './structure'
import { duplicateSheet } from './tabs'
import { trimRanges } from './trim'

const range = (text: string) => parseRange(text)!
const at = (text: string) => parseCell(text)!

/** A whole-cell comment on a thread. */
const whole = (thread: string): CellComment => ({ thread })

/** A spreadsheet with some cells' inputs, and comments placed on some cells (a cell may have no input). */
function withComments(inputs: Record<string, string>, comments: Record<string, CellComment[]>, sheetNames: string[] = []): Spreadsheet {
	const s = spreadsheetWith(inputs, sheetNames)
	for (const [address, list] of Object.entries(comments)) {
		const bang = address.lastIndexOf('!')
		const sheetName = bang === -1 ? 'Sheet 1' : address.slice(0, bang)
		const sheet = s.sheets.find((x) => x.name === sheetName)!.sheet
		const cell = address.slice(bang + 1)
		const line = s.cells.find((c) => c.sheet === sheet && c.cell === cell)
		if (line) line.comments = list
		else s.cells.push({ sheet, cell, comments: list })
	}
	return s
}

/** The thread ids on each commented cell of a sheet, by address. */
function threads(s: Spreadsheet, sheetId = 's1'): Record<string, string[]> {
	const out: Record<string, string[]> = {}
	for (const cell of s.cells) if (cell.sheet === sheetId && cell.comments?.length) out[cell.cell] = cell.comments.map((c) => c.thread)
	return out
}

const lineAt = (s: Spreadsheet, address: string, sheetId = 's1'): CellData | undefined => s.cells.find((c) => c.sheet === sheetId && c.cell === address)

describe('an empty comments field', () => {
	test('is not content: a line holding only it is dropped', () => {
		expect(hasContent({ sheet: 's1', cell: 'A1', comments: [] })).toBe(false)
		expect(hasContent({ sheet: 's1', cell: 'A1', comments: [whole('t1')] })).toBe(true)
		const s = setInput(withComments({ A1: 'x' }, { A1: [] }), 's1', at('A1'), '')
		expect(s.cells).toEqual([])
	})

	test('is removed from a line that says something else', () => {
		const s = setInput(withComments({ A1: 'x' }, { A1: [] }), 's1', at('A1'), 'y')
		expect(lineAt(s, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: 'y' })
	})

	test('is never written, and a line holding only it is left out', () => {
		const s = withComments({ A1: 'x' }, { A1: [], B1: [] })
		expect(serializeSheet(s)).not.toContain('comments')
		expect(serializeSheet(s)).not.toContain('"B1"')
	})
})

describe('rows, columns and sorting carry comments with their cells', () => {
	test('inserting rows above moves the comments down with the cell', () => {
		const s = insertLines(withComments({ A2: 'x' }, { A2: [whole('t1')], B3: [whole('t2')] }), 's1', 'row', 0, 2)
		expect(threads(s)).toEqual({ A4: ['t1'], B5: ['t2'] })
	})

	test('deleting a commented row drops its comments (the thread is detached); the others follow', () => {
		const s = deleteLines(withComments({ A1: 'a', A2: 'b' }, { A1: [whole('t1')], A2: [whole('t2')] }), 's1', 'row', 0, 1)
		expect(threads(s)).toEqual({ A1: ['t2'] })
	})

	test('deleting a commented column drops its comments', () => {
		const s = deleteLines(withComments({ A1: 'a', B1: 'b' }, { A1: [whole('t1')], B1: [whole('t2')] }), 's1', 'col', 0, 1)
		expect(threads(s)).toEqual({ A1: ['t2'] })
	})

	test('sorting moves the comments with their rows', () => {
		const s0 = withComments({ A1: '3', A2: '1', A3: '2' }, { A1: [whole('three')], A2: [whole('one')] })
		const values: Record<number, number> = { 0: 3, 1: 1, 2: 2 }
		const s = sortRange(s0, 's1', range('A1:A3'), [{ col: 0 }], false, (row) => values[row])
		expect(threads(s)).toEqual({ A1: ['one'], A3: ['three'] })
	})

	test('removing duplicate rows drops the duplicate row\'s comments and moves the rest up', () => {
		const s0 = withComments({ A1: 'x', A2: 'x', A3: 'y' }, { A2: [whole('dup')], A3: [whole('kept')] })
		const shown: Record<string, string> = { A1: 'x', A2: 'x', A3: 'y' }
		const { spreadsheet } = removeDuplicateRows(s0, 's1', range('A1:A3'), { header: false, columns: [0] }, (row) => shown[`A${row + 1}`])
		expect(threads(spreadsheet)).toEqual({ A2: ['kept'] })
	})
})

describe('changing what a commented cell holds keeps its comments', () => {
	const pin: CellComment = { thread: 't1', x: ['right', -14], y: ['top', 6] }

	test('typing (setInputs), and clearing what was typed', () => {
		let s = setInput(withComments({ A1: 'x' }, { A1: [pin] }), 's1', at('A1'), 'y')
		expect(lineAt(s, 'A1')?.comments).toEqual([pin])
		s = setInput(s, 's1', at('A1'), '')
		expect(lineAt(s, 'A1')).toEqual({ sheet: 's1', cell: 'A1', comments: [pin] })
	})

	test('trimming whitespace', () => {
		const { spreadsheet } = trimRanges(withComments({ A1: '  x  ' }, { A1: [pin] }), 's1', [range('A1')])
		expect(lineAt(spreadsheet, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: 'x', comments: [pin] })
	})

	test('find and replace', () => {
		const pattern = findPattern({ query: 'a', matchCase: false, wholeCell: false, inFormulas: false, regex: false }) as RegExp
		const { spreadsheet } = replaceAll(withComments({ A1: 'abc' }, { A1: [pin] }), ['s1'], pattern, 'z', { inFormulas: false, regex: false }, () => 'abc')
		expect(lineAt(spreadsheet, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: 'zbc', comments: [pin] })
	})

	test('splitting text keeps each written cell\'s own comments', () => {
		const s0 = withComments({ A1: 'a,b' }, { A1: [whole('t1')], B1: [whole('t2')] })
		const plan = planSplit(new Map([[0, 'a,b']]), 0, ',', () => false)
		expect(threads(applySplit(s0, 's1', 0, plan))).toEqual({ A1: ['t1'], B1: ['t2'] })
	})

	test('flash fill writing into an empty commented cell', () => {
		const s = writeFlashFill(withComments({}, { B1: [whole('t1')] }), 's1', 1, [{ row: 0, value: 'x' }])
		expect(lineAt(s, 'B1')).toEqual({ sheet: 's1', cell: 'B1', input: 'x', comments: [whole('t1')] })
	})
})

describe('cut and paste in one sheet (moveCells)', () => {
	test('the moved cells take their comments; the destination keeps its own as well', () => {
		const s0 = withComments({ A1: 'moved', C1: 'replaced' }, { A1: [whole('mover')], C1: [whole('stays')] })
		const s = moveCells(s0, 's1', range('A1'), 's1', at('C1'))
		expect(lineAt(s, 'C1')?.input).toBe('moved')
		expect(threads(s)).toEqual({ C1: ['stays', 'mover'] })
	})

	test('a destination cell nothing lands on keeps a line holding only its comments', () => {
		// A1:A2 moves onto C1:C2; A2 is empty, so nothing lands on C2.
		const s0 = withComments({ A1: 'moved', C2: 'replaced' }, { C2: [whole('stays')] })
		const s = moveCells(s0, 's1', range('A1:A2'), 's1', at('C1'))
		expect(lineAt(s, 'C2')).toEqual({ sheet: 's1', cell: 'C2', comments: [whole('stays')] })
	})

	test('a thread on both cells is listed once', () => {
		const s = moveCells(withComments({ A1: 'a', C1: 'c' }, { A1: [whole('t1')], C1: [whole('t1')] }), 's1', range('A1'), 's1', at('C1'))
		expect(threads(s)).toEqual({ C1: ['t1'] })
	})
})

describe('copy and paste', () => {
	test('copies no comments in release 1, and the target keeps its own', () => {
		const s0 = withComments({ A1: 'src', C1: 'target' }, { A1: [whole('source')], C1: [whole('own')], D1: [whole('empty')] })
		const copied = copyCells(s0, 's1', range('A1:B1'), [], () => '')
		const s = pasteCopied(s0, copied, 's1', at('C1'))
		expect(lineAt(s, 'C1')?.input).toBe('src')
		expect(threads(s)).toEqual({ A1: ['source'], C1: ['own'], D1: ['empty'] })
	})

	test('pasteBlock keeps the target\'s comments', () => {
		const s = pasteBlock(withComments({ A1: 'x' }, { A1: [whole('own')] }), 's1', at('A1'), [[{ input: 'y', style: {} }]])
		expect(lineAt(s, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: 'y', comments: [whole('own')] })
	})
})

describe('fill and series copy none and keep the filled-over cell\'s own', () => {
	test('filling down', () => {
		const s0 = withComments({ A1: '1', A2: '2' }, { A1: [whole('source')], A3: [whole('own')] })
		const s = fillRange(s0, 's1', range('A1:A2'), range('A1:A4'))
		expect(lineAt(s, 'A3')?.input).toBe('3')
		expect(threads(s)).toEqual({ A1: ['source'], A3: ['own'] })
	})

	test('filling formats only, and without formats', () => {
		const s0 = withComments({ A1: '1' }, { A2: [whole('a')], A3: [whole('b')] })
		const looks = fillRange(s0, 's1', range('A1'), range('A1:A2'), { mode: 'formatsOnly' })
		expect(threads(looks)).toEqual({ A2: ['a'], A3: ['b'] })
		const values = fillRange(s0, 's1', range('A1'), range('A1:A3'), { mode: 'withoutFormats' })
		expect(threads(values)).toEqual({ A2: ['a'], A3: ['b'] })
	})

	test('dragging back into the selection clears the cells left out, all but their comments', () => {
		const s0 = withComments({ A1: '1', A2: '2', A3: '3' }, { A3: [whole('own')] })
		const s = fillRange(s0, 's1', range('A1:A3'), range('A1:A2'))
		expect(lineAt(s, 'A3')).toEqual({ sheet: 's1', cell: 'A3', comments: [whole('own')] })
	})

	test('the Series dialog', () => {
		const s0 = withComments({ A1: '1' }, { A1: [whole('seed')], A3: [whole('own')] })
		const s = seriesDialog(s0, 's1', range('A1:A3'), { step: 1, type: 'linear' })
		expect(lineAt(s, 'A3')?.input).toBe('3')
		expect(threads(s)).toEqual({ A1: ['seed'], A3: ['own'] })
	})
})

describe('clearing', () => {
	const s0 = () => withComments({ A1: '**x**' }, { A1: [whole('t1')] })

	test('clear all drops the comments (their threads are detached)', () => {
		expect(clearRanges(s0(), 's1', [range('A1')], 'all').cells).toEqual([])
	})

	test('clear contents keeps them', () => {
		expect(lineAt(clearRanges(s0(), 's1', [range('A1')], 'contents'), 'A1')).toEqual({ sheet: 's1', cell: 'A1', comments: [whole('t1')] })
	})

	test('clear formats keeps them', () => {
		expect(lineAt(clearRanges(s0(), 's1', [range('A1')], 'formats'), 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: 'x', comments: [whole('t1')] })
	})

	test('clear all with keepComments leaves a line holding only them', () => {
		expect(clearRanges(s0(), 's1', [range('A1')], 'all', { keepComments: true }).cells).toEqual([{ sheet: 's1', cell: 'A1', comments: [whole('t1')] }])
	})
})

describe('merging cells', () => {
	test('moves the covered cells\' comments onto the top-left cell', () => {
		const s0 = withComments({ A1: 'top', B1: 'gone' }, { A1: [whole('t1')], B1: [whole('t2')], B2: [whole('t3')] })
		const s = mergeCells(s0, 's1', [range('A1:B2')])
		expect(threads(s)).toEqual({ A1: ['t1', 't2', 't3'] })
		expect(lineAt(s, 'B1')).toBeUndefined()
	})

	test('an empty top-left cell gets a line for them', () => {
		const s = mergeCells(withComments({}, { B1: [whole('t2')] }), 's1', [range('A1:B1')])
		expect(lineAt(s, 'A1')).toEqual({ sheet: 's1', cell: 'A1', comments: [whole('t2')] })
	})
})

describe('duplicating a sheet', () => {
	test('the copy has no comments in release 1; the original keeps its own', () => {
		const s0 = withComments({ A1: 'x' }, { A1: [whole('t1')], B1: [whole('t2')] })
		const { spreadsheet, sheetId } = duplicateSheet(s0, 's1')
		expect(threads(spreadsheet)).toEqual({ A1: ['t1'], B1: ['t2'] })
		expect(spreadsheet.cells.filter((c) => c.sheet === sheetId)).toEqual([{ sheet: sheetId, cell: 'A1', input: 'x' }])
	})
})
