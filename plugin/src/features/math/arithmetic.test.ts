import { describe, expect, test } from 'bun:test'
import { binary } from '../sheets/engine/evaluate'
import { evaluate, parseExpression, type Result } from '../variables/expression'
import { evaluateFormula } from '../variables/spreadsheet-functions'
import { operate } from './arithmetic'
import { exactToNumber, maxExactBits } from './kinds/exact'
import { complex, dateValue, exact, expression, interval, quantity, solutions, type Scalar } from './value'

/** An error's code, or the value itself, so a table of answers reads at a glance. */
const outcome = (value: Scalar) => (value !== null && typeof value === 'object' && 'error' in value ? value.error : value)

describe('exact arithmetic', () => {
	test('fractions stay exact, and an integer-valued float combines exactly', () => {
		expect(operate('*', exact(1n, 3n), 3)).toEqual(exact(1n))
		expect(operate('+', exact(1n, 3n), exact(1n, 6n))).toEqual(exact(1n, 2n))
		expect(operate('-', 1, exact(1n, 3n))).toEqual(exact(2n, 3n))
		expect(operate('/', exact(1n, 3n), exact(2n))).toEqual(exact(1n, 6n))
		expect(operate('^', exact(2n, 3n), -2)).toEqual(exact(9n, 4n))
		expect(operate('%', exact(-7n, 2n), 2)).toEqual(exact(-3n, 2n))
	})

	test('big integers keep every digit', () => {
		expect(operate('^', exact(2n), 100)).toEqual(exact(1267650600228229401496703205376n))
		expect(operate('*', exact(10n ** 30n), exact(10n ** 30n))).toEqual(exact(10n ** 60n))
	})

	test('any other float makes the answer a float', () => {
		expect(operate('+', exact(1n, 3n), 0.5)).toBeCloseTo(5 / 6, 15)
		expect(typeof operate('^', exact(2n), 0.5)).toBe('number')
		expect(operate('*', exact(1n, 2n), 2 ** 60)).toBe(2 ** 59)
	})

	test('a fraction with a part too large for a float still converts to the nearest float', () => {
		expect(exactToNumber(exact(10n ** 305n, 7n))).toBe(1e305 / 7)
		expect(exactToNumber(exact(2n ** 1010n, 12345n))).toBe(2 ** 1010 / 12345)
		expect(exactToNumber(exact(10n ** 400n, 10n ** 399n))).toBe(10)
		expect(exactToNumber(exact(1n, 2n ** 1060n))).toBe(2 ** -1060)
		expect(exactToNumber(exact(-(2n ** 1030n)))).toBe(Number.NEGATIVE_INFINITY)
	})

	test('a power too large to hold exactly is worked out as a float, so it cannot freeze the thread', () => {
		expect(outcome(operate('^', exact(2n), maxExactBits + 1))).toBe('#NUM!')
		expect(operate('^', exact(1n, 2n), maxExactBits + 1)).toBe(0)
	})

	test('division by zero is #DIV/0!, as in Sheets', () => {
		expect(outcome(operate('/', exact(1n, 3n), 0))).toBe('#DIV/0!')
		expect(outcome(operate('%', exact(1n, 3n), exact(0n)))).toBe('#DIV/0!')
		expect((operate('%', exact(1n, 3n), exact(0n)) as { message: string }).message).toContain('MOD')
		expect(outcome(operate('^', exact(0n), -1))).toBe('#DIV/0!')
	})
})

