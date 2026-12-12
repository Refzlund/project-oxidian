/*
	Every rich kind through every place a value goes: note display, cell display, sort, filter, stats,
	charts, Sheets function arguments, xlsx, csv, equality and comparison. One table says what each
	place must make of each kind (design §1.3–1.5 and §2 "Export"), so a kind added later shows up as a
	missing row rather than as a silent `[object Object]` somewhere.
*/

import { describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { chartTable } from '../sheets/sheet-charts'
import { horizontalAlign } from '../sheets/display'
import { compareValues, sameValue, toNumber, toText } from '../sheets/engine/values'
import { Workbook } from '../sheets/engine/workbook'
import { columnValues, conditionMatches, type FilterReader } from '../sheets/filter'
import { sheetToCsv } from '../sheets/import-export-files'
import { emptySpreadsheet, isCellError, type CellValue, type Spreadsheet } from '../sheets/model'
import { sortRange } from '../sheets/sort'
import { columnStats, selectionStats } from '../sheets/stats'
import { writeXlsx } from '../sheets/xlsx-write'
import { formatValue, storedValue } from '../variables/expression'
import { revive, complex, dateValue, exact, expression, interval, quantity, richKinds, solutions, type Rich } from './value'
import { shownInCell } from './value-text'

/** What each place makes of one value. */
interface Row {
	value: Rich
	/** `formatValue`: note answers, references, drawing text. */
	note: string
	/** What a cell in automatic format shows (en-US). */
	cell: string
	/** Which way the cell lines it up. */
	align: 'left' | 'right'
	/** The number charts, stats, sort and filter read; null for a gap (sorts as text). */
	number: number | null
	/** What a Sheets function argument reads: a number, or the error code. */
	argument: number | string
	/** What `variables` saves. */
	saved: unknown
	/** What `&` joins: the exact text. */
	joined: string
}

const x = { type: 'symbol', name: 'x' } as const

/** One value of each kind, plus the big-integer and angle cases that take their own branch. */
const rows: Record<string, Row> = {
	exact: { value: exact(1n, 3n), note: '1/3', cell: '1/3', align: 'right', number: 1 / 3, argument: 1 / 3, saved: 0.333333333333, joined: '1/3' },
	bigInteger: {
		value: exact(2n ** 100n),
		note: '1267650600228229401496703205376',
		cell: '1267650600228229401496703205376',
		align: 'right',
		number: 2 ** 100,
		argument: 2 ** 100,
		saved: 1.26765060023e30,
		joined: '1267650600228229401496703205376'
	},
	complex: { value: complex(3, 4), note: '3 + 4i', cell: '3+4i', align: 'left', number: null, argument: '#VALUE!', saved: '3+4i', joined: '3+4i' },
	quantity: { value: quantity(5, 'km'), note: '5 km', cell: '5 km', align: 'right', number: 5, argument: '#VALUE!', saved: 5, joined: '5 km' },
	angle: { value: quantity(30, '°'), note: '30°', cell: '30°', align: 'right', number: 30, argument: Math.PI / 6, saved: 30, joined: '30°' },
	date: { value: dateValue(46380, 'date'), note: '2026-12-24', cell: '12/24/2026', align: 'right', number: 46380, argument: 46380, saved: '2026-12-24', joined: '2026-12-24' },
	expression: {
		value: expression({ type: 'binary', op: '+', left: { type: 'binary', op: '^', left: x, right: { type: 'value', value: 2 } }, right: { type: 'value', value: 1 } }),
		note: '$x^2 + 1',
		cell: '$x^2 + 1',
		align: 'left',
		number: null,
		argument: '#VALUE!',
		saved: '$x^2 + 1',
		joined: '$x^2 + 1'
	},
	solutions: { value: solutions([-7, 7]), note: '-7, 7', cell: '-7, 7', align: 'left', number: null, argument: '#VALUE!', saved: [-7, 7], joined: '{-7, 7}' },
	interval: { value: interval(-2, 2), note: 'INTERVAL(-2, 2)', cell: 'INTERVAL(-2, 2)', align: 'left', number: null, argument: '#VALUE!', saved: 'INTERVAL(-2, 2)', joined: 'INTERVAL(-2, 2)' }
}

const names = Object.keys(rows)
const all = names.map((name) => rows[name].value)

test('the table covers every rich kind', () => {
	expect(new Set(all.map((value) => value.kind))).toEqual(new Set(richKinds))
})

describe.each(names)('%s', (name) => {
	const row = rows[name]

	test('note display, and what is saved in `variables`', () => {
		expect(formatValue(row.value)).toBe(row.note)
		expect(storedValue(row.value)).toEqual(row.saved)
	})

	test('cell display and alignment', () => {
		expect(shownInCell(row.value, undefined, 'en-US').text).toBe(row.cell)
		expect(horizontalAlign(undefined, row.value)).toBe(row.align)
	})

	test('a Sheets function argument, and `&`', () => {
		const read = toNumber(row.value, 'SIN', 1)
		expect<number | string>(isCellError(read) ? read.error : read).toBe(row.argument)
		expect(toText(row.value)).toBe(row.joined)
	})

	test('charts and stats read its number, or leave a gap', () => {
		expect(chartTable([[row.value]]).rows[0][0]).toBe(row.number)
		expect(selectionStats([row.value, 1]).count).toBe(row.number === null ? 1 : 2)
		expect(columnStats([{ value: row.value, shown: row.cell }]).numbers).toBe(row.number === null ? 0 : 1)
	})

	test('a filter compares its number, else its text', () => {
		const shown = row.cell
		expect(conditionMatches({ op: 'gte', value: '0' }, row.value, shown)).toBe(row.number !== null)
		expect(conditionMatches({ op: 'contains', value: row.cell.slice(0, 3) }, row.value, shown)).toBe(true)
		expect(conditionMatches({ op: 'not-empty' }, row.value, shown)).toBe(true)
	})

	test('equality: the same value after a worker round trip, and nothing else', () => {
		expect(sameValue(row.value, revive(structuredClone(row.value)) as Rich)).toBe(true)
		for (const other of all) if (other !== row.value) expect(sameValue(row.value, other)).toBe(false)
		expect(compareValues(row.value, row.value)).toBe(0)
	})

	test('a cell formula reading it through a variable holds the same value; a list of solutions spills, one a cell', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [{ sheet: 's1', cell: 'A1', input: '=$v' }]
		const workbook = new Workbook(spreadsheet, { variable: () => row.value, reference: () => null })
		const cells = row.value.kind === 'solutions' ? row.value.items : [row.value]
		cells.forEach((value, at) => expect(sameValue(workbook.value('s1', at, 0), value)).toBe(true))
	})
})

