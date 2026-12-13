import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { resolveData } from '../../charts/resolve-data'
import { bindingResult } from '../../drawings/values'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { excelFormula } from '../../sheets/xlsx-write'
import { evaluateNote, type Evaluation } from '../../variables/evaluate'
import { formatAnswer, type Result } from '../../variables/expression'
import { answerToWrite } from '../../variables/render'
import { scan } from '../../variables/scan'
import { MathHost, type EngineThread, type HostPlatform } from '../engines/host'
import calculusJobs from '../engines/jobs/calculus'
import nerdamerJobs from '../engines/jobs/nerdamer'
import { installMathJobs, MathJobs } from '../jobs'
import { readExpression } from '../symbolic/read'
import { isRich, type Expression } from '../value'
import { exactText, noteText, readExact } from '../value-text'
import type { JobRequest, JobScope, WorkerMessage } from '../worker/protocol'
import { jobTable, serve } from '../worker/serve'
import { calculusFunctions } from './calculus'

/*
	The calculus functions end to end, in every place: a note's calculations and assignments, `=` formulas,
	spreadsheet cells, a drawing's shape settings and a chart's data. The engine is the real host and job
	cache over the real nerdamer and calculus jobs, run on the test's thread behind a structured clone (as a
	worker's messages are), so an answer arrives later exactly as in Obsidian.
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
	const host = new MathHost('', platform, { timeLimitMs: 60_000, idleMs: 60 * 60 * 1000 })
	const jobs = new MathJobs(host, platform, { timeLimitMs: 60_000 })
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
	for (let i = 0; i < 2000; i++) {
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

/** The answer a note shows for its last calculation, as shown after its `=` (an error as `error: …`). */
async function answer(note: string): Promise<string> {
	const { answers } = await evaluated(note)
	const { result } = answers.at(-1)!
	return 'error' in result ? `error: ${result.error}` : formatAnswer(result.value)
}

/** Each line's answer, worked out as its own note. */
const answers = (lines: readonly string[]) => Promise.all(lines.map((line) => answer(`${line} =`)))

/** A cell's value once its answer has arrived. */
async function cellValue(cells: Record<string, string>, address: string) {
	const book = workbookWith(cells)
	return settled(
		() => {
			book.refreshPending()
			return valueOf(book, address)
		},
		(cell) => typeof cell === 'object' && cell !== null && 'error' in cell && cell.error === '#BUSY!'
	)
}

/** A cell's value as a note shows an expression in it. */
const shown = (value: unknown) => (isRich(value) ? noteText(value) : value)

/**
 * Checks a table of calculations against the answers a person would write, in a note.
 * @param table - each calculation (without its `=`) and its answer as shown
 */
async function expectTable(table: readonly (readonly [string, string])[]) {
	const found = await answers(table.map(([line]) => line))
	expect(table.map(([line], i) => [line, found[i]])).toEqual(table.map(([line, expected]) => [line, expected]))
}

/** What Tab writes after the last calculation of a one-line note. */
async function written(line: string): Promise<string> {
	const { answers: found } = await evaluated(line)
	const last = found.at(-1)!
	return answerToWrite(last, line.slice(0, last.query.answerAt), '', false)!
}

/** That an assignment's answer is saved as `text` in `variables exact`, and reads back from it as the same value. */
async function expectSaved(note: string, name: string, text: string) {
	const { finalValues } = await evaluated(note)
	const value = (finalValues.get(name) as { value: Expression }).value
	expect(exactText(value)).toBe(text)
	expect(readExact(exactText(value))).toEqual(value)
}

