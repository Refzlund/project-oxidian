import { describe, expect, test } from 'bun:test'
import { parseRange, type CellRange } from './address'
import { copySelection, fillTyped, toggleStyle, typeNow } from './commands'
import { copyCells, pasteCopied } from './copy'
import { toHtmlTable } from './clipboard'
import { cellCss, effectiveFormat } from './display'
import { cellAt, clearRanges, pasteBlock } from './edit'
import { editCaret, emphasisOf, emphasisTurnsOn, setEmphasis, shownStyle, toggleEmphasisInText, keepingEmphasis, emphasisLayers, withContent, withEmphasis, wrapInEmphasis } from './emphasis'
import { shiftFormula } from './engine/refs'
import { Workbook } from './engine/workbook'
import { spreadsheetWith } from './engine/workbook-fixture'
import { coloredRanges, finishFormula, isFormulaText, nameAtCaret } from './formula-editing'
import { readCsv, sheetToCsv } from './import-export-files'
import { emptySpreadsheet, type Spreadsheet } from './model'
import { formatCellValue } from './number-format'
import { mathJobsFixture } from '../math/jobs-fixture'
import { relocateReferences } from './relocate'
import type { SheetSession } from './session.svelte'
import { activeLook } from './style-menus'
import { textInput } from './xlsx-input'
import { readXlsx } from './xlsx-read'
import { writeXlsx } from './xlsx-write'

const range = (text: string) => [parseRange(text)!]
const inputOf = (spreadsheet: Spreadsheet, row: number, col: number) => cellAt(spreadsheet, 's1', { row, col })?.input
const styleOf = (spreadsheet: Spreadsheet, row: number, col: number) => cellAt(spreadsheet, 's1', { row, col })?.style

describe('turning a look on and off in an input', () => {
	test('on wraps the whole input in Markdown, outermost; off takes every layer of that look away', () => {
		expect(withEmphasis('5', 'bold', true)).toBe('**5**')
		expect(withEmphasis('=SUM(B4:B6)', 'bold', true)).toBe('**=SUM(B4:B6)**')
		expect(withEmphasis('$test =SUM(B4:B6)', 'italic', true)).toBe('*$test =SUM(B4:B6)*')
		expect(withEmphasis('5', 'strike', true)).toBe('~~5~~')
		expect(withEmphasis('5', 'highlight', true)).toBe('==5==')
		expect(withEmphasis('*5*', 'bold', true)).toBe('***5***')
		expect(withEmphasis('***5***', 'bold', false)).toBe('*5*')
		expect(withEmphasis('***5***', 'italic', false)).toBe('**5**')
		expect(withEmphasis('__5__', 'bold', false)).toBe('5')
		expect(withEmphasis('**~~5~~**', 'strike', false)).toBe('**5**')
	})

	test('already so, empty, or unwrappable inputs come back as they are; a clash picks the other marker', () => {
		expect(withEmphasis('**5**', 'bold', true)).toBe('**5**')
		expect(withEmphasis('5', 'bold', false)).toBe('5')
		expect(withEmphasis('', 'bold', true)).toBe('')
		// `*5**` wouldn't read as italic; `_5*_` does.
		expect(withEmphasis('5*', 'italic', true)).toBe('_5*_')
		// `****Total** for May**` wouldn't read as bold; `__…__` does, and the inner Markdown stays.
		expect(withEmphasis('**Total** for May', 'bold', true)).toBe('__**Total** for May__')
		// A formula multiplying keeps its `*`: italic round it reads back as an italic formula.
		expect(isFormulaText(withEmphasis('=A1*B1', 'italic', true))).toBe(true)
	})

	test('a look written into an input is the look the input shows', () => {
		for (const mark of ['bold', 'italic', 'strike', 'highlight'] as const) expect(emphasisOf(withEmphasis('12', mark, true))[mark]).toBe(true)
	})
})

