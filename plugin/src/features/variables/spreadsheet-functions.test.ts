import { describe, expect, test } from 'bun:test'
import { evaluate, parseExpression, parseStrict, variablesOf, type Resolver, type Result } from './expression'
import type { ReferenceTarget } from './reference'
import { callFunction, evaluateFormula, isFormula } from './spreadsheet-functions'

const missing = (what: string): Result => ({ error: `${what} is not assigned above this line` })

/** Variables from `vars`; a reference with cells reads `cells`, any other reads `refs` by its text. */
function resolver(vars: Record<string, unknown> = {}, cells: unknown[][] = [[1], [2], [3]], refs: Record<string, unknown> = {}): Resolver {
	return {
		variable: (name) => (name in vars ? { value: vars[name] } : missing(`$${name}`)),
		reference: (target: ReferenceTarget) => {
			if (target.kind === 'property' && target.cells) return { value: cells }
			if (target.kind === 'variable') return name(target.name)
			return target.name in refs ? { value: refs[target.name] } : { error: `No property "${target.name}"` }
		}
	}
	function name(variable: string): Result {
		return variable in vars ? { value: vars[variable] } : missing(`$${variable}`)
	}
}

const calc = (text: string, vars: Record<string, unknown> = {}, refs: Record<string, unknown> = {}) =>
	evaluate(parseExpression(text), resolver(vars, undefined, refs))
const formula = (text: string, vars: Record<string, unknown> = {}, cells?: unknown[][]) => evaluateFormula(text, resolver(vars, cells))

describe('functions in note maths', () => {
	test('calls, in any case, with `,` or `;` between arguments', () => {
		expect(calc('ROUND($total * 1.25, 2)', { total: 117.6 })).toEqual({ value: 147 })
		expect(calc('round(2.345, 2)')).toEqual({ value: 2.35 })
		expect(calc('SUM(1; 2; 3)')).toEqual({ value: 6 })
		expect(calc('AVERAGE($a, $b, 6)', { a: 2, b: 4 })).toEqual({ value: 4 })
		expect(calc('PI()')).toEqual({ value: Math.PI })
		expect(calc('MAX(1, MIN(5, 3)) * 2')).toEqual({ value: 6 })
	})

	test('the one language holds around a call: `%` is a percentage, `+` joins text', () => {
		expect(parseStrict('SUM(10, 0) % 3')).toBeNull()
		expect(calc('SUM(10, 0)%')).toEqual({ value: 0.1 })
		expect(calc('UPPER("ab") + 1')).toEqual({ value: 'AB1' })
		expect(calc("LEN('abc')")).toEqual({ value: 3 })
	})

	test('a range reference is a range argument, and a list property one row', () => {
		expect(calc('SUM({{Budget:A4:A6}})')).toEqual({ value: 6 })
		expect(calc('COUNT({{scores}})', {}, { scores: [4, 5, 6, 7] })).toEqual({ value: 4 })
		expect(calc('SUM({{scores}}) / 2', {}, { scores: [4, 6] })).toEqual({ value: 5 })
	})

	test('an unknown function, a wrong argument count and an argument error are errors', () => {
		expect(calc('FOO(1)')).toEqual({ error: "Unknown function: 'FOO'.", code: '#NAME?' })
		expect('error' in calc('ROUND()')).toBe(true)
		expect(calc('SUM(1 / 0)')).toEqual({ error: 'Division by zero', code: '#DIV/0!' })
		expect(calc('SUM($nope)')).toEqual({ error: '$nope is not assigned above this line', code: '#NAME?' })
	})

	test('arguments are evaluated only when the function reads them', () => {
		expect(calc('IFERROR(1 / 0, 7)')).toEqual({ value: 7 })
		expect(calc('IF(1, 2, $nope)')).toEqual({ value: 2 })
	})

	test('words before a `(` with a space, or without a call, stay text', () => {
		expect(calc('Arthur (the man)')).toEqual({ value: 'Arthur (the man)' })
		expect(calc('1, 2')).toEqual({ value: '1, 2' })
		expect(parseStrict('SUM(1, 2')).toBeNull()
		// An argument left empty is blank, as in Sheets (rule 12).
		expect(calc('SUM(1,, 2)')).toEqual({ value: 3 })
	})

	test("a call's variables count, for equations", () => {
		const node = parseStrict('ROUND($x, 0) + $y')!
		expect([...variablesOf(node, () => true)]).toEqual(['x', 'y'])
	})
})

