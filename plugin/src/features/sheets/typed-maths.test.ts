/*
	Typed maths in a spreadsheet: a cell whose whole input is one `$…$` formula is the number it works out
	to (`engine/typed-maths.ts`), shown as the formula (`display.ts`'s `shownValue`). These follow the cell
	through what reads its value (formulas, ISTEXT, sorting, filters, xlsx) and what reads its shown text
	(CSV, the values section), and check that formulas turning text into a number never read it.
*/

import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { drawnAsMarkdown, effectiveFormat, shownText, shownValue, typedMaths } from './display'
import { cellAt } from './edit'
import { splitInput } from './engine/input'
import { valueOf, workbookWith, spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { columnValues, createFilter, filterHiddenRows, setColumnFilter, type FilterReader } from './filter'
import { readCsv, sheetToCsv } from './import-export-files'
import type { Spreadsheet } from './model'
import { displayText } from './note-values'
import { sortRange } from './sort'
import { readXlsx } from './xlsx-read'
import { textInput } from './xlsx-input'
import { writeXlsx } from './xlsx-write'

const range = (text: string) => parseRange(text)!

/** A cell's input, by address, on the first sheet. */
const inputAt = (spreadsheet: Spreadsheet, address: string) => cellAt(spreadsheet, 's1', range(address).start)?.input

/** How the filter reads a spreadsheet's cells, through a workbook. */
function reader(spreadsheet: Spreadsheet): FilterReader {
	const workbook = new Workbook(spreadsheet)
	const shown = displayText(spreadsheet, workbook)
	return { value: (r, c) => workbook.value('s1', r, c), shown: (r, c) => shown('s1', r, c) }
}

describe('typed maths is its number to formulas', () => {
	test('=A1*2 is 1 when A1 is $\\frac12$, and the cell is a number to ISNUMBER and ISTEXT', () => {
		const book = workbookWith({ A1: '$\\frac12$', B1: '=A1*2', C1: '=ISNUMBER(A1)', D1: '=ISTEXT(A1)' })
		expect(valueOf(book, 'A1')).toBe(0.5)
		expect(valueOf(book, 'B1')).toBe(1)
		expect(valueOf(book, 'C1')).toBe(true)
		expect(valueOf(book, 'D1')).toBe(false)
	})

	test('emphasis round it still leaves its number', () => {
		const book = workbookWith({ A1: '**$\\frac12$**', B1: '=A1*2' })
		expect(valueOf(book, 'B1')).toBe(1)
	})

	test('maths naming an unknown variable stays text, so arithmetic on it is #VALUE!', () => {
		const book = workbookWith({ A1: '$x$', B1: '=A1*2', C1: '=ISTEXT(A1)', D1: '=ISNUMBER(A1)' })
		expect(valueOf(book, 'A1')).toBe('$x$')
		expect(valueOf(book, 'B1')).toMatchObject({ error: '#VALUE!' })
		expect(valueOf(book, 'C1')).toBe(true)
		expect(valueOf(book, 'D1')).toBe(false)
	})

	test('a price is untouched: an amount with its currency, and prices in a sentence are text', () => {
		const book = workbookWith({ A1: '$5', B1: '=A1*2', A2: 'from $5 to $6' })
		expect(valueOf(book, 'A1')).toBe(5)
		expect(valueOf(book, 'B1')).toBe(10)
		expect(valueOf(book, 'A2')).toBe('from $5 to $6')
		expect(shownText('$5', 5, { kind: 'currency', currency: 'USD', decimals: 2 }).text).toBe('$5.00')
	})
})

describe('formulas read text as Google Sheets does, never as typed maths', () => {
	test('VALUE, text in arithmetic and SPLIT give what Sheets gives', () => {
		const book = workbookWith({
			A1: '=VALUE("$\\frac12$")',
			A2: '="$\\frac12$"*2',
			A3: '=N("$\\frac12$")',
			A4: '=SPLIT("$\\frac12$;3", ";")',
			B1: "'$\\frac12$",
			B2: '=B1*2',
			B3: '=VALUE(B1)'
		})
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#VALUE!' })
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#VALUE!' })
		expect(valueOf(book, 'A3')).toBe(0)
		expect([valueOf(book, 'A4'), valueOf(book, 'B4')]).toEqual(['$\\frac12$', 3])
		// A cell kept as text by its quote is text to every formula.
		expect(valueOf(book, 'B2')).toMatchObject({ error: '#VALUE!' })
		expect(valueOf(book, 'B3')).toMatchObject({ error: '#VALUE!' })
	})

	test('a criterion of that text matches the text, not the number', () => {
		const book = workbookWith({
			A1: '$\\frac12$',
			A2: "'$\\frac12$",
			A3: '0.5',
			B1: '=COUNTIF(A1:A3, "$\\frac12$")',
			B2: '=COUNTIF(A1:A3, 0.5)',
			B3: '=SUMIF(A1:A3, ">0.4")'
		})
		expect(valueOf(book, 'B1')).toBe(1)
		expect(valueOf(book, 'B2')).toBe(2)
		expect(valueOf(book, 'B3')).toBe(1)
	})
})

describe('an equation typed as maths is no named cell', () => {
	/** Whether the grid draws a cell as Markdown, as `grid-view.svelte.ts` decides it from the cell's value and shown text. */
	function drawn(cells: Record<string, string>, address: string): { text: string; markdown: boolean } {
		const spreadsheet = spreadsheetWith(cells)
		const book = new Workbook(spreadsheet)
		const at = range(address).start
		const cellOf = (row: number, col: number) => cellAt(spreadsheet, 's1', { row, col })
		const value = book.value('s1', at.row, at.col)
		const shown = shownText(cellOf(at.row, at.col)?.input, value, effectiveFormat(cellOf(at.row, at.col), cellOf))
		return { text: shown.text, markdown: drawnAsMarkdown(cellOf(at.row, at.col)?.input, value, shown) }
	}

	test('$E = mc^2$, as the maths field writes it, is text drawn as maths', () => {
		expect(splitInput('$E = mc^2$').kind).toBe('literal')
		expect(splitInput('**$y=mx+b$**').kind).toBe('literal')
		expect(splitInput(' $x = 2y$ ').kind).toBe('literal')
		expect(drawn({ A1: '$E = mc^2$' }, 'A1')).toEqual({ text: '$E = mc^2$', markdown: true })
		// Typed maths with a number is drawn as maths too.
		expect(drawn({ A1: '$\\frac12$' }, 'A1')).toEqual({ text: '$\\frac12$', markdown: true })
	})

	test('so it defines no name: another cell may name x', () => {
		const book = workbookWith({ A1: '$x = 2y$', C1: '$x = 3', B1: '=$x*2' })
		expect(valueOf(book, 'A1')).toBe('$x = 2y$')
		expect(valueOf(book, 'C1')).toBe(3)
		expect(valueOf(book, 'B1')).toBe(6)
	})

	test('a named cell stays named, a note\'s maths up to `=$` included, and draws what is written', () => {
		expect(splitInput('$x = 3')).toMatchObject({ kind: 'formula', name: 'x' })
		expect(splitInput('$a =$b+1')).toMatchObject({ kind: 'formula', name: 'a' })
		expect(splitInput('$total =SUM(A1:A2)*$rate')).toMatchObject({ kind: 'formula', name: 'total' })
		expect(drawn({ A1: '$x = 3' }, 'A1')).toEqual({ text: '$x = 3', markdown: false })
		// Its written input is never Markdown, though a note would read maths in it (`$a =$`) and its value is text.
		expect(drawn({ A1: '$a =$b&"x"', B1: '$b ="y"' }, 'A1')).toEqual({ text: '$a =$b&"x"', markdown: false })
	})
})

describe('typed maths shows as written', () => {
	test('the cell shows the formula, not its number; other cells show their value', () => {
		expect(shownText('$\\frac12$', 0.5, undefined)).toEqual({ text: '$\\frac12$', written: false })
		expect(shownText('**$\\frac12$**', 0.5, undefined)).toEqual({ text: '$\\frac12$', written: false })
		// A number format the cell has doesn't change what it shows.
		expect(shownValue('$\\frac12$', 0.5, { kind: 'percent', decimals: 0 })).toEqual({ text: '$\\frac12$' })
		expect(shownValue('0.5', 0.5, { kind: 'percent', decimals: 0 })).toEqual({ text: '50%' })
		// Maths that stays text shows as it always did, through a text format too.
		expect(shownValue('$x$', '$x$', undefined)).toEqual({ text: '$x$' })
		expect(shownValue('$x$', '$x$', { kind: 'custom', code: '"Value: "@' })).toEqual({ text: 'Value: $x$' })
	})

	test('typedMaths: only an input that is wholly one formula, not a quoted one or a formula cell', () => {
		expect(typedMaths('$\\frac12$')).toBe('$\\frac12$')
		expect(typedMaths(' $$x$$ ')).toBe('$$x$$')
		expect(typedMaths('__$x$__')).toBe('$x$')
		expect(typedMaths("'$\\frac12$")).toBeNull()
		expect(typedMaths('=1/2')).toBeNull()
		// (A cell worked out from `{{…}}`, whose text a note would also read as one formula.)
		expect(typedMaths('${{=1+1}}$')).toBeNull()
		expect(typedMaths('$5')).toBeNull()
		expect(typedMaths('$a$ and $b$')).toBeNull()
		expect(typedMaths(undefined)).toBeNull()
	})

	test('CSV writes the formula as shown, and its number with raw values', () => {
		const spreadsheet = spreadsheetWith({ A1: '$\\frac12$', B1: '=A1*2' })
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })).toBe('\uFEFF$\\frac12$,1')
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { raw: true, locale: 'en-US' })).toBe('\uFEFF0.5,1')
	})

	test('the values section writes the formula, so the note shows it as maths', () => {
		const spreadsheet = spreadsheetWith({ A1: '$\\frac12$', A2: '$x$' })
		const shown = displayText(spreadsheet, new Workbook(spreadsheet))
		expect([shown('s1', 0, 0), shown('s1', 1, 0)]).toEqual(['$\\frac12$', '$x$'])
	})

	test('xlsx writes its number, so Excel formulas reading it still calculate', () => {
		const spreadsheet = spreadsheetWith({ A1: '$\\frac12$', B1: '=A1*2' })
		const back = readXlsx(writeXlsx(spreadsheet, new Workbook(spreadsheet)).bytes).spreadsheet
		expect(inputAt(back, 'A1')).toBe('0.5')
		expect(inputAt(back, 'B1')).toBe('=A1*2')
	})

	test('an xlsx text cell holding a formula comes in as text; a CSV field as typed maths', () => {
		expect(textInput('$\\frac12$')).toBe("'$\\frac12$")
		expect(textInput('$x$')).toBe('$x$')
		const csv = readCsv('$\\frac12$,=A1*2', 'Shares', ',', 'en-US').spreadsheet
		expect(inputAt(csv, 'A1')).toBe('$\\frac12$')
		expect(valueOf(new Workbook(csv), 'A1')).toBe(0.5)
	})
})

