import { afterEach, describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { mathJobsFixture } from '../math/jobs-fixture'
import { busyText, errorReason, shownJob, shownText } from './display'
import { valueOf, workbookWith } from './engine/workbook-fixture'
import { busyError, emptySpreadsheet, isBusy } from './model'
import { writeXlsx } from './xlsx-write'
import { sheetNoteText, sheetToCsv } from './import-export-files'
import { displayText, sheetValuesSection } from './note-values'
import type { Workbook } from './engine/workbook'

/*
	A cell whose formula runs a maths job (`MATHJS.EVALUATE`): `#BUSY!` until the answer arrives, then
	the answer, once the workbook calculates it again (`refreshPending`, which a sheet view runs when
	answers arrive; `refreshExternal` for anything else).
*/

let engine: ReturnType<typeof mathJobsFixture>
afterEach(() => engine?.dispose())

describe('a cell waiting for a job', () => {
	test('is #BUSY! with the job, and its readers too; `refreshExternal` gives them the answer', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE("2+2")', B1: '=A1&"!"' })
		expect(valueOf(book, 'A1')).toEqual({ error: '#BUSY!', message: expect.any(String), job: { key: 'mathjs.evaluate["2+2"]', state: 'working', quiet: true } })
		expect(isBusy(valueOf(book, 'B1'))).toBe(true)

		await engine.answer('4')
		// Nothing in the sheet changed, so only the busy cells' own recalculation finds it.
		expect(book.refreshExternal()).toEqual(new Set(['s1!A1', 's1!B1']))
		expect(valueOf(book, 'A1')).toBe('4')
		expect(valueOf(book, 'B1')).toBe('4!')
		expect(engine.sent()).toEqual(['mathjs.evaluate("2+2")'])
	})

	test('a cell that stopped waiting is no longer recalculated by `refreshExternal`', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE("1")' })
		await engine.answer('1')
		expect(book.refreshExternal()).toEqual(new Set(['s1!A1']))
		// With the engine gone, a recalculation would turn "1" into #N/A: none happens.
		engine.dispose()
		expect(book.refreshExternal()).toEqual(new Set())
		expect(valueOf(book, 'A1')).toBe('1')
	})

	test('showing "working…" after the quiet period is a change the sheet view redraws for', () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE("2+2")' })
		engine.advance(150)
		expect(book.refreshExternal()).toEqual(new Set(['s1!A1']))
		expect(valueOf(book, 'A1')).toMatchObject({ job: { state: 'working' } })
	})
})

describe('a cell that met a pending answer, whatever its functions did with it', () => {
	test('COUNT, which skips errors, is pending, and counts once the answer is in', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=COUNT(MATHJS.EVALUATE("2+2"), 5)' })
		expect(isBusy(valueOf(book, 'A1'))).toBe(true)
		await engine.answer(4)
		book.refreshPending()
		expect(valueOf(book, 'A1')).toBe(2)
	})

	test('COUNTIF over a range holding a waiting cell is pending, and so is a cell reading that', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE("x")', A2: 'x', B1: '=COUNTIF(A1:A2, "x")', C1: '=B1+1' })
		expect([valueOf(book, 'B1'), valueOf(book, 'C1')].map(isBusy)).toEqual([true, true])
		await engine.answer('x')
		book.refreshPending()
		expect([valueOf(book, 'B1'), valueOf(book, 'C1')]).toEqual([2, 3])
	})

	test('MATCH, which looks past an error in its range, is pending', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE("5")', A2: '5', B1: '=MATCH("5", A1:A2, 0)' })
		expect(isBusy(valueOf(book, 'B1'))).toBe(true)
		await engine.answer('5')
		book.refreshPending()
		expect(valueOf(book, 'B1')).toBe(1)
	})
})

describe('random numbers and the clock while waiting', () => {
	test('an answer arriving keeps RAND as it was, so the job asked with it is not asked again', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE(RAND())', B1: '=RAND()' })
		const rand = valueOf(book, 'B1')
		await engine.answer('done')
		expect(book.refreshPending()).toEqual(new Set(['s1!A1']))
		expect(valueOf(book, 'A1')).toBe('done')
		expect(valueOf(book, 'B1')).toBe(rand)
		expect(engine.sent()).toHaveLength(1)
	})

	test('a recalculation for anything else draws new ones, and so asks a new job', async () => {
		engine = mathJobsFixture()
		const book = workbookWith({ A1: '=MATHJS.EVALUATE(TEXT(NOW(), "0.000000000") & RAND())' })
		await engine.answer('done')
		book.refreshPending()
		expect(valueOf(book, 'A1')).toBe('done')
		book.refreshExternal()
		expect(isBusy(valueOf(book, 'A1'))).toBe(true)
		expect(engine.sent()).toHaveLength(2)
		// Its answer arriving keeps the new draw, not the first one.
		await engine.answer('again')
		book.refreshPending()
		expect(valueOf(book, 'A1')).toBe('again')
		expect(engine.sent()).toHaveLength(2)
	})
})

