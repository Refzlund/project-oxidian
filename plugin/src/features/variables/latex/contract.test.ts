import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { MathHost, type EngineThread, type HostPlatform } from '../../math/engines/host'
import calculusJobs from '../../math/engines/jobs/calculus'
import integerJobs from '../../math/engines/jobs/integers'
import mathjsJobs from '../../math/engines/jobs/mathjs'
import nerdamerJobs from '../../math/engines/jobs/nerdamer'
import solveJobs from '../../math/engines/jobs/nerdamer-solve'
import { installMathJobs, MathJobs } from '../../math/jobs'
import type { JobRequest, JobScope, WorkerMessage } from '../../math/worker/protocol'
import { jobTable, serve } from '../../math/worker/serve'
import { evaluateNote } from '../evaluate'
import { formatAnswer, type Result } from '../expression'
import { answerNotice } from '../render'
import { scan } from '../scan'

/*
	What the maths editor writes, read by `read.ts` and worked out by the real engine, end to end as a note's
	`$…$ =`: the contract both sides keep (function calls, equations in a function's arguments, units, the
	conversion keyword, differentials). The forms are the contract's; `\mathrm{dx}` and
	`\frac{\mathrm{d}}{\mathrm{dx}}` are what MathLive writes once a template is filled in, as the final review
	captured them from a real field (`.claude/reviews/math-final-review.md`).
*/