describe('the toggle on selected cells', () => {
	const sheet = () => {
		const spreadsheet = spreadsheetWith({ A1: '5', A2: '=SUM(A1)', A3: 'text' })
		spreadsheet.cells.push({ sheet: 's1', cell: 'B1', style: { bold: true, fill: 'red' } })
		return spreadsheet
	}

	test('every cell with input gets the Markdown; a cell style giving the same look is taken away', () => {
		const start = sheet()
		start.cells.find((cell) => cell.cell === 'A3')!.style = { bold: true }
		const next = setEmphasis(start, 's1', range('A1:A3'), 'bold', true)
		expect([inputOf(next, 0, 0), inputOf(next, 1, 0), inputOf(next, 2, 0)]).toEqual(['**5**', '**=SUM(A1)**', '**text**'])
		expect(styleOf(next, 2, 0)).toBeUndefined()
		expect(new Workbook(next).value('s1', 1, 0)).toBe(5)
	})

	test('off removes the Markdown and the cell style; an empty cell gets or loses the style alone', () => {
		const on = setEmphasis(sheet(), 's1', range('A1:B1'), 'bold', true)
		expect(styleOf(on, 0, 1)).toEqual({ bold: true, fill: 'red' })
		const off = setEmphasis(on, 's1', range('A1:B1'), 'bold', false)
		expect(inputOf(off, 0, 0)).toBe('5')
		expect(styleOf(off, 0, 1)).toEqual({ fill: 'red' })
		// Highlight has no cell style: an empty cell is left alone.
		expect(setEmphasis(sheet(), 's1', range('C5'), 'highlight', true).cells).toEqual(sheet().cells)
	})

	test('it turns on unless every selected cell with input shows it already, in either form', () => {
		const start = sheet()
		const at = { row: 0, col: 0 }
		expect(emphasisTurnsOn(start, 's1', range('A1:A3'), at, 'bold')).toBe(true)
		const allBold = setEmphasis(start, 's1', range('A1:A2'), 'bold', true)
		allBold.cells.find((cell) => cell.cell === 'A3')!.style = { bold: true }
		expect(emphasisTurnsOn(allBold, 's1', range('A1:A3'), at, 'bold')).toBe(false)
		// Only empty cells selected: as Sheets, by the active cell's style.
		expect(emphasisTurnsOn(start, 's1', range('B1'), { row: 0, col: 1 }, 'bold')).toBe(false)
		expect(emphasisTurnsOn(start, 's1', range('C1'), { row: 0, col: 2 }, 'bold')).toBe(true)
	})
})

describe('the toggle while typing', () => {
	test('a selection is wrapped and stays selected inside the markers; again, it is unwrapped', () => {
		const on = toggleEmphasisInText({ text: 'Total for May', from: 0, to: 5 }, 'bold')
		expect(on).toEqual({ text: '**Total** for May', from: 2, to: 7 })
		expect(toggleEmphasisInText(on, 'bold')).toEqual({ text: 'Total for May', from: 0, to: 5 })
		// Selecting the markers too unwraps as well.
		expect(toggleEmphasisInText({ text: '**Total** for May', from: 0, to: 9 }, 'bold')).toEqual({ text: 'Total for May', from: 0, to: 5 })
	})

	test('italic inside bold is told apart from bold by the run of `*`', () => {
		const bold = { text: '**x**', from: 2, to: 3 }
		expect(toggleEmphasisInText(bold, 'italic')).toEqual({ text: '***x***', from: 3, to: 4 })
		expect(toggleEmphasisInText({ text: '***x***', from: 3, to: 4 }, 'italic')).toEqual({ text: '**x**', from: 2, to: 3 })
		expect(toggleEmphasisInText({ text: '***x***', from: 3, to: 4 }, 'bold')).toEqual({ text: '*x*', from: 1, to: 2 })
	})

	test('spaces at the selection edges stay outside; with no selection the whole input toggles', () => {
		expect(toggleEmphasisInText({ text: 'a b c', from: 1, to: 4 }, 'strike').text).toBe('a ~~b~~ c')
		expect(toggleEmphasisInText({ text: '=SUM(B4:B6)', from: 11, to: 11 }, 'bold')).toEqual({ text: '**=SUM(B4:B6)**', from: 13, to: 13 })
		expect(toggleEmphasisInText({ text: '**=SUM(B4:B6)**', from: 13, to: 13 }, 'bold')).toEqual({ text: '=SUM(B4:B6)', from: 11, to: 11 })
	})
})

