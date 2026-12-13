import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { parseFormula } from '../../sheets/engine/parse'
import { bindingResult } from '../../drawings/values'
import { calc } from '../../sheets/engine/workbook-fixture'
import { excelFormula } from '../../sheets/xlsx-write'
import { evaluateNote, type Evaluation } from '../../variables/evaluate'
import { formatAnswer, parseStrict, type Result } from '../../variables/expression'
import { scan } from '../../variables/scan'
import { sameValue } from '../compare'
import nerdamerJobs from '../engines/jobs/nerdamer'
import solveJobs from '../engines/jobs/nerdamer-solve'
import { inProcessEngine } from '../jobs-fixture'
import { jobTable, serve } from '../worker/serve'
import { interval, isRich, solutions, type Rich } from '../value'
import { cellDisplay, exactText, readExact, savedText } from '../value-text'
import { solveFunctions } from './solve'

/*
	SOLVE and INTERVAL end to end: a note's calculations and bold equations, `=` formulas and cells, saving,
	export. The engine is the real host and job cache over the real nerdamer jobs, on the test's thread.
*/

let disposeEngine: () => void = () => {}
beforeAll(() => {
	disposeEngine = inProcessEngine((scope) => serve(scope, jobTable([nerdamerJobs, solveJobs]))).dispose
})
afterAll(() => disposeEngine())

/** Whether a result is an answer still being worked out. */
const isPending = (result: Result) => 'error' in result && result.job !== undefined

/** Evaluates `read` until it no longer waits for an answer. */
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

/** The answer a note shows for its last calculation (an error as `error: …`). */
async function answer(note: string): Promise<string> {
	const { answers } = await evaluated(note)
	const { result } = answers.at(-1)!
	return 'error' in result ? `error: ${result.error}` : formatAnswer(result.value)
}

/** A formula cell's value once its answer arrives. */
const cell = (formula: string, cells: Record<string, string> = {}) =>
	settled(
		() => calc(formula, cells),
		(value) => typeof value === 'object' && value !== null && 'error' in value && value.error === '#BUSY!'
	)

describe('SOLVE in a note', () => {
	test('the task’s examples', async () => {
		expect(await answer('SOLVE($r^2 == 49, $r) =')).toBe('-7, 7')
		expect(await answer('SOLVE($x^3 - 6 $x^2 + 11 $x - 6 == 0, $x) =')).toBe('1, 2, 3')
		expect(await answer('SOLVE($x^2 + 1 == 0, $x) =')).toBe('-1i, 1i')
		expect(await answer('SOLVE($x^2 < 4, $x) =')).toBe('INTERVAL(-2, 2, TRUE, TRUE)')
	})

	test('an expression on its own is solved as equal to 0; values assigned above are values', async () => {
		expect(await answer('SOLVE($x^2 - 2, $x) =')).toBe('-SQRT(2), SQRT(2)')
		expect(await answer('**$k = 49**\n\nSOLVE($r^2 == $k, $r) =')).toBe('-7, 7')
		expect(await answer('SOLVE($a $x + 3 == 0, $x) =')).toBe('-3 / $a')
	})

	test('several pieces of an inequality, and a system', async () => {
		expect(await answer('SOLVE($x^2 > 4, $x) =')).toBe('INTERVAL(-∞, -2, TRUE, TRUE), INTERVAL(2, ∞, TRUE, TRUE)')
		expect(await answer('SOLVE({$a + $b == 10, $a - $b == 2}, {$a, $b}) =')).toBe('6, 4')
		expect(await answer('SOLVE({$x^2 + $y^2 == 25, $x + $y == 7}, {$x, $y}) =')).toBe('{3, 4; 4, 3}')
	})

	test('the unknown is SOLVE’s own, whatever the note assigns', async () => {
		expect(await answer('**$x = 2**\n\nSOLVE($x^2 == 4, $x) =')).toBe('-2, 2')
	})

	test('what can’t be solved says why', async () => {
		expect(await answer('SOLVE($x^2 == 4, 2) =')).toBe('error: SOLVE needs an unknown such as $x here.')
		expect(await answer('SOLVE($x == 1, {$x, $y}) =')).toBe('error: SOLVE takes one unknown for one equation; give a list of equations to solve for several.')
		expect(await answer('SOLVE({$x + $y == 1, $x - $y == 0}, {$x, $x}) =')).toBe('error: SOLVE is given $x twice.')
		expect(await answer('SOLVE($x == $x, $x) =')).toBe('error: Every value of $x solves it.')
		expect(await answer('SOLVE(SIN($x) < 0, $x) =')).toBe('error: SOLVE solves an inequality only where both sides are polynomials or fractions of them.')
	})

	test('outside SOLVE an unassigned name is still a typo (Math Q2), and `==` still no maths', async () => {
		expect(await answer('$totl * 2 =')).toBe('error: $totl is not assigned above this line')
		expect(parseStrict('ABS($x == 1)')).toBeNull()
	})

	test('a list of solutions is saved and read back with its exact roots', async () => {
		const { finalValues } = await evaluated('**$s = SOLVE($x^2 == 2, $x)**')
		const value = (finalValues.get('s') as { value: Rich }).value
		expect(exactText(value)).toBe('{-SQRT(2), SQRT(2)}')
		expect(sameValue(readExact(savedText(value)) as Rich, value)).toBe(true)
	})
})