describe('a column holding every kind', () => {
	/** The kinds in column A, one per row, plus a plain number and a text. Each cell reads `$itemN` (not `$v1`, which is a cell). */
	const column: CellValue[] = [...all, 0.5, 'b']
	const spreadsheet = (): Spreadsheet => {
		const sheet = emptySpreadsheet()
		sheet.cells = column.map((_, row) => ({ sheet: 's1', cell: `A${row + 1}`, input: `=$item${row}` }))
		return sheet
	}
	const valueAt = (row: number) => column[row] ?? null
	const values = {
		value: (_sheet: string, row: number) => valueAt(row),
		spillSource: () => null,
		usedRange: () => ({ start: { row: 0, col: 0 }, end: { row: column.length - 1, col: 0 } })
	}

	test('sorts numbers by amount (exact, quantities, dates among them), then text by text', () => {
		const sorted = sortRange(spreadsheet(), 's1', { start: { row: 0, col: 0 }, end: { row: column.length - 1, col: 0 } }, [{ col: 0 }], false, (row) => valueAt(row))
		const order = [...sorted.cells].sort((a, b) => Number(a.cell.slice(1)) - Number(b.cell.slice(1))).map((cell) => column[Number(cell.input!.slice('=$item'.length))])
		expect(order).toEqual([
			rows.exact.value,
			0.5,
			rows.quantity.value,
			rows.angle.value,
			rows.date.value,
			rows.bigInteger.value,
			rows.expression.value,
			rows.complex.value,
			'b',
			rows.interval.value,
			rows.solutions.value
		])
	})

	test('lists filter values numbers first', () => {
		const sheet = { sheet: 's1', name: 'Sheet 1', order: 0, filter: { range: `A1:A${column.length}`, columns: {} } }
		const read: FilterReader = { value: (row) => valueAt(row), shown: (row) => shownInCell(valueAt(row), undefined, 'en-US').text }
		const listed = columnValues(sheet, 0, read).map((entry) => entry.text)
		expect(listed.slice(0, 5)).toEqual(['0.5', '5 km', '30°', '12/24/2026', '1267650600228229401496703205376'])
	})

	test('exports to csv as shown, and raw as the plain number or the exact text', () => {
		const shown = sheetToCsv(spreadsheet(), 's1', values, { locale: 'en-US' }).replace('﻿', '').split('\r\n')
		expect(shown.slice(0, all.length)).toEqual(['1/3', '1267650600228229401496703205376', '3+4i', '5 km', '30°', '12/24/2026', '$x^2 + 1', `"'-7, 7"`, '"INTERVAL(-2, 2)"'])
		const raw = sheetToCsv(spreadsheet(), 's1', values, { raw: true }).replace('﻿', '').split('\r\n')
		expect(raw.slice(0, all.length)).toEqual(['0.3333333333', '1267650600228229401496703205376', '3+4i', '5', '30', '46380', '$x^2 + 1', '"{-7, 7}"', '"INTERVAL(-2, 2)"'])
	})

	test('exports to xlsx: numbers with a format that shows the kind, text where Excel has no number for it', () => {
		const files = unzipSync(writeXlsx(spreadsheet(), values).bytes)
		const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
		const styles = strFromU8(files['xl/styles.xml'])
		const strings = strFromU8(files['xl/sharedStrings.xml'])
		const cell = (address: string) => new RegExp(`<c r="${address}"[^>]*>(.*?)</c>`).exec(sheet)?.[1]

		expect(cell('A1')).toBe(`<v>${1 / 3}</v>`)
		expect(styles).toContain('formatCode="# ?/?"')
		expect(cell('A4')).toBe('<v>5</v>')
		expect(styles).toContain('formatCode="General&quot; km&quot;"')
		expect(styles).toContain('formatCode="General&quot;°&quot;"')
		expect(cell('A6')).toBe('<v>46380</v>')
		for (const text of ['1267650600228229401496703205376', '3+4i', '$x^2 + 1', '{-7, 7}', 'INTERVAL(-2, 2)']) expect(strings).toContain(`<t>${text}</t>`)
	})
})