describe('derivatives', () => {
	test('a table of derivatives (each checked against the numbers before it is shown)', async () => {
		await expectTable([
			['D(SIN($x), $x)', 'COS($x)'],
			['D(COS($x), $x)', '-SIN($x)'],
			['D(TAN($x), $x)', 'SEC($x)^2'],
			['D(EXP($x), $x)', 'EXP($x)'],
			['D(LN($x), $x)', '1 / $x'],
			['D(LOG($x), $x)', '1 / ($x * LN(10))'],
			['D(SQRT($x), $x)', '1 / (2 * SQRT($x))'],
			['D(ATAN($x), $x)', '1 / ($x^2 + 1)'],
			['D(ASIN($x), $x)', '1 / SQRT(-$x^2 + 1)'],
			['D(ACOS($x), $x)', '-1 / SQRT(-$x^2 + 1)'],
			['D(SINH($x), $x)', 'COSH($x)'],
			['D(2^$x, $x)', '2^$x * LN(2)'],
			['D($x^$x, $x)', '$x^$x * (LN($x) + 1)'],
			['D(ABS($x), $x)', 'SIGN($x)'],
			['D(5, $x)', '0']
		])
	})

	test('higher orders, order 0, and partial derivatives', async () => {
		await expectTable([
			['D(1/$x, $x, 5)', '-120 / $x^6'],
			['D(SIN($x), $x, 0)', 'SIN($x)'],
			['D($x^3 * $y^2, $x, 3)', '6 $y^2'],
			['D($x^2 * $y, $y)', '$x^2'],
			['D(D($x^2 * $y^3, $x), $y)', '6 $x $y^2']
		])
	})

	test('its value at a point: exact where it is a fraction, a decimal otherwise, the exact form inside EXACTLY', async () => {
		await expectTable([
			['D($x^2, $x, 1, 3)', '6'],
			['D(SIN($x)^2, $x, 1, π/4)', '1'],
			['D(SIN($x), $x, 1, 1)', '0.540302305868'],
			['EXACTLY(D(SIN($x), $x, 1, 1))', 'COS(1)'],
			['SUBS(D($x^3 + SIN($x), $x), $x, 0)', '1']
		])
	})

	test('a function nerdamer can’t differentiate: numerically at a point (Γ′(2) = 1 − γ), refused without one', async () => {
		await expectTable([
			['D(GAMMA($x), $x, 1, 2)', '0.422784335098'],
			['D(GAMMA($x), $x, 2, 2)', '0.823680660854']
		])
		expect(await answer('D(GAMMA($x), $x, 5, 2) =')).toContain('Numerically, D goes up to order 4')
		expect(await answer('D(ROUND($x, 2), $x) =')).toStartWith("error: ROUND can't be worked with symbolically around an unknown.")
	})

	test('GRADIENT, JACOBIAN and HESSIAN', async () => {
		await expectTable([
			['GRADIENT($x^2 * $y, {$x, $y})', '2 $x $y, $x^2'],
			['GRADIENT($x^2 * $y, {$x; $y})', '2 $x $y, $x^2'],
			['JACOBIAN({$x * $y, $x + $y}, {$x, $y})', '{$y, $x; 1, 1}'],
			['HESSIAN($x^3 + $x * $y^2, {$x, $y})', '{6 $x, 2 $y; 2 $y, 2 $x}'],
			['GRADIENT($x * $y, {$x, $x})', 'error: GRADIENT is given $x twice.']
		])
	})

	test('the task note’s examples', async () => {
		expect(await answer('D($x^3 + SIN($x), $x) =')).toBe('3 $x^2 + COS($x)')
		expect(await answer('D($x^3 + SIN($x), $x, 2) =')).toBe('6 $x - SIN($x)')
		expect(await answer('SUBS(D($x^3 + SIN($x), $x), $x, 0) =')).toBe('1')
		expect(await answer('GRADIENT($x^2 * $y, {$x, $y}) =')).toBe('2 $x $y, $x^2')
	})

	test('the unknown is D’s own, whatever the note assigns; a variable holding an expression is its tree', async () => {
		expect(await answer('**$x = 3**\n\nD($x^2, $x) =')).toBe('2 $x')
		expect(await answer('**$x = 3**\n\nD($x^2, $x, 1, $x) =')).toBe('6')
		expect(await answer('D($x^2, 2) =')).toBe('error: D needs an unknown such as $x here.')
		expect(await answer('**$e = EXPAND(($x + 1)^2)**\n\nD($e, $x) =')).toBe('2 $x + 2')
	})

	test('in a `=` formula, a cell (a Hessian spilling over four cells) and a drawing’s shape setting', async () => {
		expect(await answer('=D($x^2, $x)')).toBe('2 $x')
		expect(shown(await cellValue({ A1: '=D($x^2,$x)' }, 'A1'))).toBe('2 $x')
		const book = workbookWith({ A1: '=HESSIAN($x^2*$y,{$x,$y})' })
		const first = await settled(
			() => {
				book.refreshPending()
				return valueOf(book, 'A1')
			},
			(cell) => typeof cell === 'object' && cell !== null && 'error' in cell && cell.error === '#BUSY!'
		)
		expect(shown(first)).toBe('2 $y')
		expect(['B1', 'A2', 'B2'].map((address) => shown(valueOf(book, address)))).toEqual(['2 $x', '2 $x', 0])
		const note = '**$side = 2**\n'
		const evaluation = await evaluated(note)
		const setting = await settled(
			() => bindingResult('D($x^3, $x, 1, $side)', { at: note.length, evaluation }),
			(result) => isPending(result)
		)
		expect(setting).toEqual({ value: 12 })
	})
})

