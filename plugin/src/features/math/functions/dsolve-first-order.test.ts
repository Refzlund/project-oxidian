/*
	DSOLVE's first-order equations outside the constant-coefficient forms, end to end: they go to the maths
	worker (`calculus/first-order-ode.ts`), so a cell is `#BUSY!` and a note's answer pending until the
	answer arrives, in a note's calculations and `=` formulas, a drawing's texts and a spreadsheet's cells.
	The engine is the real host and job cache over the real nerdamer and calculus jobs, run on the test's
	thread behind a structured clone, as `calculus.test.ts` builds it. (Not a shared fixture: outside a
	test file an import of the job files fails `libraries.test.ts`, which keeps them out of main.js.)
*/

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { evaluateNote, type Evaluation, type NoteContext } from '../../variables/evaluate'
import type { Result } from '../../variables/expression'
import { answerText } from '../../variables/render'
import { scan } from '../../variables/scan'
import { MathHost, type EngineThread, type HostPlatform } from '../engines/host'
import calculusJobs from '../engines/jobs/calculus'
import nerdamerJobs from '../engines/jobs/nerdamer'
import { installMathJobs, MathJobs } from '../jobs'
import { isRich } from '../value'
import { noteText } from '../value-text'
import type { JobRequest, JobScope, WorkerMessage } from '../worker/protocol'
import { jobTable, serve } from '../worker/serve'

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

/**
 * @description Installs the in-process engine as the maths jobs every formula asks (side effect: global
 * until disposed), with a minute for each job.
 * @returns a function that uninstalls and stops it
 */
function startTestEngine(): () => void {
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

/**
 * @description Reads `read` until `pending` says its value no longer waits for an answer (each read finds the
 * answers that arrived since).
 * @throws Error when it still waits after about 10 seconds
 */
async function settled<T>(read: () => T, pending: (value: T) => boolean): Promise<T> {
	for (let i = 0; i < 2000; i++) {
		const value = read()
		if (!pending(value)) return value
		await Bun.sleep(5)
	}
	throw new Error('The answer never arrived.')
}

let stopEngine = () => {}
beforeAll(() => {
	stopEngine = startTestEngine()
})
afterAll(() => stopEngine())

const context: NoteContext = { external: () => ({ error: 'No such note' }), isThisNote: () => false }

/** Whether a note result is an answer still being worked out. */
const isPending = (result: Result) => 'error' in result && result.job !== undefined

/** A note's evaluation once every answer it waits for has arrived. */
const evaluated = (note: string): Promise<Evaluation> => settled(() => evaluateNote(scan(note), context), (evaluation) => evaluation.answers.some(({ result }) => isPending(result)))

/** Whether a cell's value is `#BUSY!`. */
const isBusy = (value: unknown) => typeof value === 'object' && value !== null && 'error' in value && (value as { error: string }).error === '#BUSY!'

/** A1's formula: its value when first worked out, and once its answer has arrived (an expression as a note shows it). */
async function cell(formula: string, more: Record<string, string> = {}): Promise<{ first: unknown; answer: unknown }> {
	const book = workbookWith({ A1: formula, ...more })
	const first = valueOf(book, 'A1')
	const value = await settled(() => {
		book.refreshPending()
		return valueOf(book, 'A1')
	}, isBusy)
	return { first, answer: isRich(value as never) ? noteText(value as never) : value }
}

describe('in a cell', () => {
	test('busy first, then the answer: linear with a coefficient in t, separable, and implicit', async () => {
		expect(await cell('=DSOLVE(D($y, $t) == $t * $y, $y, $t)')).toEqual({ first: expect.objectContaining({ error: '#BUSY!' }), answer: '$C * EXP($t^2 / 2)' })
		expect((await cell('=DSOLVE(D($y, $t) == $y^2, $y, $t, 0, 1)')).answer).toBe('-1 / ($t - 1)')
		expect((await cell('=DSOLVE($t * D($y, $t) == $y, $y, $t, 1, 2)')).answer).toBe('2 $t')
		expect((await cell('=DSOLVE(D($y, $t) == $t / $y, $y, $t)')).answer).toBe('Implicit: $y^2 / 2 == $t^2 / 2 + $C')
	})

	test("the constant-coefficient forms stay on the main thread, answered at once", async () => {
		expect(await cell('=DSOLVE(D($y, $t) == 2 * $y, $y, $t)')).toEqual({ first: expect.objectContaining({ kind: 'expression' }), answer: '$C * EXP(2 $t)' })
	})

	test('a forcing in t that the constant-coefficient rules refuse is solved exactly, 50 Hz included', async () => {
		const { answer } = await cell('=DSOLVE(D($y, $t) == SIN(2 * PI() * 50 * $t) - $y, $y, $t)')
		expect(answer).toBe('$C * EXP(-$t) - 100 * COS(100 $t * PI()) * PI() / (1 + 10000 * PI()^2) + SIN(100 $t * PI()) / (1 + 10000 * PI()^2)')
	})

	test('a first-order equation whose constant-coefficient answer fails its check goes on to the worker', async () => {
		// Read as y' = y (the extra term is 0 at every y the form is read at), so C e^t fails the check; the
		// worker takes it as separable and finds no antiderivative of 1 / h(y) to give.
		const { answer } = await cell('=DSOLVE($y + $y * ($y - 1) * ($y - 0.7) * ($y + 1.9) * ($y - 1.3), $y, $t)')
		expect(answer).toMatchObject({ error: '#NUM!', message: expect.stringContaining('found none it could check') })
	})

	test("a cell's value is a coefficient", async () => {
		expect((await cell('=DSOLVE(D($y, $t) == B1 * $t * $y, $y, $t)', { B1: '3' })).answer).toBe('$C * EXP(3 $t^2 / 2)')
	})

	test('refused: neither linear nor separable, an unknown it can’t hold, not linear in the derivative', async () => {
		expect((await cell('=DSOLVE(D($y, $t) == SIN($t * $y), $y, $t)')).answer).toMatchObject({ error: '#NUM!', message: expect.stringContaining('ODE solves this one numerically') })
		// Refused before any job: $k can't be in the answer.
		expect(await cell('=DSOLVE(D($y, $t) == $k * $t * $y, $y, $t)')).toMatchObject({ first: { error: '#VALUE!', message: expect.stringContaining('$k has no value here') } })
		expect((await cell('=DSOLVE(D($y, $t)^2 == $y * $t, $y, $t)')).answer).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('write the equation solved for D($y, $t)') })
	})
})

