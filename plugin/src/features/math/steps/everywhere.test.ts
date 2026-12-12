import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drawingBlock } from '../../drawings/format'
import type { Drawing } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { evaluateNote, type Evaluation, type NoteContext } from '../../variables/evaluate'
import { AnswerWidget } from '../../variables/live-preview'
import { answerHover } from '../../variables/render'
import { scan } from '../../variables/scan'
import { blockEnd, lineWorking, stepsInsert } from '../../variables/steps-command'
import { cellSteps } from './cell-steps'
import { MathHost, type EngineThread, type HostPlatform } from '../engines/host'
import calculusJobs from '../engines/jobs/calculus'
import nerdamerJobs from '../engines/jobs/nerdamer'
import solveJobs from '../engines/jobs/nerdamer-solve'
import { installMathJobs, MathJobs } from '../jobs'
import type { JobRequest, JobScope, WorkerMessage } from '../worker/protocol'
import { jobTable, serve } from '../worker/serve'
import { latexMaths, workingCallout, workingLines } from './print'

/*
	Steps in every place an answer shows: a note's answers (Live Preview and Reading view both show
	`answerHover`), the command that writes them into the note, a drawing's text boxes, and a spreadsheet's
	cells. The engine is the real host and job cache over the real nerdamer jobs.
*/

/*
	The engine: the same set-up as `functions/symbolic.test.ts`. (It lives here, not in a shared file: only test
	files may import the job files, `libraries.test.ts`.)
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
		serve(this.#scope, jobTable([nerdamerJobs, calculusJobs, solveJobs]))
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
 * @description Installs the engine. Side effect: the installed job cache is this one until disposed.
 * @returns a function that removes it again (call it in `afterAll`)
 */
export function installNerdamerEngine(): () => void {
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
	const host = new MathHost('', platform, { timeLimitMs: 30_000, idleMs: 60 * 60 * 1000 })
	const jobs = new MathJobs(host, platform, { timeLimitMs: 30_000 })
	const uninstall = installMathJobs(jobs)
	return () => {
		uninstall()
		jobs.dispose()
		host.dispose()
	}
}

/**
 * @description Reads `read` until `pending` says it no longer waits (each read finds the answers that
 * arrived since).
 * @throws Error when it still waits after two seconds
 */
export async function settled<T>(read: () => T, pending: (value: T) => boolean): Promise<T> {
	for (let i = 0; i < 400; i++) {
		const value = read()
		if (!pending(value)) return value
		await Bun.sleep(5)
	}
	throw new Error('The answer never arrived.')
}

let dispose: () => void = () => {}
beforeAll(() => {
	dispose = installNerdamerEngine()
})
afterAll(() => dispose())

const context: NoteContext = { external: () => ({ error: 'No such note' }), isThisNote: () => false }

/** Whether an evaluation still waits for an answer. */
const waiting = (evaluation: Evaluation) => evaluation.answers.some(({ result }) => 'error' in result && result.job !== undefined)

/** A note's evaluation once every answer it waits for has arrived. */
const evaluated = (note: string) => settled(() => evaluateNote(scan(note), context), waiting)

const expandLines = [
	'Steps:',
	'($x + 2)^2',
	'= $x^2 + 2 $x * 2 + 2^2   (Square of a sum: (a + b)² = a² + 2ab + b²)',
	'= $x^2 + 4 $x + 4   (Work out each term)'
]

describe('in a note', () => {
	test('an answer’s hover lists its steps', async () => {
		const { answers } = await evaluated('EXPAND(($x + 2)^2) =')
		expect(answerHover(answers[0])).toBe(expandLines.join('\n'))
	})

	test('the steps start from the values put in: a variable above is its value', async () => {
		const { answers } = await evaluated('**$a = 3**\n\nFACTOR($x^2 - $a^2) =')
		expect(answerHover(answers[0])?.split('\n').slice(1)).toEqual([
			'$x^2 - 3^2',
			'= $x^2 - 9   (Work out each term)',
			'= ($x - 3)($x + 3)   (Difference of two squares: a² - b² = (a - b)(a + b))'
		])
	})

	test('a `=` formula in a note', async () => {
		const { answers } = await evaluated('=EXPAND(($x + 2)^2)')
		expect(answerHover(answers[0])).toBe(expandLines.join('\n'))
	})

	test('no steps when the answer isn’t the function’s, or the function has no steps for it', async () => {
		const { answers } = await evaluated('EXPAND(($x + 2)^2) + 1 =\n\nFACTOR($x^2 + 1) =\n\n2 + 2 =\n\nSUBS(EXPAND(($x + 2)^2), $x, 1) =')
		// (The last uses EXPAND's answer on the way, but its own answer, 9, isn't EXPAND's.)
		expect(answers.map((answer) => 'value' in answer.result)).toEqual([false, true, true, true])
		expect(answers.map(answerHover)).toEqual([null, null, null, null])
	})

	test('inside a function another worked out first: the outer one’s steps, from its worked-out argument', async () => {
		const { answers } = await evaluated('FACTOR(EXPAND(($x + 1)($x - 1))) =')
		expect(answerHover(answers[0])?.split('\n').slice(1)).toEqual(['$x^2 - 1', '= ($x - 1)($x + 1)   (Difference of two squares: a² - b² = (a - b)(a + b))'])
	})
})

