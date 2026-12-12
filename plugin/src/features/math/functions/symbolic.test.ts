import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { resolveData } from '../../charts/resolve-data'
import { bindingResult } from '../../drawings/values'
import { calc, valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import type { ExternalResolver } from '../../sheets/engine/workbook'
import { excelFormula } from '../../sheets/xlsx-write'
import { paragraphAbove } from '../../variables/escape'
import { evaluateNote, type Evaluation } from '../../variables/evaluate'
import { formatValue, parseStrict, type Result } from '../../variables/expression'
import { inlineSpans } from '../../variables/inline'
import { answerToWrite } from '../../variables/render'
import { scan } from '../../variables/scan'
import { evaluateFormula } from '../../variables/spreadsheet-functions'
import { MathHost, type EngineThread, type HostPlatform } from '../engines/host'
import nerdamerJobs from '../engines/jobs/nerdamer'
import { installMathJobs, MathJobs } from '../jobs'
import { readExpression } from '../symbolic/read'
import { exact, expression, isRich, type Expression } from '../value'
import { exactText, noteText, readExact } from '../value-text'
import type { JobRequest, JobScope, WorkerMessage } from '../worker/protocol'
import { jobTable, serve } from '../worker/serve'
import { expressionArgument, symbolicFunctions } from './symbolic'

/*
	The symbolic functions end to end, in every place: a note's calculations and assignments, `=` formulas,
	spreadsheet cells, a drawing's shape settings and a chart's data. The engine is the real host and job
	cache over the real nerdamer jobs, run on the test's thread behind a structured clone (as a worker's
	messages are), so an answer arrives later exactly as in Obsidian.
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
		serve(this.#scope, jobTable([nerdamerJobs]))
	}

	postMessage(request: JobRequest) {
		const data = structuredClone(request)
		setTimeout(() => void this.#scope.onmessage?.({ data }))
	}

	terminate() {
		this.#scope.onmessage = null
	}
}

let disposeEngine: () => void = () => {}

beforeAll(() => {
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
	disposeEngine = () => {
		uninstall()
		jobs.dispose()
		host.dispose()
	}
})
afterAll(() => disposeEngine())

/** Whether a note result is an answer still being worked out. */
const isPending = (result: Result) => 'error' in result && result.job !== undefined

/** Evaluates `read` until it no longer waits for an answer (each run finds the answers that arrived since). */
async function settled<T>(read: () => T, pending: (value: T) => boolean): Promise<T> {
	for (let i = 0; i < 400; i++) {
		const value = read()
		if (!pending(value)) return value
		await Bun.sleep(5)
	}
	throw new Error('The answer never arrived.')
}

/** A note's evaluation once every answer it waits for has arrived. */
function evaluated(note: string): Promise<Evaluation> {
	const context = { external: () => ({ error: 'No such note' }), isThisNote: () => false }
	return settled(
		() => evaluateNote(scan(note), context),
		(evaluation) => evaluation.answers.some(({ result }) => isPending(result)) || evaluation.assignments.some(({ result }) => isPending(result))
	)
}

/** The answer a note shows for its last calculation, as shown (an error as `error: …`). */
async function answer(note: string): Promise<string> {
	const { answers } = await evaluated(note)
	const { result } = answers.at(-1)!
	return 'error' in result ? `error: ${result.error}` : formatValue(result.value)
}

describe('in a note', () => {
	test('the task’s examples', async () => {
		expect(await answer('SIMPLIFY(($x^2 - 1) / ($x - 1)) =')).toBe('$x + 1')
		expect(await answer('SIMPLIFY($x/2 + $x/3) =')).toBe('5 $x / 6')
		expect(await answer('EXPAND(($x + 2)^3) =')).toBe('$x^3 + 6 $x^2 + 12 $x + 8')
		expect(await answer('FACTOR($x^2 - 5 * $x + 6) =')).toBe('($x - 2)($x - 3)')
		expect(await answer('SUBS($x^2 + 1, $x, 3) =')).toBe('10')
	})

	test('COLLECT and CANCEL', async () => {
		expect(await answer('COLLECT($a * $x + $b * $x + $x^2 + $c, $x) =')).toBe('$x^2 + ($a + $b) $x + $c')
		expect(await answer('CANCEL(($x^2 + 2 * $x + 1) / ($x^2 - 1)) =')).toBe('($x + 1) / ($x - 1)')
	})

	test('a variable assigned above is its value; one assigned nothing is an unknown (Math Q1)', async () => {
		expect(await answer('**$a = 3**\n\nSIMPLIFY($a * $x + $x) =')).toBe('4 $x')
		expect(await answer('SIMPLIFY($a * $x + $x) =\n\n**$a = 3**')).toBe('$x($a + 1)')
	})

	test('a variable holding an expression is its tree, so answers build on each other', async () => {
		expect(await answer('**$e = EXPAND(($x + 1)^2)**\n\nFACTOR($e) =')).toBe('($x + 1)^2')
		expect(await answer('SIMPLIFY(EXPAND(($x + 1)^2) - $x^2) =')).toBe('2 $x + 1')
	})

	test('SUBS puts values in at once: they may be expressions, and may swap unknowns', async () => {
		expect(await answer('SUBS($x^2, $x, $y + 1) =')).toBe('($y + 1)^2')
		expect(await answer('SUBS($x - $y, $x, $y, $y, $x) =')).toBe('-$x + $y')
		expect(await answer('SUBS($x / 3, $x, 1) =')).toBe('1/3')
	})

	test('SUBS reaches the unknowns in what is already worked out: a variable holding an expression, a nested answer', async () => {
		expect(await answer('**$e = EXPAND(($x + 1)^2)**\n\nSUBS($e, $x, 3) =')).toBe('16')
		expect(await answer('SUBS(EXPAND(($x + 1)^2), $x, 3) =')).toBe('16')
		expect(await answer('SUBS(SIMPLIFY($x + $x), $x, 5) =')).toBe('10')
		expect(await answer('SUBS(SUBS($x + $y, $y, 1), $x, 2) =')).toBe('3')
		// Swapped all at once there too.
		expect(await answer('**$d = SIMPLIFY($x - $y)**\n\nSUBS($d, $x, $y, $y, $x) =')).toBe('-$x + $y')
		// A call nerdamer can't take stays refused around the unknown, as anywhere in these functions.
		expect(await answer('SUBS(ROUND($x, 2), $x, 3.14159) =')).toStartWith("error: ROUND can't be worked with symbolically around an unknown.")
	})

	test('a call nerdamer can’t take is worked out first where it can be, and refused around an unknown', async () => {
		expect(await answer('SIMPLIFY(ROUND(2.567, 2) * $x) =')).toBe('2.57 $x')
		expect(await answer('SIMPLIFY(ROUND($x, 2)) =')).toStartWith("error: ROUND can't be worked with symbolically around an unknown.")
	})

	test('a function Sheets has keeps Sheets’ error where no unknown is in it (Math Q7), and stays exact otherwise', async () => {
		expect(await answer('SIMPLIFY(SQRT(-4)) =')).toStartWith('error: Function SQRT parameter 1 value is negative')
		expect(await answer('SIMPLIFY(LN(-1) + $x) =')).toStartWith('error: ')
		expect(await answer('IFERROR(SIMPLIFY(SQRT(-4) * $x), 0) =')).toBe('0')
		expect(await answer('SIMPLIFY(SQRT(8)) =')).toBe('2 * SQRT(2)')
		// An unknown's value put in by SUBS is worked with as algebra does, past where Sheets' SQRT stops.
		expect(await answer('SUBS(SQRT($x), $x, -4) =')).toBe('2i')
	})

	test('Maths notation inside: `√` is SQRT and `!` is FACT; `∛`, `∜`, π, e and implicit products as the parser reads them', async () => {
		expect(await answer('SIMPLIFY(√$x * √$x) =')).toBe('$x')
		expect(await answer('SIMPLIFY(2√8) =')).toBe('4 * SQRT(2)')
		expect(await answer('SIMPLIFY(√-4 * $x) =')).toStartWith('error: Function SQRT parameter 1 value is negative')
		expect(await answer('SIMPLIFY(5! $x) =')).toBe('120 $x')
		expect(await answer('SIMPLIFY($x!) =')).toStartWith("error: FACT can't be worked with symbolically around an unknown.")
		// Real roots (`∛-8` is -2) are worked out, and refused around an unknown.
		expect(await answer('SIMPLIFY(∛-8 $x) =')).toBe('-2 $x')
		expect(await answer('SIMPLIFY(∛$x) =')).toStartWith("error: This can't be part of an expression with an unknown in it")
		expect(await answer('EXPAND(2($x + 1)($x - 1)) =')).toBe('2 $x^2 - 2')
		expect(await answer('SIMPLIFY(e^$x * e^$x) =')).toBe('EXP(2 $x)')
	})

	test('a tree nerdamer can’t take is refused on the spot, before any job is asked', () => {
		const unknowns = { variable: () => undefined, value: () => null, exactly: () => null }
		const refused = expressionArgument(parseStrict('ROUND($x, 2) + 1')!, unknowns)
		expect(refused).toMatchObject({ error: '#VALUE!', message: expect.stringContaining("ROUND can't be worked with symbolically") })
		expect(expressionArgument(parseStrict('SQRT($x) + 0.5')!, unknowns)).toEqual({
			type: 'binary',
			op: '+',
			left: { type: 'call', name: 'SQRT', args: [{ type: 'symbol', name: 'x' }] },
			right: { type: 'value', value: exact(1n, 2n) }
		})
	})

	test('wrong arguments say so', async () => {
		expect(await answer('SUBS($x^2, $x, 3, $y) =')).toBe('error: SUBS takes the expression, then each unknown followed by its value.')
		expect(await answer('SUBS($x^2, $x) =')).toBe('error: Wrong number of arguments to SUBS. Expected at least 3 arguments, but got 2 arguments.')
		expect(await answer('**$x = 2**\n\nSUBS($x^2, $x, 3) =')).toBe('error: SUBS needs an unknown here, but $x has a value at this place.')
		expect(await answer('COLLECT($x^2, 2) =')).toBe('error: COLLECT needs an unknown such as $x here.')
		expect(await answer('SUBS($x + $y, $x, 1, $x, 2) =')).toBe('error: SUBS is given $x twice.')
		expect(await answer('SIMPLIFY("a" + $x) =')).toBe('error: "a" is text, which can\'t be part of an expression.')
		expect(await answer('SIMPLIFY(1 / ($x - $x)) =')).toBe('error: Division by zero is not defined!')
	})

	test('an answer arrives later: the first evaluation is pending, with its job', () => {
		const first = evaluateNote(scan('EXPAND(($x + 7)^5) ='), { external: () => ({ error: 'none' }), isThisNote: () => false })
		expect(isPending(first.answers[0].result)).toBe(true)
	})

	test('an assignment holds the expression, saved in its exact text', async () => {
		const { finalValues } = await evaluated('**$e = EXPAND(($x - 1)^2)**')
		const value = (finalValues.get('e') as { value: Expression }).value
		expect(noteText(value)).toBe('$x^2 - 2 $x + 1')
		expect(readExpression(exactText(value))?.node).toEqual(value.node)
	})
})

describe('Math Q2: only symbolic functions see unknowns, so a typo stays visible', () => {
	test('a calculation, a Sheets function and a `=` formula reading an unassigned variable say it isn’t assigned', async () => {
		expect(await answer('$totl * 2 =')).toBe('error: $totl is not assigned above this line')
		expect(await answer('ROUND($totl, 2) =')).toBe('error: $totl is not assigned above this line')
		const formula = evaluateFormula('=$totl*2', { variable: (name) => ({ error: `$${name} is not assigned above this line` }), reference: () => ({ error: 'none' }), isAssigned: () => false })
		expect(formula).toEqual({ error: '$totl is not assigned above this line' })
	})

	test('in a cell too: `=$totl*2` is #NAME? while `=SIMPLIFY($totl*2)` keeps the unknown', async () => {
		expect(calc('=$totl*2')).toEqual({ error: '#NAME?', message: "Unknown variable: '$totl'." })
		const book = workbookWith({ A1: '=SIMPLIFY($totl*2)' })
		const value = await settled(
			() => {
				book.refreshPending()
				return valueOf(book, 'A1')
			},
			(cell) => typeof cell === 'object' && cell !== null && 'error' in cell && cell.error === '#BUSY!'
		)
		expect(isRich(value) && noteText(value)).toBe('2 $totl')
	})
})

describe('in `=` formulas, cells, drawings and charts', () => {
	/** A cell's value once its answer has arrived. */
	async function cellValue(cells: Record<string, string>, address: string, external?: ExternalResolver) {
		const book = workbookWith(cells, external ? { external } : {})
		return settled(
			() => {
				book.refreshPending()
				return valueOf(book, address)
			},
			(cell) => typeof cell === 'object' && cell !== null && 'error' in cell && cell.error === '#BUSY!'
		)
	}

	test('a `=` formula in a note reads unknowns as note maths does', async () => {
		expect(await answer('=SIMPLIFY($x + $x)')).toBe('2 $x')
		expect(await answer('**$a = 5**\n\n=EXPAND(($x + $a)^2)')).toBe('$x^2 + 10 $x + 25')
	})

	test('a cell: an unknown, a named cell’s value, and a note value read from outside', async () => {
		const shown = (value: unknown) => (isRich(value) ? noteText(value) : value)
		expect(shown(await cellValue({ A1: '=FACTOR($x^2-1)' }, 'A1'))).toBe('($x - 1)($x + 1)')
		expect(shown(await cellValue({ A1: '$a =3', A2: '=SIMPLIFY($a*$x)' }, 'A2'))).toBe('3 $x')
		const outside: ExternalResolver = { variable: (name) => (name === 'b' ? 4 : undefined), reference: () => null }
		expect(shown(await cellValue({ A1: '=SIMPLIFY($b*$x)' }, 'A1', outside))).toBe('4 $x')
		expect(await cellValue({ A1: '=SUBS($x^2,$x,3)' }, 'A1')).toBe(9)
		expect(await cellValue({ A1: '=SUBS($x/3,$x,1)' }, 'A1')).toEqual(exact(1n, 3n))
	})

	test('a cell whose unknown a note later assigns is worked out again with the value', async () => {
		const values = new Map<string, number>()
		const outside: ExternalResolver = { variable: (name) => values.get(name), reference: () => null }
		const book = workbookWith({ A1: '=SIMPLIFY($b*$x)' }, { external: outside })
		const read = () =>
			settled(
				() => {
					book.refreshPending()
					return valueOf(book, 'A1')
				},
				(cell) => typeof cell === 'object' && cell !== null && 'error' in cell && cell.error === '#BUSY!'
			)
		expect(noteText((await read()) as Expression)).toBe('$b $x')
		values.set('b', 3)
		book.refreshExternal()
		expect(noteText((await read()) as Expression)).toBe('3 $x')
	})

	test('a template cell reading its own name, and a named cell, are never unknowns', async () => {
		const shown = (value: unknown) => (isRich(value) ? noteText(value) : value)
		expect(shown(await cellValue({ A1: '{{$t = 2}} and {{=SIMPLIFY($t*$x)}}' }, 'A1'))).toBe('2 and 2 $x')
	})

	test('a cell whose outside variable is an error stays that error, not an unknown', async () => {
		const erring: ExternalResolver = { variable: () => undefined, isUnknown: (name) => name !== 'bad', reference: () => null }
		const book = workbookWith({ A1: '=SIMPLIFY($bad*$x)' }, { external: erring })
		expect(valueOf(book, 'A1')).toEqual({ error: '#NAME?', message: "Unknown variable: '$bad'." })
	})

	test('a drawing’s shape setting and a chart’s data see unknowns as a calculation at their place does', async () => {
		const note = '**$side = 3**\n\n**$area = SUBS($x^2, $x, $side)**\n'
		const evaluation = await evaluated(note)
		const at = note.length
		const setting = await settled(
			() => bindingResult('SUBS($x^2 + 1, $x, 2)', { at, evaluation }),
			(result) => isPending(result)
		)
		expect(setting).toEqual({ value: 5 })
		expect(evaluation.resolverAt(at).isAssigned?.('x')).toBe(false)
		expect(evaluation.resolverAt(at).isAssigned?.('side')).toBe(true)
		const data = resolveData({ rows: [['Area', '$area']] }, { position: at, resolverAt: (position) => evaluation.resolverAt(position) })
		expect('table' in data && data.table.rows).toEqual([['Area', 9]])
	})
})

describe('writing an answer into the note', () => {
	/** What Tab writes after the last calculation of a one-line note, and the line it makes. */
	async function written(line: string): Promise<{ inserted: string; result: string }> {
		const { answers } = await evaluated(line)
		const found = answers.at(-1)!
		const inserted = answerToWrite(found, line.slice(0, found.query.answerAt), '', false)!
		return { inserted, result: line.slice(0, found.query.answerAt) + inserted }
	}

	test('`\\$` goes only where Obsidian would pair a `$` as maths (Math Q4), so the line holds no maths', async () => {
		const { inserted, result } = await written('FACTOR(\\$x^2 - 1) =')
		expect(inserted).toBe(' ($x - 1)(\\$x + 1)')
		expect(inlineSpans(result)).toEqual([])
		// Unescaped, the two would pair into maths.
		expect(inlineSpans(result.replace('(\\$x + 1)', '($x + 1)'))).not.toEqual([])
		// Where nothing would pair (one `$` in the answer, every one before it escaped), nothing is escaped.
		const plain = await written('SIMPLIFY(\\$x + \\$x) =')
		expect(plain.inserted).toBe(' 2 $x')
		expect(inlineSpans(plain.result)).toEqual([])
	})

	test('a `$` on a line above in the paragraph counts too: Obsidian pairs across the paragraph’s lines', async () => {
		const above = '$a = 1'
		const line = 'FACTOR(\\$x^2 - 1) ='
		const { answers } = await evaluated(`${above}\n${line}`)
		const found = answers.at(-1)!
		const inserted = answerToWrite(found, line, paragraphAbove([above], line), false)!
		expect(inserted).toBe(' (\\$x - 1)(\\$x + 1)')
		expect(inlineSpans(`${above}\n${line}${inserted}`)).toEqual([])
		// Without the line above, the first `$x` would pair with the `$a` into maths.
		expect(inlineSpans(`${above}\n${line} ($x - 1) * (\\$x + 1)`)).not.toEqual([])
	})

	test('the written answer reads back as the very expression, and works out again to it', async () => {
		const { inserted } = await written('EXPAND(($x + 2)^3) =')
		const { answers } = await evaluated('EXPAND(($x + 2)^3) =')
		const shown = (answers[0].result as { value: Expression }).value
		expect(readExpression(inserted)?.node).toEqual(shown.node)
		expect(await answer(`EXPAND(${inserted.trim()}) =`)).toBe('$x^3 + 6 $x^2 + 12 $x + 8')
	})

	test('in code nothing is escaped; a plain answer escapes every `$`, as before', async () => {
		const { answers } = await evaluated('SIMPLIFY($x + $x) =')
		expect(answerToWrite(answers[0], 'SIMPLIFY($x + $x) =', '', true)).toBe(' 2 $x')
		const plain = { query: answers[0].query, result: { value: '$5 or $6' } }
		expect(answerToWrite(plain, '', '', false)).toBe(' \\$5 or \\$6')
	})
})

describe('names and export', () => {
	test('none is a Google Sheets name, every one reads trees and runs in the worker', () => {
		expect(symbolicFunctions.map((d) => d.name)).toEqual(['SIMPLIFY', 'EXPAND', 'FACTOR', 'COLLECT', 'CANCEL', 'SUBS'])
		for (const definition of symbolicFunctions) {
			expect(definition.call).toBe('nodes')
			expect(definition.engine).toBe('worker')
		}
	})

	test('an xlsx export writes their formulas as values: Excel’s EXPAND is another function', () => {
		for (const { name } of symbolicFunctions) expect(excelFormula(`=${name}(2)`, 1, new Map())).toBeNull()
		expect(excelFormula('=ROUND(2)', 1, new Map())).toBe('ROUND(2)')
	})

	test('an expression of no unknown (`2 * SQRT(2)`) is saved and read back as the expression', async () => {
		const { answers } = await evaluated('SIMPLIFY(SQRT(8)) =')
		const value = (answers[0].result as { value: Expression }).value
		expect(exactText(value)).toBe('2 * SQRT(2)')
		// What `variables exact` holds reads back as the expression, not as text.
		expect(readExact(exactText(value))).toEqual(expression(value.node))
		// …and only with the functions such answers hold: a hand-typed formula stays text.
		expect(readExact('2 * ROUND(2)')).toBeUndefined()
	})
})
