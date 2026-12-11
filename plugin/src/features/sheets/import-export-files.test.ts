import { describe, expect, test } from 'bun:test'
import { Workbook } from './engine/workbook'
import { readSheetNote, valuesSectionStart } from './format'
import { importCandidates, importFile, isImportable, readCsv, sheetNoteText, sheetToCsv } from './import-export-files'
import { emptySpreadsheet, type Spreadsheet } from './model'

/** The inputs of an imported sheet, by address. */
const inputs = (spreadsheet: Spreadsheet) => Object.fromEntries(spreadsheet.cells.map((cell) => [cell.cell, cell.input]))

describe('importing CSV', () => {
	test('each field is stored as written, so numbers, dates and percents are typed values', () => {
		const { spreadsheet, report } = readCsv('Date,Amount,Share,Note\n2026-12-10,"1,234.50",12%,hello\n', 'Bank')
		expect(report).toEqual([])
		expect(inputs(spreadsheet)).toEqual({
			A1: 'Date',
			B1: 'Amount',
			C1: 'Share',
			D1: 'Note',
			A2: '2026-12-10',
			B2: '1,234.50',
			C2: '12%',
			D2: 'hello'
		})
		const workbook = new Workbook(spreadsheet)
		expect(workbook.value('s1', 1, 0)).toBe(46366)
		expect(workbook.value('s1', 1, 1)).toBe(1234.5)
		expect(workbook.value('s1', 1, 2)).toBe(0.12)
	})

	test('text shaped like a formula or a quote stays the text it was', () => {
		const { spreadsheet } = readCsv('=SUM(A1:A9),$total = 5,\'quoted,=1+1\n', 'x')
		expect(inputs(spreadsheet)).toEqual({ A1: "'=SUM(A1:A9)", B1: "'$total = 5", C1: "''quoted", D1: "'=1+1" })
		const workbook = new Workbook(spreadsheet)
		expect(workbook.value('s1', 0, 0)).toBe('=SUM(A1:A9)')
		expect(workbook.value('s1', 0, 2)).toBe("'quoted")
	})

	test('the sheet is named after the file; empty fields leave empty cells', () => {
		const { spreadsheet } = readCsv('a;;c\n;2;\n', 'Export 2026')
		expect(spreadsheet.sheets[0].name).toBe('Export 2026')
		expect(inputs(spreadsheet)).toEqual({ A1: 'a', C1: 'c', B2: '2' })
	})

	test('a file name that isn’t a valid sheet name leaves the default name', () => {
		expect(readCsv('a', 'Q1 #draft').spreadsheet.sheets[0].name).toBe('Sheet 1')
	})

	test('TSV files are split on tabs, even when commas would split them evenly too', () => {
		const bytes = new TextEncoder().encode('a,b\tc\n1,2\t3')
		expect(inputs(importFile('TSV', 'data', bytes).spreadsheet)).toEqual({ A1: 'a,b', B1: 'c', A2: '1,2', B2: '3' })
	})

	test('only .csv, .tsv and .xlsx import', () => {
		expect(['csv', 'TSV', 'xlsx'].every(isImportable)).toBe(true)
		expect(isImportable('xls')).toBe(false)
		expect(() => importFile('xls', 'old', new Uint8Array())).toThrow('.xls files can’t be imported')
	})
})

/** A sheet with a header, a date, a percent, a big number, a formula and a comma in text. */
function exportSample(): Spreadsheet {
	const spreadsheet = emptySpreadsheet()
	spreadsheet.cells = [
		{ sheet: 's1', cell: 'A1', input: 'Day' },
		{ sheet: 's1', cell: 'B1', input: 'Amount' },
		{ sheet: 's1', cell: 'C1', input: 'Note' },
		{ sheet: 's1', cell: 'A2', input: '2026-12-10' },
		{ sheet: 's1', cell: 'B2', input: '1234.5', format: { kind: 'number', decimals: 2 } },
		{ sheet: 's1', cell: 'C2', input: 'red, blue' },
		{ sheet: 's1', cell: 'A3', input: '12%' },
		{ sheet: 's1', cell: 'B3', input: '=B2*2' }
	]
	return spreadsheet
}