describe('integrals', () => {
	test('a table of antiderivatives, each differentiated back numerically before it is shown', async () => {
		await expectTable([
			['INTEGRAL(SIN($x), $x)', '-COS($x)'],
			['INTEGRAL(COS($x), $x)', 'SIN($x)'],
			['INTEGRAL(1/$x, $x)', 'LN($x)'],
			['INTEGRAL(EXP($x), $x)', 'EXP($x)'],
			['INTEGRAL(1/(1 + $x^2), $x)', 'ATAN($x)'],
			['INTEGRAL(1/SQRT(1 - $x^2), $x)', 'ASIN($x)'],
			['INTEGRAL(SEC($x)^2, $x)', 'TAN($x)'],
			['INTEGRAL($x * EXP($x), $x)', 'EXP($x)($x - 1)'],
			['INTEGRAL(LN($x), $x)', '$x * LN($x) - $x'],
			['INTEGRAL(EXP(-$x^2), $x)', 'ERF($x) * SQRT(PI()) / 2'],
			['INTEGRAL($a * $x, $x)', '$a $x^2 / 2']
		])
	})

	test('nerdamer’s complex form of a real antiderivative is made real: ∫ 1/(x² − 1) is −atanh(x), not −i·atan(−ix)', async () => {
		expect(await answer('INTEGRAL(1/($x^2 - 1), $x) =')).toBe('ATANH(-$x)')
	})

	test('no antiderivative Oxidian can write is refused, naming what nerdamer found', async () => {
		expect(await answer('INTEGRAL(SIN($x)/$x, $x) =')).toBe('error: Oxidian found no antiderivative of this that it can write (nerdamer answered Si($x)).')
		expect(await answer('INTEGRAL($x^$x, $x) =')).toStartWith('error: Oxidian found no antiderivative')
	})

	test('definite integrals: exact where checked against quadrature, a decimal where only the numbers give one', async () => {
		await expectTable([
			['INTEGRAL(SIN($x), $x, 0, π)', '2'],
			['INTEGRAL($x^2, $x, 0, 1)', '1/3'],
			['INTEGRAL($x^2, $x, 3, 0)', '-9'],
			['INTEGRAL(1/$x, $x, 1, e)', '1'],
			['INTEGRAL(EXP(-$x), $x, 0, ∞)', '1'],
			['INTEGRAL(1/(1 + $x^2), $x, -∞, ∞)', '3.14159265359'],
			['EXACTLY(INTEGRAL(1/(1 + $x^2), $x, -∞, ∞))', 'PI()'],
			['EXACTLY(INTEGRAL(EXP(-$x^2), $x, -∞, ∞))', 'SQRT(PI())'],
			['INTEGRAL(LN($x), $x, 0, 1)', '-1'],
			['INTEGRAL(SQRT($x), $x, 0, 1)', '2/3'],
			['INTEGRAL(SIN($x)/$x, $x, 0, 1)', '0.946083070367'],
			['INTEGRAL($x, $x, 0, $a)', '$a^2 / 2']
		])
	})

	test('an antiderivative that jumps inside the interval gives way to the numbers: ∫ 1/(2 + cos x) over [0, 2π] is 2π/√3', async () => {
		// nerdamer's antiderivative, 2/√3·atan(tan(x/2)/√3), jumps at π; at the bounds it gives 0.
		expect(await answer('INTEGRAL(1/(2 + COS($x)), $x, 0, 2π) =')).toBe(String(Number(((2 * Math.PI) / Math.sqrt(3)).toPrecision(12))))
	})

	test('a divergent integral is #NUM!, never the antiderivative’s difference (∫ 1/x² over [−1, 1] is not −2)', async () => {
		expect(await answer('INTEGRAL(1/$x^2, $x, -1, 1) =')).toBe('error: The integral doesn’t converge, or converges too slowly to work out.')
		expect(await answer('INTEGRAL(1/$x, $x, 1, ∞) =')).toBe('error: The integral doesn’t converge, or converges too slowly to work out.')
		expect(await answer('INTEGRAL(SQRT(1 - $x), $x, 0, 2) =')).toStartWith('error: The integrand has no value at a point between the bounds')
	})

	test('a peak the quadrature steps over entirely is refused, not shown as 0: e^(−(x − 1000)²) over ℝ is √π', async () => {
		const refused = 'error: The integrand was 0 at every point the numbers looked at, so a narrow peak between them can’t be ruled out.'
		expect(await answer('INTEGRAL(EXP(-($x - 1000)^2), $x, -∞, ∞) =')).toBe(refused)
		// The same on the main thread, ROUND keeping it from nerdamer.
		expect(await answer('INTEGRAL(EXP(-ROUND($x - 1000, 9)^2), $x, -∞, ∞) =')).toBe(refused)
		// Nearer the middle the quadrature sees it.
		expect(await answer('INTEGRAL(EXP(-($x - 30)^2), $x, -∞, ∞) =')).toBe(String(Number(Math.sqrt(Math.PI).toPrecision(12))))
	})

	test('double and triple integrals, a bound reading the outer unknown, and one only the numbers can do', async () => {
		await expectTable([
			['INTEGRAL(INTEGRAL(INTEGRAL($x * $y * $z, $x, 0, 1), $y, 0, 1), $z, 0, 1)', '1/8'],
			['INTEGRAL(INTEGRAL($x + $y, $x, 0, $y), $y, 0, 1)', '1/2'],
			// nerdamer leaves ∫ e^(-x² - y²) dx undone, so these are numeric throughout: π erf(1)², to the 10
			// digits a nested quadrature is trusted with, and π erf(1) with the outer range infinite (only an
			// inner one running to ∞ is refused: the next tests).
			['INTEGRAL(INTEGRAL(EXP(-$x^2 - $y^2), $x, -1, 1), $y, -1, 1)', '2.230985141'],
			['INTEGRAL(INTEGRAL(EXP(-$x^2 - $y^2), $x, -1, 1), $y, -∞, ∞)', '2.64742262']
		])
	}, 30_000)

	test('a function nerdamer can’t take is integrated numerically on the main thread: ∫₁² Γ(x) dx', async () => {
		// 0.92274595068062, as composite Simpson with 200,000 steps over the same GAMMA gives.
		expect(await answer('INTEGRAL(GAMMA($x), $x, 1, 2) =')).toBe('0.922745950681')
		expect(await answer('INTEGRAL(GAMMA($x), $x) =')).toStartWith("error: GAMMA can't be worked with symbolically around an unknown.")
	})

	test('bounds: both or neither, and a bound with no value', async () => {
		expect(await answer('INTEGRAL($x, $x, 0) =')).toBe('error: INTEGRAL takes both bounds, or neither.')
		expect(await answer('INTEGRAL($x, $x, 1/0, 2) =')).toStartWith('error: ')
	})

	test('the task note’s examples', async () => {
		expect(await answer('INTEGRAL($x^2, $x, 0, 3) =')).toBe('9')
		expect(await answer('INTEGRAL(EXP(-$x^2), $x, -∞, ∞) =')).toBe('1.77245385091')
		expect(await answer('INTEGRAL(INTEGRAL($x * $y, $x, 0, 1), $y, 0, 2) =')).toBe('1')
		expect(await answer('INTEGRAL($x^2, $x) =')).toBe('$x^3 / 3')
	})

	test('the unknown, a variable assigned above as a parameter, and Math Q2 outside', async () => {
		expect(await answer('INTEGRAL($x^2, 2) =')).toBe('error: INTEGRAL needs an unknown such as $x here.')
		expect(await answer('**$a = 3**\n\nINTEGRAL($a * $x, $x, 0, 2) =')).toBe('6')
		expect(await answer('$totl + INTEGRAL($x, $x, 0, 1) =')).toBe('error: $totl is not assigned above this line')
	})

	test('a `=` formula in a note, ∞ written as the text "∞" or "inf"', async () => {
		// One language (rule 1): `-$x^2` is -($x^2) in a formula too, so this is the bell curve's integral, √π.
		expect(await answer('=INTEGRAL(EXP(-$x^2), $x, "-inf", "inf")')).toBe('1.77245385091')
		expect(await answer('=INTEGRAL(EXP(-($x^2)), $x, "-inf", "inf")')).toBe('1.77245385091')
	})

	test('cells: an answer, a bound read from a cell holding "inf", and a numeric one on the main thread', async () => {
		expect(await cellValue({ A1: '=INTEGRAL($x^2,$x,0,3)' }, 'A1')).toBe(9)
		expect(await cellValue({ A1: 'inf', A2: '=INTEGRAL(EXP(-$x),$x,0,A1)' }, 'A2')).toBe(1)
		expect(await cellValue({ A1: '=INTEGRAL(GAMMA($x),$x,1,2)' }, 'A1')).toBeCloseTo(0.92274595068, 10)
	})

	test('a chart’s data reads a variable holding one', async () => {
		const note = '**$side = 2**\n\n**$area = INTEGRAL($x^2, $x, 0, $side)**\n'
		const evaluation = await evaluated(note)
		const data = resolveData({ rows: [['Area', '$area']] }, { position: note.length, resolverAt: (position) => evaluation.resolverAt(position) })
		expect('table' in data && data.table.rows).toEqual([['Area', 8 / 3]])
	})

	test('a chart’s data cell calls one itself, waiting for its answer as a calculation does', async () => {
		const note = '**$side = 3**\n'
		const evaluation = await evaluated(note)
		const context = { position: note.length, resolverAt: (position: number) => evaluation.resolverAt(position) }
		const read = () => resolveData({ rows: [['INTEGRAL($x^2, $x, 0, $side)', 'SUMOF(1/2^$k, $k, 0, ∞)']] }, context)
		const data = await settled(read, (result) => 'table' in result && result.problems.length > 0)
		expect('table' in data && data.table.rows).toEqual([[9, 2]])
	})

	test('an antiderivative written in calculates again (D of it is the integrand) and is saved as its exact text', async () => {
		expect(await written('INTEGRAL(EXP(-\\$x^2), \\$x) =')).toBe(' ERF($x) * SQRT(PI()) / 2')
		const antiderivative = (await written('INTEGRAL(\\$x * EXP(\\$x), \\$x) =')).trim()
		expect(await answer(`SIMPLIFY(D(${antiderivative}, $x)) =`)).toBe('$x * EXP($x)')
		await expectSaved('**$f = INTEGRAL(EXP(-$x^2), $x)**', 'f', 'ERF($x) * SQRT(PI()) / 2')
	})
})