/** A worker that runs every job table on this thread, a turn later, its messages cloned as a real worker's are. */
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
		serve(this.#scope, jobTable([nerdamerJobs, solveJobs, calculusJobs, integerJobs, mathjsJobs]))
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
	for (let i = 0; i < 4000; i++) {
		const { answers } = evaluateNote(scan(note), context)
		if (!answers.some(({ result }) => isPending(result))) {
			const last = answers.at(-1)
			if (!last) return 'no answer'
			return 'error' in last.result ? `error: ${last.result.error}` : formatAnswer(last.result.value)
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

describe('1. function calls', () => {
	test('\\operatorname{NAME} with \\left( \\right) or plain brackets, any case, arguments separated by commas', async () => {
		await expectAnswers([
			['\\operatorname{SOLVE}\\left(x^2-4,x\\right)', '-2, 2'],
			['\\operatorname{solve}(x^2-4, x)', '-2, 2'],
			['\\operatorname{Round}\\left(2.567,1\\right)', '2.6'],
			['\\operatorname{D}\\left(x^3,x\\right)', '3 $x^2'],
			['\\operatorname{ROUND}\\left(\\operatorname{PI}(),2\\right)', '3.14']
		])
	})
})

describe('2. equations in a function’s arguments', () => {
	test('= (and ==) directly in an argument of a function that reads trees is an equation', async () => {
		await expectAnswers([
			['\\operatorname{SOLVE}\\left(x^2=4,x\\right)', '-2, 2'],
			['\\operatorname{SOLVE}(x^2==4,x)', '-2, 2'],
			['\\operatorname{SOLVE}\\left(2x+1=7,x\\right)', '3']
		])
	})

	test('so are ≥, ≤, < and >: SOLVE gives the intervals', async () => {
		await expectAnswers([
			['\\operatorname{SOLVE}\\left(\\frac{1}{x}\\ge2,x\\right)', 'INTERVAL(0, 1/2, TRUE, FALSE)'],
			['\\operatorname{SOLVE}\\left(x^2>4,x\\right)', 'INTERVAL(-∞, -2, TRUE, TRUE), INTERVAL(2, ∞, TRUE, TRUE)'],
			['\\operatorname{SOLVE}\\left(x^2\\le4,x\\right)', 'INTERVAL(-2, 2)'],
			['\\operatorname{SOLVE}\\left(\\frac{1}{x}≥2,x\\right)', 'INTERVAL(0, 1/2, TRUE, FALSE)'],
			['\\operatorname{SOLVE}\\left(x^2≤4,x\\right)', 'INTERVAL(-2, 2)']
		])
	})

	test('a differential equation: DSOLVE with D written as a function', async () => {
		await expectAnswers([['\\operatorname{DSOLVE}\\left(\\operatorname{D}\\left(y,t\\right)=y,y,t\\right)', '$C * EXP($t)']])
	})

	test('anywhere else an = is an error that says where the = goes', async () => {
		const inside = 'error: The formula holds an = of its own: only the = after the maths asks for the answer'
		await expectAnswers([
			['x^2=4', inside],
			['\\frac12+\\frac13=', inside],
			['\\operatorname{ROUND}\\left(x=1,0\\right)', inside],
			['\\operatorname{SOLVE}\\left(\\left(x=1\\right)+2,x\\right)', inside],
			// `==` is written together: `= =` is two of them.
			['\\operatorname{SOLVE}\\left(x^2= =4,x\\right)', inside]
		])
	})
})

describe('3. units', () => {
	test('a \\mathrm{…} unit straight after a number or a closing bracket is a quantity', async () => {
		await expectAnswers([
			['5\\,\\mathrm{km}', '5 km'],
			['5\\mathrm{km}', '5 km'],
			['\\left(2+3\\right)\\mathrm{km}', '5 km'],
			['(2+3)\\,\\mathrm{km}', '5 km'],
			['5\\,\\mathrm{km}+300\\,\\mathrm{m}', '5300 m']
		])
	})
})

describe('4. the conversion keyword', () => {
	test('\\text{ in }, \\text{ to }, \\mathrm{in} and \\operatorname{in} convert', async () => {
		const mi = '3.10685596119 mi'
		await expectAnswers([
			['5\\,\\mathrm{km}\\text{ in }\\mathrm{mi}', mi],
			['5\\,\\mathrm{km}\\text{ to }\\mathrm{mi}', mi],
			['5\\,\\mathrm{km}\\mathrm{in}\\,\\mathrm{mi}', mi],
			['5\\,\\mathrm{km}\\operatorname{in}\\mathrm{mi}', mi],
			['5\\,\\mathrm{km}\\to\\mathrm{mi}', mi]
		])
	})

	test('\\mathrm{in} with no unit after it is the inch, as before', async () => {
		await expectAnswers([
			['2\\,\\mathrm{in}', '2 in'],
			['2\\,\\mathrm{in}\\text{ in }\\mathrm{cm}', '5.08 cm']
		])
	})
})

describe('5. differentials', () => {
	test('integrals: \\mathrm{dx} as MathLive writes a filled template, and every other spelling', async () => {
		await expectAnswers([
			['\\int_0^1x^2\\,\\mathrm{dx}', '1/3'],
			['\\int x^2\\,\\mathrm{dx}', '$x^3 / 3'],
			['\\int_0^1t\\,\\mathrm{dt}', '1/2'],
			['\\int_0^1 x^2\\,\\mathrm{d}x', '1/3'],
			['\\int_0^1 x^2\\,\\mathrm{d}{x}', '1/3'],
			['\\int_0^1 x^2\\,\\mathrm{d}\\mathrm{x}', '1/3'],
			['\\int_0^1 x^2\\,d x', '1/3'],
			['\\int_0^1 x^2\\,dx', '1/3'],
			// A d over spaces reaches its variable; over a spacing command it is a factor, a variable called d.
			['\\int_0^1 x d x', '1/2']
		])
		await expectAnswers([['\\int_0^1 d\\,dt', '5']], '**$d = 5**\n')
	})

	test('outside an integral or a derivative, \\mathrm{dm} is still a unit', async () => {
		await expectAnswers([['5\\,\\mathrm{dm}\\text{ in }\\mathrm{cm}', '50 cm']])
	})

	test('derivatives: \\frac{\\mathrm{d}}{\\mathrm{dx}} and every other spelling', async () => {
		await expectAnswers([
			['\\frac{\\mathrm{d}}{\\mathrm{dx}}x^3', '3 $x^2'],
			['\\frac{\\mathrm{d}}{\\mathrm{d}x}x^3', '3 $x^2'],
			['\\frac{\\mathrm{d}}{\\mathrm{d}{x}}x^3', '3 $x^2'],
			['\\frac{\\mathrm{d}}{\\mathrm{d}\\mathrm{x}}x^3', '3 $x^2'],
			['\\frac{d}{d x}x^3', '3 $x^2'],
			['\\frac{\\mathrm{d}^2}{\\mathrm{dx}^2}x^3', '6 $x']
		])
	})

	test('a derivative’s or an integral’s variable is its own, whatever the note assigned', async () => {
		await expectAnswers(
			[
				['\\frac{d}{dx}x^3', '3 $x^2'],
				['\\frac{\\mathrm{d}}{\\mathrm{dx}}x^3', '3 $x^2'],
				['\\int x\\,dx', '$x^2 / 2'],
				['\\int_0^1 x\\,dx', '1/2']
			],
			'**$x = 2**\n'
		)
	})

	test("f'(x) too: what $f holds is differentiated in x, though x has a value", async () => {
		await expectAnswers([["f'(x)", '2 $x']], '**$f = SIMPLIFY($x^2)**\n**$x = 2**\n')
	})

	test('and in a call written by name, as in note maths; inside one, \\$x is the calculus’ own x too', async () => {
		// A function's unknown is its own wherever it is written (`formula-of.ts` `argumentBinder`), as $x is
		// in `D($x^3 + $x, $x)`: the note's 2 doesn't reach inside it.
		await expectAnswers(
			[
				['\\frac{d}{dx}\\left(x^3+\\$x\\right)', '3 $x^2 + 1'],
				['\\int\\left(x+\\$x\\right)dx', '$x^2'],
				['\\operatorname{D}\\left(x^3,x\\right)', '3 $x^2'],
				['\\operatorname{D}\\left(x^3,x,1,2\\right)', '12']
			],
			'**$x = 2**\n'
		)
	})

	test('an integral from the editor in any letter: \\mathrm{d<letter>} is never read as a unit there', async () => {
		// (Not d, the mark itself, nor e and i, the constants.)
		const letters = [...'abcfghjklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ']
		await expectAnswers(letters.map((letter) => [`\\int_0^1${letter}\\,\\mathrm{d${letter}}`, '1/2'] as const))
		await expectAnswers([
			['\\int_0^1\\int_0^1 x y\\,\\mathrm{dx}\\,\\mathrm{dy}', '1/4'],
			['\\int_0^1 \\left(s+1\\right)\\mathrm{ds}', '3/2']
		])
	})
})

describe('6. a function named in capitals', () => {
	test('a run of capitals that is a function, before its bracket, is that function', async () => {
		await expectAnswers([
			['EXACTLY(\\frac12*\\frac13)', '1/6'],
			['EXACTLY\\left(\\frac12+\\frac13\\right)', '5/6'],
			['\\mathrm{EXACTLY}(\\frac12)', '1/2'],
			['\\text{EXACTLY}\\left(\\frac14\\right)', '1/4'],
			['ROUND(2.567, 1)', '2.6'],
			['SOLVE(x^2=4, x)', '-2, 2'],
			['2\\cdot ROUND(2.567, 1)', '5.2'],
			// Lower case stays letters, but for the whole-word functions already read.
			['\\sin(0)', '0']
		])
	})

	test('anything else stays letters: one capital, a run that is no function, one with no bracket or in a longer word', async () => {
		const above = '**$A = 2**\n**$B = 3**\n**$E = 5**\n**$X = 7**\n**$P = 2**\n**$I = 3**\n'
		await expectAnswers(
			[
				['AB(2)', '12'],
				['X(2)', '14'],
				['AE', '10'],
				// PI is a function, but not without its bracket.
				['PI', '6'],
				['AEXACTLY(1)', 'error: $C is not assigned above this line']
			],
			above
		)
	})
})

describe('6b. a formula asking with its own =, worked out by the engine', () => {
	test('calculus answers, and its own variable never makes a failure typeset text', async () => {
		expect(await answer('$\\int_0^1 x^2 \\, dx=$')).toBe('1/3')
		expect(await answer('$\\sum_{k=1}^{4} k=$')).toBe('10')
		// The sum's k is unassigned by design: the failure is real, so it says why.
		const note = '$\\sum_{k=1}^{3} \\frac{k}{0}=$'
		expect(await answer(note)).toStartWith('error: ')
		expect(evaluateNote(scan(note), { external: () => ({ error: 'No such note' }), isThisNote: () => false }).answers.map(answerNotice)).toEqual([' ?'])
	})
})

describe('7. a system of equations in one argument', () => {
	test('\\{…\\}, \\left\\{…\\right\\}, cases and aligned are a list of equations, as note maths’ {…}', async () => {
		await expectAnswers([
			['\\operatorname{SOLVE}(\\{x+y=10, x-y=2\\}, \\{x, y\\})', '6, 4'],
			['\\operatorname{SOLVE}\\left(\\left\\{x+y=10, x-y=2\\right\\}, \\left\\{x, y\\right\\}\\right)', '6, 4'],
			['\\operatorname{SOLVE}\\left(\\begin{cases} x+y=10 \\\\ x-y=2 \\end{cases}, \\{x, y\\}\\right)', '6, 4'],
			['\\operatorname{SOLVE}\\left(\\begin{aligned} x+y &= 10, \\\\ x-y &= 2 \\\\ \\end{aligned}, \\{x, y\\}\\right)', '6, 4']
		])
	})

	test('outside SOLVE and its kin a list is no maths, and a broken one says what is wrong', async () => {
		await expectAnswers([
			['\\begin{cases} x=1 \\\\ x=2 \\end{cases}', "error: The cases environment isn't calculated"],
			['\\operatorname{SOLVE}(\\{x+y=10, x-y=2, \\{x, y\\})', 'error: Expected \\} before )']
		])
	})
})

describe('8. units with a /', () => {
	test('\\mathrm{km}/\\mathrm{h}, as the editor writes it, with powers and more than one /', async () => {
		await expectAnswers([
			['100\\,\\mathrm{km}/\\mathrm{h}', '100 km/h'],
			['9.8\\,\\mathrm{m}/\\mathrm{s}^2', '9.8 m/s^2'],
			['1\\,\\mathrm{J}/\\mathrm{kg}/\\mathrm{K}', '1 J/(kg·K)'],
			['100\\,\\mathrm{km}/\\mathrm{h}\\text{ to }\\mathrm{mph}', '62.1371192237 mph'],
			['100\\,\\mathrm{km}/\\mathrm{h}\\text{ in }\\mathrm{mph}', '62.1371192237 mph'],
			['100\\,\\mathrm{km}/\\mathrm{h}\\to\\mathrm{mph}', '62.1371192237 mph'],
			['36\\,\\mathrm{km}\\to\\mathrm{m}/\\mathrm{s}', "error: Can't convert km to m/s: km is a length and m/s is a speed."]
		])
	})

	test('\\frac{\\mathrm{km}}{\\mathrm{h}} after a number, \\mathrm{km/h} as one group, and a / between quantities still divides', async () => {
		await expectAnswers([
			['100\\,\\frac{\\mathrm{km}}{\\mathrm{h}} \\to \\mathrm{mph}', '62.1371192237 mph'],
			['9.8\\,\\frac{\\mathrm{m}}{\\mathrm{s}^2}', '9.8 m/s^2'],
			['100\\,\\mathrm{km/h}\\to\\mathrm{mph}', '62.1371192237 mph'],
			['10\\,\\mathrm{km}/2\\,\\mathrm{h}', '5 km/h'],
			['36\\,\\mathrm{km}\\to\\frac{\\mathrm{m}}{\\mathrm{s}}', "error: Can't convert km to m/s: km is a length and m/s is a speed."]
		])
	})
})