describe('SOLVE for a list unknown', () => {
	test('the matrices task’s example: a vector that solves Ax = b, usable as a vector again', async () => {
		// Exact, as every SOLVE answer is where the numbers are: the scalar route gives 9/2 too.
		expect(await answer('**$A = {1, 2; 3, 4}**\nSOLVE(MMULT($A, $v) == {5; 6}, $v) =')).toBe('-4, 9/2')
		expect(await answer('SOLVE(2 $x == 9, $x) =')).toBe('9/2')
		expect(await answer('**$A = {1, 2; 3, 4}**\n**$x = SOLVE(MMULT($A, $v) == {5; 6}, $v)**\nMMULT($A, $x) =')).toBe('5, 6')
		const { finalValues } = await evaluated('**$x = SOLVE(MMULT({1, 2; 3, 4}, $v) == {5; 6}, $v)**')
		const saved = (finalValues.get('x') as { value: Rich[][] }).value
		expect(saved.map(([entry]) => exactText(entry))).toEqual(['-4', '9/2'])
	})

	test('a row, a column, more equations than entries, and an equation one entry already fits', async () => {
		expect(await answer('SOLVE(MMULT($v, {1, 2; 3, 4}) == {5, 6}, $v) =')).toBe('-1, 2')
		expect(await answer('SOLVE(MMULT({1, 2; 3, 4; 5, 6}, $v) == {5; 11; 17}, $v) =')).toBe('1, 2')
		expect(await answer('SOLVE($x * {1; 2} == {3; 6}, $x) =')).toBe('3')
		expect(await answer('SOLVE($v + {1; 2} == {3; 5}, $v) =')).toBe('2, 3')
		// A list that opens the equation is read as part of it, not as a list of equations.
		expect(await answer('SOLVE({1; 2} + $v == {3; 5}, $v) =')).toBe('2, 3')
		expect(await answer('=SOLVE({1; 2} + $v == {3; 5}, $v)')).toBe('2, 3')
		// A complex matrix keeps its answer complex, as LINSOLVE's is.
		expect(await answer('SOLVE(MATMUL({1, 1i; 0, 2}, $v) == {1; 2}, $v) =')).toBe('1 - 1i, 1 + 0i')
	})

	test('without exactly one solution, or linear, it says why', async () => {
		expect(await answer('SOLVE(MMULT({1, 2; 2, 4}, $v) == {1; 2}, $v) =')).toStartWith('error: SOLVE: $v has many solutions here.')
		// A shape MMULT refuses gives a list of errors once `- {1; 2}` meets it, as in Sheets: still a refusal of that shape, in a cell too.
		expect(await cell('=SOLVE(MMULT({1, 2; 2, 4}, $v) == {1; 2}, $v)')).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('SOLVE: $v has many solutions here.') })
		expect(await answer('SOLVE(MMULT({1, 2, 3; 4, 5, 6}, $v) == {1; 2}, $v) =')).toStartWith('error: SOLVE: $v has many solutions here.')
		expect(await answer('SOLVE(MMULT({1, 2; 2, 4}, $v) == {1; 3}, $v) =')).toBe('error: SOLVE found no list $v that solves it.')
		expect(await answer('SOLVE($v^2 == {4; 9}, $v) =')).toStartWith('error: SOLVE solves for a list such as $v only where the equation is linear in it')
		expect(await answer('SOLVE(ABS($v) == {1; 2}, $v) =')).toStartWith('error: SOLVE solves for a list such as $v only where the equation is linear in it')
		expect(await answer('SOLVE(MMULT({1, 2; 3, 4}, $v) == $b, $v) =')).toBe('error: SOLVE solves an equation in lists for one unknown; this one also has $b.')
		expect(await answer('SOLVE(MMULT({1, 2; 3, 4}, $v) == {1; 2; 3}, $v) =')).toStartWith('error: ')
	})

	test('an equation without a list is refused as before, not tried as one', async () => {
		expect(await answer('SOLVE(MOD($x, 3) == 1, $x) =')).toStartWith('error: MOD can’t be worked with symbolically'.replace('’', "'"))
	})

	test('in a formula, the list fills the cells below, exactly though Sheets’ MMULT works in floats', async () => {
		const list = (await cell('=SOLVE(MMULT({1, 2; 3, 4}, $v) == {5; 6}, $v)')) as Rich[][]
		expect(list.map(([entry]) => exactText(entry))).toEqual(['-4', '9/2'])
	})
})