describe('limits', () => {
	test('a table of limits, each confirmed by values approaching the point', async () => {
		await expectTable([
			['LIMIT(SIN($x)/$x, $x, 0)', '1'],
			['LIMIT((1 - COS($x))/$x^2, $x, 0)', '1/2'],
			['LIMIT((1 + 1/$x)^$x, $x, ∞)', '2.71828182846'],
			['EXACTLY(LIMIT((1 + 1/$x)^$x, $x, ∞))', 'EXP(1)'],
			['LIMIT(ATAN($x), $x, ∞)', '1.57079632679'],
			['LIMIT($x * LN($x), $x, 0, "+")', '0'],
			['LIMIT(EXP($x), $x, -∞)', '0'],
			['LIMIT(SIN($a * $x)/$x, $x, 0)', '$a']
		])
	})

	test('one-sided limits and ∞ as an answer', async () => {
		await expectTable([
			['LIMIT(1/$x, $x, 0, "+")', '∞'],
			['LIMIT(1/$x, $x, 0, "-")', '-∞'],
			['LIMIT(LN($x), $x, 0, "+")', '-∞'],
			['LIMIT($x^2, $x, -∞)', '∞']
		])
	})

	test('no limit: the two sides differ, and the answer says what each tends to', async () => {
		expect(await answer('LIMIT(1/$x, $x, 0) =')).toBe('error: There is no limit there: it tends to -∞ from the left and to ∞ from the right.')
		expect(await answer('LIMIT(ABS($x)/$x, $x, 0) =')).toBe('error: There is no limit there: it tends to -1 from the left and to 1 from the right.')
	})

	test('a limit nerdamer gets wrong is refused, never shown: (1 + a/x)^x at ∞ is e^a, not ∞', async () => {
		expect(await answer('LIMIT((1 + $a/$x)^$x, $x, ∞) =')).toBe('error: The limit nerdamer found couldn’t be confirmed, so it isn’t shown.')
		expect(await answer('LIMIT(SIN(1/$x), $x, 0) =')).toBe('error: Oxidian couldn’t find this limit. It may not exist.')
		expect(await answer('LIMIT(SQRT($x), $x, 0, "-") =')).toBe('error: The limit nerdamer found couldn’t be confirmed, so it isn’t shown.')
	})

	test('the side is "+" or "-"', async () => {
		expect(await answer('LIMIT(1/$x, $x, 0, "right") =')).toBe('∞')
		expect(await answer('LIMIT(1/$x, $x, 0, "up") =')).toBe('error: LIMIT’s side is "+" (from the right, above) or "-" (from the left, below).')
	})

	test('the task note’s example', async () => {
		expect(await answer('LIMIT(SIN($x) / $x, $x, 0) =')).toBe('1')
	})

	test('in a `=` formula and a cell, ∞ read from the text "inf", and answered as ∞ (rule 22)', async () => {
		expect(await answer('=LIMIT(1/$x, $x, "inf")')).toBe('0')
		expect(await cellValue({ A1: '=LIMIT(1/$x,$x,0,"+")' }, 'A1')).toBe(Number.POSITIVE_INFINITY)
		expect(await cellValue({ A1: '=LIMIT(1/$x,$x,0,"-")' }, 'A1')).toBe(Number.NEGATIVE_INFINITY)
	})
})

