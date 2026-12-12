/*
	Physical constants (`constants.ts`): every unit reads back, the values agree with the relations CODATA
	derives them by, and CONST answers in notes and formulas alike.
*/

import { describe, expect, test } from 'bun:test'
import { evaluateFormula } from '../../variables/spreadsheet-functions'
import { evaluate, formatValue, parseStrict } from '../../variables/expression'
import { isUnitProblem, parseUnit } from '../units/unit'
import { isRich } from '../value'
import { physicalConstant, physicalConstants } from './constants'

/** A constant's value by symbol. @throws Error when the table lost it */
function valueOf(symbol: string): number {
	const constant = physicalConstant(symbol)
	if (!constant) throw new Error(`no ${symbol}`)
	return constant.value
}

/** What a note text shows, or `error …`. */
function shown(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) })
	return 'error' in result ? `error ${result.error}` : formatValue(result.value)
}

describe('the table', () => {
	test('every unit is one the unit table reads, as written', () => {
		for (const constant of physicalConstants.filter((known) => known.unit)) {
			const unit = parseUnit(constant.unit)
			expect([constant.symbol, unit && !isUnitProblem(unit) ? unit.text : null]).toEqual([constant.symbol, constant.unit])
		}
	})

	test('the values agree with how CODATA derives them, to its digits', () => {
		const close = (a: number, b: number) => Math.abs(a / b - 1)
		expect(close(valueOf('hbar'), valueOf('h') / (2 * Math.PI))).toBeLessThan(1e-9)
		expect(close(valueOf('R'), valueOf('NA') * valueOf('k'))).toBeLessThan(1e-9)
		expect(close(valueOf('F'), valueOf('NA') * valueOf('e'))).toBeLessThan(1e-9)
		const sigma = (2 * Math.PI ** 5 * valueOf('k') ** 4) / (15 * valueOf('h') ** 3 * valueOf('c') ** 2)
		expect(close(valueOf('sigma'), sigma)).toBeLessThan(1e-9)
		// μ₀ = 2αh / (e²c) and ε₀ = 1 / (μ₀c²): the measured pair, through α.
		const mu0 = (2 * valueOf('alpha') * valueOf('h')) / (valueOf('e') ** 2 * valueOf('c'))
		expect(close(valueOf('mu0'), mu0)).toBeLessThan(1e-9)
		expect(close(valueOf('eps0'), 1 / (valueOf('mu0') * valueOf('c') ** 2))).toBeLessThan(1e-9)
		expect(close(valueOf('Rinf'), (valueOf('alpha') ** 2 * valueOf('me') * valueOf('c')) / (2 * valueOf('h')))).toBeLessThan(1e-9)
		expect(close(valueOf('a0'), valueOf('hbar') / (valueOf('alpha') * valueOf('me') * valueOf('c')))).toBeLessThan(1e-9)
	})

	test('the exact constants are the SI 2019 definitions', () => {
		expect([valueOf('c'), valueOf('h'), valueOf('e'), valueOf('k'), valueOf('NA'), valueOf('g')]).toEqual([
			299792458, 6.62607015e-34, 1.602176634e-19, 1.380649e-23, 6.02214076e23, 9.80665
		])
	})

	test('a symbol is matched as written, a name in any case', () => {
		expect(physicalConstant('g')?.name).toBe('standard acceleration of gravity')
		expect(physicalConstant('G')?.name).toBe('Newtonian constant of gravitation')
		expect(physicalConstant('Speed  of LIGHT')?.symbol).toBe('c')
		expect(physicalConstant('C')).toBeUndefined()
		expect(physicalConstant('na')).toBeUndefined()
	})
})

describe('CONST', () => {
	test.each([
		['CONST("c")', '299792458 m/s'],
		['CONST("speed of light") * 2 s', '599584916 m'],
		['CONST("G")', '6.6743e-11 m^3/(kg·s^2)'],
		['CONST("NA") * 2 mol', '1.204428152e+24'],
		['CONST("alpha")', '0.0072973525693'],
		['CONST("k") * 300 K', '4.141947e-21 J'],
		['CONST("c") in km/h', '1079252848.8 km/h'],
		['CONST("x")', 'error No constant called "x". Symbols: c, h, hbar, e, k, NA, R, F, G, g, me, mp, mn, u, eps0, mu0, sigma, Rinf, a0, alpha, b.'],
		['CONST(1)', 'error CONST takes a constant’s symbol or name as text, as in CONST("c").']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('a `=` formula gets the same quantity', () => {
		const result = evaluateFormula('=CONST("c")', { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) })
		expect('value' in result && isRich(result.value) && result.value.kind === 'quantity' ? result.value.value : result).toBe(299792458)
	})
})