describe('SOLVE in `=` formulas and cells', () => {
	test('a formula reads `==` inside SOLVE, a system included, and answers as a note does', async () => {
		expect(await answer('=SOLVE($x^2 == 4, $x)')).toBe('-2, 2')
		expect(parseFormula('=SOLVE({$a+$b==10, $a-$b==2}, {$a, $b})').ok).toBe(true)
		expect(await answer('=SOLVE({$a+$b==10, $a-$b==2}, {$a, $b})')).toBe('6, 4')
	})

	test('a cell spills the list down its column, a solution a cell; an interval with an end at ∞ shows it quoted, as a formula reads it', async () => {
		expect(await cell('=SOLVE($x^2 == 9, $x)')).toEqual([[-3], [3]])
		// A root written exactly is its number in a cell, as any list function reads it.
		expect(await cell('=SOLVE($x^2 == 2, $x)')).toEqual([[-Math.SQRT2], [Math.SQRT2]])
		const pieces = (await cell('=SOLVE($x^2 > 4, $x)')) as Rich[][]
		expect(pieces.map(([piece]) => cellDisplay(piece, undefined).text)).toEqual(['INTERVAL("-∞", -2, TRUE, TRUE)', 'INTERVAL(2, "∞", TRUE, TRUE)'])
		// No solution is `{}` in its own cell: there is nothing to spill.
		const none = await cell('=SOLVE($x / $x + $x == 1, $x)')
		expect(isRich(none) && none.kind === 'solutions' && none.items).toEqual([])
	})

	test('in a `{{=…}}` and a drawing’s shape setting, as in a calculation at their place', async () => {
		const note = '**$k = 4**\n\nRoots {{=SOLVE($x^2 == $k, $x)}}\n'
		const braces = await settled(() => {
			const found = scan(note)
			const [reference] = found.references
			return evaluateNote(found, { external: () => ({ error: 'No such note' }), isThisNote: () => false }).resolve(reference.target, reference.start)
		}, isPending)
		expect('value' in braces && formatAnswer(braces.value)).toBe('-2, 2')
		const evaluation = await evaluated(note)
		const setting = await settled(() => bindingResult('SOLVE($x^2 == $k, $x)', { at: note.length, evaluation }), isPending)
		expect('value' in setting && formatAnswer(setting.value)).toBe('-2, 2')
	})

	test('formulas using SOLVE or INTERVAL export to xlsx as their values', () => {
		for (const { name } of solveFunctions) expect(excelFormula(`=${name}(2, 3)`, 1, new Map())).toBeNull()
	})
})

