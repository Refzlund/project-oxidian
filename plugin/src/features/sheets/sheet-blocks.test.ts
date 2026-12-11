import { describe, expect, test } from 'bun:test'
import { findTables } from '../charts/markdown-table'
import { parseMarkdownTable } from './clipboard'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { findSheetBlocks, locateSheetBlock, parseSheet, replaceSheetBlock, sheetBlock } from './format'
import { setStyle } from './edit'
import { parseRange } from './address'
import { displayText } from './note-values'
import { convertibleBlockAtLine, sheetBlockAtLine, tableToBlockEdit, turnBlockIntoTable } from './sheet-blocks'
import { spreadsheetToMarkdown, tableToSpreadsheet } from './table-convert'

/** A sheet's typed inputs by address. */
const inputs = (s: ReturnType<typeof parseSheet>) => Object.fromEntries(s.cells.filter((c) => c.input).map((c) => [c.cell, c.input]))

describe('a Markdown table into a spreadsheet', () => {
	test('cells go in as typed, the header bold, columns aligned as the table', () => {
		const table = parseMarkdownTable('| Item | Price |\n| :-- | --: |\n| Milk | 12 |\n| Bread \\| rye | =B2*2 |')!
		const s = tableToSpreadsheet(table)
		expect(inputs(s)).toEqual({ A1: 'Item', B1: 'Price', A2: 'Milk', B2: '12', A3: 'Bread | rye', B3: '=B2*2' })
		expect(s.cells.find((c) => c.cell === 'A1')?.style).toEqual({ bold: true, align: 'left' })
		expect(s.cells.find((c) => c.cell === 'B2')?.style).toEqual({ align: 'right' })
		const workbook = new Workbook(s)
		expect(workbook.value('s1', 2, 1)).toBe(24)
	})

	test('the edit replaces just the table with a block, leaving the text around it', () => {
		const text = 'Before\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter'
		const table = findTables(text)[0]
		const edit = tableToBlockEdit(text, table)!
		const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
		expect(next.startsWith('Before\n\n```oxidian-sheet\n')).toBe(true)
		expect(next.endsWith('```\n\nAfter')).toBe(true)
		expect(inputs(parseSheet(findSheetBlocks(next)[0].source))).toEqual({ A1: 'a', B1: 'b', A2: '1', B2: '2' })
	})
})

describe('a spreadsheet into a Markdown table', () => {
	test('the values shown (not the formulas), the first row as header, aligned as its header cells', () => {
		let s = spreadsheetWith({ A1: 'Item', B1: 'Total', A2: 'a|b', B2: '=2*3', A3: '$5', B3: '50%' })
		s = setStyle(s, 's1', [parseRange('B1')!], { align: 'right' })
		const workbook = new Workbook(s)
		const markdown = spreadsheetToMarkdown(s, displayText(s, workbook), (id) => workbook.usedRange(id), (id, row, col) => s.cells.find((c) => c.cell === (col === 1 ? 'B' : 'A') + (row + 1))?.style?.align)
		expect(markdown).toBe('| Item | Total |\n| --- | --: |\n| a\\|b | 6 |\n| \\$5.00 | 50% |')
		// It reads back as the same values.
		expect(parseMarkdownTable(markdown)!.rows).toEqual([['Item', 'Total'], ['a|b', '6'], ['$5.00', '50%']])
	})

	test('several sheets: a bold name over each table; empty ones left out', () => {
		const s = spreadsheetWith({ A1: '1', "'Sheet 2'!A1": 'x' }, ['Sheet 2', 'Empty'])
		const workbook = new Workbook(s)
		expect(spreadsheetToMarkdown(s, displayText(s, workbook), (id) => workbook.usedRange(id))).toBe('**Sheet 1**\n\n| 1 |\n| --- |\n\n**Sheet 2**\n\n| x |\n| --- |')
	})

	test('nothing in it: a one-cell table', () => {
		const s = spreadsheetWith({})
		const workbook = new Workbook(s)
		expect(spreadsheetToMarkdown(s, displayText(s, workbook), (id) => workbook.usedRange(id))).toBe('|  |\n| --- |')
	})
})

describe('blocks in a note', () => {
	const note = (one: string, two: string) => `# Shopping\n\n${one}\n\nText\n\n${two}\n`

	test('the block a line is in, fences included', () => {
		const a = sheetBlock(spreadsheetWith({ A1: '1' }))
		const b = sheetBlock(spreadsheetWith({ A1: '2' }))
		const text = note(a, b)
		expect(sheetBlockAtLine(text, 2)?.source).toBe(findSheetBlocks(text)[0].source)
		expect(sheetBlockAtLine(text, 4)?.source).toBe(findSheetBlocks(text)[0].source)
		expect(sheetBlockAtLine(text, 7)).toBeNull()
		expect(sheetBlockAtLine(text, 8)).toBeNull()
		expect(sheetBlockAtLine(text, 10)?.source).toBe(findSheetBlocks(text)[1].source)
		expect(sheetBlockAtLine(text, 14)?.source).toBe(findSheetBlocks(text)[1].source)
	})

	test('“Turn into Markdown table” leaves a spreadsheet note’s own sheet (its first block) alone, as the block’s menu does', () => {
		const a = sheetBlock(spreadsheetWith({ A1: '1' }))
		const b = sheetBlock(spreadsheetWith({ A1: '2' }))
		const text = `---\noxidian-sheet: true\n---\n${a}\n\nText\n\n${b}\n`
		const own = findSheetBlocks(text)[0]
		const line = text.slice(0, own.from).split('\n').length
		expect(convertibleBlockAtLine(text, line, true)).toBeNull()
		expect(convertibleBlockAtLine(text, line, false)?.from).toBe(own.from)
		// The note's other blocks may be turned.
		const other = findSheetBlocks(text)[1]
		expect(convertibleBlockAtLine(text, text.slice(0, other.from).split('\n').length, true)?.from).toBe(other.from)
	})

	test('the command, run on a spreadsheet note’s own sheet, changes nothing', () => {
		const text = `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith({ A1: '1' }))}\n`
		const edits: string[] = []
		const editor = { getValue: () => text, getCursor: () => ({ line: 4, ch: 0 }), replaceRange: (insert: string) => void edits.push(insert), offsetToPos: (offset: number) => offset }
		turnBlockIntoTable(editor as never, true, (spreadsheet) => new Workbook(spreadsheet), () => '| table |')
		expect(edits).toEqual([])
		turnBlockIntoTable(editor as never, false, (spreadsheet) => new Workbook(spreadsheet), () => '| table |')
		expect(edits).toEqual(['| table |'])
	})

	test('a block is found again by its text, the nearer of two identical ones, and replaced there only', () => {
		const block = sheetBlock(spreadsheetWith({ A1: '1' }))
		const text = note(block, block)
		const source = findSheetBlocks(text)[0].source
		const second = text.lastIndexOf('```oxidian-sheet')
		const found = locateSheetBlock(text, source, second)!
		expect(found.from).toBe(second)
		const next = replaceSheetBlock(text, found, text.slice(found.from, found.to), spreadsheetWith({ A1: '9' }))!
		expect(findSheetBlocks(next).map((b) => inputs(parseSheet(b.source)).A1)).toEqual(['1', '9'])
	})

	test('a block inside a callout is not found (it couldn’t be written back)', () => {
		const block = sheetBlock(spreadsheetWith({ A1: '1' }))
		const quoted = block
			.split('\n')
			.map((line) => `> ${line}`)
			.join('\n')
		expect(findSheetBlocks(`> [!note]\n${quoted}\n`)).toEqual([])
	})
})
