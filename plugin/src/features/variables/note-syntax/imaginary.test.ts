/*
	`3i` in note maths: where `i` is the imaginary unit and where it is not, and that every complex answer a
	note shows calculates again when written into the note.
*/

import { describe, expect, test } from 'bun:test'
import { complex, isRich } from '../../math/value'
import { noteText } from '../../math/value-text'
import { parseFormula } from '../../sheets/engine/parse'
import { evaluate, formatValue, parseStrict, readsAsNoteMaths } from '../expression'
import { findQuery } from '../query'
import { noteTokens } from './notations'

/** The value a note text calculates to, or `error …`; `not maths` when it isn't any. */
function valueOf(text: string): unknown {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) })
	return 'error' in result ? `error ${result.error}` : result.value
}

describe('a number straight before `i` is imaginary', () => {
	test.each([
		['3i', 3],
		['2.5i', 2.5],
		['1i', 1],
		['.5i', 0.5],
		['0i', 0],
		['1e+21i', 1e21],
		['1E-3i', 0.001]
	])('%s', (text, im) => {
		expect(valueOf(text)).toEqual(complex(0, im))
	})

	test('it combines with every operator', () => {
		expect(formatValue(valueOf('(2 + 3i) * (1 - 1i)'))).toBe('5 + 1i')
		expect(formatValue(valueOf('-3i'))).toBe('-3i')
		expect(formatValue(valueOf('(1 + 2i) / 2i'))).toBe('1 - 0.5i')
		expect(formatValue(valueOf('1i ^ 2'))).toBe('-1 + 0i')
		expect(formatValue(valueOf('2 * 3i - 1'))).toBe('-1 + 6i')
	})
})

describe('`i` anywhere else is not maths', () => {
	test.each(['i', '5 + i', 'i * 2', '3in', '3i2', '3ix', '3i_', 'xi', '2 items', 'Pi', '3 i', '3 * pi', '1e3i5'])('%p', (text) => {
		expect(valueOf(text)).toBe('not maths')
	})

	test('a word or digit straight after the `i` leaves the number a plain number, for the readers after it', () => {
		// Read as `3` then `i2`, which no reader reads: no tokens at all, so the text is no maths being typed.
		expect(noteTokens('3i2')).toBeNull()
		expect(noteTokens('3iTRUE')).toBeNull()
		expect(noteTokens('3in')).toBeNull()
		expect(noteTokens('3i + 2')?.map((token) => token.kind)).toEqual(['imaginary', 'operator', 'number'])
	})

	test('a sentence keeps its words: only the maths before `=` is a calculation', () => {
		expect(findQuery('I bought 3 items and 2 + 3i =')?.expression).toBe('2 + 3i')
		expect(findQuery('The 3in pipe + 2 * 2 =')?.expression).toBe('2 * 2')
	})

	test('`=` formulas read it too (one language, rule 9): Sheets has no meaning for it', () => {
		const parsed = parseFormula('=3i + 1')
		expect(parsed.ok).toBe(true)
	})
})

describe('answers calculate again when written into a note', () => {
	/** A seeded random source (mulberry32), so a failing value can be found again. */
	function seeded(seed: number): () => number {
		let state = seed >>> 0
		return () => {
			state = (state + 0x6d2b79f5) >>> 0
			let t = state
			t = Math.imul(t ^ (t >>> 15), t | 1)
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296
		}
	}

	test('every shown complex number reads back as the number shown', () => {
		const random = seeded(20261212)
		const part = () => {
			const shape = Math.floor(random() * 5)
			const sign = random() < 0.5 ? -1 : 1
			if (shape === 0) return 0
			if (shape === 1) return sign
			if (shape === 2) return sign * Math.round(random() * 1000)
			if (shape === 3) return sign * random() * 10 ** Math.floor(random() * 50 - 25)
			return sign * random()
		}
		for (let i = 0; i < 2000; i++) {
			const value = complex(part(), part())
			const shown = noteText(value)
			expect(readsAsNoteMaths(shown)).toBe(true)
			const read = valueOf(shown)
			// What is shown is what it reads back as: the same text, to the note's 12 digits.
			expect(isRich(read) || typeof read === 'number' ? formatValue(read) : read).toBe(shown)
		}
	})
})
