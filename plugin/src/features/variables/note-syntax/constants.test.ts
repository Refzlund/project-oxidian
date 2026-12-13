/*
	Physical constants by symbol in note maths (`constants.ts`): the symbols read, and the letters that don't.
*/

import { describe, expect, test } from 'bun:test'
import { evaluate, formatValue, parseStrict, readsAsNoteMaths } from '../expression'
import { findQuery } from '../query'
import { evaluateFormula } from '../spreadsheet-functions'
import { bareConstantSymbols } from './constants'

/** What a note text shows, `error …`, or `not maths`. */
function shown(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, { variable: (name) => (name === 'm_e' ? { value: 7 } : { value: 2 }), reference: () => ({ error: 'none' }) })
	return 'error' in result ? `error ${result.error}` : formatValue(result.value)
}

describe('constants by symbol', () => {
	test.each([
		['m_e * c₀^2', '8.18710577682e-14 J'],
		['m_e * c₀²', '8.18710577682e-14 J'],
		['ħ', '1.054571817e-34 J·s'],
		['N_A * k_B', '8.31446261815 J/(mol·K)'],
		['ε₀', '8.8541878128e-12 A^2·s^4/(kg·m^3)'],
		['μ₀ * 2', '0.00000251327412424 N/A^2'],
		['a₀ in nm', '0.0529177210903 nm'],
		['g_n * 2 s', '19.6133 m/s'],
		['R_∞', '10973731.5682 m^-1'],
		['m_p $v', '3.34524384738e-27 kg']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('every bare symbol names a constant, as a call of CONST in its place', () => {
		for (const symbol of bareConstantSymbols)
			expect(parseStrict(symbol)).toMatchObject({ type: 'call', name: 'CONST', args: [{ type: 'string', value: symbol }], start: 0, end: symbol.length })
	})

	test('the letters that are words or units, and a symbol inside a name, are no constants', () => {
		for (const text of ['c * 2', 'G * 2', 'h * 2', 'k * 2', 'R * 2', 'F * 2', 'σ * 2', 'α * 2', 'N_Ax * 2', 'm_ex + 1', 'xN_A', 'm_e2 + 1', '2 m_e'])
			expect(shown(text)).toBe('not maths')
		// Not even a token: `m_e2` is no maths being typed either (auto-escape asks `readsAsNoteMaths`).
		for (const text of ['m_e2', 'N_A1 + 1', 'k_B9']) expect(readsAsNoteMaths(text)).toBe(false)
		expect(shown('$m_e * 2')).toBe('14')
		expect(findQuery('Note N_A =')?.expression).toBe('N_A')
	})

	test('`=` formulas read a bare symbol too, as CONST (one language, rule 8)', () => {
		const resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=N_A * 2', resolver)).toEqual(evaluateFormula('=CONST("N_A") * 2', resolver))
		expect(evaluateFormula('=N_A * 2', resolver)).toHaveProperty('value')
		expect(evaluateFormula('=CONST("NA") * 1', resolver)).toHaveProperty('value')
	})
})
