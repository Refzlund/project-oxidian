import { describe, expect, test } from 'bun:test'
import { approximateMatch, findQuote, pageShift, type Refound } from './anchor'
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

const words = 'energy is conserved in every closed system we have measured the force mass acceleration momentum light wave particle field charge'.split(' ')

/** A page of random words with line breaks, the way PDF.js gives text. */
function randomPage(random: () => number, length = 120): string {
	const out: string[] = []
	for (let i = 0; i < length; i++) out.push(words[Math.floor(random() * words.length)] + (random() < 0.1 ? '\n' : ' '))
	return out.join('')
}

const cleaned = (text: string) => normalizeText(text).text

describe('exact matches', () => {
	const pages = ['Intro page.', 'Energy is conserved in every closed system we have measured.', 'Other words.']

	test('on its own page, with the range in the original text', () => {
		const match = findQuote({ exact: 'conserved in every', prefix: 'Energy is ', suffix: ' closed' }, pages, 2)
		expect(match).toEqual({ page: 2, start: 10, end: 28, fuzzy: false, errors: 0, context: 1 })
		expect(pages[1].slice(match!.start, match!.end)).toBe('conserved in every')
	})

	test('through re-typesetting: line breaks, hyphenation, ligatures and spacing', () => {
		const retypeset = ['Intro.', 'Energy is con-\nserved in  every closed sys-\ntem we have measured.']
		const match = findQuote({ exact: 'conserved in every closed system', prefix: 'Energy is', suffix: 'we have' }, retypeset, 2)
		expect(match?.fuzzy).toBe(false)
		expect(retypeset[1].slice(match!.start, match!.end)).toBe('con-\nserved in  every closed sys-\ntem')
		expect(findQuote({ exact: 'find the field', prefix: '', suffix: '' }, ['We ﬁnd the ﬁeld here.'], 1)).toMatchObject({ start: 3, end: 15 })
	})

	test('context picks the right occurrence on a page', () => {
		const text = 'the field is strong. Later, the field is weak.'
		const match = findQuote({ exact: 'the field is', prefix: 'Later,', suffix: 'weak.' }, [text], 1)
		expect(match?.start).toBe(28)
	})

	test('its own page first, then near pages, then anywhere', () => {
		const quote = { exact: 'momentum', prefix: '', suffix: '' }
		const doc = ['momentum', 'x', 'x', 'x', 'x', 'x', 'momentum', 'x', 'momentum', 'x']
		expect(findQuote(quote, doc, 7)?.page).toBe(7)
		expect(findQuote(quote, doc, 8)?.page).toBe(7)
		expect(findQuote(quote, doc, 10)?.page).toBe(9)
		expect(findQuote(quote, doc, 4)?.page).toBe(1)
	})

	test('a far page whose context matches beats its own page where the context is gone', () => {
		const quote = { exact: 'the result', prefix: 'Finally we state', suffix: 'of the paper.' }
		const doc = ['Unrelated: the result was nothing.', 'x', 'x', 'x', 'x', 'Finally we state the result of the paper.']
		expect(findQuote(quote, doc, 1)?.page).toBe(6)
	})

	test('a slightly changed passage on its own page beats the same words far away in another context', () => {
		const doc = Array.from({ length: 10 }, () => 'filler')
		doc[2] = 'We find that the result holds for every sample.'
		doc[8] = 'Section 4 compares the results of other groups.'
		const quote = { exact: 'the results', prefix: 'We find that ', suffix: ' hold for every sample.' }
		expect(findQuote(quote, doc, 3)).toMatchObject({ page: 3, fuzzy: true })
		// With nothing near, the far match is taken, but flagged: its context no longer fits.
		doc[2] = 'filler'
		const far = findQuote(quote, doc, 3)
		expect(far).toMatchObject({ page: 9, fuzzy: true, errors: 0 })
		expect(far!.context).toBeLessThan(0.5)
		// It never decides a page shift: alone it gives none (it would move every drawing 6 pages), and beside
		// matches that fit it is outvoted by nothing, it simply doesn't count.
		expect(far).toMatchObject({ context: 0 })
		expect(pageShift([{ page: 3, match: far }])).toBeNull()
		expect(pageShift([{ page: 3, match: far }, { page: 5, match: { page: 5, start: 0, end: 1, fuzzy: false, errors: 0, context: 1 } }])).toBe(0)
	})

	test('an exact match on its own page whose context changed stays and is not flagged; on a near page it is', () => {
		const quote = { exact: 'conserved quantity', prefix: 'Energy is a ', suffix: ' in physics.' }
		expect(findQuote(quote, ['x', 'Momentum is a conserved quantity too.'], 2)).toMatchObject({ page: 2, fuzzy: false })
		expect(findQuote(quote, ['x', 'Momentum is a conserved quantity too.'], 1)).toMatchObject({ page: 2, fuzzy: true })
	})

	test('nothing to find', () => {
		expect(findQuote({ exact: 'absent', prefix: '', suffix: '' }, ['a', 'b'], 1)).toBeNull()
		expect(findQuote({ exact: '   ', prefix: '', suffix: '' }, ['a'], 1)).toBeNull()
		expect(findQuote({ exact: 'a', prefix: '', suffix: '' }, [], 1)).toBeNull()
	})

	test('a page number outside the document starts from the nearest page', () => {
		expect(findQuote({ exact: 'needle', prefix: '', suffix: '' }, ['x', 'needle'], 40)?.page).toBe(2)
	})
})

