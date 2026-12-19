import { describe, expect, test } from 'bun:test'
import { findTables } from '../charts/markdown-table'
import type { TextStyle } from '../formatting/extended'
import { findSection, sectionText, stringLines, styleText } from '../formatting/marks'
import { parseCell, parseRange } from './address'
import { parseMarkdownTable } from './clipboard'
import { cellAt, mergeCells, setFormat, setStyle } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { findSheetBlocks, parseSheet, sheetBlock } from './format'
import type { CellComment, CellStyle, NumberFormat, Spreadsheet } from './model'
import { tableToBlockEdit } from './sheet-blocks'
import { applyEdits, type MarkersFor, noteStyles, sheetReading, spreadsheetToMarkdown, styledTableEdits, tableToSpreadsheet, turnIntoTableQuestion } from './table-convert'

/** A note's formatting section holding these looks as rules `o-1`, `o-2`, …. */
const section = (...styles: TextStyle[]) => sectionText(new Map(styles.map((style, i) => [i + 1, styleText(style)])))

const rent: TextStyle = { cell: { fill: 'yellow', border: { bottom: { line: 'thick', color: 'red' } } } }
const amount: TextStyle = { color: 'red', underline: 'underline', cell: { valign: 'top', number: '#,##0.00' } }
const total: TextStyle = { cell: { merge: { cols: 2, rows: 1 }, align: 'center' } }

/** A note with a styled table: a filled and bordered cell, a coloured number with a code, a merged centred total. */
const styledNote = ['# Budget', '', '| Item | Amount |', '| --- | --: |', '| <o-1>Rent</o-1> | <o-2>1234.5</o-2> |', '| <o-3>**Total**</o-3> |  |', '', section(rent, amount, total), ''].join('\n')

/** The sheet "Turn into spreadsheet" makes of the note's table. */
function importedSheet(note = styledNote): Spreadsheet {
	const edit = tableToBlockEdit(note, findTables(note)[0])!
	return parseSheet(findSheetBlocks(applyEdits(note, [edit]))[0].source)
}

const cell = (s: Spreadsheet, address: string) => cellAt(s, 's1', parseCell(address)!)

