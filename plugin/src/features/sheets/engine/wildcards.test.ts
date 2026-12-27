import { describe, expect, test } from 'bun:test'
import { calc } from './workbook-fixture'
import { hasWildcards, wildcardSearch, wildcardTest } from './wildcards'

/** The whole pattern as one regular expression, which says what its wildcards mean. */
function asRegex(pattern: string): { whole: RegExp; part: RegExp } {
	const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	let source = ''
	for (let i = 0; i < pattern.length; i++) {
		if (pattern[i] === '~' && i + 1 < pattern.length && '*?~'.includes(pattern[i + 1])) source += literal(pattern[++i])
		else source += pattern[i] === '*' ? '[\\s\\S]*' : pattern[i] === '?' ? '[\\s\\S]' : literal(pattern[i])
	}
	return { whole: new RegExp(`^${source}$`, 'i'), part: new RegExp(source, 'i') }
}

/** Numbers from 0 up to 1, the same ones each run. */
function numbersFrom(seed: number): () => number {
	let state = seed
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return state / 2 ** 32
	}
}

describe('wildcards mean what their regular expression means', () => {
	// Letters whose capitals are special (ß, ſ, ı, İ, ς, the kelvin sign, ŉ), an accent of its own, several scripts,
	// an emoji's two halves, line breaks, and what a regular expression or a number is written with.
	const letters = ['a', 'A', 'b', 'é', 'É', 'ß', 'ſ', 's', 'S', 'ı', 'İ', 'i', 'I', 'σ', 'ς', 'Σ', 'K', 'k', 'ŉ', 'ǆ', 'ǅ', 'e', '\u0301', 'я', 'Я', 'მ', 'Მ', 'ꭰ', 'Ꭰ', 'か', 'ⓐ', 'Ⓐ', '😀', '😁', '\ud83d', '𐐀', '𐐨', '\n', '\r', '\u2028', ' ', '.', '(', '[', '\\', '$', '^', '1', '2', '-', '*', '?', '~']

	/** Checks one pattern on one text, whole and as a part from `from` on. */
	function same(pattern: string, text: string, from: number): boolean {
		const { whole, part } = asRegex(pattern)
		const found = part.exec(text.slice(from))
		const expected = { pattern, text, from, matches: whole.test(text), search: found ? from + found.index : -1 }
		expect({ pattern, text, from, matches: wildcardTest(pattern)(text), search: wildcardSearch(pattern, text, from) }).toEqual(expected)
		return expected.matches || expected.search !== -1
	}

	test('random short patterns with up to three `*`', () => {
		const next = numbersFrom(20261223)
		const pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]
		let fitting = 0
		for (let round = 0; round < 50_000; round++) {
			// A few letters each round, so that patterns fit often enough to say something.
			const few = Array.from({ length: 1 + Math.floor(next() * 4) }, () => pick(letters))
			const text = Array.from({ length: Math.floor(next() * 10) }, () => pick(few)).join('')
			let stars = 0
			const pattern = Array.from({ length: Math.floor(next() * 7) }, () => {
				const sign = next()
				if (sign < 0.25 && stars < 3) {
					stars++
					return '*'
				}
				return sign < 0.35 ? '?' : sign < 0.45 ? pick(['~?', '~~', '~']) : pick(few).replaceAll('*', '~*')
			}).join('')
			if (same(pattern, text, Math.floor(next() * (text.length + 1)))) fitting++
		}
		// The premise: both answers were asked for often.
		expect(fitting).toBeGreaterThan(12_000)
		expect(fitting).toBeLessThan(38_000)
	})

	test('every letter against its own capitals and small letters', () => {
		for (let unit = 0; unit < 0x10000; unit++) {
			const letter = String.fromCharCode(unit)
			for (const other of new Set([letter.toUpperCase(), letter.toLowerCase(), letter.toUpperCase().toLowerCase()])) {
				if (other === letter) continue
				const pattern = letter.replace(/[*?~]/, '~$&')
				// (An `expect` for each of 65,536 units would take seconds.)
				if (wildcardTest(pattern)(other) !== asRegex(pattern).whole.test(other)) same(pattern, other, 0)
			}
		}
	})

	test('by hand: escapes, a `~` that escapes nothing, empty texts, several lines, an emoji', () => {
		const rows: [pattern: string, text: string, matches: boolean, search: number][] = [
			['*', '', true, 0],
			['?', '', false, -1],
			['~*', 'a*', false, 1],
			['a~b', 'A~B', true, 0],
			['a~', 'xa~', false, 1],
			['a*b*c', 'a1b2c3', false, 0],
			['*b', 'abb', true, 0],
			['ab*ab', 'ab', false, -1],
			['ab*b', 'ab', false, -1],
			['one*two', 'One\nand\nTWO', true, 0],
			['?', '😀', false, 0],
			['??', '😀', true, 0],
			['?*\udc00', '😀\udc00', true, 0],
			['*???*', 'ab', false, -1],
			['*???*', 'abc', true, 0],
			['a*?*b', 'ab', false, -1],
			['a*?*b', 'a\nb', true, 0],
			// The last piece may not reach into the one before it.
			['*aba*ba', 'xaba', false, -1],
			['*aba*ba', 'xababa', true, 0],
			['a*aa', 'aa', false, -1],
			['*.*$', 'a^b$', false, -1]
		]
		for (const [pattern, text, matches, search] of rows) {
			expect({ pattern, text, matches: wildcardTest(pattern)(text), search: wildcardSearch(pattern, text, 0) }).toEqual({ pattern, text, matches, search })
			same(pattern, text, 0)
		}
	})

	test('a test is asked about one text after the other, each from its start', () => {
		const fits = wildcardTest('a*b*c')
		expect(['a--b--c', 'abc', 'xabc', 'abc', 'ab', 'a-b-c'].map(fits)).toEqual([true, true, false, true, false, true])
	})

	test('SEARCH looks from its start on and says where in the whole text it found it', () => {
		const text = 'row 7, Row 7, row 17'
		expect([0, 1, 7, 8, 21].map((from) => wildcardSearch('row*7', text, from))).toEqual([0, 7, 7, 14, -1])
		expect([0, 5, text.length].map((from) => wildcardSearch('*', text, from))).toEqual([0, 5, text.length])
		expect(wildcardSearch('?', text, text.length)).toBe(-1)
	})

	test('a pattern without `*`, `?` or `~` is none', () => {
		expect(['a*', 'a?', '~a', 'a.c', ''].map(hasWildcards)).toEqual([true, true, true, false, false])
	})
})