describe('approximate matches', () => {
	test('a few changed letters: found, and flagged', () => {
		const doc = ['Energy is conserved in evry closed systen we have measured.']
		const match = findQuote({ exact: 'conserved in every closed system', prefix: '', suffix: '' }, doc, 1)
		expect(match?.fuzzy).toBe(true)
		expect(match?.errors).toBe(2)
		expect(doc[0].slice(match!.start, match!.end)).toBe('conserved in evry closed systen')
	})

	test('a case change is an approximate match with no edits; too many changes are not a match', () => {
		expect(findQuote({ exact: 'Conserved In Every', prefix: '', suffix: '' }, ['conserved in every'], 1)).toMatchObject({ fuzzy: true, errors: 0 })
		expect(findQuote({ exact: 'conserved in every closed system', prefix: '', suffix: '' }, ['completely different words on this page'], 1)).toBeNull()
		// Short quotes are never matched approximately.
		expect(findQuote({ exact: 'force', prefix: '', suffix: '' }, ['forte'], 1)).toBeNull()
	})

	test('far pages are searched around exact seeds', () => {
		const target = 'the momentum of a closed system stays the same whatever happens inside it'
		const doc = Array.from({ length: 30 }, (_, i) => (i === 25 ? `Words. ${target.replace('whatever', 'whatevr')} more.` : 'filler text without it'))
		const match = findQuote({ exact: target, prefix: '', suffix: '' }, doc, 1)
		expect(match).toMatchObject({ page: 26, fuzzy: true, errors: 1 })
	})

	test('property: a short quote with two changed letters is found on a far page', () => {
		const random = seeded(61)
		for (let round = 0; round < 60; round++) {
			const doc = Array.from({ length: 12 }, () => 'zz qq xx '.repeat(40))
			doc[9] = randomPage(random)
			const start = Math.floor(random() * (doc[9].length - 60))
			const original = doc[9].slice(start, start + 24 + Math.floor(random() * 16))
			const chars = [...original]
			// Exactly two letters changed, at two different places.
			const letters = chars.map((c, i) => (/[a-z]/.test(c) ? i : -1)).filter((i) => i >= 0)
			const first = letters.splice(Math.floor(random() * letters.length), 1)[0]
			const second = letters[Math.floor(random() * letters.length)]
			for (const at of [first, second]) chars[at] = chars[at] === 'q' ? 'z' : 'q'
			if (cleaned(chars.join('')).length < 24) continue
			// Its own page is far from page 10, so only the seeded far search can find it.
			const match = findQuote({ exact: chars.join(''), prefix: '', suffix: '' }, doc, 1)
			expect(match).toMatchObject({ page: 10, fuzzy: true })
		}
	})

	test('a long quote missing from a long PDF gives up in bounded time', () => {
		const random = seeded(51)
		const vocabulary = Array.from({ length: 200 }, (_, i) => 'w' + (i * 7919).toString(36).slice(0, 2 + (i % 5)))
		const pages = preparePages(Array.from({ length: 1000 }, () => Array.from({ length: 400 }, () => vocabulary[Math.floor(random() * 200)]).join(' ')))
		for (let i = 0; i < 1000; i++) pages.exact(i), pages.folded(i)
		let quote = ''
		while (quote.length < 1500) quote += vocabulary[Math.floor(random() * 200)] + ' '
		// Timed against a reference scan of the same pages, best of three, so a busy machine slows both
		// alike. A wall-clock limit failed under load: on 2026-12-13 this took 4 s while other test
		// runs shared the machine. The work budget (`maxWork`) is what bounds it.
		let best = Infinity
		for (let round = 0; round < 3; round++) {
			let started = performance.now()
			let hits = 0
			for (let k = 0; k < 20; k++) for (let i = 0; i < 1000; i++) if (pages.folded(i).text.includes(quote.slice(k * 8, k * 8 + 24))) hits++
			const reference = Math.max(performance.now() - started, 1)
			started = performance.now()
			expect(findQuote({ exact: quote, prefix: '', suffix: '' }, pages, 500)).toBeNull()
			best = Math.min(best, (performance.now() - started) / reference)
			expect(hits).toBe(0)
		}
		expect(best).toBeLessThan(40)
	})

	test('approximate matching stops at its work budget and places nothing it hasn’t found', () => {
		const pages = ['nothing here at all', 'a closed systen of energy and other words', 'more words']
		const quote = { exact: 'a closed system of energy', prefix: '', suffix: '' }
		// Within budget it finds the near miss on page 2, flagged fuzzy.
		expect(findQuote(quote, pages, 1)).toMatchObject({ page: 2, fuzzy: true })
		// With no budget nothing is searched approximately, so nothing is placed.
		expect(findQuote(quote, pages, 1, { maxWork: 0 })).toBeNull()
	})

	test('property: a quote with a few changed letters is found where it is', () => {
		const random = seeded(31)
		for (let round = 0; round < 120; round++) {
			const doc = Array.from({ length: 8 }, () => randomPage(random))
			const index = Math.floor(random() * doc.length)
			const page = doc[index]
			const start = Math.floor(random() * (page.length - 80))
			const original = page.slice(start, start + 40 + Math.floor(random() * 40))
			// Change two letters of the quote, as an OCR or a new edition might.
			const chars = [...original]
			for (let n = 0; n < 2; n++) {
				const at = Math.floor(random() * chars.length)
				if (/[a-z]/.test(chars[at])) chars[at] = chars[at] === 'q' ? 'z' : 'q'
			}
			const match = findQuote({ exact: chars.join(''), prefix: '', suffix: '' }, doc, index + 1)
			expect(match).not.toBeNull()
			expect(match!.errors).toBeLessThanOrEqual(2)
			// On its page, over where the words really are.
			expect(match!.page).toBe(index + 1)
			const end = start + original.length
			expect(match!.start < end && match!.end > start).toBe(true)
			expect(Math.abs(match!.start - start)).toBeLessThanOrEqual(3)
			expect(Math.abs(match!.end - end)).toBeLessThanOrEqual(3)
		}
	})
})

