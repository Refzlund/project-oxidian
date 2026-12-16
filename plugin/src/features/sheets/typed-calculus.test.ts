import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { MathHost, type EngineThread, type HostPlatform } from '../math/engines/host'
import calculusJobs from '../math/engines/jobs/calculus'
import nerdamerJobs from '../math/engines/jobs/nerdamer'
import { mathJobsFixture } from '../math/jobs-fixture'
import { installMathJobs, MathJobs } from '../math/jobs'
import type { JobRequest, JobScope, WorkerMessage } from '../math/worker/protocol'
import { jobTable, serve } from '../math/worker/serve'
import { shownText, shownValue } from './display'
import { Workbook } from './engine/workbook'
import { sheetBlock } from './format'
import { turnBlockIntoTable } from './sheet-blocks'
import { spreadsheetWith, valueOf, workbookWith } from './engine/workbook-fixture'
import { sheetToCsv } from './import-export-files'
import { isBusy, type CellValue } from './model'
import { displayText, sheetValuesSection } from './note-values'
import { textInput } from './xlsx-input'
import { writeXlsx } from './xlsx-write'
import { parseTypedInput, readTypedInput } from './engine/typed-maths'
import { conditionMatches } from './filter'

/*
	Calculus typed into a cell (`$\int_0^1 x^2\,dx$`): the cell waits for its maths job as an `=` formula does
	(`workbook.ts` `typedValue`), `#BUSY!` until the answer arrives and then its number. Worked out by the
	real engine on this thread, as `variables/latex/calculus.test.ts` runs it; the job budget and RAND are
	checked against an engine answered by hand (`math/jobs-fixture.ts`).
*/

