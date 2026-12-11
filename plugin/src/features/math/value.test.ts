import { describe, expect, test } from 'bun:test'
import { complex, dateValue, exact, expression, interval, isRich, quantity, revive, richMark, solutions } from './value'

describe('making rich values', () => {
	test('an exact value is reduced, with the sign on the numerator', () => {
		expect(exact(2n, -4n)).toMatchObject({ kind: 'exact', num: -1n, den: 2n })
		expect(exact(-6n, -3n)).toMatchObject({ num: 2n, den: 1n })
		expect(exact(0n, 7n)).toMatchObject({ num: 0n, den: 1n })
	})

	test('a zero denominator is a bug where it is made, not a value', () => {
		expect(() => exact(1n, 0n)).toThrow(RangeError)
	})

	test('only a marked object is rich: a look-alike from YAML or JSON is not', () => {
		expect(isRich(exact(1n, 3n))).toBe(true)
		expect(isRich(complex(1, 2))).toBe(true)
		expect(isRich({ kind: 'exact', num: 1n, den: 3n })).toBe(false)
		expect(isRich({ kind: 'complex', re: 1, im: 2, oxidian: true })).toBe(false)
		expect(isRich(null)).toBe(false)
		expect(isRich(5)).toBe(false)
		expect(isRich({ error: '#N/A' })).toBe(false)
	})
})

describe('reviving after a worker message', () => {
	test('structured clone drops the mark, and revive puts it back on every kind, nested ones included', () => {
		const values = [
			exact(1n, 3n),
			complex(5, 1),
			quantity(5, 'km'),
			dateValue(46380, 'date'),
			expression({ type: 'binary', op: '*', left: { type: 'value', value: exact(1n, 2n) }, right: { type: 'symbol', name: 'x' } }),
			solutions([-7, exact(7n)]),
			interval(quantity(0, 'm'), quantity(2, 'm'), true, false)
		]
		const cloned = structuredClone(values)
		expect(cloned.some(isRich)).toBe(false)

		const revived = revive(cloned) as typeof values
		expect(revived.every(isRich)).toBe(true)
		expect(revived[0]).toMatchObject({ num: 1n, den: 3n })
		const leaf = (revived[4] as ReturnType<typeof expression>).node
		expect(leaf.type === 'binary' && isRich((leaf.left as { value: unknown }).value)).toBe(true)
		expect(isRich((revived[5] as ReturnType<typeof solutions>).items[1])).toBe(true)
		expect(isRich((revived[6] as ReturnType<typeof interval>).lo)).toBe(true)
	})

	test('objects that are not a rich kind come back as they are, and a malformed one is not marked', () => {
		expect(revive({ error: '#DIV/0!' })).toEqual({ error: '#DIV/0!' })
		expect(revive([[1, 'a', null]])).toEqual([[1, 'a', null]])
		expect(isRich(revive({ kind: 'exact', num: 1, den: 3 }))).toBe(false)
		expect(isRich(revive({ kind: 'exact', num: 1n, den: 0n }))).toBe(false)
	})

	test('an expression node of a type this copy doesn’t know is a bug, and says so', () => {
		const cloned = { kind: 'expression', node: { type: 'matrix', rows: [] } }
		expect(() => revive(cloned)).toThrow('matrix')
	})

	test('the mark is the shared Symbol.for key, so a value from another copy of the module still counts', () => {
		expect<symbol>(richMark).toBe(Symbol.for('oxidian.value'))
		expect(isRich({ [Symbol.for('oxidian.value')]: true, kind: 'complex', re: 1, im: 0 })).toBe(true)
	})
})