describe('D, INTEGRAL and SOLVE in a note', () => {
	test('each answer’s hover lists its steps', async () => {
		const { answers } = await evaluated(
			'D($x * SIN($x), $x) =\n\nINTEGRAL(COS($x), $x) =\n\nSOLVE($x^2 - 5 * $x + 6 == 0, $x) =\n\nSOLVE({$a + $b == 10, $a - $b == 2}, {$a, $b}) ='
		)
		const hovers = answers.map((answer) => answerHover(answer)?.split('\n') ?? null)
		expect(hovers[0]?.slice(0, 3)).toEqual(['Steps:', 'D($x * SIN($x), $x)', '= D($x, $x) * SIN($x) + $x * D(SIN($x), $x)   (Product rule)'])
		expect(hovers[1]).toEqual(['Steps:', 'INTEGRAL(COS($x), $x)', '= SIN($x)   (Standard integral of COS)'])
		expect(hovers[2]?.at(-1)).toBe('$x = 2 or $x = 3   (Solve each)')
		expect(hovers[3]?.at(-1)).toBe('$a = 6, $b = 4   (Put the values found into equation 1)')
	})

	test('the written steps of a SOLVE hold equations, and still nothing calculates or assigns', async () => {
		const note = [
			'SOLVE($x^2 - 5 * $x + 6 == 0, $x) =',
			'D($x^3, $x) =',
			'INTEGRAL(2 * $x * COS($x^2), $x) =',
			'SOLVE($x / ($x - 1) == 1 / ($x - 1), $x) =',
			'SOLVE({$a + $b == 10, $a - $b == 2}, {$a, $b}) ='
		].join('\n\n')
		const before = await evaluated(note)
		const workings = before.answers.map((answer) => lineWorking(before, answer.query.start, answer.query.end))
		// Premise: every kind of callout is written, so each is graded below.
		expect(workings.map((working) => working !== null)).toEqual([true, true, true, true, true])
		const callouts = workings.map((working) => workingCallout(working!))
		expect(callouts[0]).toContain('x = 2 \\text{ or } x = 3')
		expect(callouts[2]).toContain('\\int')
		expect(callouts[3]).toContain('\\text{no solution}')
		expect(callouts[4]).toContain('> & \\begin{cases} a + b = 10 \\\\ a - b = 2 \\end{cases} \\\\')
		const written = `${note}\n\n${callouts.join('\n\n')}`
		const after = await evaluated(written)
		expect(after.answers.map((answer) => answer.query.expression)).toEqual(before.answers.map((answer) => answer.query.expression))
		expect(after.assignments).toEqual(before.assignments)
		expect(scan(written).equations).toEqual(scan(note).equations)
	})
})

describe('in Live Preview', () => {
	test('an answer is drawn again when the same answer comes from other inputs, so its hover follows', async () => {
		const answerIn = async (a: number) => (await evaluated(`**$a = ${a}**\n\nSIMPLIFY($x + $a - $a) =`)).answers[0]
		const [one, two, oneAgain] = [await answerIn(1), await answerIn(2), await answerIn(1)]
		expect(answerHover(one)).not.toBe(answerHover(two))
		expect(new AnswerWidget(one, '$x', null, true).eq(new AnswerWidget(two, '$x', null, true))).toBe(false)
		expect(new AnswerWidget(one, '$x', null, true).eq(new AnswerWidget(oneAgain, '$x', null, true))).toBe(true)
	})
})