describe('writing a new value into a wrapped cell', () => {
	test('the new content goes inside the emphasis; markers that would not read round it are written afresh', () => {
		expect(withContent('**1**', '3')).toBe('**3**')
		expect(withContent(' *~~5~~* ', '6')).toBe(' *~~6~~* ')
		expect(withContent('*x*', 'a*')).toBe('_a*_')
		expect(withContent('5', '6')).toBe('6')
		expect(withContent('**5**', '')).toBe('')
	})

	test('typing over a cell keeps its emphasis, unless what is typed has its own', () => {
		expect(keepingEmphasis('**5**', '7')).toBe('**7**')
		expect(keepingEmphasis('**=SUM(A1:A3)**', '=A1*2')).toBe('**=A1*2**')
		expect(keepingEmphasis('~~old~~', 'new')).toBe('~~new~~')
		expect(keepingEmphasis('**5**', '*7*')).toBe('*7*')
		expect(keepingEmphasis('5', '7')).toBe('7')
		expect(keepingEmphasis(undefined, '7')).toBe('7')
		expect(keepingEmphasis('**5**', '')).toBe('')
	})

	test('opened for editing, the caret goes at the end of what is inside the emphasis', () => {
		expect(editCaret('**=SUM(A1:A3)**')).toBe('**=SUM(A1:A3)'.length)
		expect(editCaret('=SUM(A1:A3)')).toBe('=SUM(A1:A3)'.length)
		expect(editCaret('**Total** for May')).toBe('**Total** for May'.length)
	})

	test('pasting values only keeps each target cell\'s emphasis; a normal paste brings the source\'s look', () => {
		const s = spreadsheetWith({ A1: '5', B1: '*6*', A3: '**7**', B3: '**8**' })
		const book = new Workbook(s)
		const copied = copyCells(s, 's1', range('A1:B1')[0], [], (row, col) => String(book.value('s1', row, col) ?? ''))
		const values = pasteCopied(s, copied, 's1', { row: 2, col: 0 }, 'values')
		expect([inputOf(values, 2, 0), inputOf(values, 2, 1)]).toEqual(['**5**', '**6**'])
		const all = pasteCopied(s, copied, 's1', { row: 2, col: 0 }, 'all')
		expect([inputOf(all, 2, 0), inputOf(all, 2, 1)]).toEqual(['5', '*6*'])
		// Text from outside: plain text keeps the target's look, an HTML table (with its looks) replaces it.
		expect(inputOf(pasteBlock(s, 's1', { row: 2, col: 0 }, [[{ input: '9' }]]), 2, 0)).toBe('**9**')
		expect(inputOf(pasteBlock(s, 's1', { row: 2, col: 0 }, [[{ input: '9', style: {} }]]), 2, 0)).toBe('9')
	})

	test("pasting formatting only puts the source's emphasis round the target's value, in place of its own", () => {
		const s = spreadsheetWith({ A1: '**5**', B1: '1', C1: '~~2~~', A3: '7', B3: '*8*', C3: '*=*' })
		const copied = copyCells(s, 's1', range('A1:C1')[0], [], () => '')
		const pasted = pasteCopied(s, copied, 's1', { row: 2, col: 0 }, 'formats')
		expect([inputOf(pasted, 2, 0), inputOf(pasted, 2, 1), inputOf(pasted, 2, 2)]).toEqual(['**7**', '8', "~~=~~"])
		const plain = pasteCopied(s, copyCells(s, 's1', range('B1')[0], [], () => ''), 's1', { row: 2, col: 2 }, 'formats')
		expect(inputOf(plain, 2, 2)).toBe("'=")
	})

	test('Ctrl/Cmd+Enter writes into each cell in its own emphasis; the cell opened on its input keeps what was written', () => {
		const s = spreadsheetWith({ A1: '**1**', A2: '*2*', A3: '3' })
		const typed = fillTyped(s, 's1', range('A1:A3'), '9', { row: 0, col: 0 })
		expect([inputOf(typed, 0, 0), inputOf(typed, 1, 0), inputOf(typed, 2, 0)]).toEqual(['**9**', '*9*', '9'])
		const edited = fillTyped(s, 's1', range('A1:A3'), '9', { row: 0, col: 0 }, true)
		expect([inputOf(edited, 0, 0), inputOf(edited, 1, 0)]).toEqual(['9', '*9*'])
	})

	test("Ctrl/Cmd+; writes today's date in the cell's emphasis", () => {
		const stand = new SessionStandIn(spreadsheetWith({ A1: '**old**' }), 'A1')
		typeNow(asSession(stand), false)
		expect(inputOf(stand.spreadsheet, 0, 0)).toMatch(/^\*\*\d{4}-\d{2}-\d{2}\*\*$/)
	})

	test('in the editor, `=` is written `\'=` only when it is left as the whole cell', () => {
		expect(toggleEmphasisInText({ text: 'a *=* b', from: 2, to: 5 }, 'italic')).toEqual({ text: 'a = b', from: 2, to: 3 })
		expect(toggleEmphasisInText({ text: '*=*', from: 1, to: 2 }, 'italic')).toEqual({ text: "'=", from: 1, to: 2 })
		expect(toggleEmphasisInText({ text: '*=*', from: 0, to: 3 }, 'italic')).toEqual({ text: "'=", from: 1, to: 2 })
		expect(toggleEmphasisInText({ text: 'a *=* b', from: 3, to: 4 }, 'italic').text).toBe('a = b')
	})

	test('emphasis taken off a bare `=` leaves the text `=`, not an empty formula', () => {
		expect(withEmphasis('*=*', 'italic', false)).toBe("'=")
		expect(withEmphasis('***=***', 'italic', false)).toBe('**=**')
		const cleared = clearRanges(spreadsheetWith({ A1: '**=**' }), 's1', range('A1'), 'formats')
		expect(inputOf(cleared, 0, 0)).toBe("'=")
		expect(new Workbook(cleared).value('s1', 0, 0)).toBe('=')
	})
})

