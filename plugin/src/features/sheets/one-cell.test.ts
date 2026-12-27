/*
	One cell never stops the rest (`one-cell.ts`): a format that throws and a cell that can't be worked out, wherever cells are
	shown or written: the note's values, a chart, CSV, and a real `GridView` on a real `SheetSession` (compiled for bun as
	`cell-typeset.test.ts` does; an embed draws with it too). And the note of the report: a date too large to be one.
*/

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { setFormat } from './edit'
import { parseRange } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { newSheetNote, readSheetNote } from './format'
import type { GridView as Grid } from './grid-view.svelte'
import { sheetToCsv } from './import-export-files'
import type { Spreadsheet } from './model'
import { writeSheetWithValues } from './note-values'
import { formatCellValue } from './number-format'
import type { SheetHost, SheetSession as Session } from './session.svelte'
import { kindAndPlace } from '@oxidian/protocol'
import { setInput } from './edit'

const here = import.meta.dir
const runeModules = ['session', 'markdown-cells', 'floating-charts', 'grid-view']
let SheetSession: typeof Session
let GridView: typeof Grid
let folder = ''
/** What the console was told. */
const said = spyOn(console, 'error').mockImplementation(() => {})

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-one-cell-'))
	for (const name of runeModules) {
		const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(await Bun.file(join(here, `${name}.svelte.ts`)).text())
		const code = compileModule(javascript, { filename: `${name}.svelte.js`, generate: 'client' }).js.code
		const linked = code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
			const rune = runeModules.find((other) => specifier === `./${other}.svelte`)
			return `from ${JSON.stringify(rune ? `./${rune}.svelte.js` : (specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)).replace(/\\/g, '/'))}`
		})
		await Bun.write(join(folder, `${name}.svelte.js`), linked)
	}
	SheetSession = (await import(join(folder, 'session.svelte.js'))).SheetSession
	GridView = (await import(join(folder, 'grid-view.svelte.js'))).GridView
})
afterEach(() => said.mockClear())
afterAll(() => {
	said.mockRestore()
	rmSync(folder, { recursive: true, force: true })
})

/** What the grid draws, by cell. */
function drawn(spreadsheet: Spreadsheet, workbook?: (workbook: Workbook) => void, measured = false): Record<string, string> {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
	session.load(spreadsheet, true)
	workbook?.(session.workbook)
	const grid = new GridView(session)
	// (Text wider than its cell runs over the ones beside it, which are asked whether they are empty.)
	if (measured) grid.metrics = { width: (text: string) => text.length * 60 } as never
	grid.viewport = { width: 1000, height: 600 }
	return Object.fromEntries(grid.rowsIn('main').flatMap((row) => row.cells).map((cell) => [`${String.fromCharCode(65 + cell.col)}${cell.row + 1}`, cell.text]))
}
/** The table row `n` of a note's values. */
const rowOf = (note: string, n: number) => note.split('\n').find((line) => line.startsWith(`| ${n} |`))
/** `spreadsheet` with a number format on `range`. */
const formatted = (spreadsheet: Spreadsheet, range: string, format: object) => setFormat(spreadsheet, 's1', [parseRange(range)!], format as never)
/** Runs `act` while the date formats of `Intl` throw, as they do for a date that is none. */
function withoutDates<T>(act: () => T): T {
	const kept = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format')!
	Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', { configurable: true, get: () => () => { throw new RangeError('secret 46093') } })
	try {
		return act()
	} finally {
		Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', kept)
	}
}
/** `workbook` with one cell of s1 that throws when it is asked for its value. */
function breaking(workbook: Workbook, row: number, col: number) {
	const value = workbook.value.bind(workbook)
	workbook.value = (sheet, r, c) => { if (r === row && c === col) throw new TypeError('secret =A1*2'); return value(sheet, r, c) }
}

describe('a date too large to be one', () => {
	const inputs = ['=A1*86400', '=(A1-25569)*86400', '=A1*A1']

	test.each(inputs)('%s: the note is written, with the plain number, and everything beside it', (input) => {
		const spreadsheet = spreadsheetWith({ A1: '2026-03-12', B1: input, C1: 'rent' })
		const workbook = new Workbook(spreadsheet)
		const note = writeSheetWithValues(newSheetNote(), spreadsheet, workbook)
		expect(readSheetNote(note).spreadsheet.cells.map((cell) => cell.input)).toEqual(['2026-03-12', input, 'rent'])
		expect(rowOf(note, 1)).toContain(` ${formatCellValue(workbook.value('s1', 0, 1), undefined)} | rent |`)
		expect(drawn(spreadsheet).C1).toBe('rent')
		expect(said).not.toHaveBeenCalled()
	})

	test.each(['date', 'datetime', 'time'])('typed into a column formatted as %s', (kind) => {
		const spreadsheet = formatted(spreadsheetWith({ A1: '4512345678', A2: '-4512345678', B1: 'rent' }), 'A1:A2', { kind })
		const note = writeSheetWithValues(newSheetNote(), spreadsheet, new Workbook(spreadsheet))
		expect(rowOf(note, 1)).toBe('| 1 | 4512345678 | rent |')
		expect(drawn(spreadsheet)).toMatchObject({ A1: '4512345678', A2: '-4512345678', B1: 'rent' })
		expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })).toContain('4512345678,rent')
	})
})

