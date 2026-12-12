import { describe, expect, test } from 'bun:test'
import { normalizeText, originalRange, preparePages } from './normalize'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

describe('normalizeText', () => {
	test('collapses whitespace and trims', () => {
		expect(normalizeText('  a \n\t b  ').text).toBe('a b')
		expect(normalizeText('a  b').text).toBe('a b')
	})

	test('joins words broken by a hyphen at a line end', () => {
		expect(normalizeText('exam-\nple').text).toBe('example')
		expect(normalizeText('exam- \r\n   ple one').text).toBe('example one')
		expect(normalizeText('exam\u2010\nple').text).toBe('example')
	})

	test('keeps a hyphen that is not a line-end break inside a word', () => {
		expect(normalizeText('well-known').text).toBe('well-known')
		expect(normalizeText('1990-\n1995').text).toBe('1990- 1995')
		expect(normalizeText('word -\nnext').text).toBe('word - next')
		expect(normalizeText('end-\n').text).toBe('end-')
	})

	test('drops soft hyphens and zero-width characters', () => {
		expect(normalizeText('ex\u00adam\u200bple').text).toBe('example')
	})

	test('expands ligatures, both characters pointing at the one original', () => {
		const n = normalizeText('ﬁnd')
		expect(n.text).toBe('find')
		expect(n.from.slice(0, 2)).toEqual([0, 0])
		expect(n.to.slice(0, 2)).toEqual([1, 1])
		expect(originalRange(n, 0, 2)).toEqual([0, 1])
	})

	test('folds case only when asked', () => {
		expect(normalizeText('Energy').text).toBe('Energy')
		expect(normalizeText('Energy', { fold: true }).text).toBe('energy')
	})

	test('astral characters keep their two code units together', () => {
		const n = normalizeText('a 😀 b')
		expect(n.text).toBe('a 😀 b')
		const at = n.text.indexOf('😀')
		expect(originalRange(n, at, at + 2)).toEqual([2, 4])
	})

	test('property: every normalized character maps back to an original stretch that cleans up to it', () => {
		const random = seeded(7)
		const alphabet = ['a', 'b', 'C', ' ', '\n', '-', '\u00ad', 'ﬁ', 'é', '\t', '  ']
		for (let round = 0; round < 500; round++) {
			let text = ''
			const length = Math.floor(random() * 30)
			for (let i = 0; i < length; i++) text += alphabet[Math.floor(random() * alphabet.length)]
			const n = normalizeText(text)
			expect(n.from.length).toBe(n.text.length)
			expect(n.to.length).toBe(n.text.length)
			for (let i = 0; i < n.text.length; i++) {
				expect(n.from[i]).toBeLessThan(n.to[i])
				if (i) expect(n.from[i]).toBeGreaterThanOrEqual(n.from[i - 1])
				const piece = text.slice(n.from[i], n.to[i])
				// A space comes from whitespace (with any dropped soft hyphens inside the run); anything else
				// comes from the character it cleans up.
				if (n.text[i] === ' ') expect(/^[\s\u00ad]+$/.test(piece) && /\s/.test(piece)).toBe(true)
				else expect(piece.normalize('NFKC')).toContain(n.text[i])
			}
			// Normalizing is stable: cleaned text cleans up to itself.
			expect(normalizeText(n.text).text).toBe(n.text)
		}
	})
})

describe('preparePages', () => {
	test('normalizes each page once per form, lazily', () => {
		const pages = preparePages(['A  b', 'C'])
		const first = pages.exact(0)
		expect(pages.exact(0)).toBe(first)
		expect(first.text).toBe('A b')
		expect(pages.folded(0).text).toBe('a b')
		expect(pages.exact(5).text).toBe('')
	})
})
