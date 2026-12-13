import { describe, expect, test } from 'bun:test'
import { nextVariables } from '../variables/frontmatter'
import { storedValue } from '../variables/expression'
import { sameValue } from './compare'
import type { SymNode } from './symbolic/node'
import { valueKey } from './value-key'
import { cellDisplay, exactText, insertText, noteText, readExact } from './value-text'
import { complex, dateValue, exact, expression, interval, quantity, solutions, type Scalar } from './value'

const x: SymNode = { type: 'symbol', name: 'x' }
const num = (value: Scalar): SymNode => ({ type: 'value', value })
const bin = (op: '+' | '-' | '*' | '/' | '^', left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op, left, right })

describe('how each kind is written', () => {
	test('note answers, as the design shows them', () => {
		expect(noteText(exact(1n, 2n))).toBe('1/2')
		expect(noteText(exact(2n ** 100n))).toBe('1267650600228229401496703205376')
		expect(noteText(complex(5, 1))).toBe('5 + 1i')
		expect(noteText(complex(5, -1))).toBe('5 - 1i')
		expect(noteText(complex(0, 3))).toBe('3i')
		expect(noteText(quantity(3.10685596118667, 'mi'))).toBe('3.10685596119 mi')
		expect(noteText(dateValue(46380, 'date'))).toBe('2026-12-24')
		expect(noteText(dateValue(46380.5625, 'datetime'))).toBe('2026-12-24 13:30')
		expect(noteText(dateValue(0.5625, 'time'))).toBe('13:30')
		expect(noteText(solutions([-7, 7]))).toBe('-7, 7')
		expect(noteText(interval(-2, 2))).toBe('INTERVAL(-2, 2)')
		expect(noteText(expression(bin('+', bin('^', x, num(3)), bin('*', num(6), bin('^', x, num(2))))))).toBe('$x^3 + 6 $x^2')
	})

	test('an expression is bracketed exactly where the parser would read another tree', () => {
		const text = (node: SymNode) => noteText(expression(node))
		expect(text(bin('-', x, bin('-', x, num(1))))).toBe('$x - ($x - 1)')
		expect(text(bin('-', bin('-', x, num(1)), x))).toBe('$x - 1 - $x')
		expect(text(bin('^', { type: 'unary', op: '-', operand: x }, num(2)))).toBe('(-$x)^2')
		expect(text({ type: 'unary', op: '-', operand: bin('^', x, num(2)) })).toBe('-$x^2')
		expect(text(bin('^', x, bin('^', x, num(2))))).toBe('$x^$x^2')
		expect(text(bin('^', bin('^', x, num(2)), x))).toBe('($x^2)^$x')
		expect(text(bin('/', x, num(exact(1n, 3n))))).toBe('$x / (1/3)')
		expect(text(bin('*', num(complex(1, 1)), x))).toBe('(1 + 1i) $x')
		expect(text({ type: 'call', name: 'SIN', args: [bin('+', x, num(1))] })).toBe('SIN($x + 1)')
	})

	test('the exact form keeps every digit and uses Sheets’ complex text', () => {
		expect(exactText(complex(3, 4))).toBe('3+4i')
		expect(exactText(solutions([-7, 7]))).toBe('{-7, 7}')
		expect(exactText(solutions([]))).toBe('{}')
		expect(exactText(interval(0, 1, true, false))).toBe('INTERVAL(0, 1, TRUE, FALSE)')
		expect(exactText(quantity(0.1 + 0.2, 'km'))).toBe('0.30000000000000004 km')
		expect(exactText(dateValue(46380 + 0.5 + 0.25 / 86_400, 'datetime'))).toBe('2026-12-24 12:00:00.250')
	})

	test('a date-time is written from one rounded count, so rounding carries into the second and the day', () => {
		const lateMs = dateValue(46380 + (12 * 3600 + 0.75) / 86_400, 'datetime')
		expect(exactText(lateMs)).toBe('2026-12-24 12:00:00.750')
		expect(noteText(lateMs)).toBe('2026-12-24 12:00:01')
		const beforeMidnight = dateValue(46380 + 86_399.6 / 86_400, 'datetime')
		expect(exactText(beforeMidnight)).toBe('2026-12-24 23:59:59.600')
		expect(noteText(beforeMidnight)).toBe('2026-12-25 00:00')
		for (const value of [lateMs, beforeMidnight]) {
			const back = readExact(exactText(value)) as ReturnType<typeof dateValue>
			expect(Math.abs(back.serial - value.serial) * 86_400_000).toBeLessThan(0.5)
		}
	})

	test('an angle is written against its number, as by hand', () => {
		expect(noteText(quantity(30, '°'))).toBe('30°')
		expect(cellDisplay(quantity(30, '°'), undefined, 'en-US').text).toBe('30°')
		expect(readExact('30°')).toEqual(quantity(30, '°'))
	})

	test('a written answer escapes each `$` the note would read as maths', () => {
		const answer = expression(bin('*', x, x))
		expect(insertText(answer, () => false)).toBe('$x $x')
		expect(insertText(answer, (before) => before.length > 0)).toBe('$x \\$x')
		expect(insertText(exact(1n, 3n), () => true)).toBe('1/3')
	})
})

