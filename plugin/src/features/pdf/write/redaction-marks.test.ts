import { describe, expect, test } from 'bun:test'
import type { UserRect } from '../core/types'
import type { PageText } from '../render/page-text'
import { compilePattern, findPattern, PatternError, redactionsFromMatches, textMatchRects } from './redaction-marks'

/** The matched words of a search over pages. */
const found = (pages: string[], pattern: string, options: { ignoreCase?: boolean } = {}) => findPattern(pages, pattern, options).matches.map((m) => pages[m.page - 1].slice(m.start, m.end))

describe('findPattern', () => {
	test('characters, classes, repeats and alternatives, as JavaScript reads them', () => {
		const page = 'Account 1234-5678-9012, ref AB123456; call +45 2233 4455 or mail a.b@example.com'
		expect(found([page], '\\d{4}-\\d{4}-\\d{4}')).toEqual(['1234-5678-9012'])
		expect(found([page], '[A-Z]{2}\\d{6}')).toEqual(['AB123456'])
		expect(found([page], '\\+45( \\d{4}){2}')).toEqual(['+45 2233 4455'])
		expect(found([page], '[\\w.]+@[\\w.]+\\.com')).toEqual(['a.b@example.com'])
		expect(found([page], 'ref|call|mail')).toEqual(['ref', 'call', 'mail'])
		expect(found([page], '(?:ac|re)[a-z]+', { ignoreCase: true })).toEqual(['Account', 'ref'])
		expect(found([page], '[^\\s,;]+@')).toEqual(['a.b@'])
	})

	test('agrees with RegExp wherever leftmost-first and leftmost-longest are the same', () => {
		const page = 'Smith, J. and Smithson, K. met Jones at 10:45 on 2026-12-13; Smith paid 1,200.50 DKK.'
		for (const source of ['Smith\\b', '\\bJ\\w*', '\\d+:\\d+', '\\d{4}-\\d{2}-\\d{2}', '[A-Z]\\.', '\\d{1,3}(,\\d{3})*\\.\\d{2}', '^Smith', 'DKK\\.$', 'o[a-z]?n']) {
			const expected = [...page.matchAll(new RegExp(source, 'g'))].map((m) => m[0])
			expect([source, found([page], source)]).toEqual([source, expected])
		}
	})

	test('the leftmost-longest match: the longer mark wins at the same start', () => {
		expect(found(['ab'], 'a|ab')).toEqual(['ab'])
		expect(found(['aaa'], 'a*?')).toEqual(['aaa'])
	})

	test('matches give their page and place, in order, never overlapping or empty', () => {
		const result = findPattern(['no digits here', 'x 12 y 345', '6'], '\\d*')
		expect(result.matches).toEqual([
			{ page: 2, start: 2, end: 4 },
			{ page: 2, start: 7, end: 10 },
			{ page: 3, start: 0, end: 1 }
		])
	})

	test('line starts and ends, and word boundaries', () => {
		expect(found(['one two\nthree four'], '^\\w+')).toEqual(['one', 'three'])
		expect(found(['one two\nthree four'], '\\w+$')).toEqual(['two', 'four'])
		expect(found(['cat concat cats'], '\\bcat\\b')).toEqual(['cat'])
		expect(found(['cat concat cats'], '\\Bcat')).toEqual(['cat'])
	})

	test('patterns that make a backtracking engine run for hours finish at once', () => {
		// Review note: these are the classic catastrophic patterns; RegExp would not return on these texts.
		const a = 'a'.repeat(5000)
		for (const source of ['(a+)+b', '(a|aa)*c', '(a*)*b', '(\\w+\\s?)+$x', '(.*a){20}x']) {
			const started = performance.now()
			expect(findPattern([a], source).matches).toEqual([])
			expect([source, performance.now() - started < 2000]).toEqual([source, true])
		}
	})

	test('a pattern too costly for its text stops at its budget and says so; a limit stops too', () => {
		expect(findPattern(['a'.repeat(2000)], '(a|aa)*b', { budget: 10_000 }).stopped).toBe('budget')
		expect(findPattern(['1 2 3 4 5'], '\\d', { limit: 3 })).toEqual({ matches: expect.any(Array), stopped: 'limit' })
		expect(findPattern(['1 2 3 4 5'], '\\d', { limit: 3 }).matches).toHaveLength(3)
	})

	test('what it doesn’t support it refuses, never matching something else', () => {
		for (const source of ['(a)\\1', '(?=a)b', '(?<!a)b', '\\p{L}+', 'a**', '(ab', 'ab)', '[z-a]', 'a{3,2}', '', 'a{1001}', '*a']) {
			expect(() => compilePattern(source)).toThrow(PatternError)
		}
		// Named groups and `{` that isn't a count are fine, as in JavaScript.
		expect(found(['x{y} 42'], '(?<n>\\d+)')).toEqual(['42'])
		expect(found(['x{y} 42'], 'x{y}')).toEqual(['x{y}'])
	})
})

describe('marks from matches', () => {
	/** A one-run page whose run is 100 pt wide and 10 pt tall, at (100, 700). */
	const page: PageText = {
		text: 'Secret 1234\n',
		runs: [{ start: 0, end: 11, item: { str: 'Secret 1234', dir: 'ltr', width: 110, height: 10, transform: [10, 0, 0, 10, 100, 700], fontName: 'F1', hasEOL: true } }]
	}

	test('a match becomes a mark over its words, padded, with the words kept for the leak check', () => {
		const match = textMatchRects(page, { page: 4, start: 7, end: 11 })
		expect(match.text).toBe('1234')
		let n = 0
		const [mark] = redactionsFromMatches([match], { map: 3, newId: () => `r${++n}`, label: 'Account' })
		expect(mark).toMatchObject({ id: 'r1', type: 'redaction', page: 4, map: 3, text: '1234', label: 'Account' })
		const [l, b, r, t] = mark.rects[0]
		const [ml, mb, mr, mt] = match.rects[0]
		// The whole type: a quarter of its 10 pt below the baseline (700) to its full height above.
		expect([mb, mt]).toEqual([697.5, 710])
		// 0.2 of the line height (12.5 pt) to each side, a tenth of that up and down.
		expect([l, r].map((v) => +v.toFixed(2))).toEqual([+(ml - 2.5).toFixed(2), +(mr + 2.5).toFixed(2)])
		expect([b, t].map((v) => +v.toFixed(2))).toEqual([+(mb - 0.25).toFixed(2), +(mt + 0.25).toFixed(2)])
	})

	test('rectangles on one line that touch become one; other lines stay apart; matches without any are skipped', () => {
		const rects: UserRect[] = [
			[100, 700, 150, 710],
			[150, 700, 200, 710],
			[100, 680, 150, 690]
		]
		const marks = redactionsFromMatches(
			[
				{ page: 1, rects, text: 'two lines' },
				{ page: 1, rects: [], text: 'nowhere' }
			],
			{ map: 0, newId: () => 'id', pad: 0 }
		)
		expect(marks).toHaveLength(1)
		expect(marks[0].rects).toEqual([
			[100, 700, 200, 710],
			[100, 680, 150, 690]
		])
		expect(marks[0].color).toBeUndefined()
	})
})
