import { describe, expect, test } from 'bun:test'
import { calc, resultOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { isCellError } from '../../sheets/model'
import { noteText } from '../value-text'
import { isRich } from '../value'
import { withSearchLimits } from './formula-of'

/** A formula's value in a cell (a table as the rows it spills), beside these cells. */
const cell = (formula: string, more: Record<string, string> = {}) => calc(formula, more)
/** A table's rows below its header, as numbers. */
const rows = (value: unknown) => (value as unknown[][]).slice(1) as number[][]
/** An answer as a note writes it. */
const shown = (value: unknown) => (isRich(value as never) ? noteText(value as never) : String(value))

describe('ODE', () => {
	test("a table of t and y: y' = y from y(0) = 1 is e^t", () => {
		const table = cell('=ODE(D($y, $t) == $y, $y, $t, 0, 1, 2, 4)') as unknown[][]
		expect(table[0]).toEqual(['t', 'y'])
		expect(rows(table).map(([t]) => t)).toEqual([0, 0.5, 1, 1.5, 2])
		for (const [t, y] of rows(table)) expect(y).toBeCloseTo(Math.exp(t), 8)
	})

	test("the task's example: D($y, $t) == SIN($t) - $y from y(0) = 1, ten steps to 10", () => {
		// y = 1.5 e^(−t) + (sin t − cos t) / 2
		const table = rows(cell('=ODE(D($y, $t) == SIN($t) - $y, $y, $t, 0, 1, 10)'))
		expect(table).toHaveLength(11)
		for (const [t, y] of table) expect(y).toBeCloseTo(1.5 * Math.exp(-t) + (Math.sin(t) - Math.cos(t)) / 2, 8)
	})

	test('a right-hand side alone means D(unknown, variable) == it', () => {
		expect(cell('=ODE(SIN($t) - $y, $y, $t, 0, 1, 10)')).toEqual(cell('=ODE(D($y, $t) == SIN($t) - $y, $y, $t, 0, 1, 10)'))
	})

	test('an equation not solved for the derivative is solved for it, if it is linear in it', () => {
		const solved = rows(cell('=ODE(2 * D($y, $t) + $y == 0, $y, $t, 0, 1, 2)'))
		for (const [t, y] of solved) expect(y).toBeCloseTo(Math.exp(-t / 2), 8)
		const refused = cell('=ODE(D($y, $t)^2 == $y, $y, $t, 0, 1, 2)')
		expect(refused).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('solved for D($y, $t)') })
		// Linear in D($y, $t) at the start only, as y = 0 hides the square there: refused near the start.
		expect(cell('=ODE($y * D($y, $t)^2 + D($y, $t) == 1, $y, $t, 0, 0, 1, 1)')).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('solved for D($y, $t)') })
	})

	test('an equation that stops being linear in the derivative later has no value there, never a wrong table', () => {
		// Linear in y' up to t = 1, past every point the start is checked near (t up to 0.62); not after.
		expect(cell('=ODE(IF($t > 1, D($y, $t)^2, 0) + D($y, $t) == 1, $y, $t, 0, 0, 2, 2)')).toMatchObject({ error: '#NUM!', message: expect.stringContaining('no value at 1,') })
	})

	test("a right-hand side alone can't hold its own unknown's derivative", () => {
		expect(cell('=ODE(D($y, $t) + 1, $y, $t, 0, 0, 1, 1)')).toMatchObject({ error: '#VALUE!', message: expect.stringContaining('write it as an equation with ==') })
	})

	test('a system, its right-hand sides as a list, its unknowns as columns: the circle x = cos t, y = −sin t', () => {
		const table = cell('=ODE({$y; -$x}, {$x, $y}, $t, 0, {1, 0}, 2*PI(), 8)') as unknown[][]
		expect(table[0]).toEqual(['t', 'x', 'y'])
		for (const [t, x, y] of rows(table)) {
			expect(x).toBeCloseTo(Math.cos(t), 8)
			expect(y).toBeCloseTo(-Math.sin(t), 8)
		}
	})

	test('values to ten significant digits, the ones the method vouches for', () => {
		// e = 2.718281828459…: the eleventh digit would be the method's tolerance showing.
		expect(cell('=INDEX(ODE($y, $y, $t, 0, 1, 1, 1), 3, 2)')).toBe(2.718281828)
	})

	test('inside a search: the start is the caller\'s $y, the equation\'s $y the ODE\'s own', () => {
		// y' = −y from y(0) = y0 has y(1) = y0 / e, which is 1 for y0 = e.
		expect(cell('=FINDROOT(INDEX(ODE(-$y, $y, $t, 0, $y, 1, 1), 3, 2) - 1, $y, 1)') as number).toBeCloseTo(Math.E, 7)
	})

	test("a second-order equation: y'' = −y from y(0) = 1, y'(0) = 0 is cos t", () => {
		for (const [t, y] of rows(cell('=ODE(D($y, $t, 2) == -$y, $y, $t, 0, {1, 0}, 6, 6)'))) expect(y).toBeCloseTo(Math.cos(t), 8)
	})

	test("a forced, damped oscillator, written as people write it: y'' + 2y' + 5y = 10", () => {
		const exact = (t: number) => 2 - Math.exp(-t) * (2 * Math.cos(2 * t) + Math.sin(2 * t))
		for (const [t, y] of rows(cell('=ODE(D($y, $t, 2) + 2 * D($y, $t) + 5 * $y == 10, $y, $t, 0, {0, 0}, 4, 8)'))) expect(y).toBeCloseTo(exact(t), 8)
	})

	test("solves backwards, reads cells and the sheet's values in the equations", () => {
		const table = rows(cell('=ODE(D($y, $t) == B1 * $y, $y, $t, 0, B2, -1, 2)', { B1: '3', B2: '2' }))
		for (const [t, y] of table) expect(y).toBeCloseTo(2 * Math.exp(3 * t), 8)
	})

	test("the unknowns and the variable are the call's own: a cell named $t or a note's $y doesn't fix them", () => {
		const outside = { t: 5, y: 7 }
		const book = workbookWith(
			{ A1: '=ODE(D($y, $t) == $t, $y, $t, 0, 0, 2, 2)' },
			{ external: { variable: (name) => outside[name as 't' | 'y'] as never, reference: () => null } }
		)
		for (const [t, y] of rows(resultOf(book, 'A1'))) expect(y).toBeCloseTo((t * t) / 2, 12)
	})

	test('a solution that blows up, or loses its value, is #NUM! saying where', () => {
		expect(cell('=ODE(D($y, $t) == $y^2, $y, $t, 0, 1, 2)')).toMatchObject({ error: '#NUM!', message: expect.stringContaining("can't be followed past 1") })
		expect(cell('=ODE(D($y, $t) == -1 / (2 * SQRT($y)), $y, $t, 0, 1, 2)')).toMatchObject({ error: '#NUM!', message: expect.stringContaining('no value at') })
	})

	test('arguments that are wrong say which and why', () => {
		const message = (formula: string) => {
			const value = cell(formula)
			return isCellError(value) ? value.message : value
		}
		expect(message('=ODE(D($y, $t) == $y, $y, $t, 0, {1, 2}, 1)')).toContain('must give 1 initial value: $y at the start')
		expect(message('=ODE(D($y, $t, 2) == $y, $y, $t, 0, 1, 1)')).toContain('2 initial values: $y, D($y, $t) at the start')
		expect(message('=ODE({$y; $x}, {$x, $y}, $t, 0, {1, 2, 3}, 1)')).toContain('2 initial values')
		expect(message('=ODE(D($y, $x) == $y, $y, $t, 0, 1, 1)')).toContain('taken along $x')
		expect(message('=ODE(D($z, $t) == $y, $y, $t, 0, 1, 1)')).toContain("isn't one of the unknowns")
		expect(message('=ODE(D($y, $t) == $y, $y, $y, 0, 1, 1)')).toContain("can't be both")
		expect(message('=ODE(D($y, $t) == $y, $y, $t, 0, 1, 0)')).toContain('end must differ')
		expect(message('=ODE(D($y, $t) == $y, $y, $t, 0, 1, 1, 0)')).toContain('whole number of steps')
		expect(message('=ODE({$y; $x}, $y, $t, 0, 1, 1)')).toContain('one equation per unknown')
		expect(message('=ODE({D($y, $t); $x}, {$x, $y}, $t, 0, {1, 1}, 1)')).toContain('highest derivative of $y')
	})

	test('a solution needing more work than the limits allow is #NUM! saying so, not a different table', () => {
		const answer = withSearchLimits({ maxEvaluations: 200 }, () => cell('=ODE(D($y, $t) == SIN(50 * $t) * $y, $y, $t, 0, 1, 20)'))
		expect(answer).toMatchObject({ error: '#NUM!', message: expect.stringContaining('evaluations') })
	})
})

