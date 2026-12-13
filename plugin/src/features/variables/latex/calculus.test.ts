import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { MathHost, type EngineThread, type HostPlatform } from '../../math/engines/host'
import calculusJobs from '../../math/engines/jobs/calculus'
import nerdamerJobs from '../../math/engines/jobs/nerdamer'
import { installMathJobs, MathJobs } from '../../math/jobs'
import type { JobRequest, JobScope, WorkerMessage } from '../../math/worker/protocol'
import { jobTable, serve } from '../../math/worker/serve'
import { evaluateNote } from '../evaluate'
import { formatAnswer, type Result } from '../expression'
import { scan } from '../scan'
import { readLatex } from './read'

/*
	LaTeX calculus end to end: a formula's integral, sum, product, limit or derivative is read as the calculus
	function (`read.ts`, *Calculus*) and worked out by the real engine, run on this thread behind a structured
	clone as `math/functions/calculus.test.ts` runs it.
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

const isPending = (result: Result) => 'error' in result && result.job !== undefined

/** The answer a note shows for its last calculation once it has arrived (an error as `error: …`). */
async function answer(note: string): Promise<string> {
	const context = { external: () => ({ error: 'No such note' }), isThisNote: () => false }
	for (let i = 0; i < 2000; i++) {
		const { answers } = evaluateNote(scan(note), context)
		const pending = answers.some(({ result }) => isPending(result))
		if (!pending) {
			const { result } = answers.at(-1)!
			return 'error' in result ? `error: ${result.error}` : formatAnswer(result.value)
		}
		await Bun.sleep(5)
	}
	throw new Error('The answer never arrived.')
}

/** Each formula's answer, worked out as a note of its own: `$formula$ =`, after `above` when given. */
async function expectAnswers(table: readonly (readonly [string, string])[], above = '') {
	const found = await Promise.all(table.map(([latex]) => answer(`${above}$${latex}$ =`)))
	expect(table.map(([latex], i) => [latex, found[i]])).toEqual(table.map(([latex, shown]) => [latex, shown]))
}

describe('integrals', () => {
	test('definite, to ∞, with d or \\mathrm{d}, and indefinite', async () => {
		await expectAnswers([
			['\\int_0^1 x^2 \\, dx', '1/3'],
			['\\int_{0}^{1} x^2 \\, \\mathrm{d}x', '1/3'],
			['\\int^1_0 x^2 dx', '1/3'],
			['\\int_0^\\infty e^{-x} \\, dx', '1'],
			['\\int_0^2 dx', '2'],
			['2\\int_0^1 x \\, dx + 1', '2'],
			['∫_0^1 3t^2 \\, dt', '1'],
			['\\int x^2 \\, dx', '$x^3 / 3']
		])
	})

	test('a double integral is one inside another; a dx with no \\int of its own says so', async () => {
		await expectAnswers([
			['\\int_0^1 \\int_0^2 x y \\, dx \\, dy', '1'],
			['\\int_0^1 x y \\, dy \\, dx', 'error: Each dx needs its own \\int: \\int \\int f \\, dy \\, dx']
		])
	})

	test('the maths editor’s templates, filled in, and with their bounds left empty', async () => {
		await expectAnswers([
			['\\int_{0}^{1}{x^2}\\,\\mathrm{d}{x}', '1/3'],
			['\\int_{}^{}{x^2}\\,\\mathrm{d}{x}', '$x^3 / 3'],
			['\\sum_{k=1}^{10}{k}', '55'],
			['\\sum_{{k}={1}}^{{10}}{k}', '55'],
			['\\prod_{k=1}^{5}{k}', '120'],
			['\\lim_{{x}\\to{0}}{\\frac{\\sin x}{x}}', '1'],
			['\\lim_{{x}\\to{0^+}}{\\frac{1}{x}}', '∞']
		])
	})

	test('a variable called d before the differential is a factor: d must touch its variable', async () => {
		await expectAnswers(
			[
				['\\int_0^1 d\\,dt', '5'],
				['\\int_0^1 x d\\,dx', '5/2']
			],
			'**$d = 5**\n**$t = 2**\n'
		)
	})

	test('the variable it binds never takes the note’s value, written x or \\$x', async () => {
		await expectAnswers(
			[
				['\\int_0^1 x^2 \\, dx', '1/3'],
				['\\int_0^1 \\$x \\, dx', '1/2']
			],
			'**$x = 3**\n'
		)
	})

	test('an integral whose variable isn’t stated is an error naming it', async () => {
		await expectAnswers([
			['\\int_0^1 x^2', 'error: An integral needs its variable: end it with dx, as in \\int_0^1 x^2 \\, dx'],
			['\\int_0 x \\, dx', 'error: An integral takes both bounds, or neither: \\int_0^1 f \\, dx']
		])
	})
})

