/*
	DSOLVE's first-order work in the worker, with the real nerdamer: linear equations by an integrating
	factor, separable ones explicitly or implicitly, the constant solution from a start where h is 0, and
	the refusals. nerdamer is also made to lie in one command at a time, and the answer must be refused,
	never shown: without a lie no test would notice a check that had stopped checking.
*/

import { describe, expect, test } from 'bun:test'
import { nerdamerPort } from '../engines/jobs/calculus'
import { readNerdamer } from '../symbolic/nerdamer-syntax'
import { isRich } from '../value'
import { noteText } from '../value-text'
import { solveFirstOrder, type FirstOrderRequest } from './first-order-ode'
import { Refused, type NerdamerPort } from './port'

/** The job's names: the variable, the unknown, y' and the constant, as nerdamer's v0 to v3. */
const names = ['t', 'y', 'p', 'C']

/**
 * DSOLVE's answer as shown, for an equation in nerdamer's text over `names`.
 * @param written - y' = this when `solved`; else this = 0, in t, y and p (y')
 */
function solved(written: string, initial: FirstOrderRequest['initial'] = null, options: { solved?: boolean; port?: NerdamerPort } = {}): unknown {
	const request: FirstOrderRequest = { tree: readNerdamer(written, names), solved: options.solved ?? true, variable: 't', unknown: 'y', slope: 'p', constant: 'C', initial }
	const answer = solveFirstOrder(options.port ?? nerdamerPort, request)
	return isRich(answer as never) ? noteText(answer as never) : answer
}

/** A `#NUM!` whose message holds `part`. */
const refusal = (part: string) => ({ error: '#NUM!', message: expect.stringContaining(part) })

describe('linear: y′ = a(t) y + q(t)', () => {
	test('coefficients in t, the general solution and from a start', () => {
		expect(solved('v0*v1')).toBe('$C * EXP($t^2 / 2)')
		expect(solved('v0*v1', { t0: 0, y0: 1 })).toBe('EXP($t^2 / 2)')
		expect(solved('-v1+v0')).toBe('$C * EXP(-$t) + $t - 1')
		expect(solved('-v1+sin(v0)', { t0: 0, y0: 1 })).toBe('-COS($t) / 2 + 3 * EXP(-$t) / 2 + SIN($t) / 2')
	})

	test('a growth of e^(ln t) is t, from a start on either side of 0', () => {
		expect(solved('v1/v0', { t0: 1, y0: 2 })).toBe('2 $t')
		expect(solved('v1/v0', { t0: -1, y0: 3 })).toBe('-3 $t')
		// √t has no value below 0: there the growth is √|t|.
		expect(solved('v1/(2*v0)', { t0: -1, y0: 3 })).toBe('3 * SQRT(ABS($t))')
	})

	test('written unsolved, it is solved for y′ where it is linear in it', () => {
		// t y′ − y = 0.
		expect(solved('v2*v0-v1', null, { solved: false })).toBe('$C $t')
		// y′² = y is not linear in y′; nor are a cubic whose second difference is 0 at y′ = 0, 1, 2, and a term
		// y′(y′ − 1)(y′ − 2) that is 0 there.
		for (const written of ['v2^2-v1', '(v2-1)^3+1-v1', 'v2*(v2-1)*(v2-2)*v0+v2-v1']) {
			expect(() => solved(written, null, { solved: false })).toThrow('write the equation solved for D($y, $t)')
		}
		expect(() => solved('v2*0+v1-v0', null, { solved: false })).toThrow("doesn't hold D($y, $t)")
	})
})