describe('a styled table into a spreadsheet', () => {
	// Mutant killed: `withoutMarkTags` left out (the input would keep `<o-3>`).
	test('mark tags come off; the emphasis inside stays Markdown round the input', () => {
		const s = importedSheet()
		expect(cell(s, 'A2')?.input).toBe('Rent')
		expect(cell(s, 'A3')?.input).toBe('**Total**')
		expect(cell(s, 'B2')?.input).toBe('1234.5')
	})

	// Mutants killed: the fill dropped; a border's line not carried to `BorderSide.style`; its colour dropped.
	test('fill and borders become the cell style, colours by the same names', () => {
		expect(cell(importedSheet(), 'A2')?.style).toEqual({ fill: 'yellow', border: { bottom: { style: 'thick', color: 'red' } } })
	})

	// Mutants killed: the number code dropped; the text colour dropped; underline dropped; valign dropped.
	test('a number code becomes the format; text colour, underline and vertical alignment the style', () => {
		const b2 = cell(importedSheet(), 'B2')
		expect(b2?.format).toEqual({ kind: 'number', decimals: 2, grouping: true })
		expect(b2?.style).toEqual({ color: 'red', underline: true, valign: 'top', align: 'right' })
	})

	// Mutant killed: every code read as `custom` (a built-in format would come back as a code that can show differently).
	test('a code a built-in format writes comes back as that format; any other as `custom`; General as none', () => {
		const formatOf = (code: string) => merged('| n |\n| --- |\n| <o-1>5</o-1> |', { cell: { number: code } }).cells.find((c) => c.cell === 'A2')?.format
		expect(formatOf('mm-dd-yy')).toEqual({ kind: 'date' })
		expect(formatOf('0.000 "kr"')).toEqual({ kind: 'custom', code: '0.000 "kr"' })
		expect(formatOf('General')).toBeUndefined()
	})

	// Mutants killed: the merge dropped; a cell's own alignment losing to its column's.
	test('a merge becomes the sheet merge; a cell aligned on its own keeps it over its column', () => {
		const s = importedSheet()
		expect(s.sheets[0].merges).toEqual(['A3:B3'])
		expect(cell(s, 'A3')?.style?.align).toBe('center')
		// In a right-aligned column too.
		const right = tableToSpreadsheet(parseMarkdownTable('| a |\n| --: |\n| <o-1>x</o-1> |\n| y |')!, (id) => (id === 1 ? { cell: { align: 'center' } } : undefined))
		expect([cell(right, 'A2')?.style?.align, cell(right, 'A3')?.style?.align]).toEqual(['center', 'right'])
	})

	/** The sheet a one-line table body makes, with rule `o-1` as given. */
	const merged = (markdown: string, ...styles: TextStyle[]) => tableToSpreadsheet(parseMarkdownTable(markdown)!, (id) => styles[id - 1])

	// Mutant killed: the covered-cells check dropped (`keep me` would be cleared by the merge).
	test('a merge over text is dropped and the text kept; one over empty cells is taken', () => {
		const over = merged('| h | h2 |\n| --- | --- |\n| <o-1>a</o-1> | keep me |', { cell: { merge: { cols: 2, rows: 1 } } })
		expect(over.sheets[0].merges).toBeUndefined()
		expect(cell(over, 'B2')?.input).toBe('keep me')
		const empty = merged('| h | h2 |\n| --- | --- |\n| <o-1>a</o-1> |  |', { cell: { merge: { cols: 2, rows: 1 } } })
		expect(empty.sheets[0].merges).toEqual(['A2:B2'])
	})

	// Mutant killed: the header-and-body check dropped (a header merged into the row below).
	test('a merge spanning the header row and the body is dropped', () => {
		const s = merged('| <o-1>h</o-1> |\n| --- |\n|  |', { cell: { merge: { cols: 1, rows: 2 } } })
		expect(s.sheets[0].merges).toBeUndefined()
	})

	// Mutant killed: the overlap check dropped (the second merge would undo the first in `mergeCells`).
	test('a merge overlapping one taken before it is dropped', () => {
		const s = merged('| h | h | h |\n| --- | --- | --- |\n| <o-1>a</o-1> | <o-1></o-1> |  |', { cell: { merge: { cols: 2, rows: 1 } } })
		expect(s.sheets[0].merges).toEqual(['A2:B2'])
	})

	// Mutants killed: the column bound dropped; the row bound dropped (a merge would reach past the table).
	test('a merge reaching past the table’s side or its bottom is dropped', () => {
		expect(merged('| h |\n| --- |\n| <o-1>a</o-1> |', { cell: { merge: { cols: 3, rows: 1 } } }).sheets[0].merges).toBeUndefined()
		expect(merged('| h |\n| --- |\n| <o-1>a</o-1> |', { cell: { merge: { cols: 1, rows: 3 } } }).sheets[0].merges).toBeUndefined()
	})

	test('without the note rules, marks only come off', () => {
		const s = tableToSpreadsheet(parseMarkdownTable('| a |\n| --- |\n| <o-9>x</o-9> |')!)
		expect(cell(s, 'A2')).toEqual({ sheet: 's1', cell: 'A2', input: 'x' })
	})

	test('the note rules are read from its formatting section', () => {
		expect(noteStyles(styledNote)(1)).toEqual(rent)
		expect(noteStyles('no section')(1)).toBeUndefined()
	})
})

/** A one-sheet note body around a block, for writing a table back into. */
const noteAround = (s: Spreadsheet) => `Intro\n\n${sheetBlock(s)}\n`

/**
 * "Turn into Markdown table" on a note holding `s` as its only block: the note's text after.
 * @param marks - Whether Oxidian's text styles are on.
 */
function tableNote(s: Spreadsheet, note = noteAround(s), marks = true): string {
	const block = findSheetBlocks(note)[0]
	const write = (markersFor: MarkersFor | undefined) => spreadsheetToMarkdown(s, sheetReading(s, new Workbook(s)), markersFor)
	return applyEdits(note, styledTableEdits(note, block.from, block.to, write, marks))
}

/** A sheet whose B2 has a style (and maybe a format), under a header row. */
function sheetWith(style: CellStyle, input = '7'): Spreadsheet {
	return setStyle(spreadsheetWith({ A1: 'Item', B1: 'n', A2: 'x', B2: input }), 's1', [parseRange('B2')!], style)
}

/** The note's rules as text, by number. */
const rules = (note: string) => [...(findSection(stringLines(note))?.rules ?? new Map())].map(([id, rule]) => `o-${id}: ${rule.text}`)