describe('sums and products', () => {
	test('to a number or ∞, the index never taking the note’s value', async () => {
		await expectAnswers(
			[
				['\\sum_{k=1}^{10} k', '55'],
				['\\sum_{k=1}^{\\infty} \\frac{1}{k^2}', '1.64493406685'],
				['\\sum_{k=1}^{3} 2k + 1', '13'],
				['\\prod_{k=1}^{5} k', '120'],
				['∑_{n=0}^{3} n^2', '14']
			],
			'**$k = 7**\n'
		)
	})

	test('without its index or bounds, a sum says what it needs', async () => {
		await expectAnswers([
			['\\sum k', 'error: A sum needs its index and start below it, as in \\sum_{k=1}^{10} k'],
			['\\sum_{k=1} k', 'error: A sum needs its end above it, as in \\sum_{k=1}^{10} k']
		])
	})
})

describe('limits', () => {
	test('at a point, from one side, and at ∞', async () => {
		await expectAnswers([
			['\\lim_{x \\to 0} \\frac{\\sin x}{x}', '1'],
			['\\lim_{x \\to 0^+} \\frac{1}{x}', '∞'],
			['\\lim_{x \\to 0^{-}} \\frac{1}{x}', '-∞'],
			['\\lim_{x \\to \\infty} \\frac{1}{x}', '0'],
			['\\lim_{x \\rightarrow -\\infty} e^{x}', '0']
		])
	})

	test('with the variable assigned above, the limit is still taken in it', async () => {
		await expectAnswers([['\\lim_{x \\to 2} x^2', '4']], '**$x = 10**\n')
	})
})

describe('derivatives', () => {
	test('\\frac{d}{dx}, higher orders, partial and mixed', async () => {
		await expectAnswers([
			['\\frac{d}{dx} x^3', '3 $x^2'],
			['\\frac{d^2}{dx^2} x^3', '6 $x'],
			['\\frac{\\mathrm{d}}{\\mathrm{d}x} \\sin x', 'COS($x)'],
			['\\frac{d(x^2)}{dx}', '2 $x'],
			['\\frac{\\partial}{\\partial x} x^2 y', '2 $x $y'],
			['\\frac{\\partial^2}{\\partial x \\partial y} x^2 y', '2 $x']
		])
	})

	test("f'(x) differentiates what $f holds, in the variable in its brackets", async () => {
		await expectAnswers(
			[
				["f'(x)", '2 $x'],
				["f''(x)", '2']
			],
			'**$f = SIMPLIFY($x^2)**\n'
		)
	})

	test('orders that disagree, and a prime without its variable, say so', async () => {
		await expectAnswers([
			['\\frac{d^2}{dx} x^3', 'error: The derivative’s order above is 2, below 1: they must be the same'],
			["f' + 1", "error: A prime needs its variable in brackets, as in f'(x); or write \\frac{d}{dx} f"]
		])
	})
})

describe('one rule for the variable the calculus binds', () => {
	// As `D($x^3, $x)` below `**$x = 2**` is `3 $x^2` (`formula-of.ts` `argumentBinder`): the variable a
	// derivative, an integral, a sum, a product or a limit binds is its own, written `x` or `\$x`, in the
	// expression it binds and where it is named. Its bounds and every other letter are the note's.
	const above = '**$x = 2**\n**$k = 7**\n**$a = 3**\n'

	test('written x or \\$x, each answers the same, never the note’s value', async () => {
		await expectAnswers(
			[
				['\\frac{d}{dx} x^3', '3 $x^2'],
				['\\frac{d}{dx} \\$x^3', '3 $x^2'],
				['\\frac{d}{d\\$x} x^3', '3 $x^2'],
				['\\int x \\, dx', '$x^2 / 2'],
				['\\int \\$x \\, dx', '$x^2 / 2'],
				['\\int_0^1 x \\, dx', '1/2'],
				['\\int_0^1 \\$x \\, dx', '1/2'],
				['\\int_0^1 x \\, d\\$x', '1/2'],
				['\\sum_{k=1}^{3} k', '6'],
				['\\sum_{k=1}^{3} \\$k', '6'],
				['\\sum_{\\$k=1}^{3} k', '6'],
				['\\sum_{\\$k=1}^{3} \\$k', '6'],
				['\\prod_{k=1}^{3} \\$k', '6'],
				['\\lim_{x \\to 1} x^2', '1'],
				['\\lim_{x \\to 1} \\$x^2', '1'],
				['\\lim_{\\$x \\to 1} x^2', '1']
			],
			above
		)
	})

	test('its bounds, point and every other letter are the note’s', async () => {
		await expectAnswers(
			[
				['\\int_0^{\\$x} t \\, dt', '2'],
				['\\int_0^{x} t \\, dt', '2'],
				// The upper bound is the note's x, 2; the integrand's x is the integral's own.
				['\\int_0^{\\$x} \\$x \\, dx', '2'],
				['\\int_0^1 a x \\, dx', '3/2'],
				['\\int_0^1 \\$a \\, \\$x \\, dx', '3/2'],
				['\\sum_{k=1}^{\\$x} k', '3'],
				['\\lim_{t \\to \\$x} t^2', '4'],
				['\\$x \\cdot \\int_0^1 x \\, dx', '1']
			],
			above
		)
	})

	test("f'(\\$x) is f'(x)", async () => {
		await expectAnswers(
			[
				["f'(x)", '2 $x'],
				["f'(\\$x)", '2 $x']
			],
			'**$f = SIMPLIFY($x^2)**\n**$x = 2**\n'
		)
	})
})