describe('complex arithmetic', () => {
	test('the four operations and whole powers', () => {
		expect(operate('+', complex(1, 2), 3)).toEqual(complex(4, 2))
		expect(operate('*', complex(1, 2), complex(1, -2))).toEqual(complex(5, 0))
		expect(operate('/', complex(1, 0), complex(0, 1))).toEqual(complex(0, -1))
		expect(operate('^', complex(0, 1), 2)).toEqual(complex(-1, 0))
		expect(operate('*', exact(1n, 2n), complex(2, 4))).toEqual(complex(1, 2))
	})

	test('a fractional power goes through the logarithm', () => {
		const root = operate('^', complex(-4, 0), 0.5) as ReturnType<typeof complex>
		expect(root.re).toBeCloseTo(0, 12)
		expect(root.im).toBeCloseTo(2, 12)
	})

	test('division neither overflows nor underflows at the ends of the float range (Smith’s algorithm)', () => {
		expect(operate('/', complex(1e200, 1e200), complex(1e200, 1e200))).toEqual(complex(1, 0))
		expect(operate('/', complex(1, 0), complex(1e-170, 1e-170))).toEqual(complex(5e169, -5e169))
		expect(operate('/', complex(1, 0), complex(1e-170, 2e-170))).toEqual(complex(2e169, -4e169))
		expect(operate('/', complex(4, 2), 2)).toEqual(complex(2, 1))
		expect(operate('/', complex(1, 1), complex(1e200, 1e-200))).toEqual(complex(1e-200, 1e-200))
	})

	test('dividing by 0 + 0i and the remainder are errors', () => {
		expect(outcome(operate('/', complex(1, 1), complex(0, 0)))).toBe('#DIV/0!')
		expect(outcome(operate('%', complex(1, 1), 2))).toBe('#VALUE!')
	})
})

describe('quantities', () => {
	test('same-unit sums, scaling and same-unit ratios', () => {
		expect(operate('+', quantity(5, 'km'), quantity(2, 'km'))).toEqual(quantity(7, 'km'))
		expect(operate('-', quantity(5, 'km'), quantity(2, 'km'))).toEqual(quantity(3, 'km'))
		expect(operate('*', 2, quantity(5, 'km'))).toEqual(quantity(10, 'km'))
		expect(operate('/', quantity(5, 'km'), exact(1n, 2n))).toEqual(quantity(10, 'km'))
		expect(operate('/', quantity(6, 'km'), quantity(2, 'km'))).toBe(3)
	})

	test('units of one kind convert, products make new units, and kinds that differ are refused', () => {
		// The sum is in the smaller unit, so `a + b` is `b + a`.
		expect(operate('+', quantity(5, 'km'), quantity(2, 'mi'))).toEqual(quantity(8.218688, 'km'))
		expect(operate('+', quantity(2, 'mi'), quantity(5, 'km'))).toEqual(quantity(8.218688, 'km'))
		expect(operate('*', quantity(5, 'm'), quantity(2, 'm'))).toEqual(quantity(10, 'm^2'))
		const mixed = operate('+', quantity(5, 'km'), quantity(2, 's'))
		expect(outcome(mixed)).toBe('#VALUE!')
		expect((mixed as { message: string }).message).toContain("can't be added")
		expect(outcome(operate('+', quantity(5, 'km'), 1))).toBe('#VALUE!')
	})

	test('a sum keeps the digits its operands carry, not the noise left when most of them cancel', () => {
		expect(operate('-', quantity(300, 'K'), quantity(20, '°C'))).toEqual(quantity(6.85, 'K'))
		expect(operate('+', quantity(0.1, 'm'), quantity(0.2, 'm'))).toEqual(quantity(0.3, 'm'))
		expect(operate('-', quantity(25, '°C'), quantity(59, '°F'))).toEqual(quantity(10, 'Δ°C'))
	})

	test('a dimensionless amount takes a power and a remainder like a number, and a unit a whole power', () => {
		expect(operate('^', quantity(3, ''), 2)).toBe(9)
		expect(operate('%', quantity(7, ''), 4)).toBe(3)
		expect(operate('^', quantity(3, 'm'), 2)).toEqual(quantity(9, 'm^2'))
		expect(outcome(operate('^', quantity(3, 'm'), 0.5))).toBe('#VALUE!')
	})
})

