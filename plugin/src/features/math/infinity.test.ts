import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { defineNodes } from '../sheets/engine/functions/definition'
import { calc } from '../sheets/engine/workbook-fixture'
import { evaluateNote } from '../variables/evaluate'
import { formatValue, parseStrict } from '../variables/expression'
import { scan } from '../variables/scan'
import { infiniteValue, infinityArgument, infinityOf, infinityWritten, isInfinite } from './infinity'
import { installFunction } from './job-function'

/*
	The shared ∞ reader and writer. The end-to-end half installs a function that reads its argument as a
	bound and answers it back, so both directions are seen in both dialects, as a bound-taking function
	(INTERVAL, LIMIT) sees them.
*/

describe('reading ∞', () => {
	test('note maths writes ∞ as a value, with or without a sign', () => {
		expect(infinityOf(parseStrict('∞')!)).toBe(Number.POSITIVE_INFINITY)
		expect(infinityOf(parseStrict('-∞')!)).toBe(Number.NEGATIVE_INFINITY)
		expect(infinityOf(parseStrict('+∞')!)).toBe(Number.POSITIVE_INFINITY)
		expect(infinityOf(parseStrict('--∞')!)).toBe(Number.POSITIVE_INFINITY)
		expect(infinityOf(parseStrict('2')!)).toBeNull()
		expect(infinityOf(parseStrict('-2')!)).toBeNull()
	})

	test('a formula writes it as text: "∞", "-∞", "inf", "-inf", trimmed, any case, `+` allowed', () => {
		for (const text of ['∞', 'inf', 'INF', ' Inf ', '+∞', '+inf']) expect(infiniteValue(text)).toBe(Number.POSITIVE_INFINITY)
		for (const text of ['-∞', '-inf', '-INF', ' -∞ ']) expect(infiniteValue(text)).toBe(Number.NEGATIVE_INFINITY)
		expect(infiniteValue(Number.NEGATIVE_INFINITY)).toBe(Number.NEGATIVE_INFINITY)
		for (const other of ['infinity', 'info', '1e999', '∞∞', '', 2, null, true]) expect(infiniteValue(other)).toBeNull()
	})

	test('isInfinite is ±Infinity only', () => {
		expect(isInfinite(Number.POSITIVE_INFINITY)).toBe(true)
		expect(isInfinite(Number.NEGATIVE_INFINITY)).toBe(true)
		for (const other of [Number.NaN, Number.MAX_VALUE, '∞']) expect(isInfinite(other)).toBe(false)
	})
})

describe('writing ∞', () => {
	test('inside an answer’s text it is `∞` everywhere, a cell’s formula text too (rule 22)', () => {
		expect(infinityWritten(Number.NEGATIVE_INFINITY)).toBe('-∞')
		expect(infinityWritten(Number.POSITIVE_INFINITY)).toBe('∞')
		// What is written reads back as the same ∞ in a note and in a cell's formula alike.
		expect(infinityOf(parseStrict(infinityWritten(Number.NEGATIVE_INFINITY))!)).toBe(Number.NEGATIVE_INFINITY)
		expect(infinityOf(parseStrict(infinityWritten(Number.POSITIVE_INFINITY), 'sheet')!)).toBe(Number.POSITIVE_INFINITY)
	})
})

describe('a function that takes a bound, in a note and a cell alike (rule 22)', () => {
	// BOUND(x): x read as a bound, answered back as it is: ∞ is ±Infinity everywhere.
	let uninstall: () => void
	beforeAll(() => {
		uninstall = installFunction(
			defineNodes('Math', 'BOUND(x)', 'Test only: its argument read as a bound.', ([node], bind) => {
				return infinityArgument(node, bind)
			})
		)
	})
	afterAll(() => uninstall())

	/** The answer a note shows for its one calculation. */
	const note = (text: string): string => {
		const { answers } = evaluateNote(scan(text), { external: () => ({ error: 'none' }), isThisNote: () => false })
		const { result } = answers[0]
		return 'error' in result ? `error: ${result.error}` : formatValue(result.value)
	}

	test('note maths: `∞` reaches it, and its infinite answer shows as ∞', () => {
		expect(note('BOUND(∞) =')).toBe('∞')
		expect(note('BOUND(-∞) =')).toBe('-∞')
		expect(note('BOUND("-inf") =')).toBe('-∞')
		expect(note('BOUND(2 + 1) =')).toBe('3')
		// An error stays the error.
		expect(note('BOUND($nothing) =')).toBe('error: $nothing is not assigned above this line')
	})

	test('arithmetic with ∞ is still an error, inside the argument and in any function that takes no bound', () => {
		expect(note('BOUND(∞ + 1) =')).toStartWith('error: ∞ can only be compared')
		expect(note('ABS(∞) =')).toStartWith('error: ∞ can only be compared')
		expect(note('SUM(∞, 1) =')).toStartWith('error: ∞ can only be compared')
	})

	test('a cell: `∞` and the text forms reach it, and its infinite answer is ∞ there too, never #NUM!', () => {
		expect(calc('=BOUND(∞)')).toBe(Number.POSITIVE_INFINITY)
		expect(calc('=BOUND("inf")')).toBe(Number.POSITIVE_INFINITY)
		expect(calc('=BOUND("-∞")')).toBe(Number.NEGATIVE_INFINITY)
		expect(calc('=BOUND(A1)', { A1: '-inf' })).toBe(Number.NEGATIVE_INFINITY)
		expect(calc('=BOUND(2)')).toBe(2)
		// Only one cell counts as written in place; a range is never a bound.
		expect(calc('=BOUND(A1:A2)', { A1: 'inf', A2: 'inf' })).not.toBe(Number.POSITIVE_INFINITY)
		// Arithmetic with it is the same error as in a note.
		expect(calc('=BOUND(∞) + 1')).toMatchObject({ error: '#VALUE!' })
	})
})