describe('a formula that throws as it is read or calculated', () => {
	const deep = 50_000
	/** Each deeper than the stack holds: one that is parsed and then can't be followed, one that can't be parsed, one in maths. */
	const inputs: Record<string, string> = {
		'a sum of 100,000 terms': `=A1${'+A1'.repeat(2 * deep)}`,
		'50,000 brackets': `=${'('.repeat(deep)}A1${')'.repeat(deep)}`,
		'50,000 calls': `=${'ABS('.repeat(deep)}A1${')'.repeat(deep)}`,
		'maths of 50,000 brackets that asks for its answer': `$${'('.repeat(deep)}1${')'.repeat(deep)}=$`
	}

	test.each(Object.keys(inputs))('%s: #ERROR!, and every other cell is calculated, written and drawn', (name) => {
		const spreadsheet = spreadsheetWith({ A1: '5', B1: inputs[name], C1: '=A1*2', D1: '=C1+1', E1: '=B1' })
		const workbook = new Workbook(spreadsheet)
		const note = writeSheetWithValues(newSheetNote(), spreadsheet, workbook)
		expect(rowOf(note, 1)).toBe('| 1 | 5 | #ERROR! | 10 | 11 | #ERROR! |')
		expect(readSheetNote(note).spreadsheet.cells).toEqual(spreadsheet.cells)
		// (Maths is drawn as it is written.)
		expect(drawn(spreadsheet)).toMatchObject({ A1: '5', C1: '10', D1: '11', E1: '#ERROR!' })
		// (Whether it is said is asked below: the stack ends now here, now there, and at a place that was told of before nothing more is said.)
		expect(said.mock.calls.join()).not.toMatch(/ABS\(|\(\(\(|A1/)
	})

	/** Runs `act` while `name` of `of` throws, as `toFixed` does for 101 decimals. */
	function refusing<T, O extends object>(of: O, name: keyof O, act: () => T): T {
		const kept = of[name]
		of[name] = (() => { throw new RangeError('secret 5') }) as never
		try {
			return act()
		} finally {
			of[name] = kept
		}
	}

	test.each([
		['a function of a formula', '=FIXED(A1,2)', Number.prototype, 'toFixed'],
		['one in a text with a formula in it', 'total {{=FIXED(A1,2)}}', Number.prototype, 'toFixed'],
		['maths that asks for its answer', '$\\sqrt{16}=$', Math, 'sqrt']
	])('%s that throws: #ERROR!, and every other cell is calculated and written', (_, input, of, name) => {
		const spreadsheet = spreadsheetWith({ A1: '5', B1: input, C1: '=A1*2', D1: '=B1' })
		const workbook = refusing(of as Math, name as 'sqrt', () => new Workbook(spreadsheet))
		expect(rowOf(writeSheetWithValues(newSheetNote(), spreadsheet, workbook), 1)).toBe('| 1 | 5 | #ERROR! | 10 | #ERROR! |')
		expect(said.mock.calls.length).toBeGreaterThan(0)
		expect(said.mock.calls.join()).not.toContain('secret')
		// (And it is worked out as ever once nothing throws.)
		workbook.setInput('s1', 'A1', '6')
		expect(workbook.value('s1', 0, 2)).toBe(12)
	})

	test('a formula of which only a part it doesn\'t need can\'t be read is #ERROR! too: its value wouldn\'t follow that part', () => {
		expect(new Workbook(spreadsheetWith({ A1: '5', B1: `=IF(TRUE,1,${inputs['a sum of 100,000 terms'].slice(1)})` })).value('s1', 0, 1)).toMatchObject({ error: '#ERROR!' })
	})

	test('the calculation goes on after it: typed over, typed again, and what reads it follows', () => {
		const workbook = new Workbook(spreadsheetWith({ A1: '5', B1: '=A1+1', C1: '=B1*2' }))
		const values = () => [1, 2].map((col) => { const value = workbook.value('s1', 0, col); return value && typeof value === 'object' && 'error' in value ? value.error : value })
		workbook.setInput('s1', 'B1', inputs['a sum of 100,000 terms'])
		expect(values()).toEqual(['#ERROR!', '#ERROR!'])
		workbook.setInput('s1', 'A1', '6')
		expect(values()).toEqual(['#ERROR!', '#ERROR!'])
		workbook.setInput('s1', 'B1', '=A1+RAND()*0')
		expect(values()).toEqual([6, 12])
		workbook.setInput('s1', 'B1', inputs['50,000 brackets'])
		workbook.setInput('s1', 'B1', '7')
		expect(values()).toEqual([7, 14])
		workbook.setInput('s1', 'A1', '8')
		expect(values()).toEqual([7, 14])
	})

	test('text that can\'t be read as maths is shown as it is written', () => {
		const text = `$${'('.repeat(deep)}1${')'.repeat(deep)}$`
		const spreadsheet = spreadsheetWith({ A1: text, B1: 'rent' })
		expect([new Workbook(spreadsheet).value('s1', 0, 0), new Workbook(spreadsheet).value('s1', 0, 1)]).toEqual([text, 'rent'])
	})

	test('typed into an open sheet, the change is made and handed on', () => {
		const changes: Spreadsheet[] = []
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost, (next: Spreadsheet) => void changes.push(next))
		session.load(spreadsheetWith({ A1: '5', C1: '=A1*2' }), true)
		for (const input of Object.values(inputs)) session.apply((s: Spreadsheet) => setInput(s, 's1', { row: 0, col: 1 }, input))
		expect(changes).toHaveLength(Object.keys(inputs).length)
		expect(session.value(0, 2)).toBe(10)
	})
})

test('what is said of an error is its kind and place, and never a line of its message, whatever that looks like', () => {
	const message = 'Invalid text: (\n    at Anna 12 34 56 78/\nat Bo (C:/notes/a.md:1:2)'
	const told = kindAndPlace(new SyntaxError(message))
	expect(told).toStartWith('SyntaxError\n    at ')
	expect(told).not.toMatch(/Anna|Bo|Invalid/)
	// (A message changed after it was made isn't the one in the stack, so nothing of the stack is told.)
	const changed = new TypeError(message)
	expect(changed.stack).toContain('Anna')
	changed.message = 'another'
	expect(kindAndPlace(changed)).toBe('TypeError')
	expect(kindAndPlace(new RangeError())).toStartWith('RangeError\n    at ')
	expect(kindAndPlace('text thrown')).not.toContain('text thrown')
})

describe('a cell that throws', () => {
	test('one asked whether it is empty by a text that runs over it: the rest is drawn', () => {
		const sheet = spreadsheetWith({ A1: 'a long text that runs on', A2: 'rent' })
		expect(drawn(sheet, (workbook) => breaking(workbook, 0, 1), true)).toMatchObject({ A1: 'a long text that runs on', A2: 'rent' })
	})

	test('a format that throws: the plain value, in the note, the grid, CSV and a chart; said once, without what stands there', () => {
		const spreadsheet = spreadsheetWith({ A1: '2026-03-12', B1: 'rent' })
		withoutDates(() => {
			expect(rowOf(writeSheetWithValues(newSheetNote(), spreadsheet, new Workbook(spreadsheet)), 1)).toBe('| 1 | 46093 | rent |')
			expect(drawn(spreadsheet)).toMatchObject({ A1: '46093', B1: 'rent' })
			expect(sheetToCsv(spreadsheet, 's1', new Workbook(spreadsheet), { locale: 'en-US' })).toContain('46093,rent')
			// (A chart writes its labels with it. The same place again and again: said once.)
			for (const day of [46093, 46094, 46095]) expect(formatCellValue(day, { kind: 'date' })).toBe(String(day))
		})
		expect(said.mock.calls.length).toBeGreaterThan(0)
		expect(new Set(said.mock.calls.map(String)).size).toBe(said.mock.calls.length)
		expect(said.mock.calls.join()).not.toMatch(/secret|46093|rent/)
	})

	test('a cell that can\'t be worked out is written with its formula, and the rest as ever', () => {
		const spreadsheet = spreadsheetWith({ A1: '2', B1: '=A1*2', C1: '=A1*3' })
		const workbook = new Workbook(spreadsheet)
		breaking(workbook, 0, 1)
		expect(rowOf(writeSheetWithValues(newSheetNote(), spreadsheet, workbook), 1)).toBe('| 1 | 2 | =A1*2 | 6 |')
		expect(said).toHaveBeenCalledTimes(1)
		expect(String(said.mock.calls[0][0])).toContain('TypeError')
		expect(String(said.mock.calls[0][0])).not.toContain('secret')
	})

	test('and drawn as its formula, the rest of the sheet as ever', () => {
		expect(drawn(spreadsheetWith({ A1: '2', B1: '=A1*2', C1: '=A1*3' }), (workbook) => breaking(workbook, 0, 1))).toMatchObject({ A1: '2', B1: '=A1*2', C1: '6' })
	})
})