describe('approximateMatch', () => {
	/** Plain edit distance, the textbook way. */
	function distance(a: string, b: string): number {
		const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
		for (let i = 1; i <= a.length; i++) {
			for (let j = 1; j <= b.length; j++) rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
		}
		return rows[a.length][b.length]
	}

	test('the example', () => {
		expect(approximateMatch('system', 'a closed systen here', 2)).toEqual({ start: 9, end: 15, errors: 1 })
		expect(approximateMatch('', 'text', 2)).toBeNull()
	})

	test('property: agrees with trying every stretch of the text', () => {
		const random = seeded(41)
		for (let round = 0; round < 3000; round++) {
			const alphabet = 'abc'
			const word = (n: number) => Array.from({ length: n }, () => alphabet[Math.floor(random() * alphabet.length)]).join('')
			const pattern = word(1 + Math.floor(random() * 6))
			const text = word(Math.floor(random() * 14))
			const k = Math.floor(random() * 4)
			let fewest = pattern.length
			for (let i = 0; i <= text.length; i++) for (let j = i; j <= text.length; j++) fewest = Math.min(fewest, distance(pattern, text.slice(i, j)))
			const match = approximateMatch(pattern, text, k)
			// Deleting the whole pattern is no match.
			if (fewest > k || fewest >= pattern.length) {
				expect(match).toBeNull()
				continue
			}
			expect(match?.errors).toBe(fewest)
			// And the stretch it names really is that close.
			expect(distance(pattern, text.slice(match!.start, match!.end))).toBe(fewest)
		}
	})
})