describe('callFunction', () => {
	/** Argument trees, each read from note maths. */
	const args = (...texts: string[]) => texts.map((text) => parseStrict(text)!)

	test('values pass through both ways', () => {
		expect(callFunction('concatenate', args('$a', '2'), resolver({ a: 'a' }))).toEqual({ value: 'a2' })
		expect(callFunction('SEQUENCE', args('2'), resolver())).toEqual({ value: [[1], [2]] })
		expect(callFunction('AND', args('TRUE', 'FALSE'), resolver())).toEqual({ value: false })
	})

	test('an unknown name, and a wrong argument count, say so', () => {
		expect(callFunction('nope', args('1'), resolver())).toEqual({ error: "Unknown function: 'NOPE'.", code: '#NAME?' })
		expect(callFunction('ABS', [], resolver())).toEqual({ error: 'Wrong number of arguments to ABS. Expected 1 arguments, but got 0 arguments.', code: '#N/A' })
	})
})

describe('formulas with a leading =', () => {
	test("Sheets' operators: % is percent, & joins text, comparisons", () => {
		expect(formula('=50% * 10')).toEqual({ value: 5 })
		expect(formula('="a" & "b" & 1')).toEqual({ value: 'ab1' })
		expect(formula('=1 < 2')).toEqual({ value: true })
		expect(formula('=MOD(10, 3)')).toEqual({ value: 1 })
		expect(formula('=SUM(123+24)')).toEqual({ value: 147 })
	})

	test('$variables and {{references}} come from the note', () => {
		expect(formula('=ROUND($total * 1.25, 2)', { total: 117.6 })).toEqual({ value: 147 })
		expect(formula('={{$Q1}} + 1', { Q1: 3 })).toEqual({ value: 4 })
		expect(formula('=$late + 1')).toEqual({ error: '$late is not assigned above this line', code: '#NAME?' })
	})

	test('a spreadsheet’s error cell read into a note formula keeps its code, so IFNA and ERROR.TYPE see it', () => {
		// How the spreadsheet feature hands over Lookup!A1 holding `#N/A` (see `cells-service.ts` `toResult`).
		const lookup: Resolver = { variable: () => missing('$x'), reference: () => ({ error: '#N/A No match' }) }
		expect(evaluateFormula('=IFNA({{Lookup:A1}}, "none")', lookup)).toEqual({ value: 'none' })
		expect(evaluateFormula('=ERROR.TYPE({{Lookup:A1}})', lookup)).toEqual({ value: 7 })
		// Other errors still give #VALUE! (3), as before.
		const other: Resolver = { variable: () => missing('$x'), reference: () => ({ error: 'No note "Lookup"' }) }
		expect(evaluateFormula('=ERROR.TYPE({{Lookup:A1}})', other)).toEqual({ value: 3 })
	})

	test('ranges of other notes, with and without braces', () => {
		expect(formula('=SUM({{Budget:A4:A6}})')).toEqual({ value: 6 })
		expect(formula('=SUM(Budget:A4:A6)')).toEqual({ value: 6 })
		expect(formula('=SUM(Budget:A4:A6) * 2', {}, [[1, 2], [3, 4]])).toEqual({ value: 20 })
	})

	test('a $ name shaped like a cell is the variable in a note, which has no cells (rule 14)', () => {
		expect(formula('=$Q1 + 1', { Q1: 3 })).toEqual({ value: 4 })
		expect(formula('=SUM($a1, 2)', { a1: 3 })).toEqual({ value: 5 })
		expect('error' in formula('=A1 + 1')).toBe(true)
		expect(formula('=$total + 1', { total: 1 })).toEqual({ value: 2 })
	})

	test('an unknown function is an error', () => {
		expect(formula('=FOO(1)')).toEqual({ error: "Unknown function: 'FOO'.", code: '#NAME?' })
	})

	test('what counts as a formula', () => {
		expect(isFormula('=SUM(1, 2)')).toBe(true)
		expect(isFormula('=$a * 2')).toBe(true)
		expect(isFormula('=4')).toBe(false)
		expect(isFormula('="text"')).toBe(false)
		expect(isFormula('=SUM(1, ')).toBe(false)
		// A note has no named ranges, so a bare word is prose (`x =y`).
		expect(isFormula('=y')).toBe(false)
		expect(isFormula('=SUM(total, 1)')).toBe(false)
	})
})