describe('Taylor polynomials', () => {
	test('a table of series, in rising powers of ($x − point)', async () => {
		await expectTable([
			['TAYLOR(EXP($x), $x, 0, 4)', '1 + $x + $x^2 / 2 + $x^3 / 6 + $x^4 / 24'],
			['TAYLOR(SIN($x), $x, 0, 7)', '$x - $x^3 / 6 + $x^5 / 120 - $x^7 / 5040'],
			['TAYLOR(TAN($x), $x, 0, 5)', '$x + $x^3 / 3 + 2 $x^5 / 15'],
			['TAYLOR(1/(1 - $x), $x, 0, 5)', '1 + $x + $x^2 + $x^3 + $x^4 + $x^5'],
			['TAYLOR(LN($x), $x, 1, 3)', '-1 + $x - ($x - 1)^2 / 2 + ($x - 1)^3 / 3'],
			['TAYLOR(COS($x), $x, π, 4)', '-1 + ($x - PI())^2 / 2 - ($x - PI())^4 / 24'],
			['TAYLOR(EXP($a * $x), $x, 0, 2)', '1 + $a $x + $a^2 $x^2 / 2']
		])
	})

	test('none where a derivative has no value at the point', async () => {
		expect(await answer('TAYLOR(SQRT($x), $x, 0, 2) =')).toBe('error: It has no Taylor polynomial at $x = 0: a derivative has no value there.')
		expect(await answer('TAYLOR(EXP($x), $x, ∞, 2) =')).toBe('error: TAYLOR needs a point that is a number, not ∞.')
		expect(await answer('TAYLOR(EXP($x), $x, 0, 31) =')).toBe("error: TAYLOR's degree must be a whole number from 0 to 30.")
	})

	test('the task note’s example', async () => {
		expect(await answer('TAYLOR(EXP($x), $x, 0, 4) =')).toBe('1 + $x + $x^2 / 2 + $x^3 / 6 + $x^4 / 24')
	})

	test('written in, it reads back as the same expression, `\\$` only where Obsidian would pair a `$`; saved as its exact text', async () => {
		const taylor = await written('TAYLOR(LN(\\$x), \\$x, 1, 3) =')
		expect(taylor).toBe(' -1 + $x - (\\$x - 1)^2 / 2 + (\\$x - 1)^3 / 3')
		const { answers: found } = await evaluated('TAYLOR(LN($x), $x, 1, 3) =')
		expect(readExpression(taylor)?.node).toEqual((found[0].result as { value: Expression }).value.node)
		await expectSaved('**$t = TAYLOR(LN($x), $x, 1, 3)**', 't', '-1 + $x - ($x - 1)^2 / 2 + ($x - 1)^3 / 3')
	})
})

describe('sums and products', () => {
	test('a table of sums and products', async () => {
		await expectTable([
			['SUMOF($k, $k, 1, $n)', '$n($n + 1) / 2'],
			['SUMOF($k^2, $k, 1, 100)', '338350'],
			['SUMOF(1/$k, $k, 1, 10)', '7381/2520'],
			['SUMOF(1/2^$k, $k, 0, ∞)', '2'],
			['SUMOF(1/$k^4, $k, 1, ∞)', '1.08232323371'],
			['EXACTLY(SUMOF(1/$k^4, $k, 1, ∞))', 'PI()^4 / 90'],
			['EXACTLY(SUMOF(3/$k^2, $k, 2, ∞))', '3(-1 + PI()^2 / 6)'],
			['SUMOF((-1)^($k + 1)/$k, $k, 1, ∞)', '0.69314718056'],
			['SUMOF($k, $k, 5, 1)', '0'],
			['PRODUCTOF($k, $k, 1, 5)', '120'],
			['PRODUCTOF($k, $k, 1, $n)', 'FACT($n)'],
			['PRODUCTOF($k, $k, 5, 1)', '1'],
			['PRODUCTOF(1 - 1/$k^2, $k, 2, ∞)', '1/2']
		])
	})

	test('an exact sum too long to write is a decimal; one that diverges is #NUM!', async () => {
		// Σ 1/k to 1000 is a fraction of 433 digits over 432.
		expect(await answer('SUMOF(1/$k, $k, 1, 1000) =')).toBe('7.48547086055')
		expect(await answer('SUMOF($k^3, $k, 1, 1000000) =')).toBe('2.500005e+23')
		expect(await answer('SUMOF(1/$k, $k, 1, ∞) =')).toBe('error: The series diverges.')
		// Σ 1/k^1.01 converges (to about 100.6), too slowly to work out: refused, never called divergent.
		expect(await answer('SUMOF(1/$k^1.01, $k, 1, ∞) =')).toBe('error: The series couldn’t be worked out: it converges too slowly, or not at all.')
	})

	test('a term nerdamer can’t take is summed numerically on the main thread', async () => {
		await expectTable([
			['SUMOF(1/FACT($k), $k, 0, ∞)', String(Number(Math.E.toPrecision(12)))],
			['SUMOF(ROUND($k/3, 0), $k, 1, 10)', '18']
		])
	})

	test('inside EXACTLY, an infinite one is the decimal it is outside, within the budget; a finite one keeps exact terms', async () => {
		const e = String(Number(Math.E.toPrecision(12)))
		await expectTable([
			// Its terms in decimals (`inDecimals`): exact factorials to k = 4,096 ran out of the 150 ms.
			['EXACTLY(SUMOF(1/FACT($k), $k, 0, ∞))', e],
			// Exact terms past FACT(170), which overflows a float: outside EXACTLY this one has no answer.
			['EXACTLY(SUMOF(1/FACT($k), $k, 0, 200))', e],
			['SUMOF(1/FACT($k), $k, 0, 200)', 'error: FACT produced a result that is not a finite number.'],
			['EXACTLY(SUMOF(1/$k, $k, 1, 10))', '7381/2520']
		])
	})

	test('only the last bound may be ∞', async () => {
		expect(await answer('SUMOF($k, $k, -∞, 0) =')).toBe('error: SUMOF counts up from a number: only its last value may be ∞.')
	})

	test('the task note’s examples', async () => {
		expect(await answer('SUMOF(1 / $k^2, $k, 1, ∞) =')).toBe('1.64493406685')
		expect(await answer('EXACTLY(SUMOF(1 / $k^2, $k, 1, ∞)) =')).toBe('PI()^2 / 6')
		expect(await answer('PRODUCTOF($k, $k, 1, 5) =')).toBe('120')
	})

	test('the counter is the sum’s own, whatever the note assigns; a bound is the note’s', async () => {
		expect(await answer('**$k = 3**\n\nSUMOF($k, $k, 1, 4) =')).toBe('10')
		expect(await answer('**$k = 3**\n\nSUMOF($k, $k, 1, $k) =')).toBe('6')
	})

	test('in a `=` formula and a cell, ∞ as the text "∞" or "inf"', async () => {
		expect(await answer('=SUMOF(1/$k^2, $k, 1, "∞")')).toBe('1.64493406685')
		expect(await cellValue({ A1: '=SUMOF(1/$k,$k,1,"inf")' }, 'A1')).toEqual({ error: '#NUM!', message: 'The series diverges.' })
	})

	test('a closed form is saved as its exact text', async () => {
		await expectSaved('**$p = PRODUCTOF($k, $k, 1, $n)**', 'p', 'FACT($n)')
	})
})

