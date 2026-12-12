import { describe, expect, test } from 'bun:test'
import { calc } from '../../sheets/engine/workbook-fixture'
import { erf as sheetsErf } from '../../sheets/engine/functions/special-math'
import { crossingNames } from '../symbolic/nerdamer-syntax'
import type { SymNode } from '../symbolic/node'
import { exact } from '../value'
import { NotReal, compileReal, erf, exactFloat, type InnerIntegrals } from './real-function'

/*
	The real functions the checks evaluate must mean what the spreadsheet's functions mean, or a check would
	grade an answer against a different function: each is held to the registry's own answer, a point where
	the spreadsheet gives an error being one with no value (non-finite) here.
*/

const x: SymNode = { type: 'symbol', name: 'x' }
const call = (name: string, ...args: SymNode[]): SymNode => ({ type: 'call', name, args })

/** Points each function is tried at: inside and outside every domain the functions have. */
const points = [-3.7, -1.5, -1, -0.6, -0.2, 0, 0.3, 0.9, 1, 1.4, 2.5, 7.1]

describe('each crossing function means the spreadsheet’s function', () => {
	const unary = crossingNames.filter((name) => !['LOG', 'POWER', 'PI'].includes(name))
	for (const name of unary) {
		test(name, () => {
			const f = compileReal(call(name, x), ['x'])
			for (const point of points) {
				const sheets = calc(`=${name}(${point})`)
				const ours = f([point])
				if (typeof sheets !== 'number') expect({ point, ours: Number.isFinite(ours) ? ours : 'none' }).toEqual({ point, ours: 'none' })
				else expect(Math.abs(ours - sheets)).toBeLessThanOrEqual(1e-14 * Math.max(1, Math.abs(sheets)))
			}
		})
	}

	test('LOG with and without a base, POWER, PI', () => {
		const log = compileReal(call('LOG', x, { type: 'value', value: 2 }), ['x'])
		const log10 = compileReal(call('LOG', x), ['x'])
		const power = compileReal(call('POWER', x, { type: 'value', value: 0.5 }), ['x'])
		for (const point of points) {
			for (const [f, formula] of [
				[log, `=LOG(${point}, 2)`],
				[log10, `=LOG(${point})`],
				[power, `=POWER(${point}, 0.5)`]
			] as const) {
				const sheets = calc(formula)
				const ours = f([point])
				if (typeof sheets !== 'number') expect(Number.isFinite(ours)).toBe(false)
				else expect(ours).toBeCloseTo(sheets, 13)
			}
		}
		expect(compileReal(call('PI'), [])([])).toBe(Math.PI)
	})

	test('ERF is the spreadsheet’s erf (`special-math.ts`) to 1e-14 across [-6, 6]', () => {
		let worst = 0
		for (let t = -6; t <= 6; t += 0.0137) worst = Math.max(worst, Math.abs(erf(t) - sheetsErf(t)) / Math.max(1e-300, Math.abs(sheetsErf(t))))
		expect(worst).toBeLessThan(1e-14)
	})

	test('FACT, met only in an answer, truncates as Sheets’ does', () => {
		const fact = compileReal(call('FACT', x), ['x'])
		expect(fact([5])).toBe(120)
		expect(fact([5.7])).toBe(120)
		expect(fact([-1])).toBeNaN()
	})
})

describe('compiling', () => {
	test('constants: an exact fraction, a complex number only without an imaginary part, a blank as 0', () => {
		const value = (v: unknown): SymNode => ({ type: 'value', value: v as never })
		expect(compileReal(value(exact(1n, 3n)), [])([])).toBeCloseTo(1 / 3, 15)
		expect(compileReal(value({ kind: 'complex', re: 2, im: 0 }), [])([])).toBe(2)
		expect(compileReal(value({ kind: 'complex', re: 2, im: 1 }), [])([])).toBeNaN()
		expect(compileReal(value(null), [])([])).toBe(0)
		expect(compileReal(value('text'), [])([])).toBeNaN()
	})

	test('a negative base takes only a whole power, as POWER does', () => {
		const cube = compileReal({ type: 'binary', op: '^', left: x, right: { type: 'value', value: exact(1n, 3n) } }, ['x'])
		expect(cube([-8])).toBeNaN()
		expect(compileReal({ type: 'binary', op: '^', left: x, right: { type: 'value', value: 2 } }, ['x'])([-3])).toBe(9)
	})

	test('a function the checks can’t evaluate, or an unknown without a slot, throws NotReal', () => {
		expect(() => compileReal(call('ROUND', x), ['x'])).toThrow(NotReal)
		expect(() => compileReal(x, ['y'])).toThrow(NotReal)
	})

	test('a kept inner definite integral is integrated at each point the outer one asks for', () => {
		// ∫₀^y x dx = y²/2
		const inner = call('INTEGRAL', x, { type: 'symbol', name: 'x' }, { type: 'value', value: 0 }, { type: 'symbol', name: 'y' })
		expect(compileReal(inner, ['y'])([3])).toBeCloseTo(4.5, 12)
	})

	test('each kept inner integral records whether it ever saw a value other than 0', () => {
		const y: SymNode = { type: 'symbol', name: 'y' }
		const zero: SymNode = { type: 'value', value: 0 }
		const infinite: SymNode = { type: 'value', value: Number.POSITIVE_INFINITY }
		// ∫₀^∞ e^(−(x − 1000)²) dx: every point the quadrature looks at is 0, wherever y is.
		const far = call(
			'INTEGRAL',
			call('EXP', {
				type: 'unary',
				op: '-',
				operand: { type: 'binary', op: '^', left: { type: 'binary', op: '-', left: x, right: { type: 'value', value: 1000 } }, right: { type: 'value', value: 2 } }
			}),
			x,
			zero,
			infinite
		)
		// ∫₀^y x dx sees values for any y but 0.
		const near = call('INTEGRAL', x, x, zero, y)
		const inner: InnerIntegrals = []
		const f = compileReal({ type: 'binary', op: '+', left: far, right: near }, ['y'], inner)
		expect(f([2])).toBeCloseTo(2, 12)
		expect(inner.map((integral) => integral.sawValue)).toEqual([false, true])
	})

	test('a fraction too big for floats is still the nearest float', () => {
		expect(exactFloat(10n ** 400n + 1n, 3n * 10n ** 400n)).toBeCloseTo(1 / 3, 15)
		expect(exactFloat(-(10n ** 500n), 1n)).toBe(Number.NEGATIVE_INFINITY)
		expect(exactFloat(1n, 4n)).toBe(0.25)
	})
})