describe('how a wrapped cell looks and travels', () => {
	test('the drawn look counts the Markdown with the cell style', () => {
		expect(shownStyle({ sheet: 's1', cell: 'A1', input: '**~~5~~**', style: { color: 'red' } })).toEqual({ color: 'red', bold: true, strike: true })
		expect(cellCss(shownStyle({ sheet: 's1', cell: 'A1', input: '*5*' }))).toContain('font-style: italic')
		expect(shownStyle({ sheet: 's1', cell: 'A1', input: '**Total** for May' })).toBeUndefined()
	})

	test('a wrapped value shows in the format its typing implies, and a wrapped formula as what it reads', () => {
		const percent = { sheet: 's1', cell: 'B1', input: '*15%*' }
		expect(effectiveFormat(percent, () => undefined)).toEqual({ kind: 'percent', decimals: 0 })
		expect(effectiveFormat({ sheet: 's1', cell: 'A1', input: '_=B1_' }, (row, col) => (row === 0 && col === 1 ? percent : undefined))).toEqual({ kind: 'percent', decimals: 0 })
	})

	test('a copy keeps the Markdown in its text and says it with tags in its HTML', () => {
		expect(wrapInEmphasis('1,234.00', { bold: true, strike: true })).toBe('**~~1,234.00~~**')
		expect(wrapInEmphasis('', { bold: true })).toBe('')
		const html = toHtmlTable([['Head'], ['5']], [[{}], [{ bold: true, highlight: true }]])
		expect(html).toContain('<td><strong><mark>5</mark></strong></td>')
		expect(html).toContain('<th style="font-weight: normal">Head</th>')
	})

	test('formula editing reads inside the markers: colours, names, closing brackets', () => {
		expect(coloredRanges('**=SUM(B4:B6)**').map((ref) => [ref.start, ref.end])).toEqual([[7, 12]])
		expect(nameAtCaret('**=SU**', 5)).toEqual({ prefix: 'SU', start: 3 })
		expect(finishFormula('**=sum(b4:b6**')).toBe('**=SUM(B4:B6)**')
		expect(finishFormula('$x =sum(a1 =')).toBe('$x =SUM(A1) =')
		expect(finishFormula('=sum(a1 ')).toBe('=SUM(A1)')
	})

	test('references move inside the markers and the markers stay', () => {
		expect(shiftFormula('**=A1*2**', 1, 0)).toBe('**=A2*2**')
		// (A closing `_` would join `A1_` into one name if the formula weren't cut at its end.)
		expect(shiftFormula('_=A1_', 1, 0)).toBe('_=A2_')
		expect(relocateReferences('_=A1_', 'Sheet 1', { fromSheet: 'Sheet 1', range: parseRange('A1')!, toSheet: 'Sheet 1', dRow: 0, dCol: 2 })).toBe('_=C1_')
	})

	test('CSV gets the plain value; Excel gets the value with real bold, italic and strikethrough', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '**1234.5**' },
			{ sheet: 's1', cell: 'B1', input: '*~~=A1*2~~*' },
			{ sheet: 's1', cell: 'C1', input: '**$test =A1+1 =**' }
		]
		const workbook = new Workbook(spreadsheet)
		expect(sheetToCsv(spreadsheet, 's1', workbook, { raw: true })).toBe('﻿1234.5,2469,1235.5')
		const back = readXlsx(writeXlsx(spreadsheet, workbook).bytes).spreadsheet.cells
		const read = (address: string) => back.find((cell) => cell.cell === address)
		expect(read('A1')).toEqual({ sheet: 's1', cell: 'A1', input: '1234.5', style: { bold: true } })
		expect(read('B1')).toEqual({ sheet: 's1', cell: 'B1', input: '=A1*2', style: { italic: true, strike: true } })
		expect(read('C1')?.style).toEqual({ bold: true })
	})

	test('a CSV field that looks wrapped stays that text, and goes back out as written', () => {
		const fields = ['_id_', '__init__', '*note*', '**5**', '~~gone~~']
		const { spreadsheet } = readCsv(`${fields.join(',')}\n`, 'x')
		const workbook = new Workbook(spreadsheet)
		expect(fields.map((_, col) => workbook.value(spreadsheet.sheets[0].sheet, 0, col))).toEqual(fields)
		expect(sheetToCsv(spreadsheet, spreadsheet.sheets[0].sheet, workbook, { raw: true })).toBe(`\uFEFF${fields.join(',')}`)
	})

	test('imported text that looks wrapped stays that text', () => {
		expect(textInput('**5**')).toBe("'**5**")
		expect(textInput('**Total** for May')).toBe('**Total** for May')
	})
})