describe('exporting CSV', () => {
	test('values as shown, in the device’s language', () => {
		const spreadsheet = exportSample()
		const csv = sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })
		expect(csv).toBe('\uFEFFDay,Amount,Note\r\n12/10/2026,"1,234.50","red, blue"\r\n12%,"2,469.00",')
	})

	test('a language with a decimal comma gets `;` between fields', () => {
		const spreadsheet = exportSample()
		const csv = sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'da-DK' })
		expect(csv).toBe('\uFEFFDay;Amount;Note\r\n10.12.2026;1.234,50;red, blue\r\n12\u00a0%;2.469,00;')
	})

	test('raw values: plain numbers, dates as serials, always commas', () => {
		const spreadsheet = exportSample()
		const csv = sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { raw: true, locale: 'da-DK' })
		expect(csv).toBe('\uFEFFDay,Amount,Note\r\n46366,1234.5,"red, blue"\r\n0.12,2469,')
	})

	test('a custom format exports as shown, like every other format; raw stays the number', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '-1234.5', format: { kind: 'custom', code: '#,##0.00;[Red](#,##0.00)' } },
			{ sheet: 's1', cell: 'B1', input: 'ten', format: { kind: 'custom', code: '@" units"' } }
		]
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })).toBe('﻿"(1,234.50)",ten units')
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { raw: true, locale: 'en-US' })).toBe('﻿-1234.5,ten')
	})

	test('an empty sheet is an empty file', () => {
		const spreadsheet = emptySpreadsheet()
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet))).toBe('')
	})

	test('exported then imported, the values are the same', () => {
		const spreadsheet = exportSample()
		const csv = sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { raw: true })
		const back = new Workbook(readCsv(csv, 'x').spreadsheet)
		const before = new Workbook(spreadsheet)
		for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) expect(back.value('s1', row, col)).toEqual(before.value('s1', row, col))
	})
})

describe('the imported note', () => {
	test('is a spreadsheet note holding the spreadsheet, with its values section', () => {
		const { spreadsheet } = readCsv('a,1\nb,=1+1', 'Data')
		const text = sheetNoteText(spreadsheet)
		expect(text.startsWith('---\noxidian-sheet: true\n---\n')).toBe(true)
		expect(readSheetNote(text).spreadsheet).toEqual(spreadsheet)
		expect(text).toContain(valuesSectionStart)
		expect(text).toContain('| 2 | b | =1+1 |')
	})
})

describe('decimal-comma CSV (da-DK)', () => {
	test('exported on a Danish device and imported again, the values are the same', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '-2.5' },
			{ sheet: 's1', cell: 'B1', input: '1234.5', format: { kind: 'number', decimals: 2 } },
			{ sheet: 's1', cell: 'C1', input: '12.5%' },
			{ sheet: 's1', cell: 'D1', input: '12345.678' },
			{ sheet: 's1', cell: 'A2', input: '2026-12-10' },
			{ sheet: 's1', cell: 'B2', input: '2026-12-10 13:45:00' },
			{ sheet: 's1', cell: 'C2', input: '12:00:00' },
			{ sheet: 's1', cell: 'D2', input: 'a, b' }
		]
		const before = new Workbook(spreadsheet)
		const csv = sheetToCsv(spreadsheet, 's1', before, { locale: 'da-DK' })
		expect(csv).toBe('\uFEFF-2,5;1.234,50;12,5\u00a0%;12345,678\r\n10.12.2026;10.12.2026, 13.45.00;12.00.00;a, b')
		const after = new Workbook(readCsv(csv, 'x', undefined, 'da-DK').spreadsheet)
		for (let row = 0; row < 2; row++) for (let col = 0; col < 4; col++) expect([row, col, after.value('s1', row, col)]).toEqual([row, col, before.value('s1', row, col)])
	})

	test('a `;` file reads `.` as grouping; a `,` file keeps `.` decimals; a tab file follows the device', () => {
		expect(inputs(readCsv('1.234;2,5\n', 'x', undefined, 'en-US').spreadsheet)).toEqual({ A1: '1,234', B1: '2.5' })
		expect(inputs(readCsv('1.234,"2,5"\n', 'x', undefined, 'da-DK').spreadsheet)).toEqual({ A1: '1.234', B1: '2,5' })
		expect(inputs(readCsv('2,5\t1.5\n', 'x', '\t', 'da-DK').spreadsheet)).toEqual({ A1: '2.5', B1: '1.5' })
		expect(inputs(readCsv('2,5\t1.5\n', 'x', '\t', 'en-US').spreadsheet)).toEqual({ A1: '2,5', B1: '1.5' })
	})

	test('fields that aren’t numbers or times stay as written', () => {
		expect(inputs(readCsv('kr. 5;10.12.26;Q1,5\n', 'x').spreadsheet)).toEqual({ A1: 'kr. 5', B1: '10.12.26', C1: 'Q1,5' })
	})
})

