import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { xlsxForm } from '../math/export-form'
import { dateValue, exact } from '../math/value'
import { shownInCell } from '../math/value-text'
import { parseCell } from './address'
import { typesetCell } from './cell-typeset'
import { changeDecimals, copySelection } from './commands'
import { effectiveFormat, shownText } from './display'
import { Workbook } from './engine/workbook'
import { parseSheet } from './format'
import { sheetToCsv } from './import-export-files'
import type { NumberFormat } from './model'
import type { SheetSession as Session } from './session.svelte'
import { chartTable } from './sheet-charts'
import { activeFormat } from './style-menus'
import { readXlsx } from './xlsx-read'
import { writeXlsx } from './xlsx-write'

/*
	A number format with no `kind`, as a merge could write one before `withWholeFormats` (review 1-noop's F1, in a file
	since): every reader of a cell's own format reads it as no format at all, so the cell shows, copies, exports, charts
	and goes on to more decimals as the same cell with no format does. Before, a typed `50%` showed 0.5, a date its
	serial and an exact 1/3 its decimal, and "More decimals" went on from the hidden 3 (coordinator: F1 (b)).
	Each row holds one input twice: in B with no format, in C with `{"decimals":3}`.
*/

let runes: CompiledRunes
let SheetSession: typeof Session

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
})

afterAll(() => runes.remove())

/** A format with no kind: the type requires one, so a file is the only way in. */
const kindless = { decimals: 3 } as unknown as NumberFormat

/** The inputs, one per row from row 2: a typed percent, a typed date, an exact fraction. */
const inputs = ['50%', '2024-03-12', '=EXACTLY(1/3)']

/** The note's block: each input in B with no format and in C with `{"decimals":3}`. */
const text = [
	'{"type":"oxidian-sheet","version":1}',
	'{"sheet":"s1","name":"Sheet 1","order":0}',
	...inputs.flatMap((input, i) => [JSON.stringify({ sheet: 's1', cell: `B${i + 2}`, input }), JSON.stringify({ sheet: 's1', cell: `C${i + 2}`, input, format: kindless })])
].join('\n')

/** A session that opened the note. */
function opened(): Session {
	const host = { openLink() {}, notify() {} }
	const session = new SheetSession(host as unknown as ConstructorParameters<typeof Session>[0])
	session.load(parseSheet(text), true)
	return session
}

/** The rows of the inputs, from 1. */
const rows = inputs.map((_, i) => i + 1)

describe('a cell whose format has no kind reads as one with no format', () => {
	test('premise: read from the file, the C cells still hold the format with no kind', () => {
		const session = opened()
		for (const row of rows) expect(session.cellAt(row, 2)?.format).toEqual(kindless)
	})

	test('it shows what the typing or the value implies: 50%, the date, 1/3', () => {
		const session = opened()
		expect(rows.map((row) => session.shown(row, 2))).toEqual(rows.map((row) => session.shown(row, 1)))
		expect(session.shown(1, 2)).toBe('50%')
		expect(session.shown(3, 2)).toBe('1/3')
	})

	test('copied, its text and looks are those of the cell with no format', () => {
		const session = opened()
		const copied = (col: string) => {
			session.select(parseCell(`${col}2`)!)
			session.extendSelection(parseCell(`${col}4`)!)
			return copySelection(session, false)
		}
		const plain = copied('B')
		const leftover = copied('C')
		expect(leftover.text).toBe(plain.text)
		expect(leftover.html).toBe(plain.html)
		expect(leftover.text.split(/\r?\n/)[0]).toBe('50%')
	})

	test('in a csv and an xlsx, it is written as the cell with no format', () => {
		const spreadsheet = parseSheet(text)
		const workbook = new Workbook(spreadsheet)
		const csv = sheetToCsv(spreadsheet, 's1', workbook, { locale: 'en-US' })
		const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean)
		for (const line of lines.slice(1)) {
			const [, plain, leftover] = line.split(',')
			expect(leftover).toBe(plain)
		}
		const back = readXlsx(writeXlsx(spreadsheet, workbook).bytes).spreadsheet
		const read = (address: string) => {
			const { sheet: _sheet, cell: _cell, ...rest } = back.cells.find((cell) => cell.cell === address) ?? { sheet: '', cell: '' }
			return rest
		}
		for (const row of rows) expect(read(`C${row + 1}`)).toEqual(read(`B${row + 1}`))
		// (Read back, 50% is typed again: the percent it was written with, as with no format, not 0.5.)
		expect(read('C2').input).toBe('50%')
	})

	test('charted, its column is shown as the cell with no format shows it', () => {
		const session = opened()
		const formatAt = (row: number, col: number) => effectiveFormat(session.cellAt(row, col), (r, c) => session.cellAt(r, c))
		// (`chartTable` always gives its `format`; the type leaves it optional for tables built elsewhere.)
		const shown = chartTable([[0.5, 0.5]], (_row, column) => formatAt(1, column + 1)).format!
		expect(shown(0.5, 1)).toBe(shown(0.5, 0))
		expect(shown(0.5, 1)).toBe('50%')
	})

	test('"More decimals" goes on from what it shows, as on the cell with no format: 50% → 50.0%', () => {
		const session = opened()
		for (const row of rows) {
			for (const col of [1, 2]) {
				session.select({ row, col })
				changeDecimals(session, 1)
			}
			expect(session.cellAt(row, 2)?.format).toEqual(session.cellAt(row, 1)?.format)
		}
		expect(session.shown(1, 2)).toBe('50.0%')
	})

	test('the toolbar shows no number format on it, as on the cell with no format', () => {
		const session = opened()
		session.select({ row: 1, col: 2 })
		expect(activeFormat(session)).toBeUndefined()
	})
})

describe('each reader handed a format with no kind reads it as none', () => {
	const third = exact(1n, 3n)
	const date = dateValue(45363, 'date')

	test('the cell text of a rich value (`shownInCell`): a date shows as a date, an exact 1/3 as 1/3', () => {
		expect(shownInCell(date, kindless).text).toBe(shownInCell(date, undefined).text)
		expect(shownInCell(third, kindless).text).toBe('1/3')
	})

	test('a typeset answer (`typesetCell`): 1/3 is typeset as with no format', () => {
		expect(typesetCell(third, shownText(undefined, third, kindless), kindless, 'needed')).toBe('$\\frac{1}{3}$')
	})

	test('an xlsx cell (`xlsxForm`): a date with its date format, 1/3 with its fraction code', () => {
		expect(xlsxForm(date, kindless)).toEqual(xlsxForm(date, undefined))
		expect(xlsxForm(third, kindless)).toEqual(xlsxForm(third, undefined))
	})
})