/*
	The grid's commands against a stand-in session (the real one's runes can't run in bun): a
	spreadsheet, its calculated values, a selection, and the cell being typed, if any.
*/

/** The parts of `SheetSession` the style commands, the copy and the style bar read. */
class SessionStandIn {
	sheetId = 's1'
	selection: { active: { row: number; col: number }; ranges: CellRange[] }
	editing: { text: string; caret: number; caretEnd: number } | null = null
	copied: unknown = null
	workbook: Workbook
	constructor(
		public spreadsheet: Spreadsheet,
		selected: string
	) {
		const ranges = range(selected)
		this.selection = { active: ranges[0].start, ranges }
		this.workbook = new Workbook(spreadsheet)
	}
	get sheet() {
		return this.spreadsheet.sheets[0]
	}
	get range() {
		return this.selection.ranges[0]
	}
	targetRanges() {
		return this.selection.ranges
	}
	cellAt(row: number, col: number) {
		return cellAt(this.spreadsheet, 's1', { row, col })
	}
	value(row: number, col: number) {
		return this.workbook.value('s1', row, col)
	}
	shown(row: number, col: number) {
		return formatCellValue(this.value(row, col), effectiveFormat(this.cellAt(row, col), (r, c) => this.cellAt(r, c)), 'en-US')
	}
	filterHidden() {
		return new Set<number>()
	}
	apply(change: (spreadsheet: Spreadsheet) => Spreadsheet) {
		this.spreadsheet = change(this.spreadsheet)
		this.workbook = new Workbook(this.spreadsheet)
	}
	updateEdit(text: string, caret: number, caretEnd: number) {
		this.editing = { text, caret, caretEnd }
	}
}