describe('a list of solutions in the functions that read lists', () => {
	test('it is the column of its solutions: counted, summed, indexed and sorted as its numbers', async () => {
		const cubic = 'SOLVE($x^3 - 6 $x^2 + 11 $x - 6 == 0, $x)'
		expect(await answer(`COUNT(${cubic}) =`)).toBe('3')
		expect(await answer(`COUNTA(${cubic}) =`)).toBe('3')
		expect(await answer(`ROWS(${cubic}) =`)).toBe('3')
		expect(await answer(`COLUMNS(${cubic}) =`)).toBe('1')
		expect(await answer(`SUM(${cubic}) =`)).toBe('6')
		expect(await answer(`AVERAGE(${cubic}) =`)).toBe('2')
		expect(await answer(`MIN(${cubic}) =`)).toBe('1')
		expect(await answer(`MAX(${cubic}) =`)).toBe('3')
		expect(await answer(`INDEX(${cubic}, 2) =`)).toBe('2')
		expect(await answer(`SORT(${cubic}, 1, FALSE) =`)).toBe('3, 2, 1')
	})

	test('a root written exactly counts as its number; a complex one counts only where any value does', async () => {
		expect(await answer('SOLVE($x^2 == 2, $x) =')).toBe('-SQRT(2), SQRT(2)')
		expect(await answer('COUNT(SOLVE($x^2 == 2, $x)) =')).toBe('2')
		expect(await answer('MAX(SOLVE($x^2 == 2, $x)) =')).toBe('1.41421356237')
		expect(await answer('COUNT(SOLVE($x^2 + 1 == 0, $x)) =')).toBe('0')
		expect(await answer('COUNTA(SOLVE($x^2 + 1 == 0, $x)) =')).toBe('2')
		expect(await answer('INDEX(SOLVE($x^2 + 1 == 0, $x), 2) =')).toBe('1i')
		// Written exactly, a complex root is its complex number: no real number to count.
		expect(await answer('COUNT(SOLVE($x^2 + 2 == 0, $x)) =')).toBe('0')
		expect(await answer('INDEX(SOLVE($x^2 + 2 == 0, $x), 2) =')).toBe('1.41421356237i')
	})

	test('a numeric aggregate refuses a list with complex solutions rather than leave them out; COUNT counts the real ones', async () => {
		const refused = (fn: string) =>
			`error: Function ${fn} parameter 1 reads numbers, but the solutions include complex numbers. Use IMSUM or IMPRODUCT for them, or pick one with INDEX.`
		// Left out as text, the roots of $x^2 + 1 == 0 would add up to 0, which looks like a real answer.
		for (const fn of ['SUM', 'AVERAGE', 'PRODUCT', 'MIN', 'MAX', 'MEDIAN', 'MAXA']) expect(await answer(`${fn}(SOLVE($x^2 + 1 == 0, $x)) =`)).toBe(refused(fn))
		// One complex root among real ones is enough, and in exact mode too.
		expect(await answer('SUM(SOLVE($x^3 - 1 == 0, $x)) =')).toBe(refused('SUM'))
		expect(await answer('EXACTLY(SUM(SOLVE($x^2 + 1 == 0, $x))) =')).toBe(refused('SUM'))
		expect(await answer('IMSUM(SOLVE($x^2 + 1 == 0, $x)) =')).toBe('0 + 0i')
		expect(await answer('SUM(INDEX(SOLVE($x^3 - 1 == 0, $x), 3)) =')).toBe('1')
		expect(await answer('COUNT(SOLVE($x^3 - 1 == 0, $x)) =')).toBe('1')
		expect(await answer('COUNTA(SOLVE($x^3 - 1 == 0, $x)) =')).toBe('3')
		expect(await cell('=SUM(SOLVE($x^2 + 1 == 0, $x))')).toEqual({ error: '#VALUE!', message: refused('SUM').slice('error: '.length) })
		// A range keeps Sheets' rule, the cells a list spilled into included: a complex number is skipped as text is.
		expect(await cell('=SUM(A1:A2)', { A1: '=SOLVE($x^2 + 1 == 0, $x)' })).toBe(0)
		expect(await answer('SUM({1; COMPLEX(1, 1)}) =')).toBe('1')
	})

	test('a function of one value works on each solution; an operator takes one, and says to pick it with INDEX', async () => {
		expect(await answer('ABS(SOLVE($x^2 == 4, $x)) =')).toBe('2, 2')
		expect(await answer('SOLVE($x^2 == 4, $x) + 1 =')).toBe("error: A list of solutions can't be used with +. Pick one solution with INDEX.")
		expect(await answer('INDEX(SOLVE($x^2 == 4, $x), 2) + 1 =')).toBe('3')
		// IF works out its condition itself, as one value.
		expect(await answer('IF(SOLVE($x^2 == 4, $x), 1, 2) =')).toBe('error: Function IF parameter 1 expects one number, but {-2, 2} holds 2 solutions. Pick one with INDEX.')
		expect(await answer('IF(INDEX(SOLVE($x^2 == 4, $x), 2) > 0, 1, 2) =')).toBe('1')
	})

	test('a system’s solution is a row; an inequality’s pieces are intervals, which count as text', async () => {
		const system = 'SOLVE({$x^2 + $y^2 == 25, $x + $y == 7}, {$x, $y})'
		expect(await answer(`ROWS(${system}) =`)).toBe('2')
		expect(await answer(`INDEX(${system}, 2, 1) =`)).toBe('4')
		expect(await answer(`COUNT(${system}) =`)).toBe('4')
		expect(await answer('COUNT(SOLVE($x^2 > 4, $x)) =')).toBe('0')
		expect(await answer('COUNTA(SOLVE($x^2 > 4, $x)) =')).toBe('2')
		// INDEX gives a whole interval, never an end of one; a single interval is one value.
		expect(await answer('INDEX(SOLVE($x^2 > 4, $x), 2) =')).toBe('INTERVAL(2, ∞, TRUE, TRUE)')
		expect(await answer('INDEX(SOLVE($x^2 < 4, $x), 1) =')).toBe('INTERVAL(-2, 2, TRUE, TRUE)')
		expect(await answer('INDEX(SOLVE($x^2 < 4, $x), 2) =')).toBe('error: Function INDEX parameter 2 value is 2. Valid values are between 0 and 1 inclusive.')
	})

	test('no solution reads as one empty cell: nothing to count or add up', async () => {
		const none = 'SOLVE($x / $x + $x == 1, $x)'
		expect(await answer(`COUNT(${none}) =`)).toBe('0')
		expect(await answer(`COUNTA(${none}) =`)).toBe('0')
		expect(await answer(`SUM(${none}) =`)).toBe('0')
	})

	test('through a variable, in an array, and still pending: the list it is', async () => {
		expect(await answer('**$r = SOLVE($x^2 == 4, $x)**\n\nCOUNT($r) =')).toBe('2')
		expect(await answer('**$r = SOLVE($x^2 == 4, $x)**\n\nINDEX($r, 2) =')).toBe('2')
		// The second list still being worked out when the first arrives makes the array wait, not mismatch.
		expect(await answer('{SOLVE($x^2 == 16, $x), SOLVE($x^2 == 25, $x)} =')).toBe('{-4, -5; 4, 5}')
	})

	test('in cells: a formula reads it as a note does, and the spilled cells as any range', async () => {
		expect(await cell('=COUNT(SOLVE($x^2 == 4, $x))')).toBe(2)
		expect(await cell('=INDEX(SOLVE($x^2 == 4, $x), 2)')).toBe(2)
		expect(await cell('=SORT(SOLVE($x^2 == 4, $x), 1, FALSE)')).toEqual([[2], [-2]])
		const spilled = { A1: '=SOLVE($x^3 - 6*$x^2 + 11*$x - 6 == 0, $x)' }
		expect(await cell('=COUNT(A1:A3)', spilled)).toBe(3)
		expect(await cell('=SUM(A1:A3)', spilled)).toBe(6)
		expect(await cell('=A2', spilled)).toBe(2)
	})
})

