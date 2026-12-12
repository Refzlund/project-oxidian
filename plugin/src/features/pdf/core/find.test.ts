import { describe, expect, test } from 'bun:test'
import { findInPages } from './find'
import { normalizeText, preparePages } from './normalize'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

describe('findInPages', () => {
	test('ignores case, joins hyphenated line ends and collapses spaces', () => {
		const pages = ['The Energy is con-\nserved.', 'energy  is conserved', 'nothing here']
		const matches = findInPages(pages, 'ENERGY is conserved')
		expect(matches).toEqual([
			{ page: 1, start: 4, end: 25 },
			{ page: 2, start: 0, end: 20 }
		])
		expect(pages[0].slice(4, 25)).toBe('Energy is con-\nserved')
	})

	test('a match across a line break, and matches that would overlap', () => {
		expect(findInPages(['closed\nsystem'], 'closed system')).toEqual([{ page: 1, start: 0, end: 13 }])
		expect(findInPages(['aaaa'], 'aa')).toEqual([
			{ page: 1, start: 0, end: 2 },
			{ page: 1, start: 2, end: 4 }
		])
	})

	test('blank queries find nothing; the limit holds', () => {
		expect(findInPages(['text'], '   ')).toEqual([])
		expect(findInPages(['a a a a a'], 'a', { limit: 3 })).toHaveLength(3)
		expect(findInPages([], 'a')).toEqual([])
	})

	test('ligatures and soft hyphens in the page', () => {
		expect(findInPages(['the ﬁeld', 'ﬁ\u00adeld'], 'field').map((m) => m.page)).toEqual([1, 2])
	})

	test('property: every match covers text that reads as the query, and every occurrence is found', () => {
		const random = seeded(23)
		const pieces = ['Field', 'field', ' ', '\n', 'force', 'for-\nce', 'ce', 'FORCE', '  ']
		for (let round = 0; round < 300; round++) {
			const pages = Array.from({ length: 3 }, () => Array.from({ length: 12 }, () => pieces[Math.floor(random() * pieces.length)]).join(''))
			const query = ['force', 'field', 'ce fi', 'e'][round % 4]
			const prepared = preparePages(pages)
			const matches = findInPages(prepared, query)
			for (const m of matches) expect(normalizeText(pages[m.page - 1].slice(m.start, m.end), { fold: true }).text).toBe(query)
			// As many as a plain count over the cleaned text finds.
			const count = pages.reduce((sum, page) => sum + (normalizeText(page, { fold: true }).text.split(query).length - 1), 0)
			expect(matches).toHaveLength(count)
		}
	})
})