const asSession = (stand: SessionStandIn) => stand as unknown as SheetSession

describe('Ctrl/Cmd+B and the style bar', () => {
	test('on the grid, bold goes round every selected cell as Markdown, and comes off again', () => {
		const stand = new SessionStandIn(spreadsheetWith({ B4: '1', B5: '2', A1: '=SUM(B4:B5)' }), 'A1:B5')
		toggleStyle(asSession(stand), 'bold')
		expect([stand.cellAt(0, 0)?.input, stand.cellAt(3, 1)?.input]).toEqual(['**=SUM(B4:B5)**', '**1**'])
		expect(stand.value(0, 0)).toBe(3)
		expect(activeLook(asSession(stand))).toMatchObject({ bold: true, highlight: false })
		toggleStyle(asSession(stand), 'bold')
		expect([stand.cellAt(0, 0)?.input, stand.cellAt(3, 1)?.input]).toEqual(['=SUM(B4:B5)', '1'])
	})

	test('highlight is Markdown too; underline stays a cell style', () => {
		const stand = new SessionStandIn(spreadsheetWith({ A1: '5' }), 'A1')
		toggleStyle(asSession(stand), 'highlight')
		toggleStyle(asSession(stand), 'underline')
		expect(stand.cellAt(0, 0)).toMatchObject({ input: '==5==', style: { underline: true } })
		expect(activeLook(asSession(stand)).highlight).toBe(true)
	})

	test('the bar shows bold on for a cell style from an older file, and turning it off clears that style', () => {
		const spreadsheet = spreadsheetWith({ A1: '5' })
		spreadsheet.cells[0].style = { bold: true }
		const stand = new SessionStandIn(spreadsheet, 'A1')
		expect(activeLook(asSession(stand)).bold).toBe(true)
		toggleStyle(asSession(stand), 'bold')
		expect(stand.cellAt(0, 0)).toEqual({ sheet: 's1', cell: 'A1', input: '5' })
	})

	test('while typing, it wraps the selected text in the editor instead of styling the cell', () => {
		const stand = new SessionStandIn(spreadsheetWith({}), 'A1')
		stand.editing = { text: 'Total for May', caret: 0, caretEnd: 5 }
		toggleStyle(asSession(stand), 'italic')
		expect(stand.editing).toEqual({ text: '*Total* for May', caret: 1, caretEnd: 6 })
		expect(stand.cellAt(0, 0)).toBeUndefined()
	})

	test('a copy puts the Markdown in its text and tags in its HTML; pasting values keeps wrapped-looking text as text', () => {
		const stand = new SessionStandIn(spreadsheetWith({ A1: 'Head', A2: '**1234.5**', A3: '="**x**"' }), 'A1:A3')
		const { text, html } = copySelection(asSession(stand), false)
		expect(text).toBe('Head\n**1234.5**\n**x**')
		expect(html).toContain('<strong>1234.5</strong></td>')
		// "Paste values only": the formula's text `**x**` goes in quoted, so it stays that text, not a bold x.
		const copied = stand.copied as { cells: { values: string[][] } }
		expect(copied.cells.values.flat()).toEqual(['Head', '1234.5', "'**x**"])
	})

	test('a copy’s HTML carries merges and each cell’s look for a note (mutant: no spans, covered cells written, or no cell data)', () => {
		const spreadsheet = spreadsheetWith({ A1: 'Head', B1: 'x', A2: '12500', B2: 'y', A3: 'z' })
		spreadsheet.sheets[0].merges = ['A1:B1']
		const a2 = spreadsheet.cells.find((cell) => cell.cell === 'A2')!
		a2.style = { fill: 'yellow', align: 'right' }
		a2.format = { kind: 'custom', code: '"kr. "#,##0.00' }
		spreadsheet.cells.find((cell) => cell.cell === 'A1')!.style = { fill: 'orange' }
		const { html } = copySelection(asSession(new SessionStandIn(spreadsheet, 'A1:B3')), false)
		// The merge: one header cell spanning two columns, the covered B1 left out.
		expect(html).toContain('<th colspan="2" data-oxidian-cell="{&quot;style&quot;:{&quot;fill&quot;:&quot;orange&quot;}}" style="font-weight: normal">Head</th></tr>')
		expect(html).not.toContain('>x</th>')
		const data = /<td data-oxidian-cell="([^"]*)" style="text-align: right">/.exec(html)?.[1]
		expect(JSON.parse(data!.replace(/&quot;/g, '"').replace(/&amp;/g, '&'))).toEqual({ style: { fill: 'yellow', align: 'right' }, value: 12500, code: '"kr. "#,##0.00' })
		// A plain text cell carries nothing extra.
		expect(html).toContain('<td>z</td>')
	})

	test('pasting values only keeps a value holding `{{=…}}` as that text, not a calculation', () => {
		const stand = new SessionStandIn(spreadsheetWith({ A1: '="Total: {{=1+1}}"' }), 'A1')
		copySelection(asSession(stand), false)
		const copied = stand.copied as { cells: { values: string[][] } }
		expect(copied.cells.values.flat()).toEqual(["'Total: {{=1+1}}"])
	})
})