describe('wrong answers a review found, each now refused or right', () => {
	const unconfirmed = 'error: The limit nerdamer found couldn’t be confirmed, so it isn’t shown.'
	const unsettled = 'error: The series couldn’t be worked out: it converges too slowly, or not at all.'

	test('a limit "confirmed" only by overflow: past x = 1e154, x² is ∞ and x/√(x² + 1) reads 0, nerdamer’s answer', async () => {
		await expectTable([
			['LIMIT($x / SQRT($x^2 + 1), $x, ∞)', unconfirmed],
			['LIMIT($x / SQRT($x^2 + 1), $x, -∞)', unconfirmed],
			['LIMIT((2*$x + 1) / SQRT($x^2 + 1), $x, -∞)', unconfirmed],
			// Rounding near the point still doesn't overrule the first place the values settle.
			['LIMIT((1 - COS($x)) / $x^2, $x, 0)', '1/2'],
			['LIMIT((1 + 1/$x)^$x, $x, ∞)', String(Number(Math.E.toPrecision(12)))]
		])
		expect(await cellValue({ A1: '=LIMIT($x/SQRT($x^2+1), $x, "inf")' }, 'A1')).toMatchObject({ error: '#VALUE!' })
	})

	test('an inner integral that only ever saw zeros is refused, not taken as 0', async () => {
		// Over a finite range: one running to ∞ is refused before it is tried (the next test).
		expect(await answer('INTEGRAL(INTEGRAL(EXP(-($x - 1000.3)^2), $x, 0, 3001) + $y, $y, 0, 1) =')).toBe(
			'error: An integral inside it was 0 at every point the numbers looked at, so a narrow peak can’t be ruled out.'
		)
	})

	test('a multiple integral worked out numerically is refused when an integral inside it runs to ∞', async () => {
		const refused = 'error: An integral inside this one runs to ∞ and can only be worked out numerically, where a narrow peak that moves with the outer unknown can be missed, so it isn’t worked out.'
		await expectTable([
			// √π at every y; the inner quadrature sees the peak near y = 0 and misses it further on.
			['INTEGRAL(INTEGRAL(EXP(-($x - 1000*$y)^2), $x, -∞, ∞), $y, 0, 1)', refused],
			// Γ(1/4)/2 at every y, and nerdamer has no antiderivative to try first; and the same from -∞ only.
			['INTEGRAL(INTEGRAL(EXP(-($x - 1000*$y)^4), $x, -∞, ∞), $y, 0, 1)', refused],
			['INTEGRAL(INTEGRAL(EXP(-($x + 1000*$y)^4), $x, -∞, 0), $y, 0, 1)', refused],
			// π, but nothing tells its tails, 0 far out, from a peak missed there.
			['INTEGRAL(INTEGRAL(EXP(-$x^2 - $y^2), $x, -∞, ∞), $y, -∞, ∞)', refused],
			// At any depth.
			['INTEGRAL(INTEGRAL(INTEGRAL(EXP(-$x^4 - $y^2 - $z^2), $x, 0, 1), $y, 0, ∞), $z, 0, 1)', refused],
			['INTEGRAL(INTEGRAL(INTEGRAL(EXP(-$x^4 - $y^2 - $z^2), $x, 0, ∞), $y, 0, 1), $z, 0, 1)', refused]
		])
	}, 30_000)

	test('a closed form true only on part of the line is caught at values past π: ∫₀^y 1/(2 + cos x) jumps at ±π', async () => {
		// 2π²/√3: the inner closed form is refused, so the double integral is numeric throughout.
		expect(await answer('INTEGRAL(INTEGRAL(1 / (2 + COS($x)), $x, 0, $y), $y, 0, 2 * PI()) =')).toBe(String(Number(((2 * Math.PI ** 2) / Math.sqrt(3)).toPrecision(10))))
		expect(await answer('**$I = INTEGRAL(1/(2+COS($x)),$x,0,$a)**\n\nSUBS($I, $a, 2*PI()) =')).toBe('error: The exact answer didn’t match the numbers when checked, so it isn’t shown.')
	})

	test('an exact answer 7 digits right is not shown to 12: a jump of 3.6 in 5.5·10⁷ goes to the numbers', async () => {
		// ∫ x¹⁰ over [0, 2π] plus 2π/√3.
		const expected = (2 * Math.PI) ** 11 / 11 + (2 * Math.PI) / Math.sqrt(3)
		expect(await answer('INTEGRAL($x^10 + 1/(2 + COS($x)), $x, 0, 2*PI()) =')).toBe(String(Number(expected.toPrecision(12))))
	})

	test('a bump among the terms is summed, not guessed from the first ones', async () => {
		// Σ over every whole number of e^(−n²) is 1.7726372048…
		const theta = 1.7726372048266521
		await expectTable([
			['SUMOF(EXP(-($k - 1000)^2), $k, 1, ∞)', String(Number(theta.toPrecision(12)))],
			['SUMOF(2^(-$k) + EXP(-($k - 500)^2), $k, 1, ∞)', String(Number((1 + theta).toPrecision(12)))],
			// On the main thread: Σ φ(k − 1000) is 1 + 2e^(−2π²) + …
			['SUMOF(NORM.DIST($k, 1000, 1, FALSE), $k, 0, ∞)', '1.00000000535'],
			['PRODUCTOF(1 + EXP(-($k - 10000)^2), $k, 1, ∞)', 'error: The product couldn’t be worked out: it converges too slowly, or not at all.']
		])
	}, 30_000)

	test('convergent series are never called divergent: terms that stop, noise far out, terms that shrink too slowly to see', async () => {
		await expectTable([
			['SUMOF((1 + SIGN(100 - $k)) / $k^2, $k, 1, ∞)', unsettled],
			['SUMOF((1 - TANH($k - 80)) / (2*$k^2), $k, 1, ∞)', unsettled],
			['SUMOF((-1)^$k*(1 + SIGN(100 - $k))/$k, $k, 1, ∞)', unsettled],
			['SUMOF(1/$k^2 + SIN(PI()*$k), $k, 1, ∞)', unsettled],
			['SUMOF(EXP(-$k/1E18), $k, 0, ∞)', unsettled]
		])
	}, 30_000)

	test('a value at a point nerdamer works out with its own meaning of ACOT is refused', async () => {
		await expectTable([
			['D($x * ACOT($x), $x, 1, -2)', 'error: nerdamer’s value of the answer didn’t match the numbers, so it isn’t shown.'],
			['TAYLOR(ACOT($x), $x, -1, 2)', 'error: Its value at $x = -1 didn’t match the numbers when checked, so it isn’t shown.'],
			// Where the meanings agree, as everywhere they do, the value is given.
			['D($x * ACOT($x), $x, 1, 2)', String(Number((Math.atan(1 / 2) - 2 / 5).toPrecision(12)))]
		])
	})
})

