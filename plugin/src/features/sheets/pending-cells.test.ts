import { afterEach, describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { mathJobsFixture } from '../math/jobs-fixture'
import { busyText, errorReason, shownJob, shownText } from './display'
import { valueOf, workbookWith } from './engine/workbook-fixture'
import { busyError, emptySpreadsheet, isBusy } from './model'
import { writeXlsx } from './xlsx-write'

/*
	A cell whose formula runs a maths job (`MATHJS.EVALUATE`): `#BUSY!` until the answer arrives, then
	the answer, once the workbook calculates it again (`refreshExternal`, which a sheet view runs on
	`values-arrived`).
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