describe('a spreadsheet into a styled table', () => {
	// Mutant killed: the fill not written into the look.
	test('a fill becomes a mark with its rule, the section made at the note end', () => {
		const note = tableNote(sheetWith({ fill: 'blue' }))
		expect(note).toContain('| x | <o-1>7</o-1> |')
		expect(rules(note)).toEqual(['o-1: fill blue'])
		expect(note.startsWith('Intro\n\n| Item | n |')).toBe(true)
	})

	// Mutants killed: a border's style not carried to its line; its colour dropped.
	test('borders keep their line and colour', () => {
		expect(rules(tableNote(sheetWith({ border: { left: { style: 'dashed', color: 'green' }, top: { style: 'thin' } } })))).toEqual(['o-1: border top thin; border left dashed green'])
	})

	// Mutants killed: text colour dropped; underline dropped; valign dropped.
	test('text colour, underline and vertical alignment', () => {
		expect(rules(tableNote(sheetWith({ color: 'red', underline: true, valign: 'middle' })))).toEqual(['o-1: red; underline; valign middle'])
	})

	// Mutants killed: a `#hex` colour's opacity dropped on the way out, or on the way back in.
	test('a `#hex` fill and text colour with opacities go into the rule, and come back into the sheet the same', () => {
		const note = tableNote(sheetWith({ fill: '#ef4444/40', color: '#3b82f6/60', border: { bottom: { style: 'thin', color: '#14b8a6/80' } } }))
		expect(rules(note)).toEqual(['o-1: #3b82f6/60; fill #ef4444/40; border bottom thin #14b8a6/80'])
		expect(cell(importedSheet(note), 'B2')?.style).toEqual({ fill: '#ef4444/40', color: '#3b82f6/60', border: { bottom: { style: 'thin', color: '#14b8a6/80' } } })
	})

	// Mutant killed: `withColumnAlignment` left out (every cell of an aligned column would get a mark).
	test('a column aligned alike goes on the alignment row; its header, left as it was, keeps a mark', () => {
		const s = setStyle(spreadsheetWith({ A1: 'n', A2: '1', A3: '2' }), 's1', [parseRange('A2:A3')!], { align: 'right' })
		const note = tableNote(s)
		expect(note).toContain('| <o-1>n</o-1> |\n| --: |\n| 1 |\n| 2 |')
		expect(rules(note)).toEqual(['o-1: align left'])
	})

	test('a column aligned unalike keeps each cell’s own alignment', () => {
		const s = setStyle(setStyle(spreadsheetWith({ A1: 'n', A2: '1', A3: '2' }), 's1', [parseRange('A2')!], { align: 'right' }), 's1', [parseRange('A3')!], { align: 'center' })
		const note = tableNote(s)
		expect(note).toContain('| n |\n| --- |\n| <o-1>1</o-1> |\n| <o-2>2</o-2> |')
		expect(rules(note)).toEqual(['o-1: align right', 'o-2: align center'])
	})

	/** "Turn into Markdown table" on a one-column sheet whose A2 holds `input` with a number format. */
	const formatted = (input: string, format: NumberFormat) => tableNote(setFormat(spreadsheetWith({ A1: 'n', A2: input }), 's1', [parseRange('A2')!], format))

	// Mutant killed: the number written as shown with the code too (the code would apply twice).
	test('a typed number goes back as typed, with its code', () => {
		const note = formatted('1234.5', { kind: 'custom', code: '#,##0.00' })
		expect(note).toContain('| <o-1>1234.5</o-1> |')
		expect(rules(note)).toEqual(['o-1: number "#,##0.00"'])
		expect(formatted('50%', { kind: 'percent', decimals: 1 })).toContain('| <o-1>50%</o-1> |')
		expect(formatted('1.50', { kind: 'custom', code: '0.00' })).toContain('| <o-1>1.50</o-1> |')
		expect(formatted('2026-01-05', { kind: 'date' })).toContain('| <o-1>2026-01-05</o-1> |')
	})

	// Mutant killed: `typedContent` dropped (the emphasis would be written twice, inside the value and round it).
	test('a typed number inside emphasis goes back as typed, the emphasis round it', () => {
		expect(formatted('**1.50**', { kind: 'custom', code: '0.00' })).toContain('| <o-1>**1.50**</o-1> |')
	})

	// Mutants killed: `toPrecision(15)` dropped (0.30000000000000004); `'elapsed'` dropped from the as-shown check.
	test('a formula’s number goes as its value; a duration as shown', () => {
		expect(formatted('=0.1+0.2', { kind: 'custom', code: '0.0' })).toContain('| <o-1>0.3</o-1> |')
		expect(formatted('=1/24', { kind: 'custom', code: '[h]:mm' })).toContain('| <o-1>1:00</o-1> |')
	})

	/**
	 * A one-column sheet whose A2 holds `input` with a number format, turned into a table and back: the
	 * table's text, and A2's value, format and shown text after.
	 */
	const roundTrip = (input: string, format: NumberFormat) => {
		const note = formatted(input, format)
		const back = importedSheet(note)
		const read = sheetReading(back, new Workbook(back))
		return { note, value: read.value('s1', 1, 0), format: cell(back, 'A2')?.format, shown: read.shown('s1', 1, 0) }
	}

	// Mutants killed: `'date'` and `'time'` dropped from the ISO check (`1/5/2026` would read back as 1 May); the code read back as `custom`.
	test('a formula’s date or time goes as ISO text and comes back the same value and format', () => {
		const date = roundTrip('=DATE(2026,1,5)', { kind: 'date' })
		expect(date.note).toContain('| <o-1>2026-01-05</o-1> |')
		expect([date.value, date.format, date.shown]).toEqual([46027, { kind: 'date' }, '1/5/2026'])
		const time = roundTrip('=TIME(9,30,0)', { kind: 'time' })
		expect(time.note).toContain('| <o-1>09:30:00</o-1> |')
		expect([time.value, time.format, time.shown]).toEqual([0.3958333333333333, { kind: 'time' }, '9:30:00 AM'])
		const moment = roundTrip('=DATE(2026,1,5)+TIME(9,30,0)', { kind: 'datetime' })
		expect(moment.note).toContain('| <o-1>2026-01-05 09:30:00</o-1> |')
		expect([moment.value, moment.format]).toEqual([46027.395833333336, { kind: 'datetime' }])
	})

	// Mutants killed: a time code's day dropped (a time on a day would lose its date); the rounding to the second dropped.
	test('a time on a day keeps its date; a time a moment before midnight rounds into the next day', () => {
		expect(formatted('=DATE(2026,1,5)+TIME(9,30,0)', { kind: 'time' })).toContain('| <o-1>2026-01-05 09:30:00</o-1> |')
		expect(formatted('=DATE(2026,1,5)+0.99999999', { kind: 'datetime' })).toContain('| <o-1>2026-01-06</o-1> |')
	})

	test('a typed date and time come back the same value and format', () => {
		const date = roundTrip('2026-01-05', { kind: 'date' })
		expect([date.value, date.format, date.shown]).toEqual([46027, { kind: 'date' }, '1/5/2026'])
		const time = roundTrip('9:30:00 AM', { kind: 'time' })
		expect(time.note).toContain('| <o-1>9:30:00 AM</o-1> |')
		expect([time.value, time.format, time.shown]).toEqual([0.3958333333333333, { kind: 'time' }, '9:30:00 AM'])
	})

	// Mutant killed: a text cell's code dropped.
	test('a text cell keeps its number code', () => {
		const note = formatted('hello', { kind: 'custom', code: '0.00' })
		expect(note).toContain('| <o-1>hello</o-1> |')
		expect(rules(note)).toEqual(['o-1: number "0.00"'])
	})

	// Mutant killed: `writableCode` dropped (the typed `1234.5` would go without the code a rule can't hold).
	test('a code a rule can’t hold goes as shown, with no rule', () => {
		const note = formatted('1234.5', { kind: 'custom', code: '0.00 "-->"' })
		expect(note).toContain('| 1234.50 --> |')
		expect(rules(note)).toEqual([])
	})

	// Mutant killed: the merge not written (the covered cell would read as its own).
	test('a merge spans in the rule; the covered cell stays, empty', () => {
		const s = mergeCells(spreadsheetWith({ A1: 'Head', B1: 'x', A2: 'wide' }), 's1', [parseRange('A2:B2')!])
		const note = tableNote(s)
		expect(note).toContain('| <o-1>wide</o-1> |  |')
		expect(rules(note)).toEqual(['o-1: merge 2x1'])
	})

	// Mutant killed: cell-style bold written on the header row (a round trip would add `**` to every header).
	test('cell-style bold goes as Markdown in the body, not on the header a table shows bold anyway', () => {
		const s = setStyle(spreadsheetWith({ A1: 'Head', A2: 'body' }), 's1', [parseRange('A1:A2')!], { bold: true })
		expect(tableNote(s)).toContain('| Head |\n| --- |\n| **body** |')
	})

	// Mutant killed: known rules not handed to the allocator (a look the note has would get a new number).
	test('a look the note already has a rule for reuses its mark; none is added', () => {
		const s = sheetWith({ fill: 'blue' })
		const note = `${noteAround(s)}\n${sectionText(new Map([[4, 'fill blue']]))}\n`
		const after = tableNote(s, note)
		expect(after).toContain('<o-4>7</o-4>')
		expect(rules(after)).toEqual(['o-4: fill blue'])
	})

	test('a section that couldn’t be found where written (an unclosed code block) leaves the table plain', () => {
		const s = sheetWith({ fill: 'blue' })
		const note = `${noteAround(s)}\n\`\`\`js\nunclosed`
		const after = tableNote(s, note)
		expect(after).toContain('| x | 7 |')
		expect(after).not.toContain('oxidian-format')
	})

	test('without a mark writer the table is plain', () => {
		const s = sheetWith({ fill: 'blue' })
		expect(spreadsheetToMarkdown(s, sheetReading(s, new Workbook(s)))).toBe('| Item | n |\n| --- | --- |\n| x | 7 |')
	})

	// Mutant killed: the marks-off return dropped (a section and marks would be written with text styles off).
	test('with text styles off the table is plain and no section is made', () => {
		const note = tableNote(sheetWith({ fill: 'blue' }), undefined, false)
		expect(note).toBe('Intro\n\n| Item | n |\n| --- | --- |\n| x | 7 |\n')
	})

	// Mutant killed: the CRLF check dropped (the table and the section would come in with lone `\n`).
	test('a note with CRLF line ends gets them in the table and the section', () => {
		const note = tableNote(sheetWith({ fill: 'blue' }), noteAround(sheetWith({ fill: 'blue' })).replace(/\n/g, '\r\n'))
		expect(note).toContain('| Item | n |\r\n| --- | --- |\r\n| x | <o-1>7</o-1> |')
		expect(rules(note)).toEqual(['o-1: fill blue'])
		expect(note.replace(/\r\n/g, '')).not.toContain('\n')
	})

	// Mutant killed: `usedMarkIds` not handed to the allocator (the new look would take `o-1`, which the note already shows).
	test('a mark the note shows without a rule isn’t reused for a new look', () => {
		const s = sheetWith({ fill: 'blue' })
		const note = tableNote(s, `Stray <o-1>x</o-1>\n\n${sheetBlock(s)}\n`)
		expect(note).toContain('| x | <o-2>7</o-2> |')
		expect(rules(note)).toEqual(['o-2: fill blue'])
	})

	// Mutants killed: the style-or-format cells not counted in the area; the merges not counted.
	test('cells with only a look, a format or a merge come along under the data', () => {
		const filled = setStyle(spreadsheetWith({ A1: 'n', A2: '1' }), 's1', [parseRange('A3')!], { fill: 'blue' })
		expect(tableNote(filled)).toContain('| 1 |\n| <o-1></o-1> |')
		const coded = setFormat(spreadsheetWith({ A1: 'n', A2: '1' }), 's1', [parseRange('A3')!], { kind: 'custom', code: '0.00' })
		expect(tableNote(coded)).toContain('| 1 |\n| <o-1></o-1> |')
		const wide = mergeCells(spreadsheetWith({ A1: 'h', B1: 'h2', A2: '1' }), 's1', [parseRange('A3:B3')!])
		expect(tableNote(wide)).toContain('| 1 |  |\n| <o-1></o-1> |  |')
	})

	// Mutant killed: the area started at the first styled cell (the table would start at C2, not A1).
	test('a sheet holding only a look starts its table at A1, as one with values does', () => {
		const s = setStyle(spreadsheetWith({}), 's1', [parseRange('C2')!], { fill: 'blue' })
		expect(tableNote(s)).toContain('|  |  |  |\n| --- | --- | --- |\n|  |  | <o-1></o-1> |')
	})

	// Mutant killed: the `checkedStyle` pass dropped (a look no rule can hold would get a mark with an empty rule).
	test('a look no rule can hold (a fill holding `-->`) goes plain, with no mark', () => {
		const note = tableNote(sheetWith({ fill: '-->' }))
		expect(note).toContain('| x | 7 |')
		expect(note).not.toContain('<o-')
	})

	// Mutant killed: the marks-on message used with marks off (it would promise fills it then drops).
	test('the question promises the looks only when text styles are on', () => {
		expect(turnIntoTableQuestion(true).message).toContain('fills, borders')
		expect(turnIntoTableQuestion(false).message).toContain('text styles off, fills, borders, number formats, merges, text colour and underline are lost')
	})
})