describe('property: exact quotes are found where they are', () => {
	test('random pages, random quotes, pages inserted in front', () => {
		const random = seeded(19)
		for (let round = 0; round < 200; round++) {
			const doc = Array.from({ length: 10 }, () => randomPage(random))
			const index = Math.floor(random() * doc.length)
			const page = doc[index]
			const start = 20 + Math.floor(random() * (page.length - 120))
			const end = start + 20 + Math.floor(random() * 60)
			const quote = { exact: page.slice(start, end), prefix: page.slice(start - 20, start), suffix: page.slice(end, end + 20) }
			// A new edition: one or two pages inserted at the front.
			const inserted = 1 + Math.floor(random() * 2)
			const edition = [...Array.from({ length: inserted }, () => randomPage(random)), ...doc]
			const match = findQuote(quote, preparePages(edition), index + 1)
			expect(match?.fuzzy).toBe(false)
			expect(cleaned(edition[match!.page - 1].slice(match!.start, match!.end))).toBe(cleaned(quote.exact))
		}
	})
})

describe('pageShift', () => {
	const at = (page: number, found: number | null, fuzzy = false): Refound => ({ page, match: found === null ? null : { page: found, start: 0, end: 1, fuzzy, errors: fuzzy ? 1 : 0, context: 1 } })

	test('a page inserted at the front moves everything by one', () => {
		const doc = ['A page about energy conservation.', 'Momentum is conserved too.', 'Light is a wave.']
		const edition = ['A new preface.', ...doc]
		const results: Refound[] = [
			{ page: 1, match: findQuote({ exact: 'energy conservation', prefix: '', suffix: '' }, edition, 1) },
			{ page: 3, match: findQuote({ exact: 'Light is a wave', prefix: '', suffix: '' }, edition, 3) }
		]
		expect(pageShift(results)).toBe(1)
	})

	test('only matches whose context fits decide', () => {
		const weak = (page: number, found: number, context: number): Refound => ({ page, match: { page: found, start: 0, end: 1, fuzzy: true, errors: 0, context } })
		expect(pageShift([weak(3, 9, 0.2)])).toBeNull()
		expect(pageShift([weak(3, 9, 0.49), at(1, 2)])).toBe(1)
		expect(pageShift([weak(3, 4, 0.5)])).toBe(1)
	})

	test('disagreeing, missing and approximate results', () => {
		expect(pageShift([at(1, 2), at(5, 5)])).toBeNull()
		expect(pageShift([at(1, null), at(3, 2)])).toBe(-1)
		expect(pageShift([at(1, null)])).toBeNull()
		expect(pageShift([])).toBeNull()
		// Exact matches decide; an approximate outlier doesn't spoil them.
		expect(pageShift([at(1, 2), at(3, 4), at(6, 9, true)])).toBe(1)
		// With only approximate matches, they decide.
		expect(pageShift([at(1, 3, true), at(2, 4, true)])).toBe(2)
	})
})
