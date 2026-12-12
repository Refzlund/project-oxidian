import { describe, expect, test } from 'bun:test'
import { compareValues, equalValues, identityOf, orderValues, sameValue } from './compare'
import { complex, dateValue, exact, expression, interval, quantity, solutions } from './value'

/** An error's code, or the answer itself. */
const outcome = (value: unknown) => (value !== null && typeof value === 'object' && 'error' in value ? (value as { error: string }).error : value)

describe('sameValue: is it the same value (change detection)', () => {
	test('each kind by its parts', () => {
		expect(sameValue(exact(1n, 3n), exact(2n, 6n))).toBe(true)
		expect(sameValue(exact(2n ** 100n), exact(2n ** 100n))).toBe(true)
		expect(sameValue(exact(2n ** 100n), exact(2n ** 100n + 1n))).toBe(false)
		expect(sameValue(complex(1, 2), complex(1, 2))).toBe(true)
		expect(sameValue(complex(Number.NaN, 0), complex(Number.NaN, 0))).toBe(true)
		expect(sameValue(quantity(5, 'km'), quantity(5, 'km'))).toBe(true)
		expect(sameValue(quantity(5, 'km'), quantity(5000, 'm'))).toBe(false)
		expect(sameValue(dateValue(46380, 'date'), dateValue(46380, 'datetime'))).toBe(false)
		expect(sameValue(expression({ type: 'symbol', name: 'x' }), expression({ type: 'symbol', name: 'x' }))).toBe(true)
		expect(sameValue(expression({ type: 'symbol', name: 'x' }), expression({ type: 'symbol', name: 'y' }))).toBe(false)
		expect(sameValue(solutions([-7, 7]), solutions([-7, 7]))).toBe(true)
		expect(sameValue(interval(0, 1), interval(0, 1, false, true))).toBe(false)
	})

	test('kinds never equal each other or plain values, and matrices compare element by element', () => {
		expect(sameValue(exact(1n), 1)).toBe(false)
		expect(sameValue(complex(1, 0), 1)).toBe(false)
		expect(sameValue([[exact(1n, 2n), 1]], [[exact(1n, 2n), 1]])).toBe(true)
		expect(sameValue([[exact(1n, 2n), 1]], [[exact(1n, 2n), 2]])).toBe(false)
		expect(sameValue({ error: '#N/A', message: 'x' }, { error: '#N/A', message: 'x' })).toBe(true)
	})
})