describe('cells', () => {
	test('a number format applies to the number; automatic keeps the kind’s own form', () => {
		expect(cellDisplay(exact(1n, 3n), undefined, 'en-US').text).toBe('1/3')
		expect(cellDisplay(exact(1n, 3n), { kind: 'number', decimals: 2 }, 'en-US').text).toBe('0.33')
		expect(cellDisplay(quantity(1234.5, 'km'), { kind: 'number', decimals: 1 }, 'en-US').text).toBe('1,234.5 km')
		expect(cellDisplay(dateValue(46380, 'date'), undefined, 'en-US').text).toBe('12/24/2026')
		expect(cellDisplay(dateValue(46380, 'date'), { kind: 'custom', code: 'yyyy-mm-dd' }, 'en-US').text).toBe('2026-12-24')
		expect(cellDisplay(complex(5, 1), { kind: 'number', decimals: 2 }, 'en-US').text).toBe('5+1i')
	})

	test('an expression with Markdown in it escapes what Markdown would read, so the cell shows it as written', () => {
		const plain = expression(bin('*', x, x))
		expect(cellDisplay(plain, undefined).text).toBe('$x $x')
		// `$` would start inline maths, and `_` emphasis (`$_a + $b_`); escaped, each shows as itself.
		const marked = expression(bin('*', { type: 'symbol', name: 'my_rate' }, x))
		expect(cellDisplay(marked, undefined).text).toBe('\\$my\\_rate \\$x')
	})
})

describe('reading the exact form back', () => {
	test('every kind reads back as the same value', () => {
		const values = [
			exact(1n, 3n),
			exact(-7n, 2n),
			exact(2n ** 100n),
			complex(3, 4),
			complex(0, -2.5),
			quantity(5, 'km'),
			quantity(-9.81, 'm/s^2'),
			dateValue(46380, 'date'),
			dateValue(46380.5625, 'datetime'),
			dateValue(0.5625, 'time'),
			solutions([exact(1n, 2n), complex(0, 1)]),
			interval(exact(-2n), exact(2n)),
			interval(quantity(0, 'm'), quantity(1, 'm'), true, false),
			expression(bin('+', bin('^', x, num(3)), bin('*', num(exact(1n, 3n)), x))),
			solutions([expression(bin('-', x, num(1))), exact(2n)])
		]
		for (const value of values) expect(sameValue(readExact(exactText(value)) ?? null, value)).toBe(true)
	})

	test('plain literals read as themselves; a bare whole number reads as exact, so EXACTLY(6) stays exact', () => {
		expect(readExact('0.5')).toBe(0.5)
		expect(readExact('1e+21')).toBe(1e21)
		expect(readExact('"a, b"')).toBe('a, b')
		// A quote inside is written doubled, as Sheets writes it (rule 10); one saved before then, written `\"`, still reads.
		expect(readExact('"say ""hi"""')).toBe('say "hi"')
		expect(readExact('"say \\"hi\\""')).toBe('say "hi"')
		expect(readExact('TRUE')).toBe(true)
		expect(sameValue(readExact('6') ?? null, exact(6n))).toBe(true)
	})

	test('anything else is unreadable, so the plain `variables` value wins', () => {
		for (const text of ['', 'hello', '1/0', 'SUM(1, 2)', '{1, 2; 3, 4}', '{{Budget:A1}}', '25:00', '2026-02-30', 'INTERVAL(1)', '$x + {{$a}}', '$x % 2', '$x < 1', '$x +']) {
			expect(readExact(text)).toBeUndefined()
		}
	})
})

describe('a bigint survives every place a value is serialised', () => {
	const big = exact(2n ** 100n + 1n, 3n)

	test('exact text round-trips it digit for digit', () => {
		expect(exactText(big)).toBe('1267650600228229401496703205377/3')
		expect(readExact(exactText(big))).toEqual(big)
	})

	test('saving it to `variables` writes a plain number and never throws', () => {
		expect(() => storedValue(big)).not.toThrow()
		expect(storedValue(big)).toBe(4.22550200076e29)
		expect(() => nextVariables({ variables: { big: 1 }, exact: undefined }, new Map([['big', { value: big }]]))).not.toThrow()
		expect(nextVariables({ variables: {}, exact: undefined }, new Map([['big', { value: solutions([big]) }]]))).toEqual({
			variables: { $big: [4.22550200076e29] },
			exact: { $big: '{1267650600228229401496703205377/3}' }
		})
	})

	test('keys for caches and distinct values tell two bigints apart and never throw', () => {
		expect(valueKey(big)).toBe(valueKey(exact(2n ** 100n + 1n, 3n)))
		expect(valueKey(big)).not.toBe(valueKey(exact(2n ** 100n + 2n, 3n)))
		expect(valueKey([[big, 1]])).toContain('1267650600228229401496703205377n')
	})
})