describe('emphasis drawn as a note draws it', () => {
	test('the marks outermost first, in the order the Markdown is written', () => {
		expect(emphasisLayers(emphasisOf('**~~5~~**'))).toEqual(['bold', 'strike'])
		expect(emphasisLayers(emphasisOf('==*x*=='))).toEqual(['italic', 'highlight'])
		expect(emphasisLayers(emphasisOf('plain'))).toEqual([])
		// The same order `wrapInEmphasis` writes, so the cell and its copy into a note agree.
		expect(wrapInEmphasis('x', { bold: true, strike: true })).toBe('**~~x~~**')
	})
})

describe('a look never deletes a named cell', () => {
	test('italic, strike and highlight on `$total =…` keep the variable other cells read', () => {
		for (const mark of ['italic', 'strike', 'highlight', 'bold'] as const) {
			const start = spreadsheetWith({ A1: '$total =SUM(B1:B2)', B1: '2', B2: '3', C1: '=$total*2' })
			const next = setEmphasis(start, 's1', range('A1'), mark, true)
			expect(inputOf(next, 0, 0)).not.toBe('$total =SUM(B1:B2)')
			expect(new Workbook(next).value('s1', 0, 2)).toBe(10)
		}
	})
})

describe('pasting values only of typed maths and exact values (mutant: the old literal reader, or rich values written as shown)', () => {
	const pasted = (input: string) => {
		const stand = new SessionStandIn(spreadsheetWith({ A1: input }), 'A1')
		copySelection(asSession(stand), false)
		return (stand.copied as { cells: { values: string[][] } }).cells.values[0][0]
	}

	test('a text cell holding `$\\frac12$` pastes as that text, not 0.5', () => {
		expect(pasted("'$\\frac12$")).toBe("'$\\frac12$")
	})

	test('an exact 1/3 pastes as its number, never as text or a date (no typed form gives an exact 1/3 back)', () => {
		const value = pasted('=EXACTLY(1/3)')
		const back = new Workbook(spreadsheetWith({ A1: value })).value('s1', 0, 0)
		expect(typeof back).toBe('number')
		expect(back as number).toBeCloseTo(1 / 3, 9)
	})

	test('a text cell holding typed calculus pastes quoted (it would read back as its answer), asking no maths job', () => {
		const engine = mathJobsFixture()
		try {
			expect(pasted("'$\\int_0^1 x\\,dx$")).toBe("'$\\int_0^1 x\\,dx$")
			expect(engine.jobs.size).toBe(0)
		} finally {
			engine.dispose()
		}
	})

	test('a complex number pastes as the text `3+4i`, kept text (nothing typed reads back as a complex value)', () => {
		expect(pasted('=COMPLEX(3,4)')).toBe("'3+4i")
	})
})