describe('dates', () => {
	test('a date plus days is a date, a date minus a date is days', () => {
		expect(operate('+', dateValue(46380, 'date'), 1)).toEqual(dateValue(46381, 'date'))
		expect(operate('+', 7, dateValue(46380, 'date'))).toEqual(dateValue(46387, 'date'))
		expect(operate('+', dateValue(46380, 'date'), 0.5)).toEqual(dateValue(46380.5, 'datetime'))
		expect(operate('-', dateValue(46380, 'date'), dateValue(46370, 'date'))).toBe(10)
	})

	test('a time moved past its own day becomes a date-time, so the days are not lost', () => {
		expect(operate('+', dateValue(0.5, 'time'), 0.25)).toEqual(dateValue(0.75, 'time'))
		expect(operate('+', dateValue(0.5, 'time'), 1)).toEqual(dateValue(1.5, 'datetime'))
	})

	test('other arithmetic reads the serials, as Sheets does', () => {
		expect(operate('*', dateValue(10, 'date'), 2)).toBe(20)
	})
})

describe('kinds arithmetic does not take yet', () => {
	test('expressions, solutions and intervals are #VALUE! with a reason', () => {
		for (const value of [expression({ type: 'symbol', name: 'x' }), solutions([1, 2]), interval(0, 1)]) {
			const answer = operate('+', value, 1)
			expect(outcome(answer)).toBe('#VALUE!')
			expect((answer as { message: string }).message.length).toBeGreaterThan(10)
		}
	})
})

describe('the evaluators hand rich operands to the value core', () => {
	const vars: Record<string, unknown> = { third: exact(1n, 3n), z: complex(3, 4), d: quantity(5, 'km'), n: 4 }
	const resolver = {
		variable: (name: string): Result => (name in vars ? { value: vars[name] } : { error: `$${name} is not assigned` }),
		reference: (): Result => ({ error: 'no references here' })
	}
	const note = (text: string) => evaluate(parseExpression(text), resolver)

	test('note maths', () => {
		expect(note('$third * 3')).toEqual({ value: exact(1n) })
		expect(note('-$third')).toEqual({ value: exact(-1n, 3n) })
		expect(note('$z * $z')).toEqual({ value: complex(-7, 24) })
		expect(note('$d * 2')).toEqual({ value: quantity(10, 'km') })
		expect(note('"Total: " + $third')).toEqual({ value: 'Total: 1/3' })
		expect(note('$third / 0')).toEqual({ error: 'Division by zero', code: '#DIV/0!' })
		expect(note('"a" * $third')).toEqual({ error: 'Not a number: a', code: '#VALUE!' })
	})

	test('plain numbers keep their own float path and results', () => {
		expect(note('1 / 3 * 3')).toEqual({ value: 1 })
		expect(note('$n / 3')).toEqual({ value: 4 / 3 })
		expect(note('50% * 4')).toEqual({ value: 2 })
		expect(note('$n * 2')).toEqual({ value: 8 })
	})

	test('the one evaluator, with Sheets coercion of the plain side, and `+` joining text where Sheets errs', () => {
		expect(binary('+', '5', exact(1n, 3n))).toEqual(exact(16n, 3n))
		expect(binary('*', true, exact(1n, 3n))).toEqual(exact(1n, 3n))
		expect(binary('+', 'abc', exact(1n, 3n))).toBe('abc1/3')
		expect(outcome(binary('*', 'abc', exact(1n, 3n)))).toBe('#VALUE!')
		expect(binary('&', exact(1n, 3n), '')).toBe('1/3')
		expect(binary('=', exact(1n, 3n), 1 / 3)).toBe(true)
		expect(binary('<', exact(1n, 3n), 0.5)).toBe(true)
		expect(binary('=', complex(3, 4), complex(3, 4))).toBe(true)
		expect(outcome(binary('<', complex(3, 4), 1))).toBe('#VALUE!')
		expect(binary('+', 1, 2)).toBe(3)
	})

	test('a note formula reaches the same arithmetic', () => {
		expect(evaluateFormula('=$third * 3', resolver)).toEqual({ value: exact(1n) })
		expect(evaluateFormula('=-$third', resolver)).toEqual({ value: exact(-1n, 3n) })
		expect(evaluateFormula('=$third%', resolver)).toEqual({ value: exact(1n, 300n) })
		expect(evaluateFormula('=SUM($third, $third)', resolver)).toEqual({ value: 2 / 3 })
	})
})
