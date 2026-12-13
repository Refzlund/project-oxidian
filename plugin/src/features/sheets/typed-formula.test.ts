import { afterAll, describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import calculusJobs from '../math/engines/jobs/calculus'
import nerdamerJobs from '../math/engines/jobs/nerdamer'
import nerdamerSolveJobs from '../math/engines/jobs/nerdamer-solve'
import { inProcessEngine } from '../math/jobs-fixture'
import { isRich } from '../math/value'
import { noteText } from '../math/value-text'
import { jobTable, serve } from '../math/worker/serve'
import { shownValue } from './display'
import { isTypedFormula } from './engine/typed-maths'
import type { Workbook } from './engine/workbook'
import { spreadsheetWith, valueOf, workbookWith } from './engine/workbook-fixture'
import { isBusy, type CellValue } from './model'
import { writeXlsx } from './xlsx-write'

/*
	A typed formula (`typed-maths.ts` `isTypedFormula`): a cell holding one `$…$` formula that calls SOLVE or
	another function taking unknowns by name is the cell's calculation as `=SOLVE(…)` is. It spills a list,
	shows an expression or its error, and its letters are unknowns. Worked out by the real jobs on this thread.
*/

const engine = inProcessEngine((scope) => serve(scope, jobTable([nerdamerJobs, nerdamerSolveJobs, calculusJobs])))
afterAll(() => engine.dispose())

/** Calculates the waiting cells again, as a sheet view does when answers arrive, until none waits. */
async function settled(book: Workbook): Promise<void> {
	for (let i = 0; i < 4000; i++) {
		if (!book.waiting) return
		book.refreshPending()
		await Bun.sleep(5)
	}
	throw new Error('The answer never arrived.')
}

/** A cell's value as a note shows it: an expression or a list of solutions as its text. */
const shown = (value: CellValue) => (isRich(value) ? noteText(value) : value)

describe('a typed formula in a cell', () => {
	test('SOLVE spills its solutions down the column, as =SOLVE does, and shows them rather than the formula', async () => {
		const typed = '$\\operatorname{SOLVE}(x^2=9, x)$'
		const book = workbookWith({ A1: typed, B1: '=SOLVE($x^2==9,$x)', C1: '=SUM(A1:A2)' })
		await settled(book)
		expect([valueOf(book, 'A1'), valueOf(book, 'A2')]).toEqual([valueOf(book, 'B1'), valueOf(book, 'B2')])
		expect([valueOf(book, 'A1'), valueOf(book, 'A2'), valueOf(book, 'C1')]).toEqual([-3, 3, 0])
		expect(book.spillSource('s1', 1, 0)).toEqual({ row: 0, col: 0 })
		expect(shownValue(typed, valueOf(book, 'A1'), undefined).text).toBe('-3')
		// Exported to Excel, its spilled cell goes out as a value, as =SOLVE's does.
		const sheet = strFromU8(unzipSync(writeXlsx(spreadsheetWith({ A1: typed, B1: '=SOLVE($x^2==9,$x)', C1: '=SUM(A1:A2)' }), book).bytes)['xl/worksheets/sheet1.xml'])
		expect([...sheet.matchAll(/<c r="(A2|B2)"[^>]*>.*?<v>([^<]*)<\/v>/g)].map((m) => `${m[1]}=${m[2]}`)).toEqual(['A2=3', 'B2=3'])
	})

	test('a typed formula loaded with something below its spill gives #REF!, as a formula does', async () => {
		const book = workbookWith({ A1: '$\\operatorname{SOLVE}(x^2=9, x)$', A2: 'in the way' })
		await settled(book)
		const value = valueOf(book, 'A1')
		expect(typeof value === 'object' && value !== null && 'error' in value ? value.error : value).toBe('#REF!')
	})

	test('an expression answer, its letters unknowns; an error shows why, never silently text', async () => {
		const book = workbookWith({ A1: '$\\operatorname{SIMPLIFY}(x+x)$', A2: '$\\operatorname{D}(x^3, x)$', A3: '$\\operatorname{SOLVE}(x^2=4, 2)$' })
		await settled(book)
		expect([shown(valueOf(book, 'A1')), shown(valueOf(book, 'A2'))]).toEqual(['2 $x', '3 $x^2'])
		const refused = valueOf(book, 'A3')
		expect(refused).toMatchObject({ error: '#VALUE!', message: 'SOLVE needs an unknown such as $x here.' })
	})

	test('a typed formula set by typing waits, then spills', async () => {
		const book = workbookWith({})
		book.setInput('s1', 'A1', '**$\\operatorname{SOLVE}(x^2=1, x)$**')
		expect(isBusy(valueOf(book, 'A1'))).toBe(true)
		await settled(book)
		expect([valueOf(book, 'A1'), valueOf(book, 'A2')]).toEqual([-1, 1])
	})

	test('typed maths of notation alone, or a function taking no unknowns, stays as it was', () => {
		expect(['$\\frac12$', '$\\operatorname{ROUND}(2.567, 2)$', '$\\operatorname{EXACTLY}(\\frac12)$', '$\\int_0^1 x^2\\,dx$'].map(isTypedFormula)).toEqual([false, false, false, false])
		expect(["'$\\operatorname{SOLVE}(x^2=4, x)$", 'SOLVE($x^2 == 4, $x)', '$\\operatorname{solve}(x^2=4, x)$'].map(isTypedFormula)).toEqual([false, false, true])
		const book = workbookWith({ A1: '$\\frac12$', A2: '$\\operatorname{ROUND}(2.567, 2)$' })
		expect([valueOf(book, 'A1'), valueOf(book, 'A2')]).toEqual([0.5, 2.57])
		expect(shownValue('$\\frac12$', 0.5, undefined).text).toBe('$\\frac12$')
	})
})