describe('what a second review found: right answers kept, wrong ones refused', () => {
	const unsettled = 'error: The series couldn’t be worked out: it converges too slowly, or not at all.'
	const tooSmall = 'error: The integral came out too small for the numbers to tell from 0, as a narrow peak they stepped over would.'

	test('limits approached as L + c·h, a step from L, are confirmed: only values settled clearly elsewhere refuse', async () => {
		await expectTable([
			['LIMIT(TAN($x), $x, 0)', '0'],
			['LIMIT(EXP($x), $x, 0)', '1'],
			['LIMIT(($x + 1)/$x, $x, ∞)', '1'],
			['LIMIT(SINH($x)/$x, $x, 0)', '1']
		])
	})

	test('a sample round where the function has no value at all is skipped, not failed: √$y with $y at -5.2', async () => {
		await expectTable([
			['LIMIT(SQRT($y)*SIN($x)/$x, $x, 0)', 'SQRT($y)'],
			['LIMIT(LN($y)*SIN($x)/$x, $x, 0)', 'LN($y)'],
			['TAYLOR(SQRT($y)*EXP($x), $x, 0, 2)', 'SQRT($y) + $x * SQRT($y) + $x^2 * SQRT($y) / 2'],
			['TAYLOR($a*LN($b + $x), $x, 0, 2)', '$a $x / $b - $a $x^2 / (2 $b^2) + $a * LN($b)'],
			['INTEGRAL(SQRT($y)*EXP(-$x), $x, 0, ∞)', 'SQRT($y)'],
			// No value at any round is no value at all: √(−1 − y²) has none for any real $y.
			['TAYLOR(SQRT(-1-$y^2)*EXP($x), $x, 0, 2)', 'error: Its value at $x = 0 couldn’t be checked against the numbers, so it isn’t shown.'],
			// Nor is a coefficient past the largest float at one round (e^1300 at $y = 1.3): it is e^(1000 $y).
			['TAYLOR(EXP(1000*$y)*EXP($x), $x, 0, 1)', 'EXP(1000 $y) + $x * EXP(1000 $y)']
		])
	})

	test('a closed form whose jump is too small beside the rest to show in a match is still refused', async () => {
		// The inner integral's exact value misses 3.6 in 5.5·10⁷; refused, it is integrated numerically.
		expect(await answer('INTEGRAL(INTEGRAL($x^10 + 1/(2 + COS($x)), $x, 0, 2*PI()), $y, 0, 1) =')).toBe('54775442.61')
		// x^14's 10^9 at the sample values hides the jump at π from the match; the jump finder sees it.
		expect(await answer('**$I = INTEGRAL($x^14 + 1/(2 + COS($x)), $x, 0, $a)**\n\nSUBS($I, $a, 2*PI()) =')).toStartWith('error: ')
		// x^20's 10^12 hides it from any match; only looking for the jump finds it.
		expect(await answer('INTEGRAL($x^20 + 1/(2 + COS($x)), $x, 0, $a) =')).toBe('error: The antiderivative jumps between the bounds at some values of the unknowns, so its closed form isn’t shown.')
	})

	test('an integral too small to tell from 0 is refused: the quadrature saw only a far peak’s tail', async () => {
		await expectTable([
			['INTEGRAL(EXP(-($x-100)^2/2)/SQRT(2*PI()), $x, -∞, ∞)', tooSmall],
			['INTEGRAL(EXP(-($x - 70)^2), $x, -∞, ∞)', tooSmall],
			// On the main thread.
			['INTEGRAL(NORM.DIST($x, 70, 1, FALSE), $x, -∞, ∞)', tooSmall]
		])
	})

	test('a nested integral is shown to the 10 digits its inner integrals are trusted with', async () => {
		// ∫₀¹ e^(−x⁴) dx = 0.84483859475…; the outer integral of a constant has next to no error of its own.
		expect(await answer('INTEGRAL(INTEGRAL(EXP(-$x^4), $x, 0, 1), $y, 0, 1) =')).toBe('0.8448385948')
	})

	test('series: one near term read as noise, terms that never reach 0, digits an exact form loses, a start far out', async () => {
		await expectTable([
			// sin²(πk/2) is 0 at even k, 10⁻³² of noise at k = 100: a single term there would call it divergent.
			['SUMOF(SIN(PI()*$k/2)^2/($k+1)^1.5, $k, 0, ∞)', unsettled],
			// Terms of 10⁻³⁰ for ever: it diverges, though its sum reads 1 for 10¹³ terms.
			['SUMOF(1/2^$k + 1E-30, $k, 1, ∞)', unsettled],
			// ζ(6) less the terms before 100 cancels 11 of nerdamer's 20 digits; the numbers' own are shown.
			['SUMOF(1/$k^6, $k, 100, ∞)', '2.05049995334e-11'],
			// No exact form from far out (its head would be a fraction of millions of digits): the numbers.
			['SUMOF(1/$k^2, $k, 100000, ∞)', '0.0000100000500002']
		])
	}, 30_000)
})