describe('how a waiting cell shows', () => {
	const working = busyError({ key: 'k', state: 'working' }, 'Working on the answer…')
	const quiet = busyError({ key: 'k', state: 'working', quiet: true }, 'Working on the answer…')
	const gaveUp = busyError({ key: 'k', state: 'gave-up' }, 'Gave up after 10 s.')

	test('nothing at first, then "working…", or "gave up"; never its code', () => {
		expect([quiet, working, gaveUp].map(busyText)).toEqual(['', 'working…', 'gave up'])
		expect(shownText('=MATHJS.EVALUATE("x")', working, undefined)).toEqual({ text: 'working…', written: false })
		expect(shownText('$total = MATHJS.EVALUATE("x") =', gaveUp, undefined)).toMatchObject({ answer: 'gave up', written: true })
	})

	test('only one that gave up has a reason to hover (and the error mark); a quiet one has no job to show', () => {
		expect([quiet, working, gaveUp].map(errorReason)).toEqual([null, null, 'Gave up after 10 s.'])
		expect([quiet, working, gaveUp].map((value) => shownJob(value)?.state ?? null)).toEqual([null, 'working', 'gave-up'])
	})
})

describe('an xlsx export while a cell is waiting', () => {
	test('writes #N/A, "value not available", as it does #CYCLE! and #SPILL! as #REF!', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '=SQRT(4)' },
			{ sheet: 's1', cell: 'A2', input: '=SQRT(9)' }
		]
		const values = {
			value: (_sheet: string, row: number) => (row === 0 ? busyError({ key: 'k', state: 'working' }, 'Working on the answer…') : { error: '#CYCLE!' as const }),
			spillSource: () => null
		}
		const sheet = strFromU8(unzipSync(writeXlsx(spreadsheet, values).bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain('<c r="A1" t="e"><f>SQRT(4)</f><v>#N/A</v></c>')
		expect(sheet).toContain('<c r="A2" t="e"><f>SQRT(9)</f><v>#REF!</v></c>')
		expect(sheet).not.toContain('#BUSY!')
	})
})

describe('a CSV export while a cell is waiting', () => {
	test('writes #N/A, as the xlsx export does, raw or as shown', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [{ sheet: 's1', cell: 'A1', input: '=SQRT(4)' }]
		const values = {
			value: () => busyError({ key: 'k', state: 'working' }, 'Working on the answer…'),
			spillSource: () => null,
			usedRange: () => ({ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } })
		}
		expect(sheetToCsv(spreadsheet, 's1', values, { locale: 'en-US' })).toBe('\uFEFF#N/A')
		expect(sheetToCsv(spreadsheet, 's1', values, { raw: true })).toBe('\uFEFF#N/A')
	})
})

describe('a spreadsheet note’s values section, and a block turned into a table, while a cell is waiting', () => {
	test('write #N/A, as the exports do: what is written stays when the answer arrives, so never #BUSY!', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [{ sheet: 's1', cell: 'A1', input: '=SQRT(4)' }]
		const workbook = {
			value: () => busyError({ key: 'k', state: 'working' }, 'Working on the answer…'),
			usedRange: () => ({ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }),
			readsOutsideText: () => false
		} as unknown as Workbook
		// (`blockAsMarkdown`, Turn into Markdown table, writes what `displayText` gives.)
		expect(displayText(spreadsheet, workbook)('s1', 0, 0)).toBe('#N/A')
		expect(sheetValuesSection(spreadsheet, workbook)).toContain('#N/A')
		expect(sheetValuesSection(spreadsheet, workbook)).not.toContain('#BUSY!')
	})

	test('so does a new spreadsheet note made from one (an import), written while its cell waits', () => {
		engine = mathJobsFixture()
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [{ sheet: 's1', cell: 'A1', input: '=MATHJS.EVALUATE("2+2")' }]
		const text = sheetNoteText(spreadsheet)
		expect(text).toContain('#N/A')
		expect(text).not.toContain('#BUSY!')
	})
})