describe('sorting and filters take typed maths as its number', () => {
	test('a column sorts by the numbers, the formula moving with its row', () => {
		const spreadsheet = spreadsheetWith({ A1: '1', A2: '$\\frac12$', A3: '0.25', A4: '$x$' })
		const book = new Workbook(spreadsheet)
		const sorted = sortRange(spreadsheet, 's1', range('A1:A4'), [{ col: 0 }], false, (row, col) => book.value('s1', row, col))
		// (Numbers before text, as in Sheets.)
		expect(['A1', 'A2', 'A3', 'A4'].map((address) => inputAt(sorted, address))).toEqual(['0.25', '$\\frac12$', '1', '$x$'])
	})

	test('a number condition compares its number; the value list shows the formula, in number order', () => {
		const base = createFilter(spreadsheetWith({ A1: 'Share', A2: '$\\frac12$', A3: '0.25', A4: '1' }), 's1', range('A1:A4'))
		const filtered = setColumnFilter(base, 's1', 0, { condition: { op: 'gt', value: '0.4' } })
		expect([...filterHiddenRows(filtered.sheets[0], reader(filtered))]).toEqual([2])
		expect(columnValues(base.sheets[0], 0, reader(base)).map((value) => value.text)).toEqual(['0.25', '$\\frac12$', '1'])
	})

	test('a condition typed as maths in the filter is read as its number', () => {
		const base = createFilter(spreadsheetWith({ A1: 'Share', A2: '0.75', A3: '0.25', A4: '$\\frac12$' }), 's1', range('A1:A4'))
		const above = setColumnFilter(base, 's1', 0, { condition: { op: 'gt', value: '$\\frac13$' } })
		expect([...filterHiddenRows(above.sheets[0], reader(above))]).toEqual([2])
		const equal = setColumnFilter(base, 's1', 0, { condition: { op: 'equals', value: ' $\\frac12$ ' } })
		expect([...filterHiddenRows(equal.sheets[0], reader(equal))].sort()).toEqual([1, 2])
	})
})