describe('in a note', () => {
	test("calculations and a = formula, with the note's own $t above not fixing the variable", async () => {
		const note = ['**$t = 5**', 'DSOLVE(D($y, $t) == $t * $y, $y, $t) =', 'DSOLVE($y^2, $y, $t, 0, 1) =', 'DSOLVE($t / $y, $y, $t) =', '=DSOLVE(D($y, $t) == $y * (1 - $y), $y, $t, 0, 0.5)'].join('\n')
		const { answers } = await evaluated(note)
		expect(answers.map(answerText)).toEqual([' $C * EXP($t^2 / 2)', ' -1 / ($t - 1)', ' Implicit: $y^2 / 2 == $t^2 / 2 + $C', ' = EXP($t) / (EXP($t) + 1)'])
	})

	test('pending while the worker works, as every maths job is', () => {
		const [{ result }] = evaluateNote(scan('DSOLVE(D($y, $t) == $t^3 * $y, $y, $t) ='), context).answers
		expect(isPending(result)).toBe(true)
	})
})

describe('in a drawing', () => {
	test("a text box's calculation", async () => {
		const box: BoxElement = { id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text: 'DSOLVE(D($y, $t) == $r * $t * $y, $y, $t, 0, 1) =' }
		const found = scan(`**$r = 2**\n\n${drawingBlock({ version: 1, elements: [box] })}\n`)
		const values = await settled(
			() => drawingValues(found.drawings![0], evaluateNote(found, context)),
			(read) => read.answers.get('a')!.some(({ result }) => isPending(result))
		)
		expect(answerText(values.answers.get('a')![0])).toBe(' EXP($t^2)')
	})
})
