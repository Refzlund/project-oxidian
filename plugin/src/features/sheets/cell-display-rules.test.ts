/*
	──────────────────────────────
	   What a cell shows, by rule
	──────────────────────────────
	The owner's six rules, the same in notes, cells and drawings:

	  `=SUM(B4:B6)`              the result
	  `$test = SUM(B4:B6)`       the assignment as written; `$test` is set
	  `$test = SUM(B4:B6) =`     what is written, then the answer: `$test = SUM(B4:B6) = 6`
	  `{{$test}}`                the value of `$test`
	  `{{$test = SUM(B4:B6)}}`   the result; `$test` is set
	  `{{=SUM(B4:B6)}}`          the result

	Plus the rest of each rule: what the cell's VALUE is (which every reader uses), errors, `{{…}}`
	inside text, editing, and export.
*/

import { describe, expect, test } from 'bun:test'
import { shownText } from './display'
import { expressionAt, splitInput } from './engine/input'
import { adjustForStructure, functionAt } from './engine/refs'
import { valueOf, workbookWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { canPoint, coloredRanges, finishFormula, nameAtCaret } from './formula-editing'
import { readCsv, sheetToCsv } from './import-export-files'
import { parseRange } from './address'
import { cellAt } from './edit'
import { calculationOptionsError as optionsRefused } from '../variables/brace'
import { spreadsheetWith } from './engine/workbook-fixture'
import { fillRange } from './fill'
import { emptySpreadsheet, type Spreadsheet } from './model'
import { relocateReferences } from './relocate'
import { readXlsx } from './xlsx-read'
import { writeXlsx } from './xlsx-write'

/** The numbers the rules add up. */
const numbers = { B4: '1', B5: '2', B6: '3' }

/** What a cell of a workbook built from `cells` shows. */
function shows(cells: Record<string, string>, address: string) {
	const book = workbookWith({ ...numbers, ...cells })
	return shownText(cells[address], valueOf(book, address), undefined)
}

describe('the six rules', () => {
	test('`=SUM(B4:B6)` shows the result', () => {
		expect(shows({ A1: '=SUM(B4:B6)' }, 'A1')).toEqual({ text: '6', written: false })
		// A trailing ` =` on a plain formula changes nothing: it shows its result anyway.
		expect(shows({ A1: '=SUM(B4:B6) =' }, 'A1')).toEqual({ text: '6', written: false })
	})

	test('`$test = SUM(B4:B6)` shows what is written, and its value is the result', () => {
		for (const input of ['$test = SUM(B4:B6)', '$test =SUM(B4:B6)']) {
			expect(shows({ A1: input }, 'A1')).toEqual({ text: input, written: true })
			const book = workbookWith({ ...numbers, A1: input, C1: '=A1+1', C2: '=$test*2' })
			expect(valueOf(book, 'A1')).toBe(6)
			expect(valueOf(book, 'C1')).toBe(7)
			expect(valueOf(book, 'C2')).toBe(12)
			expect(book.namedCells().map(({ name, value }) => [name, value])).toEqual([['test', 6]])
		}
	})

	test('`$test = SUM(B4:B6) =` shows what is written with the answer after it', () => {
		expect(shows({ A1: '$test = SUM(B4:B6) =' }, 'A1')).toEqual({ text: '$test = SUM(B4:B6) =', answer: '6', written: true })
		const book = workbookWith({ ...numbers, A1: '$test = SUM(B4:B6) =', C1: '=$test+A1' })
		expect(valueOf(book, 'A1')).toBe(6)
		expect(valueOf(book, 'C1')).toBe(12)
		// The answer follows the cell's number format.
		expect(shownText('$test = SUM(B4:B6) =', 6, { kind: 'number', decimals: 2 }).answer).toBe('6.00')
		expect(shownText('$test = B4/4 =', 0.25, { kind: 'percent', decimals: 0 }).answer).toBe('25%')
	})

	test('`{{$test}}` shows the value of `$test`', () => {
		const book = workbookWith({ ...numbers, A1: '$test = SUM(B4:B6)', A2: '{{$test}}', A3: '=A2*10' })
		expect(valueOf(book, 'A2')).toBe(6)
		expect(shownText('{{$test}}', valueOf(book, 'A2'), undefined)).toEqual({ text: '6', written: false })
		expect(valueOf(book, 'A3')).toBe(60)
		// Not defined in the sheet: read from outside (the note around a block), as `$test` in a formula is.
		const outside = workbookWith({ A1: '{{$rate}}' }, { external: { variable: (name) => (name === 'rate' ? 0.25 : undefined), reference: () => null } })
		expect(valueOf(outside, 'A1')).toBe(0.25)
	})

	test('`{{$test = SUM(B4:B6)}}` shows the result and sets `$test`', () => {
		const book = workbookWith({ ...numbers, A1: '{{$test = SUM(B4:B6)}}', C1: '=$test+1', C2: '=A1*2' })
		expect(shownText('{{$test = SUM(B4:B6)}}', valueOf(book, 'A1'), undefined)).toEqual({ text: '6', written: false })
		expect(valueOf(book, 'C1')).toBe(7)
		expect(valueOf(book, 'C2')).toBe(12)
		expect(book.namedCells().map(({ name, value }) => [name, value])).toEqual([['test', 6]])
	})

	test('`{{=SUM(B4:B6)}}` shows the result and acts as a formula', () => {
		const book = workbookWith({ ...numbers, A1: '{{=SUM(B4:B6)}}', C1: '=A1+1', C2: '{{=B4%}}' })
		expect(valueOf(book, 'A1')).toBe(6)
		expect(valueOf(book, 'C1')).toBe(7)
		// The sheet's formula rules inside: `%` is percent.
		expect(valueOf(book, 'C2')).toBe(0.01)
		expect(shownText('{{=SUM(B4:B6)}}', 6, undefined)).toEqual({ text: '6', written: false })
		expect(book.namedCells()).toEqual([])
	})

	test('a trailing `=` inside `{{…}}` is dropped, as notes drop it; `>=` stays a comparison', () => {
		const book = workbookWith({ ...numbers, A1: '{{$y = SUM(B4:B6) =}}', A2: '{{=B4*2=}}', A3: '{{=B6>=}}' })
		expect(valueOf(book, 'A1')).toBe(6)
		expect(valueOf(book, 'A2')).toBe(2)
		expect(valueOf(book, 'A3')).toMatchObject({ error: '#ERROR!' })
		// What is left of the expression is what notes' `classifyBrace` keeps.
		const kept = (input: string) => {
			const shape = splitInput(input)
			return shape.kind === 'formula' ? input.slice(shape.start, shape.end) : null
		}
		expect(kept('{{=B6>=}}')).toBe('B6>=')
		expect(kept('{{=B6<=}}')).toBe('B6<=')
		expect(kept('{{=B6 =}}')).toBe('B6 ')
	})

		test('a name shaped like a cell names nothing: `{{$A1 = 5}}` is text, as `$A1 = 5` is', () => {
		expect(splitInput('{{$A1 = 5}}').kind).toBe('literal')
		expect(splitInput('a {{$A1 = 5}} b').kind).toBe('literal')
		const book = workbookWith({ A1: '{{$A1 = 5}}', A2: 'a {{$B2 = 5}} {{=1}}' })
		expect(valueOf(book, 'A1')).toBe('{{$A1 = 5}}')
		expect(valueOf(book, 'A2')).toBe('a {{$B2 = 5}} 1')
		expect(book.namedCells()).toEqual([])
	})

	test('a `|` in a calculation is refused: `#ERROR!` with the reason, and nothing is named', () => {
		const book = workbookWith({ A1: '{{$x = 3|0.00}}', A2: 'q {{$y = 2|x}}', A3: '{{=1|2}}', A4: '{{="a|b"}}', C1: '=$x', C2: '=$y' })
		for (const cell of ['A1', 'A2', 'A3']) expect(valueOf(book, cell)).toEqual({ error: '#ERROR!', message: optionsRefused })
		// A `|` in a string is no option.
		expect(valueOf(book, 'A4')).toBe('a|b')
		expect(book.namedCells()).toEqual([])
		expect(valueOf(book, 'C1')).toMatchObject({ error: '#NAME?' })
		expect(valueOf(book, 'C2')).toMatchObject({ error: '#NAME?' })
	})

	test('`=$test = 5` stays a comparison, not an assignment', () => {
		const book = workbookWith({ A1: '$test = 5', A2: '=$test = 5' })
		expect(valueOf(book, 'A2')).toBe(true)
		expect(book.namedCells().map(({ name }) => name)).toEqual(['test'])
	})
})

describe('what is shown as written', () => {
	test('emphasis round the input is its look, not part of the text; an escaped `\\$` shows as `$`', () => {
		expect(shownText('**$test = SUM(B4:B6)**', 6, undefined)).toEqual({ text: '$test = SUM(B4:B6)', written: true })
		expect(shownText('\\$test = SUM(B4:B6)', 6, undefined)).toEqual({ text: '$test = SUM(B4:B6)', written: true })
		expect(shownText('*$test = SUM(B4:B6) =*', 6, undefined)).toEqual({ text: '$test = SUM(B4:B6) =', answer: '6', written: true })
	})

	test('an error: what is written stays, the error is its value (the corner mark); after ` =` its code is the answer', () => {
		const book = workbookWith({ A1: '$bad = 1/0', A2: '$worse = 1/0 =' })
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#DIV/0!' })
		expect(shownText('$bad = 1/0', valueOf(book, 'A1'), undefined)).toEqual({ text: '$bad = 1/0', written: true })
		expect(shownText('$worse = 1/0 =', valueOf(book, 'A2'), undefined)).toEqual({ text: '$worse = 1/0 =', answer: '#DIV/0!', written: true })
	})

	test('a name shaped like a cell (`$A1 = 5`) is text, shown as typed', () => {
		expect(splitInput('$A1 = 5').kind).toBe('literal')
		expect(shownText('$A1 = 5', '$A1 = 5', undefined)).toEqual({ text: '$A1 = 5', written: false })
	})
})

describe('`{{…}}` inside a cell’s text', () => {
	test('each `{{=…}}`, `{{$x}}` and `{{$x = …}}` shows its value in the text, joined as `&` joins', () => {
		const book = workbookWith({ ...numbers, A1: '$test = SUM(B4:B6)', A2: 'Total: {{=SUM(B4:B6)}} of {{$test}} ({{=B4/B6}})', A3: '{{=B4>0}} and {{=B99}}.' })
		expect(valueOf(book, 'A2')).toBe('Total: 6 of 6 (0.333333333333333)')
		expect(valueOf(book, 'A3')).toBe('TRUE and .')
	})

	test('a `{{$x = …}}` inside text sets `$x` to its own value, not the text’s', () => {
		const book = workbookWith({ ...numbers, A1: 'Sum: {{$sum = SUM(B4:B6)}}!', C1: '=$sum*2' })
		expect(valueOf(book, 'A1')).toBe('Sum: 6!')
		expect(valueOf(book, 'C1')).toBe(12)
		expect(book.namedCells().map(({ name, value }) => [name, value])).toEqual([['sum', 6]])
		// Changing what it reads updates it and its readers.
		book.setInput('s1', 'B4', '11')
		expect(valueOf(book, 'A1')).toBe('Sum: 16!')
		expect(valueOf(book, 'C1')).toBe(32)
	})

	test('an error in any part is the cell’s value, as `="a"&1/0` is; the name still gets its own value', () => {
		const book = workbookWith({ A1: 'x {{=1/0}} {{$ok = 2}}', A2: 'y {{=SUM(}}', C1: '=$ok' })
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#DIV/0!' })
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#ERROR!' })
		expect(valueOf(book, 'C1')).toBe(2)
	})

	test('one name per cell: only the first `{{$x = …}}` in it sets its name; a later one just shows its value', () => {
		const book = workbookWith({ A1: '{{$a = 1}} and {{$b = 2}}', C1: '=$a', C2: '=$b' })
		expect(valueOf(book, 'A1')).toBe('1 and 2')
		expect(valueOf(book, 'C1')).toBe(1)
		expect(valueOf(book, 'C2')).toMatchObject({ error: '#NAME?' })
	})

	test('a `$x` after the `{{$x = …}}` in the same cell reads that value, as later text in a note does', () => {
		const book = workbookWith({ A1: 'a {{$x = 1}} b {{$x}}', A2: 'c {{$z}} {{$z = B1}}', B1: '2', C1: '=$x' })
		expect(valueOf(book, 'A1')).toBe('a 1 b 1')
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#NAME?', message: '$z is read before it is set in this cell.' })
		// Still so when calculated again (an earlier calculation's value is no answer).
		book.setInput('s1', 'B1', '3')
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#NAME?' })
		book.setInput('s1', 'A1', 'a {{$x = 5}} b {{=$x*2}}')
		expect(valueOf(book, 'A1')).toBe('a 5 b 10')
		expect(valueOf(book, 'C1')).toBe(5)
	})

	test('the fill handle copies text with `{{=…}}` as a formula, references following, never counting on it', () => {
		const next = fillRange(spreadsheetWith({ A1: 'Day {{=B1}} 1', B1: '5' }), 's1', parseRange('A1')!, parseRange('A1:A3')!)
		expect(['A2', 'A3'].map((address) => cellAt(next, 's1', parseRange(address)!.start)?.input)).toEqual(['Day {{=B2}} 1', 'Day {{=B3}} 1'])
	})

	test('a range shows its top-left value and never spills', () => {
		const book = workbookWith({ ...numbers, A1: 'first {{=B4:B6}}' })
		expect(valueOf(book, 'A1')).toBe('first 1')
		expect(valueOf(book, 'A2')).toBeNull()
	})

	test('a `{{…}}` naming another note, or with options, stays text (notes render it); a leading `\'` keeps it all text', () => {
		expect(splitInput('See {{Budget:A1}}').kind).toBe('literal')
		// Another note's variable too, whole or in text: notes show it.
		expect(splitInput('{{Budget$total}}').kind).toBe('literal')
		expect(splitInput('Sum {{Budget$total}}').kind).toBe('literal')
		expect(splitInput('{{$x|0.00}}').kind).toBe('literal')
		expect(splitInput("'{{=1+1}}").kind).toBe('literal')
		const book = workbookWith({ A1: "'{{=1+1}}", A2: 'See {{Budget:A1}} and {{=1+1}}' })
		expect(valueOf(book, 'A1')).toBe('{{=1+1}}')
		expect(valueOf(book, 'A2')).toBe('See {{Budget:A1}} and 2')
	})

	test('references in it follow inserted rows and moved cells, as a formula’s do', () => {
		const insertRow = { sheet: 'Sheet 1', axis: 'row' as const, at: 2, count: 1 }
		expect(adjustForStructure('Total: {{=SUM(B4:B6)}} / {{$t = B1}}', insertRow, 'Sheet 1')).toBe('Total: {{=SUM(B5:B7)}} / {{$t = B1}}')
		expect(adjustForStructure('{{=SUM(B4:B6)}}', insertRow, 'Sheet 1')).toBe('{{=SUM(B5:B7)}}')
		// Text outside the `{{…}}` is never read as references.
		expect(adjustForStructure('B4 is {{=B4}}', insertRow, 'Sheet 1')).toBe('B4 is {{=B5}}')
		const move = { fromSheet: 'Sheet 1', range: { start: { row: 3, col: 1 }, end: { row: 3, col: 1 } }, toSheet: 'Sheet 1', dRow: 6, dCol: 2 }
		expect(relocateReferences('see {{=B4*2}}', 'Sheet 1', move)).toBe('see {{=D10*2}}')
	})
})

describe('editing: hints, autocomplete and pointing inside `{{=` and `{{$x =`', () => {
	test('a function name typed inside an open or closed `{{=` is completed, and its arguments hinted', () => {
		expect(nameAtCaret('Total: {{=SU', 12)).toEqual({ prefix: 'SU', start: 10 })
		expect(nameAtCaret('{{$x = ro', 9)).toEqual({ prefix: 'ro', start: 7 })
		expect(nameAtCaret('Total SU', 8)).toBeNull()
		expect(nameAtCaret('{{Budget:SU', 11)).toBeNull()
		expect(functionAt('Total: {{=ROUND(A1, ', 20)).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(functionAt('a {{=SUM(A1)}} b ', 16)).toBeNull()
		expect(functionAt('a {{=ROUND(A1, 2)}} b', 15)).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(expressionAt('a {{=SUM(A1)}} b', 9)).toEqual({ start: 5, end: 12 })
	})

	test('clicking a cell picks it into an open `{{=…(`; references in it are coloured', () => {
		expect(canPoint('Total: {{=SUM(', 14)).toBe(true)
		expect(canPoint('Total: {{=SUM(B4', 16)).toBe(false)
		expect(canPoint('Total: ', 7)).toBe(false)
		expect(coloredRanges('x {{=B4+C1}} y').map((ref) => ref.color)).toEqual(['blue', 'red'])
	})

	test('a finished template is tidied as a formula is; a whole-cell one gets its brackets closed', () => {
		expect(finishFormula('Total: {{=sum(b4:b6)}}')).toBe('Total: {{=SUM(B4:B6)}}')
		expect(finishFormula('{{=sum(b4:b6}}')).toBe('{{=SUM(B4:B6)}}')
	})
})

describe('export and import', () => {
	/** A sheet holding each rule. */
	function ruleSheet(): Spreadsheet {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = Object.entries({
			...numbers,
			A1: '=SUM(B4:B6)',
			A2: '$test = SUM(B4:B6)',
			A3: '$asks = SUM(B4:B6) =',
			A4: '{{$test}}',
			A5: '{{$set = SUM(B4:B6)}}',
			A6: '{{=SUM(B4:B6)}}',
			A7: 'Total: {{=SUM(B4:B6)}}'
		}).map(([cell, input]) => ({ sheet: 's1', cell, input }))
		return spreadsheet
	}

	test('XLSX: formulas go out as formulas (named ones too, `{{…}}` and all); `{{$x}}` and text with `{{=…}}` as their values', () => {
		const spreadsheet = ruleSheet()
		const written = writeXlsx(spreadsheet, new Workbook(spreadsheet))
		expect(written.report).toEqual([
			'“Sheet 1”: 2 formulas Excel can’t calculate went in as their values (A4, A7).',
			'“Sheet 1”: named cells ($name =…) are plain formulas in Excel.'
		])
		const back = new Map(readXlsx(written.bytes).spreadsheet.cells.map((cell) => [cell.cell, cell.input]))
		expect(Object.fromEntries(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'].map((cell) => [cell, back.get(cell)]))).toEqual({
			A1: '=SUM(B4:B6)',
			// (A named cell's expression goes out as written after its `=`, spaces and all, as before.)
			A2: '= SUM(B4:B6)',
			A3: '= SUM(B4:B6) ',
			A4: '6',
			A5: '= SUM(B4:B6)',
			A6: '=SUM(B4:B6)',
			A7: 'Total: 6'
		})
	})

	test('CSV: every cell exports its value, as now; the values come back', () => {
		const spreadsheet = ruleSheet()
		const csv = sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })
		expect(csv.slice(1).split('\r\n').map((line) => line.split(',')[0])).toEqual(['6', '6', '6', '6', '6', '6', 'Total: 6'])
		const back = new Workbook(readCsv(csv.slice(1), 'x').spreadsheet)
		expect([0, 1, 2, 3, 4, 5, 6].map((row) => back.value('s1', row, 0))).toEqual([6, 6, 6, 6, 6, 6, 'Total: 6'])
	})

	test('CSV: a field holding `{{=…}}` or `{{$x = …}}` imports as that text, as a `=…` field does', () => {
		const { spreadsheet } = readCsv('Total: {{=1+1}},{{$x = 2}}\n', 'x')
		const workbook = new Workbook(spreadsheet)
		expect(workbook.value('s1', 0, 0)).toBe('Total: {{=1+1}}')
		expect(workbook.value('s1', 0, 1)).toBe('{{$x = 2}}')
		expect(workbook.namedCells()).toEqual([])
	})
})