describe('written into the note', () => {
	test('the command finds the answer on the line and writes a folded callout after it', async () => {
		const note = 'Intro\nEXPAND(($x + 2)^2) =\nAfter'
		const evaluation = await evaluated(note)
		const from = note.indexOf('EXPAND')
		const working = lineWorking(evaluation, from, from + 'EXPAND(($x + 2)^2) ='.length)
		expect(working).not.toBeNull()
		expect(lineWorking(evaluation, 0, 'Intro'.length)).toBeNull()
		expect(stepsInsert(working!)).toBe(
			[
				'',
				'',
				'> [!example]- Steps',
				'> $$',
				'> \\begin{aligned}',
				'> & \\left(x + 2\\right)^{2} \\\\',
				'> &= x^{2} + 2 x \\cdot 2 + 2^{2} && \\text{Square of a sum: (a + b)² = a² + 2ab + b²} \\\\',
				'> &= x^{2} + 4 x + 4 && \\text{Work out each term}',
				'> \\end{aligned}',
				'> $$'
			].join('\n')
		)
	})

	test('the callout goes after the block the line is in, so it never splits a table or a list', () => {
		const lines = ['Intro', '', '| a | b |', '| - | - |', '| EXPAND(($x + 1)^2) = | 2 |', '| 3 | 4 |', '', 'After']
		expect(blockEnd(4, lines.length, (n) => lines[n])).toBe(5)
		expect(blockEnd(0, lines.length, (n) => lines[n])).toBe(0)
		expect(blockEnd(7, lines.length, (n) => lines[n])).toBe(7)
	})

	test('a fraction next to a number keeps its dot: 2 · ½ x, never the mixed number 2½ x', () => {
		const node = {
			type: 'binary',
			op: '*',
			left: {
				type: 'binary',
				op: '*',
				left: { type: 'value', value: 2 },
				right: { type: 'binary', op: '/', left: { type: 'value', value: 1 }, right: { type: 'value', value: 2 } }
			},
			right: { type: 'symbol', name: 'x' }
		} as const
		expect(latexMaths(node)).toBe('2 \\cdot \\frac{1}{2} x')
		expect(latexMaths({ type: 'binary', op: '*', left: { type: 'symbol', name: 'x' }, right: { type: 'value', value: 2 } })).toBe('x \\cdot 2')
		expect(latexMaths({ type: 'binary', op: '*', left: { type: 'value', value: 2 }, right: { type: 'symbol', name: 'x' } })).toBe('2 x')
	})

	test('nothing written calculates or assigns: the note answers and saves exactly what it did', async () => {
		const note = '**$a = 2**\n\nFACTOR($x^2 - 5 * $x + 6) =\n\nEXPAND(($x + $a)^2) ='
		const before = await evaluated(note)
		const callouts = [lineWorking(before, 0, note.length)!, ...before.answers.map((answer) => lineWorking(before, answer.query.start, answer.query.end)!)]
		const written = `${note}\n\n${callouts.map((working) => workingCallout(working)).join('\n\n')}`
		const after = await evaluated(written)
		const shape = (evaluation: Evaluation) => ({
			answers: evaluation.answers.map((answer) => answer.query.expression),
			assignments: evaluation.assignments.map((assignment) => assignment.name),
			values: [...evaluation.finalValues.keys()]
		})
		expect(shape(after)).toEqual(shape(before))
		const scanned = scan(written)
		expect(scanned.equations).toEqual(scan(note).equations)
		expect(scanned.references).toEqual(scan(note).references)
	})
})

describe('in a drawing', () => {
	test('a text box’s answer has the same hover', async () => {
		const drawing: Drawing = { version: 1, elements: [{ id: 't', type: 'text', x: 0, y: 0, w: 100, h: 20, text: 'EXPAND(($x + 2)^2) =' }] }
		const note = drawingBlock(drawing)
		const values = await settled(
			() => {
				const noteScan = scan(note)
				return drawingValues(noteScan.drawings![0], evaluateNote(noteScan, context))
			},
			(found) => found.answers.get('t')!.some(({ result }) => 'error' in result && result.job !== undefined)
		)
		expect(answerHover(values.answers.get('t')![0])).toBe(expandLines.join('\n'))
	})
})

describe('in a spreadsheet', () => {
	test('a cell’s formula has the same steps; a cell that only reads it has none', async () => {
		const book = workbookWith({ A1: '=EXPAND(($x + 2)^2)', A2: '=A1' })
		await settled(
			() => {
				book.refreshPending()
				return valueOf(book, 'A1')
			},
			(cell) => typeof cell === 'object' && cell !== null && 'error' in cell && cell.error === '#BUSY!'
		)
		expect(cellSteps(book.jobs('s1', 0, 0), valueOf(book, 'A1'))).toBe(expandLines.join('\n'))
		expect(book.jobs('s1', 1, 0)).toEqual([])
		expect(cellSteps(book.jobs('s1', 1, 0), valueOf(book, 'A2'))).toBeNull()
	})
})

describe('a long working in a hover', () => {
	test('lists the first ten steps and says how many more there are', () => {
		const step = { rule: ['Work out each term'], result: { type: 'symbol', name: 'x' } as const }
		const lines = workingLines({ start: { type: 'symbol', name: 'x' }, steps: Array.from({ length: 13 }, () => step) })
		expect(lines).toHaveLength(2 + 10 + 1)
		expect(lines.at(-1)).toBe('… 3 more steps: use “Write the steps into the note”')
	})
})