describe('separable: y′ = g(t) h(y)', () => {
	test('solved for y where exactly one solution checks out', () => {
		expect(solved('v1^2')).toBe('-1 / ($C + $t)')
		expect(solved('v1^2', { t0: 0, y0: 1 })).toBe('-1 / ($t - 1)')
		expect(solved('1+v1^2')).toBe('TAN($C + $t)')
		expect(solved('v0*v1^2+v0')).toBe('TAN(($t^2 + 2 $C) / 2)')
		// Of y = ±√(t² + 4), only + starts at y(0) = 2.
		expect(solved('v0/v1', { t0: 0, y0: 2 })).toBe('SQRT(4 $t^2 + 16) / 2')
	})

	test('far from 0, a start near a zero of h, and solutions of far-reaching integrals', () => {
		// From 1E-6, y′ = y² doubles by t = 5E5: it is no constant.
		expect(solved('v1^2', { t0: 0, y0: 0.000001 })).toBe('-1 / ($t - 1000000)')
		expect(solved('e^v1')).toBe('Implicit: -EXP(-$y) == $C + $t')
		expect(solved('1/(v1^8+1)')).toBe('Implicit: $y^9 / 9 + $y == $C + $t')
	})

	test('the logistic equation, its solution of the two nerdamer finds that starts at the start', () => {
		expect(solved('v1*(1-v1)', { t0: 0, y0: 0.5 })).toBe('EXP($t) / (EXP($t) + 1)')
		expect(solved('v1*(2-v1)*v0', { t0: 0, y0: 1 })).toBe('2 * EXP($t^2) / (EXP($t^2) + 1)')
		// Above 1, |(y − 1)/y| is written by its sign at the start, so nerdamer solves it for y.
		expect(solved('v1*(1-v1)', { t0: 0, y0: 2 })).toBe('-1 / (EXP(-$t) / 2 - 1)')
		expect(solved('v1^2-1', { t0: 0, y0: 2 })).toBe('(3 * EXP(-2 $t) + 1) / (3 * EXP(-2 $t) - 1)')
	})

	test('implicit where both signs solve it, or nerdamer solves it for no y', () => {
		expect(solved('v0/v1')).toBe('Implicit: $y^2 / 2 == $t^2 / 2 + $C')
		expect(solved('cos(v1)')).toBe('Implicit: LN(ABS(SEC($y) + TAN($y))) == $C + $t')
		// From a start, the one curve through it: each |u| written by u's sign there.
		expect(solved('cos(v1)', { t0: 0, y0: 0 })).toBe('Implicit: LN(SEC($y) + TAN($y)) == $t')
		expect(solved('cos(v1)', { t0: 0, y0: 2 })).toBe('Implicit: LN(-SEC($y) - TAN($y)) == $t + LN(-SEC(2) - TAN(2))')
	})

	test('from a start where h is 0, the constant solution', () => {
		expect(solved('v1^2', { t0: 0, y0: 0 })).toBe(0)
		expect(solved('v0*(v1-2)^2', { t0: 1, y0: 2 })).toBe(2)
		// sin π is 1.2E-16 in floats, not 0: still a zero of h, by its size a step away.
		expect(solved('sin(v1)', { t0: 0, y0: Math.PI })).toBe(Math.PI)
	})
})

describe('refused', () => {
	test('neither linear nor separable', () => {
		expect(solved('sin(v0*v1)')).toEqual(refusal('linear (D($y, $t) == a($t) $y + b($t)) or separable'))
		expect(solved('e^(v0+v1)')).toEqual(refusal('or separable'))
	})

	test('no antiderivative nerdamer can write', () => {
		// ∫ e^(t²) dt has no elementary form.
		expect(solved('e^(v0^2)*v1')).toEqual(refusal('found none it could check'))
	})
})