describe('in formulas', () => {
	// Every `*` more is one more place to go back to: read as a regular expression, seven of them on 60 letters take
	// seconds, and more in Obsidian than here (mutant: the whole pattern as one).
	test('a text with many `*` is looked for at once, by a criterion, a lookup and SEARCH', () => {
		const cells = { A1: 'a'.repeat(60), B1: `${'*a'.repeat(7)}*b` }
		const started = performance.now()
		expect(calc('=COUNTIF(A1,B1)', cells)).toBe(0)
		expect(calc('=IFNA(VLOOKUP(B1,A1:A1,1,FALSE),"none")', cells)).toBe('none')
		expect(calc('=IFERROR(SEARCH(B1,A1),"none")', cells)).toBe('none')
		// Some milliseconds: the room is for a busy machine.
		expect(performance.now() - started).toBeLessThan(1000)
	}, 60_000)

	// Compared letter by letter at each place, this takes seconds (mutant: a loop that does).
	test('a long text that nearly fits a long pattern everywhere is answered at once', () => {
		const cells = { A1: 'a'.repeat(50_000), B1: `${'a'.repeat(20_000)}b` }
		const started = performance.now()
		expect(calc('=COUNTIF(A1,"*"&B1&"*")', cells)).toBe(0)
		expect(calc('=COUNTIF(A1,"*"&B1&"*")', { ...cells, A1: `${cells.A1}B` })).toBe(1)
		expect(performance.now() - started).toBeLessThan(1000)
	}, 60_000)

	test('numbers and dates: found as text by SEARCH, and no text to a criterion or a lookup', () => {
		const cells = { A1: '1250', A2: '2026-12-24', A3: "'1250", A4: 'Order 1250' }
		expect(calc('=SEARCH("2?0",A1)', cells)).toBe(2)
		expect(calc('=COUNTIF(A1:A4,"12*")', cells)).toBe(1)
		expect(calc('=COUNTIF(A1:A4,"*12?0")', cells)).toBe(2)
		expect(calc('=COUNTIF(A1:A4,"<>*12?0")', cells)).toBe(2)
		expect(calc('=MATCH("1*",A1:A4,0)', cells)).toBe(3)
	})

	test('a long text with a `?` in it is looked for whole', () => {
		const long = `${'a'.repeat(5000)}?`
		const cells = { A1: 'x', A2: long, B1: long }
		expect(calc('=COUNTIF(A1:A2,B1)', cells)).toBe(1)
		expect(calc('=MATCH(B1,A1:A2,0)', cells)).toBe(2)
		expect(calc('=SEARCH(B1,A2)', cells)).toBe(1)
	})
})