describe('text encodings', () => {
	test('a file that isn’t UTF-8 is read as Windows-1252, and the report says so', () => {
		// "navn;øl\nÆble;Øl" as Excel on a Danish PC writes it.
		const bytes = new Uint8Array([0x6e, 0x61, 0x76, 0x6e, 0x3b, 0xf8, 0x6c, 0x0a, 0xc6, 0x62, 0x6c, 0x65, 0x3b, 0xd8, 0x6c])
		const { spreadsheet, report } = importFile('csv', 'x', bytes)
		expect(inputs(spreadsheet)).toEqual({ A1: 'navn', B1: 'øl', A2: 'Æble', B2: 'Øl' })
		expect(report[0]).toContain('Windows-1252')
	})

	test('UTF-8 is read as UTF-8, with nothing to report', () => {
		const { spreadsheet, report } = importFile('csv', 'x', new TextEncoder().encode('\uFEFFÆble,Øl'))
		expect(inputs(spreadsheet)).toEqual({ A1: 'Æble', B1: 'Øl' })
		expect(report).toEqual([])
	})
})

describe('CSV safety', () => {
	test('shown text that a spreadsheet app would run as a formula gets a leading quote; numbers and raw values don’t', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: "'=HYPERLINK(\"http://x\")" },
			{ sheet: 's1', cell: 'B1', input: "'+1" },
			{ sheet: 's1', cell: 'C1', input: '@sum' },
			{ sheet: 's1', cell: 'D1', input: '-5' },
			{ sheet: 's1', cell: 'E1', input: "'-x" }
		]
		const values = new Workbook(spreadsheet)
		expect(sheetToCsv(spreadsheet, 's1', values, { locale: 'en-US' })).toBe('\uFEFF"\'=HYPERLINK(""http://x"")",\'+1,\'@sum,-5,\'-x')
		expect(sheetToCsv(spreadsheet, 's1', values, { raw: true })).toBe('\uFEFF"=HYPERLINK(""http://x"")",+1,@sum,-5,-x')
	})

	test('a number a custom format shows as a formula gets the quote; a number shown as a number keeps its sign', () => {
		const custom = (code: string) => ({ kind: 'custom' as const, code })
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '5', format: custom('"=1+1"') },
			{ sheet: 's1', cell: 'B1', input: '5', format: custom('"@"0') },
			{ sheet: 's1', cell: 'C1', input: '-5', format: custom('0;"-cmd"0') },
			{ sheet: 's1', cell: 'D1', input: '-5' },
			{ sheet: 's1', cell: 'E1', input: '-1234.5', format: custom('#,##0.00') },
			{ sheet: 's1', cell: 'F1', input: '-0.125', format: custom('0.0%') },
			{ sheet: 's1', cell: 'G1', input: '-5', format: custom('$#,##0.00') },
			{ sheet: 's1', cell: 'H1', input: '2026-12-10', format: custom('"=1+"yyyy') }
		]
		const values = new Workbook(spreadsheet)
		expect(sheetToCsv(spreadsheet, 's1', values, { locale: 'en-US' })).toBe('﻿\'=1+1,\'@5,\'-cmd5,-5,"-1,234.50",-12.5%,-$5.00,\'=1+2026')
		// Danish: `;` between fields, and `-1.234,50` reads back as a number there; `-$5,00` doesn't, so it is quoted.
		expect(sheetToCsv(spreadsheet, 's1', values, { locale: 'da-DK' })).toBe('﻿\'=1+1;\'@5;\'-cmd5;-5;-1.234,50;-12,5%;\'-$5,00;\'=1+2026')
	})

	test('a file with more cells than the limit is refused with a clear message', () => {
		expect(() => readCsv('1,2,3\n4,5,6', 'x', undefined, 'en-US', 5)).toThrow('too large to import: it has more than 5 cells')
		expect(readCsv('1,2,3\n4,5', 'x', undefined, 'en-US', 5).spreadsheet.cells.length).toBe(5)
	})
})