describe('what is read, as a tree', () => {
	test('the bound variable is renamed where the answer is a value, and kept where it is an expression', () => {
		const call = (latex: string) => {
			const reading = readLatex(latex)
			if (!('node' in reading) || reading.node.type !== 'call') throw new Error(`No call: ${JSON.stringify(reading)}`)
			return reading.node
		}
		const names = (latex: string) => call(latex).args.map((arg) => (arg.type === 'variable' ? arg.name : arg.type))
		expect(names('\\int_0^1 x \\, dx')).toEqual(['x·', 'x·', 'number', 'number'])
		expect(names('\\int_0^1 \\$x \\, dx')).toEqual(['x·', 'x·', 'number', 'number'])
		expect(names('\\sum_{\\$k=1}^{3} k')).toEqual(['k·', 'k·', 'number', 'number'])
		// A bound is the note's, the bound variable's name included.
		expect(names('\\int_0^{x} x \\, dx')).toEqual(['x·', 'x·', 'number', 'x'])
		expect(names('\\int x \\, dx')).toEqual(['x', 'x'])
		expect(names('\\sum_{k=1}^{n} k')).toEqual(['k·', 'k·', 'number', 'n'])
		expect(names('\\lim_{x \\to 1^+} x')).toEqual(['x·', 'x·', 'number', 'string'])
		expect(names('\\frac{d}{dx} x')).toEqual(['x', 'x'])
		expect(call('\\lim_{x \\to \\infty} x').args[2]).toMatchObject({ type: 'value', value: Number.POSITIVE_INFINITY })
	})

	test('what isn’t read says what to write', () => {
		expect(readLatex('\\iint f')).toEqual({ error: 'Write a double integral as one \\int inside another: \\int_0^1 \\int_0^1 f \\, dx \\, dy' })
		expect(readLatex('\\lim x')).toEqual({ error: 'A limit needs what it approaches below it, as in \\lim_{x \\to 0} \\frac{\\sin x}{x}' })
		expect(readLatex('\\frac{d}{2}')).toMatchObject({ node: { type: 'binary', op: '/' } })
		// d before a longer word is no differential: d·a·b over d·x.
		expect(readLatex('\\frac{dab}{dx}')).toMatchObject({ node: { type: 'binary', op: '/' } })
		// Ordinary fractions whose top starts with d stay fractions.
		for (const fraction of ['\\frac{d+1}{dx}', '\\frac{d-1}{dx}', '\\frac{d_1}{dx}', '\\frac{d2}{dx}', '\\frac{d \\cdot x}{d x}'])
			expect([fraction, readLatex(fraction)]).toMatchObject([fraction, { node: { type: 'binary', op: '/' } }])
		expect(readLatex('\\frac{∂}{∂x} x')).toMatchObject({ node: { type: 'call', name: 'D' } })
		expect(readLatex('\\frac{d}{dx}')).toEqual({ error: 'A derivative needs what it differentiates after it, as in \\frac{d}{dx} x^2' })
		// ∂²f/∂x∂y is ∂/∂x of ∂f/∂y: the last variable below is taken first.
		expect(readLatex('\\frac{\\partial^2 f}{\\partial x \\partial y}')).toMatchObject({
			node: { type: 'call', name: 'D', args: [{ type: 'call', name: 'D', args: [{ name: 'f' }, { name: 'y' }] }, { name: 'x' }] }
		})
	})
})
