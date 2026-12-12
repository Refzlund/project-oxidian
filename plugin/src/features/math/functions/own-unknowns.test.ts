import { afterAll, describe, expect, test } from 'bun:test'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { evaluateNote, type Evaluation } from '../../variables/evaluate'
import { formatAnswer, type Result } from '../../variables/expression'
import { scan } from '../../variables/scan'
import nerdamerJobs from '../engines/jobs/nerdamer'
import nerdamerSolveJobs from '../engines/jobs/nerdamer-solve'
import calculusJobs from '../engines/jobs/calculus'
import { inProcessEngine } from '../jobs-fixture'
import { isRich } from '../value'
import { noteText } from '../value-text'
import { jobTable, serve } from '../worker/serve'

/*
	A function's unknown is always its own (`formula-of.ts` `Scope`, `argumentBinder`): below `**$x = 2**`,
	`D($x^3, $x)` differentiates in its own $x, while its bounds, point, start and values still read the
	note's. Run end to end on the real jobs, in a note and in a sheet's `=` formula.
*/

const engine = inProcessEngine((scope) => serve(scope, jobTable([nerdamerJobs, nerdamerSolveJobs, calculusJobs])))
afterAll(() => engine.dispose())

/** Whether a note result is an answer still being worked out. */
const isPending = (result: Result) => 'error' in result && result.job !== undefined

/** Evaluates `read` until it no longer waits for an answer (each run finds the answers that arrived since). */
async function settled<T>(read: () => T, pending: (value: T) => boolean): Promise<T> {
	for (let i = 0; i < 4000; i++) {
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

/** The note's assignment of `$x = 2` the calculations below sit under. */
const below = (line: string) => answer(`**$x = 2**\n\n${line} =`)

describe('a function’s unknown is its own, below an assignment of the same name', () => {
	test('every function that takes an unknown answers in its own, and reads the note’s value elsewhere', async () => {
		const table: [string, string][] = [
			['D($x^3, $x)', '3 $x^2'],
			['D($x^3, $x, 1, 2)', '12'],
			// The point is the caller's: the note's $x, 2.
			['D($x^3, $x, 1, $x)', '12'],
			['D($x^3, $x, 2)', '6 $x'],
			['INTEGRAL($x^2, $x)', '$x^3 / 3'],
			['INTEGRAL($x, $x, 0, 4)', '8'],
			// A bound is the caller's: from 0 to the note's $x.
			['INTEGRAL($x, $x, 0, $x)', '2'],
			['LIMIT(SIN($x) / $x, $x, 0)', '1'],
			['TAYLOR(EXP($x), $x, 0, 2)', '1 + $x + $x^2 / 2'],
			['SUMOF($x, $x, 1, 4)', '10'],
			['PRODUCTOF($x, $x, 1, 4)', '24'],
			['GRADIENT($x^2 * $y, {$x, $y})', '2 $x $y, $x^2'],
			['JACOBIAN({$x * $y, $x + $y}, {$x, $y})', '{$y, $x; 1, 1}'],
			['HESSIAN($x^3, $x)', '6 $x'],
			['SOLVE($x^2 == 9, $x)', '-3, 3'],
			['SOLVE($x^2 < 9, $x)', 'INTERVAL(-3, 3, TRUE, TRUE)'],
			['SOLVE({$x + $y == 10, $x - $y == 2}, {$x, $y})', '6, 4'],
			['COLLECT($x * $a + $x, $x)', '($a + 1) $x'],
			// SUBS's unknown is its own in the expression; its value is the caller's ($x, 2, then 5).
			['SUBS($x^2, $x, 5)', '25'],
			['SUBS($x^2 + 1, $x, $x + 1)', '10'],
			['MINIMIZE(($x - 3)^2, $x)', '{"x", "minimum"; 3, 0}'],
			['FINDROOT($x^2 - 9, $x, 1)', '3']
		]
		const found = await Promise.all(table.map(([line]) => below(line)))
		expect(table.map(([line], i) => [line, found[i]])).toEqual(table)
	})

	test('an answer holding $x is an expression, never worked out with the note’s $x', async () => {
		expect(await answer('**$x = 2**\n\n**$d = D($x^3, $x)**\n\n$d =')).toBe('3 $x^2')
		// SUBS puts the note's value in, when that is what is meant.
		expect(await answer('**$x = 2**\n\n**$d = D($x^3, $x)**\n\nSUBS($d, $x, $x) =')).toBe('12')
	})

	test('a function reading trees inside the expression sees the unknown too, not the note’s value', async () => {
		expect(await below('D(SIMPLIFY($x^2 + $x^2), $x)')).toBe('4 $x')
		expect(await below('D(SUBS($x * $y, $y, 3), $x)')).toBe('3')
	})

	test('a nested function binds its own name inside the outer one; its bound is still the note’s', async () => {
		expect(await answer('**$y = 5**\n\nINTEGRAL(INTEGRAL($x * $y, $y, 0, 1), $x, 0, 1) =')).toBe('1/4')
		// The inner bound $y is the note's 2: the inner integral is 2 $x, the outer 1.
		expect(await answer('**$y = 2**\n\nINTEGRAL(INTEGRAL($x * $y, $y, 0, $y), $x, 0, 1) =')).toBe('1')
	})

	test('the unknown must still be written as a $name', async () => {
		expect(await below('D($x^2, 2)')).toBe('error: D needs an unknown such as $x here.')
	})

	test('in a `=` formula and in a cell: the function’s own unknown, the note’s value elsewhere', async () => {
		expect(await answer('**$x = 2**\n\n=D($x^3, $x, 1, $x)')).toBe('12')
		expect(await answer('**$x = 2**\n\n=D($x^3, $x)')).toBe('3 $x^2')
		// A function reading trees inside it sees the unknown in a formula too.
		expect(await answer('**$x = 2**\n\n=D(SIMPLIFY($x^2 + $x^2), $x)')).toBe('4 $x')
		// A sheet in a note whose $x is 2: the formulas' own $x, and the note's 2 for the point.
		const external = { variable: (name: string) => (name === 'x' ? 2 : undefined), reference: () => null }
		const book = workbookWith({ A1: '=SOLVE($x^2==9,$x)', C1: '=D($x^3,$x)', D1: '=D($x^3,$x,1,$x)' }, { external })
		const cell = (address: string) =>
			settled(
				() => {
					book.refreshPending()
					return valueOf(book, address)
				},
				(value) => typeof value === 'object' && value !== null && 'error' in value && value.error === '#BUSY!'
			)
		const shown = (value: unknown) => (isRich(value) ? noteText(value) : value)
		expect([shown(await cell('A1')), shown(await cell('A2')), shown(await cell('C1')), await cell('D1')]).toEqual([-3, 3, '3 $x^2', 12])
	})
})