describe('INTERVAL', () => {
	test('the ends, open where asked; an end at ∞ is always open', async () => {
		expect(await answer('INTERVAL(-2, 2) =')).toBe('INTERVAL(-2, 2)')
		expect(await answer('INTERVAL(0, 1, TRUE, FALSE) =')).toBe('INTERVAL(0, 1, TRUE, FALSE)')
		expect(await answer('INTERVAL(2, ∞) =')).toBe('INTERVAL(2, ∞, FALSE, TRUE)')
		expect(await answer('INTERVAL(-∞, ∞) =')).toBe('INTERVAL(-∞, ∞, TRUE, TRUE)')
	})

	test('a formula writes ∞ as text, and a cell shows it so', async () => {
		const value = await cell('=INTERVAL("-inf", A1)', { A1: '2' })
		expect(isRich(value) && value).toEqual(interval(Number.NEGATIVE_INFINITY, 2, true, false))
		expect(isRich(value) && cellDisplay(value, undefined).text).toBe('INTERVAL("-∞", 2, TRUE, FALSE)')
	})

	test('an answer SOLVE writes calculates again to the same interval, in a note and in a formula', async () => {
		const written = await answer('SOLVE($x^2 > 4, $x) =')
		const [first] = written.split('), ').map((piece, k, all) => (k < all.length - 1 ? `${piece})` : piece))
		const { answers } = await evaluated(`${first} =`)
		expect('value' in answers[0].result && sameValue(answers[0].result.value as Rich, interval(Number.NEGATIVE_INFINITY, -2, true, true))).toBe(true)
		const shown = cellDisplay(interval(2, Number.POSITIVE_INFINITY, true, true), undefined).text
		expect(sameValue((await cell(`=${shown}`)) as Rich, interval(2, Number.POSITIVE_INFINITY, true, true))).toBe(true)
	})

	test('saved with ∞ and read back', () => {
		const value = solutions([interval(Number.NEGATIVE_INFINITY, -2, true, true), interval(2, Number.POSITIVE_INFINITY, true, true)])
		expect(savedText(value)).toBe('{INTERVAL(-∞, -2.0, TRUE, TRUE), INTERVAL(2.0, ∞, TRUE, TRUE)}')
		expect(sameValue(readExact(savedText(value)) as Rich, value)).toBe(true)
	})

	test('what isn’t an interval says why', async () => {
		expect(await answer('INTERVAL(3, 2) =')).toBe('error: Function INTERVAL: the lower end is above the upper end.')
		expect(await answer('INTERVAL("a", 2) =')).toBe('error: Function INTERVAL parameter 1 must be a number or ∞.')
		expect(await answer('INTERVAL(∞ + 1, 2) =')).toStartWith('error: ∞ can only be compared')
		// From an end to itself leaving it out holds nothing; with both ends in, it is the one point.
		expect(await answer('INTERVAL(1, 1, TRUE) =')).toBe('error: Function INTERVAL: from an end to itself, leaving the end out, is empty.')
		expect(await answer('INTERVAL(∞, ∞) =')).toBe('error: Function INTERVAL: from an end to itself, leaving the end out, is empty.')
		expect(await answer('INTERVAL(1, 1) =')).toBe('INTERVAL(1, 1)')
	})
})