/** A worker that runs the jobs on this thread, a turn later, its messages cloned as a real worker's are. */
class InProcessWorker implements EngineThread {
	onmessage: ((event: { data: WorkerMessage }) => void) | null = null
	onerror: ((event: { message?: string }) => void) | null = null
	readonly #scope: JobScope = {
		onmessage: null,
		postMessage: (message) => {
			const data = structuredClone(message)
			setTimeout(() => this.onmessage?.({ data }))
		}
	}

	constructor() {
		serve(this.#scope, jobTable([nerdamerJobs, calculusJobs]))
	}

	postMessage(request: JobRequest) {
		const data = structuredClone(request)
		setTimeout(() => void this.#scope.onmessage?.({ data }))
	}

	terminate() {
		this.#scope.onmessage = null
	}
}

/** Installs the real engine for the tests in a `describe`; returns its removal. */
function realEngine(): () => void {
	const platform: HostPlatform = {
		startWorker: () => new InProcessWorker(),
		startMainThread: () => {
			throw new Error('The test engine always has a worker.')
		},
		setTimer: (callback, ms) => setTimeout(callback, ms),
		clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
		now: () => performance.now(),
		warn: () => {}
	}
	const host = new MathHost('', platform, { timeLimitMs: 60_000, idleMs: 60 * 60 * 1000 })
	const jobs = new MathJobs(host, platform, { timeLimitMs: 60_000 })
	const uninstall = installMathJobs(jobs)
	return () => {
		uninstall()
		jobs.dispose()
		host.dispose()
	}
}

/** Calculates the waiting cells again, as a sheet view does when answers arrive, until none waits. */
async function settled(book: Workbook, cells: string[]): Promise<void> {
	for (let i = 0; i < 2000; i++) {
		if (!cells.some((cell) => isBusy(valueOf(book, cell)))) return
		await Bun.sleep(5)
		book.refreshPending()
	}
	throw new Error('The answers never arrived.')
}

describe('calculus typed into a cell, worked out by the engine', () => {
	let dispose: () => void = () => {}
	beforeAll(() => (dispose = realEngine()))
	afterAll(() => dispose())

	test('is #BUSY! while its job runs, and so are the cells reading it; then its number', async () => {
		const book = workbookWith({ A1: '$\\int_0^1 x^2\\,dx$', B1: '=A1*3', C1: '$\\frac12$' })
		expect(isBusy(valueOf(book, 'A1'))).toBe(true)
		expect(isBusy(valueOf(book, 'B1'))).toBe(true)
		// A typed cell that needs no job is its number at once, as before.
		expect(valueOf(book, 'C1')).toBe(0.5)
		await settled(book, ['A1', 'B1'])
		expect(valueOf(book, 'A1') as number).toBeCloseTo(1 / 3, 12)
		expect(valueOf(book, 'B1') as number).toBeCloseTo(1, 12)
		// Its job is its step-by-step working, as an `=INTEGRAL(…)`'s is.
		expect(book.jobs('s1', 0, 0).length).toBeGreaterThan(0)
		expect(book.waiting).toBe(false)
	})

	test('maths inside a = formula waits for its job as the cell, and the cells reading it wait too; then its number', async () => {
		const book = workbookWith({ A1: '=$\\int_0^1 x^3\\,dx$*4', B1: '=A1+1' })
		expect(isBusy(valueOf(book, 'A1'))).toBe(true)
		expect(isBusy(valueOf(book, 'B1'))).toBe(true)
		expect(book.waiting).toBe(true)
		await settled(book, ['A1', 'B1'])
		expect(valueOf(book, 'A1') as number).toBeCloseTo(1, 12)
		expect(valueOf(book, 'B1') as number).toBeCloseTo(2, 12)
		expect(book.waiting).toBe(false)
	})

	test('sums, products, limits and derivatives with a number for an answer; one answering an expression stays text', async () => {
		const cells = {
			A1: '$\\sum_{k=1}^{4} k$',
			A2: '$\\prod_{k=1}^{4} k$',
			A3: '$\\lim_{x \\to 0} \\frac{\\sin x}{x}$',
			A4: '$\\frac{d}{dx}(3x)$',
			A5: '$\\int_0^2 dx$',
			A6: '$\\frac{d}{dx}(x^3)$'
		}
		const book = workbookWith(cells)
		await settled(book, Object.keys(cells))
		expect(['A1', 'A2', 'A3', 'A4', 'A5'].map((cell) => valueOf(book, cell))).toEqual([10, 24, 1, 3, 2])
		expect(valueOf(book, 'A6')).toBe(cells.A6)
	})

	test('a filter compares a typed calculus cell by its value once known, and a condition typed as calculus by its number once a cell worked it out', async () => {
		// (An integral no other case here asks, so its answer isn't known yet.)
		const input = '$\\int_0^1 x^5\\,dx$'
		const sixth = { op: 'equals' as const, value: input }
		const book = workbookWith({ A1: input })
		const pending = valueOf(book, 'A1')
		expect(isBusy(pending)).toBe(true)
		// While it waits it meets no number condition, as any cell waiting for an answer, and a condition
		// typed as the same calculus is text: it matches the text, never a number.
		expect(conditionMatches({ op: 'gt', value: '0.1' }, pending, shownText(input, pending, undefined).text)).toBe(false)
		expect(conditionMatches(sixth, 1 / 6, '0.166666666667')).toBe(false)
		await settled(book, ['A1'])
		const value = valueOf(book, 'A1')
		expect(conditionMatches({ op: 'gt', value: '0.1' }, value, input)).toBe(true)
		expect(conditionMatches({ op: 'lt', value: '0.1' }, value, input)).toBe(false)
		// The cell asked for the answer, so the condition now reads as its number (the shown text differs from it).
		expect(conditionMatches(sixth, value, '0.166666666667')).toBe(true)
	})

	test('as the maths editor writes it in a cell: \\mathrm{dx} after a filled-in template', async () => {
		const cells = {
			A1: '$\\int_0^1x^2\\,\\mathrm{dx}$',
			A2: '$\\frac{\\mathrm{d}}{\\mathrm{dx}}\\left(3x\\right)$',
			B1: '=A1*3'
		}
		const book = workbookWith(cells)
		await settled(book, ['A1', 'A2', 'B1'])
		expect(valueOf(book, 'B1') as number).toBeCloseTo(1, 12)
		expect(valueOf(book, 'A2')).toBe(3)
	})

	test('an exact answer asked for with EXACTLY stays text, as `$\\operatorname{EXACTLY}(\\frac13)$` does', async () => {
		const input = '$\\operatorname{EXACTLY}(\\int_0^1 x^2\\,dx)$'
		const book = workbookWith({ A1: input })
		await settled(book, ['A1'])
		expect(valueOf(book, 'A1')).toBe(input)
	})

	test('once answered, it shows and copies as written, and loading it again gives its number at once', async () => {
		const input = '$\\int_0^1 x^2\\,dx$'
		const book = workbookWith({ A1: input })
		await settled(book, ['A1'])
		const value = valueOf(book, 'A1')
		expect(shownValue(input, value, undefined).text).toBe(input)
		// The answer is kept, so a sheet loaded again never shows the formula as text in between.
		expect(valueOf(workbookWith({ A1: input }), 'A1')).toBe(value)
	})

	test('while it waits, it shows "working…" and every export writes #N/A, never the formula as text or #BUSY!', () => {
		const input = '$\\int_0^3 x^2\\,dx$'
		const spreadsheet = spreadsheetWith({ A1: input })
		const book = workbookWith({ A1: input })
		const value = valueOf(book, 'A1') as CellValue
		expect(isBusy(value)).toBe(true)
		expect(shownText(input, value, undefined).text).not.toBe(input)
		expect(displayText(spreadsheet, book)('s1', 0, 0)).toBe('#N/A')
		expect(sheetValuesSection(spreadsheet, book)).not.toContain('#BUSY!')
		expect(sheetToCsv(spreadsheet, 's1', book, { locale: 'en-US' })).toBe('﻿#N/A')
		expect(sheetToCsv(spreadsheet, 's1', book, { raw: true })).toBe('﻿#N/A')
		const sheet = strFromU8(unzipSync(writeXlsx(spreadsheet, book).bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain('#N/A')
		expect(sheet).not.toContain('#BUSY!')
		expect(sheet).not.toContain('int_0')
	})
})

describe('a typed cell waiting for a job, against an engine answered by hand', () => {
	let engine: ReturnType<typeof mathJobsFixture>
	afterEach(() => engine?.dispose())

	test('only the variable calculus works over is local: other letters keep it from asking a job, and it is text at once', () => {
		engine = mathJobsFixture()
		const cells = {
			A1: '$\\sum_{i=1}^{n} i$',
			A2: '$\\int_a^b x^2\\,dx$',
			// (A SIMPLIFY written by name is a typed formula, whose letters are unknowns: `typed-formula.test.ts`.)
			// An exact answer no job gave stays text, as it always did.
			A4: '$\\operatorname{FACTORINT}(7)$'
		}
		const book = workbookWith(cells)
		expect(Object.keys(cells).map((cell) => valueOf(book, cell))).toEqual(Object.values(cells))
		expect(engine.jobs.size).toBe(0)
		expect(book.waiting).toBe(false)
	})

	test('Turn into Markdown table refuses while a cell waits, so the table never keeps #N/A in place of its formula', () => {
		engine = mathJobsFixture()
		const text = `${sheetBlock(spreadsheetWith({ A1: '$\\int_0^1 x\\,dx$' }))}\n`
		const edits: string[] = []
		const editor = {
			getValue: () => text,
			getCursor: () => ({ line: 1, ch: 0 }),
			transaction: (tx: { changes: { text: string }[] }) => void edits.push(...tx.changes.map((change) => change.text)),
			offsetToPos: (offset: number) => offset
		}
		expect(
			turnBlockIntoTable(
				editor as never,
				false,
				(spreadsheet) => new Workbook(spreadsheet),
				() => '| table |'
			)
		).toBe('waiting')
		expect(edits).toEqual([])
		// With nothing waiting, it turns.
		const plain = `${sheetBlock(spreadsheetWith({ A1: '$\\frac12$' }))}\n`
		expect(
			turnBlockIntoTable(
				{ ...editor, getValue: () => plain } as never,
				false,
				(spreadsheet) => new Workbook(spreadsheet),
				() => '| table |'
			)
		).toBeUndefined()
		expect(edits).toEqual(['| table |'])
	})

	test('its jobs count against the budget a formula has: 16 new ones for the whole cell', () => {
		engine = mathJobsFixture()
		// COUNT works out every argument, so each integral asks for its job. Each call has a budget of its
		// own, so two of 10 in a matrix (whose entries are all worked out) need the cell's budget to stop at 16.
		const count = (from: number) => `\\operatorname{COUNT}(${Array.from({ length: 10 }, (_, i) => `\\int_0^{${from + i}} x\\,dx`).join(', ')})`
		const book = workbookWith({ A1: `$\\begin{bmatrix} ${count(1)} & ${count(11)} \\end{bmatrix}$` })
		const value = valueOf(book, 'A1')
		expect(isBusy(value)).toBe(true)
		// (The cache keeps an entry per job posted; one held back past the budget has none yet.)
		expect(engine.jobs.size).toBe(16)
		// The sheet view calculates it again when an answer it waits for arrives.
		expect(isBusy(value) && value.job ? book.waitsOn(new Set([value.job.key])) : false).toBe(true)
	})

	test('its RAND is drawn by place, and given again while it waits, so it asks for no new job', () => {
		engine = mathJobsFixture()
		const draws: string[] = []
		const volatileAt = (place: string) => ({
			random: () => {
				draws.push(place)
				return 0.5
			},
			now: () => new Date(0)
		})
		const book = workbookWith({ A1: '$\\int_0^{\\operatorname{RAND}()} x\\,dx$' }, { volatileAt })
		expect(draws).toEqual(['s1!0:0 0'])
		book.refreshPending()
		book.refreshPending()
		expect(draws).toHaveLength(1)
		expect(engine.jobs.size).toBe(1)
	})

	test('outside a sheet, typed calculus asks no job and reads as waiting, never as its text: an xlsx text cell holding it keeps its quote', () => {
		engine = mathJobsFixture()
		const input = '$\\int_0^1 x\\,dx$'
		expect(isBusy(readTypedInput(input).value)).toBe(true)
		expect(textInput(input)).toBe(`'${input}`)
		expect(engine.jobs.size).toBe(0)
	})

	test('a filter condition typed as calculus asks no job: it compares as text until its answer is known', () => {
		engine = mathJobsFixture()
		const condition = { op: 'equals' as const, value: '$\\int_0^1 x\\,dx$' }
		expect(conditionMatches(condition, 0.5, '0.5')).toBe(false)
		expect(conditionMatches(condition, '$\\int_0^1 x\\,dx$', '$\\int_0^1 x\\,dx$')).toBe(true)
		expect(isBusy(parseTypedInput(condition.value).value)).toBe(true)
		expect(engine.jobs.size).toBe(0)
	})

	test('RAND in the maths of a = formula is the cell’s own draw, as RAND in the formula is', () => {
		const volatileAt = (place: string) => ({ random: () => (place === 's1!0:0 0' ? 0.25 : 0.75), now: () => new Date(0) })
		expect(valueOf(workbookWith({ A1: '=$\\operatorname{RAND}()$' }, { volatileAt }), 'A1')).toBe(0.25)
		// The maths draws the cell's first number and the formula's RAND its second, by their places in one sequence.
		expect(valueOf(workbookWith({ A1: '=$\\operatorname{RAND}()$+RAND()' }, { volatileAt }), 'A1')).toBe(1)
	})

	test('typed RAND that needs no job is seeded by place too: the same number on every load', () => {
		const volatileAt = (place: string) => ({ random: () => (place === 's1!0:0 0' ? 0.25 : 0.75), now: () => new Date(0) })
		expect(valueOf(workbookWith({ A1: '$\\operatorname{RAND}()$' }, { volatileAt }), 'A1')).toBe(0.25)
		expect(valueOf(workbookWith({ A1: '$\\operatorname{RAND}()$' }, { volatileAt }), 'A1')).toBe(0.25)
	})
})