describe('the import picker', () => {
	test('lists the vault’s CSV, TSV and Excel files, newest first', () => {
		const file = (path: string, mtime: number) => ({ path, extension: path.split('.').pop()!, stat: { mtime } })
		const files = [file('a.md', 9), file('old.csv', 1), file('new.XLSX', 5), file('b.tsv', 3), file('c.xls', 8)]
		expect(importCandidates(files).map((f) => f.path)).toEqual(['new.XLSX', 'b.tsv', 'old.csv'])
	})
})

describe('decimal-comma CSV, second review', () => {
	/** The values of a round trip through CSV on a device in `locale`. */
	function roundTrip(spreadsheet: Spreadsheet, locale: string, rows: number, cols: number) {
		const before = new Workbook(spreadsheet)
		const csv = sheetToCsv(spreadsheet, 's1', before, { locale })
		const after = new Workbook(readCsv(csv, 'x', undefined, locale).spreadsheet)
		for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) expect([locale, row, col, after.value('s1', row, col)]).toEqual([locale, row, col, before.value('s1', row, col)])
		return csv
	}

	test('a one-column sheet exported on a Danish device comes back in one column', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '1.5' },
			{ sheet: 's1', cell: 'A2', input: '2.25' },
			{ sheet: 's1', cell: 'A3', input: '1234', format: { kind: 'number', decimals: 0 } },
			{ sheet: 's1', cell: 'A4', input: 'Total' }
		]
		expect(roundTrip(spreadsheet, 'da-DK', 4, 2)).toBe('\uFEFFsep=;\r\n1,5\r\n2,25\r\n1.234\r\nTotal')
	})

	test('an ordinary comma-separated file on a Danish device still splits on commas', () => {
		expect(inputs(readCsv('Name,Amount\nAda,12.5\n', 'x', undefined, 'da-DK').spreadsheet)).toEqual({ A1: 'Name', B1: 'Amount', A2: 'Ada', B2: '12.5' })
	})

	test('French and Swedish exports (space grouping, the minus sign U+2212) come back the same', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '-2.5' },
			{ sheet: 's1', cell: 'B1', input: '-1234.5', format: { kind: 'number', decimals: 2 } },
			{ sheet: 's1', cell: 'C1', input: '12.5%' },
			{ sheet: 's1', cell: 'D1', input: '1234567', format: { kind: 'number', decimals: 0 } },
			{ sheet: 's1', cell: 'A2', input: '2026-12-10' },
			{ sheet: 's1', cell: 'B2', input: '2026-12-10 12:00:00' },
			{ sheet: 's1', cell: 'C2', input: '12:00:00' },
			{ sheet: 's1', cell: 'D2', input: 'a, b' }
		]
		expect(roundTrip(spreadsheet, 'fr-FR', 2, 4)).toContain('-1\u202f234,50')
		expect(roundTrip(spreadsheet, 'sv-SE', 2, 4)).toContain('\u22121\u00a0234,50')
		roundTrip(spreadsheet, 'nb-NO', 2, 4)
	})

	test('the quote the export puts before formula-like text is taken off on import', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '+45 12345678' },
			{ sheet: 's1', cell: 'B1', input: "'-5" },
			{ sheet: 's1', cell: 'C1', input: "'=SUM(A1)" }
		]
		const before = new Workbook(spreadsheet)
		const csv = sheetToCsv(spreadsheet, 's1', before, { locale: 'en-US' })
		expect(csv).toBe("\uFEFF'+45 12345678,'-5,'=SUM(A1)")
		const after = new Workbook(readCsv(csv, 'x', undefined, 'en-US').spreadsheet)
		for (let col = 0; col < 3; col++) expect(after.value('s1', 0, col)).toEqual(before.value('s1', 0, col))
	})

	test('UTF-16 files (Excel’s “Unicode text”) are read as UTF-16', () => {
		const le = new Uint8Array([0xff, 0xfe, 0xc6, 0x00, 0x09, 0x00, 0x31, 0x00])
		expect(importFile('tsv', 'x', le)).toEqual({ spreadsheet: readCsv('Æ\t1', 'x', '\t').spreadsheet, report: [] })
	})
})