describe('a nerdamer that lies is never believed', () => {
	/** nerdamer, except that its answer to each command `when` matches is `lie(the true answer)`. */
	const lying = (when: RegExp, lie: (truth: string) => string): NerdamerPort => ({
		run: (text) => {
			const truth = nerdamerPort.run(text)
			return when.test(text) ? lie(truth) : truth
		},
		decimal: nerdamerPort.decimal
	})

	test('a wrong solution for y is dropped, and the implicit answer given instead', () => {
		const doubledRoots = lying(/^solve\(/, (truth) => truth.replace(/^\{(.*)\}$/, (_, inner: string) => `{2*(${inner})}`))
		expect(solved('v1^2', null, { port: doubledRoots })).toBe('Implicit: -1 / $y == $C + $t')
		expect(solved('v1^2', { t0: 0, y0: 1 }, { port: doubledRoots })).toBe('Implicit: -1 / $y == $t - 1')
	})

	test('a wrong simplification or expansion is refused', () => {
		const shifted = (truth: string) => `(${truth})+1/10`
		expect(solved('-v1+v0', null, { port: lying(/^expand\(/, shifted) })).toEqual(refusal("couldn't check its answer"))
		expect(solved('v0*v1', { t0: 0, y0: 1 }, { port: lying(/^expand\(/, shifted) })).toEqual(refusal("couldn't check its answer"))
	})

	test("a general solution is checked with its constant at several values, not only at 0", () => {
		// e^(t²/2) simplified wrongly to e^(t²/2) + 1/10: C (that) is 0 at C = 0, wrong at every other C.
		const growthOff = lying(/^simplify\(.*exp/, (truth) => `(${truth})+1/10`)
		expect(solved('v0*v1', null, { port: growthOff })).toEqual(refusal("couldn't check its answer"))
	})

	test('a solution with no value where it is checked is not shown', () => {
		// nerdamer "solves" y′ = y² as √(−1 − t² − C²): no real value anywhere, so nothing agrees and nothing disagrees.
		const nowhere = lying(/^solve\(/, () => '{(-1-v0^2-v3^2)^(1/2)}')
		expect(solved('v1^2', null, { port: nowhere })).toBe('Implicit: -1 / $y == $C + $t')
	})

	test('a general solution must hold its constant: one particular solution among the roots is not counted', () => {
		// −1/t (C = 0) solves y′ = y² too; alone with C it is the general solution, −1/(t + C), that is shown.
		const withParticular = lying(/^solve\(/, () => '{-1/v0, -1/(v0+v3)}')
		expect(solved('v1^2', null, { port: withParticular })).toBe('-1 / ($C + $t)')
	})

	test('an unsolved equation is checked as written, so a wrong y′ from it is refused', () => {
		// The first simplification is f = −F(0) / (F(1) − F(0)); off by 1/10, every answer from it fits it.
		let calls = 0
		const slopeOff: NerdamerPort = {
			run: (text) => {
				const truth = nerdamerPort.run(text)
				return text.startsWith('simplify(') && calls++ === 0 ? `(${truth})+1/10` : truth
			},
			decimal: nerdamerPort.decimal
		}
		expect(solved('v2-v1', null, { solved: false, port: slopeOff })).toEqual(refusal("couldn't check its answer"))
	})

	test('an implicit solution from a start must pass through it', () => {
		// The fitted constant (the one simplification with no unknown) off by 1/10: no solution for y starts at
		// y(0) = 2, and the implicit one misses the start.
		const constantOff = lying(/^simplify\([^v]*\)$/, (truth) => `(${truth})+1/10`)
		expect(solved('v0/v1', { t0: 0, y0: 2 }, { port: constantOff })).toEqual(refusal("couldn't check its answer"))
	})

	test('a wrong implicit solution is refused', () => {
		// 1/h = y simplified wrongly to y + 1/10: H is a true antiderivative of the wrong thing, so no solution
		// for y checks out, and the implicit one fails its own check.
		expect(solved('v0/v1', null, { port: lying(/^simplify\(/, (truth) => `(${truth})+1/10`) })).toEqual(refusal("couldn't check its answer"))
	})

	test('a wrong factorisation is refused by checking that the parts multiply back', () => {
		// sin(t) y + sin(t) only splits once factored; factored wrongly, it doesn't count as separable.
		const wrongFactor = lying(/^factor\(/, (truth) => `2*(${truth})`)
		expect(solved('sin(v0)*v1^2+sin(v0)', null, { port: wrongFactor })).toEqual(refusal('or separable'))
		expect(solved('sin(v0)*v1^2+sin(v0)')).toBe('TAN($C - COS($t))')
	})
})
