/*
	MINIMIZE, MAXIMIZE, FINDROOT and CURVEFIT: answer tables in `=` formulas (published optima, roots and
	NIST's certified fits; the searches' own grading is `math/numerics/*.test.ts`), how the formula is bound,
	the limits and a pending answer, and every place the Math epic's "Works everywhere" table names: a
	note's calculations and formulas, a drawing's text, a spreadsheet's cells, a chart, and what a note saves.
*/

import { afterEach, describe, expect, test } from 'bun:test'
import { readCell, resolveData } from '../../charts/resolve-data'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { busyError } from '../../sheets/model'
import { define } from '../../sheets/engine/functions/definition'
import { error, near, table } from '../../sheets/engine/functions/answers-table'
import { calc, valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import type { Resolver } from '../../variables/expression'
import { nextVariables } from '../../variables/frontmatter'
import { answerText } from '../../variables/render'
import { scan } from '../../variables/scan'
import { installFunction } from '../job-function'
import { parseFormula } from '../../sheets/engine/parse'
import { substitute, withSearchLimits } from './formula-of'

const halfPi = Math.PI / 2

table('MINIMIZE and MAXIMIZE', [
	[
		'=MINIMIZE(($x - 2)^2 + 1, $x)',
		[
			['x', 'minimum'],
			[2, 1]
		]
	],
	[
		'=MAXIMIZE($x * $y, {$x, $y}, $x + $y == 10)',
		[
			['x', 'y', 'maximum'],
			[5, 5, 25]
		]
	],
	[
		'=MINIMIZE(SIN($x), $x)',
		[
			['x', 'minimum'],
			[-halfPi, -1]
		]
	],
	[
		'=MINIMIZE($x^4 - 3 * $x^3 + 2, $x)',
		[
			['x', 'minimum'],
			[2.25, -6.54296875]
		]
	],
	// Bounds, a minimum on one of them, and the edge of a domain.
	[
		'=MINIMIZE($x^2, $x, $x >= 1)',
		[
			['x', 'minimum'],
			[1, 1]
		]
	],
	[
		'=MAXIMIZE($x, $x, 7 >= $x)',
		[
			['x', 'maximum'],
			[7, 7]
		]
	],
	[
		'=MINIMIZE(LN($x), $x, $x >= 1)',
		[
			['x', 'minimum'],
			[1, 0]
		]
	],
	[
		'=MINIMIZE(SQRT($x), $x)',
		[
			['x', 'minimum'],
			[0, 0]
		]
	],
	// Rosenbrock, Booth, and a kink in two variables.
	[
		'=MINIMIZE((1 - $x)^2 + 100 * ($y - $x^2)^2, {$x, $y})',
		[
			['x', 'y', 'minimum'],
			[1, 1, 0]
		]
	],
	[
		'=MINIMIZE(($x + 2 * $y - 7)^2 + (2 * $x + $y - 5)^2, {$x, $y})',
		[
			['x', 'y', 'minimum'],
			[1, 3, 0]
		]
	],
	[
		'=MINIMIZE(ABS($x - 3) + ABS($y + 1), {$x, $y})',
		[
			['x', 'y', 'minimum'],
			[3, -1, 0]
		]
	],
	// McCormick within its box (Jamil & Yang 2013): −1.9133 at (−0.54719, −1.54719).
	[
		'=MINIMIZE(SIN($x + $y) + ($x - $y)^2 - 1.5 * $x + 2.5 * $y + 1, {$x, $y}, {$x >= -1.5, $x <= 4, $y >= -3, $y <= 4})',
		[
			['x', 'y', 'minimum'],
			[near(-0.5471975511965976, 1e-8), near(-1.5471975511965976, 1e-8), near(-1.913222954981037, 1e-12)]
		]
	],
	// Hock–Schittkowski 35: an inequality and bounds in three variables, 1/9 at (4/3, 7/9, 4/9). (Their
	// problem 71, four variables, is `numerics/constrained.test.ts`'s: through formulas it takes 40–130 ms,
	// near enough the time limit on a busy machine to make a shared differential test flaky.)
	[
		'=MINIMIZE(9 - 8 * $a - 6 * $b - 4 * $c + 2 * $a^2 + 2 * $b^2 + $c^2 + 2 * $a * $b + 2 * $a * $c, {$a, $b, $c}, $a + $b + 2 * $c <= 3, {$a >= 0, $b >= 0, $c >= 0})',
		[
			['a', 'b', 'c', 'minimum'],
			[near(4 / 3, 1e-10), near(7 / 9, 1e-10), near(4 / 9, 1e-10), near(1 / 9, 1e-10)]
		]
	],
	// FINDROOT's start is worked out where FINDROOT is written: here the outer $x (≤ −1), so the root is −2
	// for every $x, and ABS(−2 + 2) is 0 everywhere; the point nearest 0 is −1.
	[
		'=MINIMIZE(ABS(FINDROOT($x^2 - 4, $x, $x) + 2), $x, $x <= -1)',
		[
			['x', 'minimum'],
			[-1, 0]
		]
	],
	// A formula reading cells: (2x − 6)² is lowest at 3.
	[
		'=MINIMIZE((A1 * $x - B1)^2, $x)',
		[
			['x', 'minimum'],
			[3, 0]
		],
		{ A1: '2', B1: '6' }
	],
	// A constant is lowest everywhere: the point nearest 0. (A flat stretch reaching the scan's edge is no
	// reason to widen the scan for ever.)
	[
		'=MINIMIZE(5, $x)',
		[
			['x', 'minimum'],
			[0, 5]
		]
	],
	[
		'=MINIMIZE(MAX($x, 0), $x)',
		[
			['x', 'minimum'],
			[0, 0]
		]
	],
	// The simplest number is taken only inside the bounds: 0 is as low, but not allowed.
	[
		'=MINIMIZE(1, $x, $x >= 1E-10)',
		[
			['x', 'minimum'],
			[1e-10, 1]
		]
	],
	// No answer.
	['=MINIMIZE($x, $x)', error('#NUM!')],
	// Falling (or rising) towards a value never reached, which rounding makes look reached: EXP(−x) underflows
	// to 0 past 745, TANH and the logistic curve round to 1, ATAN steps to −π/2 an ulp at a time. And past a
	// domain edge or into a pole while falling: LN at 0, −1/x² at 0, the logistic curve where EXP overflows.
	['=MINIMIZE(EXP(-$x), $x)', error('#NUM!')],
	['=MAXIMIZE(TANH($x), $x)', error('#NUM!')],
	['=MAXIMIZE(1 / (1 + EXP(-$x)), $x)', error('#NUM!')],
	['=MINIMIZE(1 / (1 + EXP(-$x)), $x)', error('#NUM!')],
	['=MINIMIZE(ATAN($x), $x)', error('#NUM!')],
	['=MINIMIZE(LN($x), $x)', error('#NUM!')],
	['=MINIMIZE(-1 / $x^2, $x)', error('#NUM!')],
	['=MINIMIZE(EXP(-$x - $y), {$x, $y})', error('#NUM!')],
	['=MAXIMIZE(TANH($x) + TANH($y), {$x, $y})', error('#NUM!')],
	// Against them, true flat stretches and true edges: every point of MAX's flat part is a minimum, SQRT is
	// lowest at its domain's edge (pinned exactly, 100 not 100.0000002).
	[
		'=MINIMIZE(MAX(5 - $x, 0), $x)',
		[
			['x', 'minimum'],
			[5, 0]
		]
	],
	[
		'=MINIMIZE(MAX($x + $y, 0), {$x, $y})',
		[
			['x', 'y', 'minimum'],
			[0, 0, 0]
		]
	],
	[
		'=MINIMIZE(SQRT($x - 100), $x)',
		[
			['x', 'minimum'],
			[100, 0]
		]
	],
	[
		'=MINIMIZE(ACOS($x), $x)',
		[
			['x', 'minimum'],
			[1, 0]
		]
	],
	['=MAXIMIZE(-$x^2 - $y^2, {$x, $y}, $x^2 + $y^2 == -1)', error('#NUM!')],
	['=MINIMIZE($x^2, $x, $x > 3, $x < 1)', error('#NUM!')],
	['=MINIMIZE(1, 2)', error('#VALUE!')],
	['=MINIMIZE($x^2, {$x, $x})', error('#VALUE!')],
	['=MINIMIZE($x^2, $x, $x <> 1)', error('#VALUE!')],
	['=MINIMIZE($x^2, $x, $x = 1)', error('#VALUE!')],
	['=MINIMIZE("a", $x)', error('#VALUE!')],
	['=MINIMIZE({1, 2} * $x, $x)', error('#VALUE!')],
	['=MINIMIZE(1 / 0, $x)', error('#DIV/0!')]
])

table('FINDROOT', [
	// Wallis' cubic by every method; Kepler's equation; the Dottie number.
	['=FINDROOT($x^3 - 2 * $x - 5, $x)', 2.0945514815423265],
	['=FINDROOT($x^3 - 2 * $x - 5, $x, 2)', 2.0945514815423265],
	['=FINDROOT($x^3 - 2 * $x - 5, $x, 2, "secant")', 2.0945514815423265],
	['=FINDROOT($x^3 - 2 * $x - 5, $x, {2, 3})', 2.0945514815423265],
	['=FINDROOT($x^3 - 2 * $x - 5, $x, {2, 3}, "Bisection")', 2.0945514815423265],
	['=FINDROOT($x^3 - 2 * $x - 5, $x, {2, 3}, "newton")', 2.0945514815423265],
	['=FINDROOT($E - 0.5 * SIN($E) == 1, $E, 1)', 1.498701133517848],
	['=FINDROOT(COS($x) == $x, $x)', 0.7390851332151607],
	['=FINDROOT($x^2 - 4, $x, 1)', 2],
	// A system: the circle meets the line, from a start and from the fixed starts.
	['=FINDROOT({$x^2 + $y^2 - 4, $x - $y}, {$x, $y}, {1, 1})', [[Math.SQRT2, Math.SQRT2]]],
	['=FINDROOT({$x + $y - 3; $x - $y - 1}, {$x; $y})', [[2], [1]]],
	// No root, and arguments that don't fit.
	['=FINDROOT($x^2 + 1, $x)', error('#NUM!')],
	['=FINDROOT($x^2 + 1, $x, 3)', error('#NUM!')],
	['=FINDROOT({$x^2 + 1, $y}, {$x, $y})', error('#NUM!')],
	['=FINDROOT({$x^2 + 1, $y}, {$x, $y}, {3, 3})', error('#NUM!')],
	['=FINDROOT($x - 5, $x, {0, 1})', error('#NUM!')],
	['=FINDROOT(1 / $x, $x, {-1, 2})', error('#NUM!')],
	['=FINDROOT($x - 5, $x, 1, "brent")', error('#VALUE!')],
	['=FINDROOT($x - 5, $x, 1, "halley")', error('#VALUE!')],
	['=FINDROOT({$x, $y}, $x)', error('#VALUE!')],
	['=FINDROOT({$x - 1, $y - 2}, {$x, $y}, {1, 2, 3})', error('#VALUE!')],
	['=FINDROOT({$x - 1, $y - 2}, {$x, $y}, , "secant")', error('#VALUE!')]
])

/** Misra1a's data (NIST StRD, nonlinear regression): y in column B, x in column A. */
const misra1a = [
	[10.07, 77.6],
	[14.73, 114.9],
	[17.94, 141.1],
	[23.93, 190.8],
	[29.61, 239.9],
	[35.18, 289.0],
	[40.02, 332.8],
	[44.82, 378.4],
	[50.76, 434.8],
	[55.05, 477.3],
	[61.01, 536.8],
	[66.4, 593.1],
	[75.47, 689.1],
	[81.78, 760.0]
]
const misraCells = Object.fromEntries(
	misra1a.flatMap(([y, x], i) => [
		[`A${i + 1}`, String(x)],
		[`B${i + 1}`, String(y)]
	])
)

table('CURVEFIT', [
	['=CURVEFIT($a * $x + $b, $x, {$a, $b}, {1, 2, 3}, {3, 5, 7})', [[2, 1]]],
	['=CURVEFIT($a * $x + $b, $x, {$a; $b}, {1, 2, 3}, {3, 5, 7})', [[2], [1]]],
	['=CURVEFIT($k * $x^2, $x, $k, {1, 2, 3}, {3, 12, 27})', 3],
	// NIST's Misra1a from its start 1: certified b₁ = 238.94212918, b₂ = 5.5015643181E−4. (Named $p and $q:
	// in a formula `$b1` is the cell B1, decision 4 of "One formula language".)
	['=CURVEFIT($p * (1 - EXP(-$q * $x)), $x, {$p, $q}, A1:A14, B1:B14, {500, 0.0001})', [[near(2.3894212918e2, 1e-9), near(5.5015643181e-4, 1e-9)]], misraCells],
	// Two variables: z = a·x + b·y from points (x, y) in two columns.
	['=CURVEFIT($a * $x + $b * $y, {$x, $y}, {$a, $b}, {1, 0; 0, 1; 1, 1}, {2; 3; 5})', [[2, 3]]],
	// A blank or text pair is left out, as SLOPE leaves it out.
	['=CURVEFIT($a * $x, $x, $a, A1:A4, B1:B4)', 2, { A1: '1', B1: '2', A2: '2', B2: 'n/a', A4: '3', B4: '6' }],
	['=CURVEFIT($a * $x + $b, $x, {$a, $b}, {1}, {3})', error('#NUM!')],
	['=CURVEFIT($a * $x, $x, $a, {1, 2}, {1, 2, 3})', error('#N/A')],
	['=CURVEFIT($a * $x, $x, $x, {1, 2}, {1, 2})', error('#VALUE!')],
	['=CURVEFIT($a * $x, $x, $a, {1, NA()}, {1, 2})', error('#N/A')]
])

describe("FINDROOT's answer when there is none", () => {
	test('is "no root", not an error the formula gave at some point, while other points had values', () => {
		expect(calc('=FINDROOT(EXP(-$x), $x)')).toMatchObject({ error: '#NUM!', message: 'Function FINDROOT found no root.' })
		expect(calc('=FINDROOT(1 / $x, $x)')).toMatchObject({ error: '#NUM!', message: 'Function FINDROOT found no root.' })
		// No point with a value: the formula's own error is the answer.
		expect(calc('=FINDROOT(1 / 0 + $x, $x)')).toMatchObject({ error: '#DIV/0!' })
	})
})

describe('CURVEFIT against LINEST', () => {
	// LINEST solves the normal equations directly; CURVEFIT iterates, its Jacobian a five-point difference,
	// and ends within about 1E−11 of the same line: both are rounding.
	test('a straight line through scattered points is least squares: the same slope and intercept, to 11 digits', () => {
		const xs = [1, 2.5, 3, 4.2, 5, 6.1, 7]
		const ys = [2.1, 3.9, 5.2, 6.8, 9.1, 10.2, 13.5]
		const cells = Object.fromEntries(
			xs.flatMap((x, i) => [
				[`A${i + 1}`, String(x)],
				[`B${i + 1}`, String(ys[i])]
			])
		)
		const fitted = calc('=CURVEFIT($m * $x + $c, $x, {$m, $c}, A1:A7, B1:B7)', cells) as number[][]
		const linest = calc('=LINEST(B1:B7, A1:A7)', cells) as number[][]
		expect(Math.abs(fitted[0][0] - linest[0][0]) / Math.abs(linest[0][0])).toBeLessThan(1e-11)
		expect(Math.abs(fitted[0][1] - linest[0][1]) / Math.abs(linest[0][1])).toBeLessThan(1e-11)
	})
})

const context: NoteContext = {
	external: (target) => (target.kind === 'property' ? { value: 10 } : { error: 'No such note' }),
	isThisNote: () => false
}

/** Every answer of a note, as shown after its `=` (an error as its message). */
function answers(note: string): (string | null)[] {
	return evaluateNote(scan(note), context).answers.map((a) => ('error' in a.result ? `error: ${a.result.error}` : answerText(a)))
}

describe('in a note', () => {
	test("the task's examples", () => {
		const note = ['MINIMIZE(($x - 2)^2 + 1, $x) =', 'MAXIMIZE($x * $y, {$x, $y}, $x + $y == 10) =', '=MINIMIZE(($x - 2)^2 + 1, $x)'].join('\n')
		expect(answers(note)).toEqual([' {"x", "minimum"; 2, 1}', ' {"x", "y", "maximum"; 5, 5, 25}', ' = {"x", "minimum"; 2, 1}'])
	})

	test('roots, a fit, and the simplest number where the search can tell no difference', () => {
		const note = [
			'FINDROOT($x^2 - 2, $x, 1) =',
			'FINDROOT({$x^2 + $y^2 - 4, $x - $y}, {$x, $y}, {1, 1}) =',
			'CURVEFIT($a * $x + $b, $x, {$a, $b}, {1, 2, 3}, {3, 5, 7}) =',
			'MINIMIZE(($x - 1/3)^2, $x) ='
		].join('\n')
		expect(answers(note)).toEqual([' 1.41421356237', ' 1.41421356237, 1.41421356237', ' 2, 1', ' {"x", "minimum"; 0.333333333333, 0}'])
	})

	test("the function binds its variables: a note's $x above doesn't fix it, other variables are their values (Math Q3)", () => {
		const note = ['**$x = 7**', '**$a = 3**', 'MINIMIZE(($x - $a)^2, $x) =', 'FINDROOT($x - {{rate}}, $x) =', '$x ='].join('\n')
		expect(answers(note)).toEqual([' {"x", "minimum"; 3, 0}', ' 10', ' 7'])
	})

	test('a typo is still an error (Math Q2), and an unassigned variable beside the bound one too', () => {
		expect(answers('MINIMIZE($totl * $x^2, $x) =')).toEqual(['error: $totl is not assigned above this line'])
		expect(answers('=MINIMIZE($y * $x^2, $x)')).toEqual(['error: $y is not assigned above this line'])
	})

	test("a nested search binds its own variable; the outer one's value reaches the rest of it", () => {
		// The root over $x of $x² = $y is √$y; (√$y − 2)² is lowest at $y = 4. (A root inside, not a minimum: a
		// search inside a search multiplies their costs, and two minimums nested take ~250,000 evaluations.)
		expect(answers('MINIMIZE((FINDROOT($x^2 - $y, $x, 1) - 2)^2, $y, $y >= 0) =')).toEqual([' {"y", "minimum"; 4, 0}'])
		// The same name bound twice: the inner $x is the root's own (1), not the outer search's.
		expect(answers('MINIMIZE(FINDROOT($x - 1, $x, 0) + ($x - 2)^2, $x) =')).toEqual([' {"x", "minimum"; 2, 1}'])
	})

	test('an answer written into the note reads back as the same table', () => {
		const shown = answers('MINIMIZE(($x - 2)^2 + 1, $x) =')[0]!.trim()
		const found = evaluateNote(scan(`**$m = ${shown}**`), context).finalValues.get('m')
		expect(found && 'value' in found && found.value).toEqual([
			['x', 'minimum'],
			[2, 1]
		])
	})
})

describe('which names a nested call binds', () => {
	const slot = { type: 'value' as const, value: 7, start: 0, end: 0 }
	const args = (formula: string) => {
		const parsed = parseFormula(formula)
		if (!parsed.ok || parsed.node.type !== 'call') throw new Error(formula)
		const replaced = substitute(parsed.node, new Map([['x', slot]]))
		return replaced.type === 'call' ? replaced.args.map((arg) => JSON.stringify(arg).includes('"value":7')) : []
	}

	test("SUBS binds its unknowns in its expression only; its values are the caller's", () => {
		expect(args('=SUBS($x^2, $x, $x + 1)')).toEqual([false, false, true])
	})

	test('a search binds its variables in its formula and constraints; FINDROOT and CURVEFIT not in their other arguments', () => {
		expect(args('=MINIMIZE($x^2, $x, $x >= 1)')).toEqual([false, false, false])
		expect(args('=FINDROOT($x^2 - 4, $x, $x)')).toEqual([false, false, true])
		expect(args('=CURVEFIT($a * $x, $x, $a, {$x}, {1})')).toEqual([false, false, false, true, false])
		// A call that binds nothing named $x lets the value in everywhere.
		expect(args('=FINDROOT($x^2 - $t, $t, $x)')).toEqual([true, false, true])
	})
})

describe('within limits', () => {
	test('past its evaluations a search stops with #NUM! saying so, never with another number', () => {
		const answer = withSearchLimits({ maxEvaluations: 50 }, () => calc('=MINIMIZE(($x - 2)^2, $x)'))
		expect(answer).toMatchObject({ error: '#NUM!', message: 'MINIMIZE needed more than 50 evaluations and stopped.' })
	})

	test('a bound on one variable is kept exactly and cheaply, not searched for as a constraint', () => {
		// Within 1,000 evaluations: the bounded search in one variable takes about 450, a constrained one thousands.
		expect(withSearchLimits({ maxEvaluations: 1000 }, () => calc('=MINIMIZE($x^2, $x, $x >= 1)'))).toEqual([
			['x', 'minimum'],
			[1, 1]
		])
	})

	test('past its time, and a nested search shares the outer deadline instead of starting its own', () => {
		let clock = 0
		const ticking = () => (clock += 1)
		// Three searches nested: some 10⁸ evaluations, which no machine finishes within the limit, so with the
		// real clock too (as the EXACTLY differential runs it) the answer is always this error.
		const slow = '=MINIMIZE(($x - 2)^2 + INDEX(MINIMIZE(($y - $x)^2 + INDEX(MINIMIZE(($z - $y)^2, $z), 2, 2), $y), 2, 2), $x)'
		const answer = withSearchLimits({ now: ticking, timeLimitMs: 1000 }, () => calc(slow))
		expect(answer).toMatchObject({ error: '#NUM!' })
		expect((answer as { message: string }).message).toContain('took longer than 1000 ms')
		// One clock tick per reading, and each search reads it every 32 evaluations. The outer deadline is tick
		// 1000; once one search finds it passed, the others stop at their next evaluation (1004 readings here).
		// Each search with its own deadline, or the others running on to their next 32nd, read it 1030–1060 times.
		expect(clock).toBeLessThan(1020)
	})
})

describe('an answer still being worked out', () => {
	let remove: (() => void) | null = null
	afterEach(() => remove?.())

	test('ends the search at once, and the calculation is pending with its job', () => {
		let calls = 0
		const job = { key: 'test.slow[]', state: 'working' as const }
		remove = installFunction(
			define('Math', 'SLOWNUMBER(x)', 'Test only: always still being worked out.', () => {
				calls++
				return busyError(job, 'working…')
			})
		)
		const [answer] = evaluateNote(scan('MINIMIZE(SLOWNUMBER($x), $x) ='), context).answers
		expect(answer.result).toMatchObject({ job })
		expect(calls).toBe(1)
	})
})

describe('in a drawing', () => {
	test("a text box's calculations, sharing the note's variables", () => {
		const box = (id: string, y: number, text: string): BoxElement => ({ id, type: 'text', x: 0, y, w: 100, h: 20, text })
		const note = `**$a = 3**\n\n${drawingBlock({ version: 1, elements: [box('a', 0, 'MINIMIZE(($x - $a)^2 + 1, $x) ='), box('b', 50, 'FINDROOT($x^2 - $a, $x, 1) =')] })}\n`
		const found = scan(note)
		const values = drawingValues(found.drawings![0], evaluateNote(found, context))
		expect(answerText(values.answers.get('a')![0])).toBe(' {"x", "minimum"; 3, 1}')
		expect(answerText(values.answers.get('b')![0])).toBe(' 1.73205080757')
	})
})

describe('in a spreadsheet', () => {
	test('the table fills the cells to the right and below; a root is one cell; a fit reads ranges', () => {
		const book = workbookWith({
			A1: '1',
			A2: '2',
			A3: '3',
			B1: '3',
			B2: '5',
			B3: '7',
			D1: '=MINIMIZE(($x - 2)^2 + 1, $x)',
			D4: '=FINDROOT($x^2 - 2, $x, 1)',
			D5: '=CURVEFIT($a * $x + $b, $x, {$a, $b}, A1:A3, B1:B3)'
		})
		expect([valueOf(book, 'D1'), valueOf(book, 'E1'), valueOf(book, 'D2'), valueOf(book, 'E2')]).toEqual(['x', 'minimum', 2, 1])
		expect(valueOf(book, 'D4')).toBeCloseTo(Math.SQRT2, 14)
		expect([valueOf(book, 'D5'), valueOf(book, 'E5')]).toEqual([2, 1].map((v) => expect.closeTo(v, 12)))
	})

	test("a note's variable reaches the formula; a named $x of the note doesn't fix the bound one", () => {
		const outside: Record<string, unknown> = { a: 4, x: 100 }
		const book = workbookWith({ A1: '=FINDROOT($x^2 - $a, $x, 1)' }, { external: { variable: (name) => outside[name] as never, reference: () => null } })
		expect(valueOf(book, 'A1')).toBe(2)
	})
})

describe('in a chart', () => {
	test("a chart of a sheet range holding the table, and a chart cell reading a note's answer", () => {
		const book = workbookWith({ A1: '=MAXIMIZE($x * (10 - $x), $x)' })
		const spilled = [
			[valueOf(book, 'A1'), valueOf(book, 'B1')],
			[valueOf(book, 'A2'), valueOf(book, 'B2')]
		]
		const ranged = resolveData({ range: '{{Budget:A1:B2}}' } as never, { position: 0, readRange: () => ({ value: spilled }) })
		// (Read as a plain range here, the header row is data too: its names are text cells.)
		expect('table' in ranged && ranged.table.rows.flat()).toEqual(['x', 'maximum', 5, 25])

		const final = evaluateNote(scan('**$r = FINDROOT($x^3 - 8, $x, 1)**'), context).finalValues
		const resolver: Resolver = { variable: (name) => final.get(name) ?? { error: 'none' }, reference: () => ({ error: 'none' }) }
		expect(readCell('$r', resolver).value).toBe(2)
	})

	test("a chart cell works the call out itself, with the note's values; a whole table is not one value", () => {
		const note = '**$a = 4**\n'
		const evaluation = evaluateNote(scan(note), context)
		const atEnd = { position: note.length, noteText: note, resolverAt: (at: number) => evaluation.resolverAt(at) }
		const cells = [
			'FINDROOT($x^2 - $a, $x, 1)',
			'INDEX(MINIMIZE(($x - 2)^2 + 1, $x), 2, 2)',
			'CURVEFIT($b * $x, $x, $b, {1, 2}, {2, 4})',
			'MINIMIZE(($x - 2)^2 + 1, $x)'
		]
		const result = resolveData({ rows: [cells] }, atEnd)
		if ('error' in result) throw new Error(result.error)
		expect(result.table.rows).toEqual([[2, 1, 2, null]])
		expect(result.problems.map((p) => [p.column, p.message])).toEqual([[3, 'Holds a list or object, not one value: x, minimum, 2, 1']])
	})
})

describe('saved for other notes', () => {
	test('a root saves as a number, the table as a nested list', () => {
		const final = evaluateNote(scan('**$r = FINDROOT($x^2 - 9, $x, 1)**\n**$m = MINIMIZE(($x - 2)^2 + 1, $x)**'), context).finalValues
		const saved = nextVariables({ variables: undefined, exact: undefined }, final)
		expect(saved?.variables?.$r).toBe(3)
		expect(saved?.variables?.$m).toEqual([
			['x', 'minimum'],
			[2, 1]
		])
	})
})