describe('the sep= line, third review', () => {
	/** A one-column sheet exported on a Danish device and imported there again. */
	function oneColumn(cells: { input: string; format?: Spreadsheet['cells'][number]['format'] }[]) {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = cells.map((cell, row) => ({ sheet: 's1', cell: `A${row + 1}`, ...cell }))
		const before = new Workbook(spreadsheet)
		const csv = sheetToCsv(spreadsheet, 's1', before, { locale: 'da-DK' })
		const back = readCsv(csv, 'x', undefined, 'da-DK').spreadsheet
		return { csv, before, back, after: new Workbook(back) }
	}

	test('one column of date-times and text with commas comes back whole and the same', () => {
		const { csv, before, back, after } = oneColumn([{ input: '2026-12-10 13:45:00' }, { input: 'Hej, verden' }, { input: '1.5' }])
		expect(csv).toBe('\uFEFFsep=;\r\n10.12.2026, 13.45.00\r\nHej, verden\r\n1,5')
		expect(back.cells.every((cell) => cell.cell.startsWith('A'))).toBe(true)
		for (let row = 0; row < 3; row++) expect(after.value('s1', row, 0)).toEqual(before.value('s1', row, 0))
	})

	test('one column of Danish currency comes back whole, as the text it shows', () => {
		const { back } = oneColumn([{ input: '1234.5', format: { kind: 'currency', currency: 'DKK', decimals: 2 } }])
		expect(back.cells).toEqual([{ sheet: 's1', cell: 'A1', input: '1.234,50\u00a0kr.' }])
	})

	test('wider sheets carry no sep= line; English exports none either', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '1' },
			{ sheet: 's1', cell: 'B1', input: '2' }
		]
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'da-DK' })).toBe('\uFEFF1;2')
		spreadsheet.cells = [{ sheet: 's1', cell: 'A1', input: '1' }]
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })).toBe('\uFEFF1')
	})

	test('a sep= line decides the separator, whatever the device, and isn’t a row', () => {
		expect(inputs(readCsv('sep=,\r\n1;2,3\n', 'x', undefined, 'da-DK').spreadsheet)).toEqual({ A1: '1;2', B1: '3' })
		expect(inputs(readCsv('\uFEFFSEP=;\n1,5\n', 'x', undefined, 'en-US').spreadsheet)).toEqual({ A1: '1.5' })
	})

	test('without a sep= line, a quoted English number on a Danish device keeps its grouping comma', () => {
		const { spreadsheet } = readCsv('"1,234"\n"5,678"\n', 'x', undefined, 'da-DK')
		expect(new Workbook(spreadsheet).value('s1', 0, 0)).toBe(1234)
	})
})