describe('round trip', () => {
	test('table → sheet → table gives the note back exactly, every look and its rule', () => {
		const sheet = importedSheet()
		const withBlock = applyEdits(styledNote, [tableToBlockEdit(styledNote, findTables(styledNote)[0])!])
		expect(tableNote(sheet, withBlock)).toBe(styledNote)
	})

	// Mutant killed: the column alignment taken from the header's own (`:--` would come back, with a new rule).
	test('a header aligned left over a right-aligned column comes back as it was', () => {
		const note = ['| <o-1>Item</o-1> | <o-1>n</o-1> |', '| --: | --: |', '| a | 1 |', '', section({ cell: { align: 'left' } }), ''].join('\n')
		const withBlock = applyEdits(note, [tableToBlockEdit(note, findTables(note)[0])!])
		expect(tableNote(importedSheet(note), withBlock)).toBe(note)
	})

	test('a right-aligned column with an empty body stays right-aligned, with no marks', () => {
		const note = ['| a | b |', '| --- | --: |', '| x |  |', ''].join('\n')
		const withBlock = applyEdits(note, [tableToBlockEdit(note, findTables(note)[0])!])
		expect(tableNote(importedSheet(note), withBlock)).toBe(note)
	})
})

describe('comments on table cells and sheet cells', () => {
	const A = 'k3a9x2m1'
	const B = 'zz00aa11'

	test('table → sheet: anchors (whole cell or some words) become the cell’s comments; the input loses the tags', () => {
		const table = parseMarkdownTable(`| Item | n |\n| --- | --- |\n| <oc-${A}><o-1>Rent</o-1></oc-${A}> | a <oc-${B}>b</oc-${B}> |`)!
		const s = tableToSpreadsheet(table, noteStyles(section({ color: 'red' })))
		expect(cell(s, 'A2')).toMatchObject({ input: 'Rent', style: { color: 'red' }, comments: [{ thread: A }] })
		expect(cell(s, 'B2')).toMatchObject({ input: 'a b', comments: [{ thread: B }] })
		expect(cell(s, 'A1')?.comments).toBeUndefined()
	})

	test('table → sheet: a cell holding only a commented empty anchor still gets its line', () => {
		const table = parseMarkdownTable(`| Item | n |\n| --- | --- |\n| x | <oc-${A}></oc-${A}> |`)!
		expect(cell(tableToSpreadsheet(table), 'B2')).toMatchObject({ comments: [{ thread: A }] })
	})

	test('sheet → table: comments become anchors around the whole cell, outside its mark, with text styles on or off', () => {
		const s = sheetWith({ fill: 'blue' })
		const commented: Spreadsheet = { ...s, cells: s.cells.map((c) => (c.cell === 'B2' ? { ...c, comments: [{ thread: A, x: ['left', 3] }] } : c)) }
		expect(tableNote(commented)).toContain(`| x | <oc-${A}><o-1>7</o-1></oc-${A}> |`)
		expect(tableNote(commented, noteAround(commented), false)).toContain(`| x | <oc-${A}>7</oc-${A}> |`)
	})

	test('sheet → table: a comment-only cell outside the values is in the table; a malformed thread id is left out', () => {
		const s = spreadsheetWith({ A1: 'Item', A2: 'x' })
		const commented: Spreadsheet = { ...s, cells: [...s.cells, { sheet: 's1', cell: 'B3', comments: [{ thread: B }, { thread: 'nope' }, 'junk' as unknown as CellComment] }] }
		const markdown = spreadsheetToMarkdown(commented, sheetReading(commented, new Workbook(commented)))
		expect(markdown.split('\n')[3]).toBe(`|  | <oc-${B}></oc-${B}> |`)
	})

	test('round trip: a whole-cell comment comes back where it was; one on some words comes back on the whole cell', () => {
		const note = [`| Item | n |`, '| --- | --- |', `| <oc-${A}>Rent</oc-${A}> | a <oc-${B}>b</oc-${B}> |`, ''].join('\n')
		const table = parseMarkdownTable(note.trim())!
		const s = tableToSpreadsheet(table)
		const markdown = spreadsheetToMarkdown(s, sheetReading(s, new Workbook(s)))
		expect(markdown.split('\n')[2]).toBe(`| <oc-${A}>Rent</oc-${A}> | <oc-${B}>a b</oc-${B}> |`)
	})
})