describe('a calculation ending in `=` answers, as in a note (mutant: `$x =` read as an empty assignment, or the note rule not asked)', () => {
	const book = workbookWith({ B1: '$test = SUM(B4:B6) =', B4: '1', B5: '2', B6: '4', B8: '$test =', B9: '$test + 2 =', B10: 'Total: 2 * 3 =', B11: '=B9*10' })

	test('`$test =` and `$test + 2 =` show what is written with the answer after it', () => {
		expect(valueOf(book, 'B8')).toBe(7)
		expect(valueOf(book, 'B9')).toBe(9)
		expect(shownText('$test =', 7, undefined)).toEqual({ text: '$test =', answer: '7', written: true })
		expect(shownText('$test + 2 =', 9, undefined)).toEqual({ text: '$test + 2 =', answer: '9', written: true })
	})

	test('text before the maths stays text, and other cells read the answer', () => {
		expect(valueOf(book, 'B10')).toBe(6)
		expect(splitInput('Total: 2 * 3 =')).toMatchObject({ kind: 'formula', query: true, asks: true })
		expect(valueOf(book, 'B11')).toBe(90)
	})

	test('present/absent: text with no maths before its `=`, a kept-as-text cell and an assignment are not asked', () => {
		expect(splitInput('Total =').kind).toBe('literal')
		expect(splitInput("'2 + 2 =").kind).toBe('literal')
		expect(splitInput('$test = 5')).toMatchObject({ kind: 'formula', name: 'test' })
		expect(splitInput('$test =')).not.toHaveProperty('name')
	})
})