describe('`=` and `<`', () => {
	test('exact against exact is exact; against a float, at 15 digits as Sheets', () => {
		expect(equalValues(exact(10n ** 20n + 1n), exact(10n ** 20n))).toBe(false)
		expect(compareValues(exact(10n ** 20n + 1n), exact(10n ** 20n))).toBe(1)
		expect(equalValues(exact(1n, 3n), 1 / 3)).toBe(true)
		expect(equalValues(exact(1n, 10n), 0.1)).toBe(true)
		expect(compareValues(exact(1n, 3n), 0.5)).toBe(-1)
		expect(equalValues(exact(0n), null)).toBe(true)
		// The 15th digit decides: 15 threes equal 1/3, 14 don't.
		expect(equalValues(exact(1n, 3n), 0.333333333333333)).toBe(true)
		expect(equalValues(exact(1n, 3n), 0.33333333333333)).toBe(false)
	})

	test('complex numbers only have = and <>', () => {
		expect(equalValues(complex(3, 0), 3)).toBe(true)
		expect(equalValues(complex(3, 4), 3)).toBe(false)
		expect(outcome(compareValues(complex(3, 4), 1))).toBe('#VALUE!')
	})

	test('quantities compare converted to one unit, and units of different kinds are refused', () => {
		expect(compareValues(quantity(5, 'km'), quantity(2, 'km'))).toBe(1)
		expect(equalValues(quantity(5, 'km'), quantity(5, 'km'))).toBe(true)
		expect(compareValues(quantity(5, 'km'), quantity(2, 'mi'))).toBe(1)
		expect(compareValues(quantity(1, 'km'), quantity(1, 'mi'))).toBe(-1)
		expect(equalValues(quantity(1, 'in'), quantity(2.54, 'cm'))).toBe(true)
		expect(outcome(compareValues(quantity(5, 'km'), quantity(2, 's')))).toBe('#VALUE!')
		expect(outcome(equalValues(quantity(5, 'km'), quantity(2, 'kg')))).toBe('#VALUE!')
	})

	test('a dimensionless quantity is a number to = and < alike', () => {
		expect(equalValues(quantity(5, ''), 5)).toBe(true)
		expect(compareValues(quantity(5, ''), 5)).toBe(0)
		expect(equalValues(quantity(5, 'km'), 5)).toBe(false)
		expect(outcome(compareValues(quantity(5, 'km'), 5))).toBe('#VALUE!')
	})

	test('dates compare as their serials; expressions, solutions and intervals have no order', () => {
		expect(compareValues(dateValue(46380, 'date'), dateValue(46381, 'date'))).toBe(-1)
		expect(equalValues(dateValue(46380, 'date'), 46380)).toBe(true)
		expect(outcome(compareValues(expression({ type: 'symbol', name: 'x' }), 1))).toBe('#VALUE!')
		expect(outcome(compareValues(solutions([1]), 1))).toBe('#VALUE!')
		expect(equalValues(interval(0, 1), interval(0, 1))).toBe(true)
	})

	test('different kinds follow Sheets’ type order: numbers, text, booleans', () => {
		expect(compareValues(exact(1n, 3n), 'a')).toBeLessThan(0)
		expect(compareValues(true, exact(1n, 3n))).toBeGreaterThan(0)
		expect(equalValues(exact(1n, 3n), '1/3')).toBe(false)
	})
})

describe('the total order (sort functions, MATCH, SWITCH)', () => {
	test('never fails: number-like kinds by amount, the others as their text', () => {
		// A quantity orders by its amount in base units: 2 km as 2000 (metres), 300 cm as 3.
		const values = [complex(1, 1), 'b', quantity(2, 'km'), exact(1n, 3n), true, dateValue(5, 'date'), 0.5, quantity(300, 'cm')]
		const sorted = [...values].sort(orderValues)
		expect(sorted).toEqual([exact(1n, 3n), 0.5, quantity(300, 'cm'), dateValue(5, 'date'), quantity(2, 'km'), complex(1, 1), 'b', true])
	})

	test('equal amounts in different units are not the same place in the order', () => {
		expect(orderValues(quantity(5, 'km'), quantity(5, 'm'))).not.toBe(0)
		expect(orderValues(quantity(5, 'km'), 5)).not.toBe(0)
		expect(orderValues(exact(1n, 2n), 0.5)).toBe(0)
	})
})

describe('identityOf: what UNIQUE and COUNTUNIQUE tell apart', () => {
	test('a value equal to a float is that float; one that isn’t keeps its exact text', () => {
		expect(identityOf(exact(1n, 2n))).toEqual(identityOf(0.5))
		expect(identityOf(dateValue(46380, 'date'))).toEqual(identityOf(46380))
		expect(identityOf(quantity(5, ''))).toEqual(identityOf(5))
		expect(identityOf(exact(1n, 3n))).not.toEqual(identityOf(1 / 3))
		expect(identityOf(exact(2n ** 100n))).not.toEqual(identityOf(exact(2n ** 100n + 1n)))
		expect(identityOf(quantity(5, 'km'))).not.toEqual(identityOf(5))
		expect(identityOf(quantity(5, 'km'))).not.toEqual(identityOf(quantity(5, 'm')))
	})

	test('plain values keep the identity they always had', () => {
		expect(identityOf(1)).toEqual(['number', 1])
		expect(identityOf('A')).toEqual(['string', 'A'])
		expect(identityOf({ error: '#N/A', message: 'x' })).toEqual({ error: '#N/A' })
	})
})