describe('DSOLVE', () => {
	test("the task's examples: the general solution, and from y(0) = 3", () => {
		expect(shown(cell('=DSOLVE(D($y, $t) == 2 * $y, $y, $t)'))).toBe('$C * EXP(2 $t)')
		expect(shown(cell('=DSOLVE(D($y, $t) == 2 * $y, $y, $t, 0, 3)'))).toBe('3 * EXP(2 $t)')
	})

	test('first order with a constant right side, written any way round', () => {
		expect(shown(cell('=DSOLVE(D($y, $t) == -$y + 1, $y, $t, 0, 0)'))).toBe('-EXP(-$t) + 1')
		expect(shown(cell('=DSOLVE(2 * D($y, $t) + 2 * $y == 2, $y, $t, 0, 0)'))).toBe('-EXP(-$t) + 1')
		expect(shown(cell('=DSOLVE(D($y, $t) == 3, $y, $t)'))).toBe('$C + 3 $t')
		// (A start other than 0 keeps the constant simple: e^(k (t − t0)).)
		expect(shown(cell('=DSOLVE(D($y, $t) == $y / 3, $y, $t, 1, 2)'))).toBe('2 * EXP(($t - 1) / 3)')
	})

	test('second order: distinct, repeated and complex roots, and a constant right side', () => {
		expect(shown(cell('=DSOLVE(D($y, $t, 2) == $y, $y, $t)'))).toBe('$C1 * EXP($t) + $C2 * EXP(-$t)')
		expect(shown(cell('=DSOLVE(D($y, $t, 2) + 2 * D($y, $t) + $y == 0, $y, $t)'))).toBe('$C2 $t * EXP(-$t) + $C1 * EXP(-$t)')
		expect(shown(cell('=DSOLVE(D($y, $t, 2) == -$y, $y, $t, 0, {1, 0})'))).toBe('COS($t)')
		expect(shown(cell('=DSOLVE(D($y, $t, 2) + 2 * D($y, $t) + 5 * $y == 10, $y, $t, 0, {0, 0})'))).toBe(
			'-2 * COS(2 $t) * EXP(-$t) - EXP(-$t) * SIN(2 $t) + 2'
		)
	})

	test('roots that are square roots stay exact', () => {
		expect(shown(cell('=DSOLVE(D($y, $t, 2) + D($y, $t) + $y == 0, $y, $t)'))).toBe('$C1 * COS(SQRT(3) $t / 2) * EXP(-$t / 2) + $C2 * EXP(-$t / 2) * SIN(SQRT(3) $t / 2)')
		expect(shown(cell('=DSOLVE(D($y, $t, 2) == 2 * $y, $y, $t)'))).toBe('$C1 * EXP(SQRT(2) $t) + $C2 * EXP(-SQRT(2) $t)')
	})

	test('coefficients from a cell; constants named clear of the unknown and variable', () => {
		expect(shown(cell('=DSOLVE(D($y, $t) == B1 * $y, $y, $t)', { B1: '-4' }))).toBe('$C * EXP(-4 $t)')
		expect(shown(cell('=DSOLVE(D($C, $t) == $C, $C, $t)'))).toBe('$K * EXP($t)')
	})

	// (A first-order equation outside the constant-coefficient forms goes to the maths worker, which solves the
	// linear and separable ones: `dsolve-first-order.test.ts`.)
	test('a second-order equation outside these forms is refused, pointing to ODE', () => {
		for (const formula of ['=DSOLVE(D($y, $t, 2) == $t * $y, $y, $t)', '=DSOLVE(D($y, $t, 2) == $y^2, $y, $t)', '=DSOLVE(D($y, $t, 2) == SIN($t), $y, $t)']) {
			expect(cell(formula)).toMatchObject({ error: '#NUM!', message: expect.stringContaining('ODE solves this one numerically') })
		}
		expect(cell('=DSOLVE(D($y, $t, 3) == $y, $y, $t)')).toMatchObject({ error: '#NUM!', message: expect.stringContaining('first and second order') })
	})

	test('a second-order equation reading its variable is outside the forms, however it hides it', () => {
		// A forcing 0 on any grid of tenths; a step input; a polynomial 0 at round points.
		for (const formula of [
			'=DSOLVE(D($y, $t, 2) == SIN(10 * PI() * $t) - $y, $y, $t, 0, {1, 0})',
			'=DSOLVE(D($y, $t, 2) == IF($t > 5, 1, 0) - $y, $y, $t, 0, {0, 0})',
			'=DSOLVE(D($y, $t, 2) == -$y + ($t + 1.7) * ($t + 0.3) * ($t - 0.6) * ($t - 2.2), $y, $t)'
		]) {
			expect(cell(formula)).toMatchObject({ error: '#NUM!', message: expect.stringContaining('numbers for coefficients') })
		}
	})

	test('an answer that fails its check is refused: an equation that looks linear only where it is read', () => {
		// The extra term is 0 at every y the form is read at (`linearForm`: 0, 1, 0.7, −1.9, 1.3), so the form
		// reads y'' = −y; the check, along the solution, finds C1 cos t + C2 sin t doesn't satisfy the equation.
		const disguised = '=DSOLVE(D($y, $t, 2) == -$y + $y * ($y - 1) * ($y - 0.7) * ($y + 1.9) * ($y - 1.3), $y, $t)'
		expect(cell(disguised)).toMatchObject({ error: '#NUM!', message: expect.stringContaining("couldn't check its answer") })
	})

	test('a start far from 0 is checked as well as one near it', () => {
		expect(shown(cell('=DSOLVE(D($y, $t) == $y, $y, $t, 100, 1)'))).toBe('EXP($t - 100)')
	})

	test('a huge coefficient answers at once, its root a decimal', () => {
		const started = performance.now()
		// (A 10 MHz oscillator. Written `+ … $y == 0`: in a formula `-(…)^2` squares the minus too.)
		const answer = cell('=DSOLVE(D($y, $t, 2) + (2 * PI() * 1E7)^2 * $y == 0, $y, $t)')
		expect(performance.now() - started).toBeLessThan(200)
		expect(shown(answer)).toMatch(/^\$C1 \* COS\(62831853\.07\d* \$t\) \+ \$C2 \* SIN\(62831853\.07\d* \$t\)$/)
		// A whole coefficient near 2^53: taking squares out of it would mean 95 million divisions.
		const whole = performance.now()
		expect(cell('=DSOLVE(D($y, $t, 2) + 9007199254740991 * $y == 0, $y, $t)')).toMatchObject({ kind: 'expression' })
		expect(performance.now() - whole).toBeLessThan(200)
	})

	test('fast equations are checked over their own time scale, so a right answer is shown', () => {
		expect(shown(cell('=DSOLVE(1000 * $y, $y, $t)'))).toBe('$C * EXP(1000 $t)')
		expect(shown(cell('=DSOLVE(-1000 * $y, $y, $t, 0, 1)'))).toBe('EXP(-1000 $t)')
		expect(shown(cell('=DSOLVE(D($y, $t, 2) == -10000 * $y, $y, $t)'))).toBe('$C1 * COS(100 $t) + $C2 * SIN(100 $t)')
	})
})
