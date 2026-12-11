import { describe, expect, test } from 'bun:test'
import { parseCell, parseRange } from './address'
import { copyCells, paintLooks, pasteCopied, transposeCopied, transposeRows } from './copy'
import { cellAt, mergeCells, pasteBlock, setFormat, setStyle } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { Spreadsheet } from './model'

const range = (text: string) => parseRange(text)!
const at = (text: string) => parseCell(text)!
const cell = (s: Spreadsheet, address: string) => cellAt(s, 's1', at(address))

describe('paste transposed', () => {
	// Mutant killed: rows and columns not swapped (`row[c]` read as `rows[c][r]` the same way round).
	test('rows become columns; short rows are padded', () => {
		expect(transposeRows([['a', 'b', 'c'], ['1', '2', '3']], '')).toEqual([['a', '1'], ['b', '2'], ['c', '3']])
		expect(transposeRows([['a', 'b'], ['1']], '-')).toEqual([['a', '1'], ['b', '-']])
		expect(transposeRows([], '')).toEqual([])
	})

	// Mutant killed: the copied cell's own column left out of its formula's shift (`dCol` without `+ r - c`).
	test('copied cells keep their style and format; a formula shifts by how far its own cell moved', () => {
		let s = spreadsheetWith({ A1: 'x', B1: '=A1*2', A2: '5', B2: '7' })
		s = setStyle(s, 's1', [range('B1')], { italic: true })
		s = setFormat(s, 's1', [range('A2')], { kind: 'percent' })
		const copied = copyCells(s, 's1', range('A1:B2'), [], () => '')
		const { block } = transposeCopied(copied, at('D1'))
		const pasted = pasteBlock(s, 's1', at('D1'), block)
		// B1 (row 0, col 1) lands at D2: one row down, two columns right, so `A1` becomes `C2`.
		expect(cell(pasted, 'D2')?.input).toBe('=C2*2')
		expect(cell(pasted, 'D2')?.style).toEqual({ italic: true })
		expect(cell(pasted, 'E1')?.input).toBe('5')
		expect(cell(pasted, 'E1')?.format).toEqual({ kind: 'percent' })
		expect(cell(pasted, 'E2')?.input).toBe('7')
	})

	// Mutant killed: merges kept as copied (a 1×2 merge would stay 1×2 rather than become 2×1).
	test('a merge is turned round with the cells', () => {
		const s = mergeCells(spreadsheetWith({ A1: 'wide' }), 's1', [range('A1:B1')])
		const copied = copyCells(s, 's1', range('A1:B1'), [range('A1:B1')], () => '')
		expect(transposeCopied(copied, at('D1')).merges).toEqual([range('D1:D2')])
	})
})

describe('painting a format (format painter, paste formatting only)', () => {
	/** A sheet whose A1 is bold, red-filled, a percentage and wrapped in `**`, with plain targets beside it. */
	const source = () => {
		let s = spreadsheetWith({ A1: '**0.5**', B1: 'keep me', C1: '=1+1' })
		s = setStyle(s, 's1', [range('A1')], { fill: '#ff0000' })
		return setFormat(s, 's1', [range('A1')], { kind: 'percent' })
	}

	// Mutant killed: `pasteLooks` writing the source's input (the target's content would change).
	test('style, number format and emphasis are copied; what the target holds is not', () => {
		const s = source()
		const copied = copyCells(s, 's1', range('A1'), [], () => '')
		const painted = paintLooks(s, copied, 's1', range('B1:C1'))
		expect(cell(painted, 'B1')?.input).toBe('**keep me**')
		expect(cell(painted, 'B1')?.style).toEqual({ fill: '#ff0000' })
		expect(cell(painted, 'B1')?.format).toEqual({ kind: 'percent' })
		expect(cell(painted, 'C1')?.input).toBe('**=1+1**')
	})

	// Mutant killed: the area left out (one cell's look would paint only the first target cell).
	test("one cell's look fills the whole selection painted", () => {
		const s = source()
		const copied = copyCells(s, 's1', range('A1'), [], () => '')
		const painted = paintLooks(s, copied, 's1', range('B3:C4'))
		for (const address of ['B3', 'C3', 'B4', 'C4']) expect(cell(painted, address)?.format).toEqual({ kind: 'percent' })
		expect(cell(painted, 'D4')).toBeUndefined()
	})

	test('a plain look paints the emphasis off', () => {
		const s = spreadsheetWith({ A1: 'plain', B1: '*tilted*' })
		const copied = copyCells(s, 's1', range('A1'), [], () => '')
		expect(cell(pasteCopied(s, copied, 's1', at('B1'), 'formats', range('B1')), 'B1')?.input).toBe('tilted')
	})
})