describe('names and export', () => {
	test('each reads trees and runs in the worker; none is a Google Sheets name (registry-names.test.ts)', () => {
		expect(calculusFunctions.map((d) => d.name)).toEqual(['D', 'INTEGRAL', 'LIMIT', 'TAYLOR', 'SUMOF', 'PRODUCTOF', 'GRADIENT', 'JACOBIAN', 'HESSIAN'])
		for (const definition of calculusFunctions) {
			expect(definition.call).toBe('nodes')
			expect(definition.engine).toBe('worker')
		}
	})

	test('D beside ODE and DSOLVE: notation in their equations, the calculus D everywhere else', async () => {
		const note = ['DSOLVE(D($y, $t) == 2 * $y, $y, $t, 0, 3) =', 'D($y, $t) + 1 =', '**$s = DSOLVE(D($y, $t) == 2 * $y, $y, $t, 0, 3)**', 'D($s, $t) =', 'ODE(-$y, $y, $t, 0, D(1), 1) ='].join('\n')
		const { answers } = await evaluated(note)
		const shownAnswers = answers.map(({ result }) => ('error' in result ? `error: ${result.error}` : formatAnswer(result.value)))
		// DSOLVE reads its equation's D as y′; outside it, D($y, $t) is the derivative of an unknown that doesn't
		// depend on $t, 0, and the derivative of DSOLVE's answer is 2y, as the equation says.
		expect(shownAnswers).toEqual(['3 * EXP(2 $t)', '1', '6 * EXP(2 $t)', 'error: Wrong number of arguments to D. Expected between 2 and 4 arguments, but got 1 arguments.'])
	})

	test('an xlsx export writes their formulas as values: Excel has none of them', () => {
		for (const { name } of calculusFunctions) expect(excelFormula(`=${name}(2)`, 1, new Map())).toBeNull()
	})
})

describe('the unknown a calculus function binds, inside a search or an equation', () => {
	test('a search over the same name leaves the integral its own unknown and sets only its bound', async () => {
		// ∫₀ˣ x dx = x²/2 is 2 at x = 2. The search's $x is the bound; INTEGRAL's own $x stays its unknown.
		expect(await answer('FINDROOT(INTEGRAL($x, $x, 0, $x) - 2, $x, 1) =')).toBe('2')
		expect(await cellValue({ A1: '=FINDROOT(INTEGRAL($x,$x,0,$x)-2,$x,1)' }, 'A1')).toBeCloseTo(2, 9)
	})

	test("a bold equation's unknown is what it reads from outside, not the integral's own unknown", async () => {
		// ∫₀ᵇ t² dt = b³/3 is 9 at b = 3; $t is INTEGRAL's own, so $b is the equation's one unknown.
		expect(await answer('**INTEGRAL($t^2, $t, 0, $b) = 9**\n\nThen $b =')).toBe('3')
	})
})
