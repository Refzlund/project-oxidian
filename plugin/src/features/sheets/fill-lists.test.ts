import { describe, expect, test } from 'bun:test'
import { listSeries, type ListOptions } from './fill-lists'
import { nameKey, nameLanguages, nameLists } from './fill-names'

/** The next `count` words a list series writes after its sources, or null when the texts are no list. */
function next(texts: string[], count = 3, options: ListOptions = {}): string[] | null {
	const series = listSeries(texts, options)
	return series && Array.from({ length: count }, (_, i) => series(texts.length + i))
}

describe('the names read from Intl', () => {
	test('every language gives its twelve months and seven weekdays, full and short', () => {
		const lists = nameLists()
		// Pinned so a language whose Intl data goes missing fails by name rather than silently filling nothing.
		expect(new Set(lists.map((list) => list.language))).toEqual(new Set(nameLanguages))
		expect(nameLanguages).toHaveLength(11)
		for (const language of nameLanguages) {
			for (const kind of ['month', 'weekday'] as const) {
				const mine = lists.filter((list) => list.language === language && list.kind === kind)
				expect(mine.some((list) => list.width === 'long')).toBe(true)
				expect(mine.some((list) => list.width === 'short')).toBe(true)
				for (const list of mine) expect(list.words).toHaveLength(kind === 'month' ? 12 : 7)
			}
		}
	})

	test('no list holds digits or a trailing dot (Finnish short months in a date are `1.`–`12.`)', () => {
		for (const list of nameLists()) {
			for (const word of list.words) {
				expect(word).not.toMatch(/\d/)
				expect(word.endsWith('.')).toBe(false)
			}
		}
	})

	test('known names in each language, as the device writes them', () => {
		const has = (language: string, word: string) => nameLists().some((list) => list.language === language && list.words.some((w) => nameKey(w) === nameKey(word)))
		const samples: [string, string[]][] = [
			['en', ['January', 'Jan', 'Monday', 'Mon']],
			['da', ['januar', 'marts', 'jan.', 'mandag', 'man.']],
			['nb', ['januar', 'mars', 'desember', 'mandag']],
			['sv', ['januari', 'augusti', 'måndag', 'mån']],
			['de', ['Januar', 'März', 'Jan.', 'Montag', 'Mo']],
			['fr', ['janvier', 'février', 'janv.', 'lundi', 'lun.']],
			['es', ['enero', 'ene', 'lunes', 'miércoles']],
			['it', ['gennaio', 'gen', 'lunedì']],
			['nl', ['januari', 'mrt', 'maandag', 'ma']],
			['pt', ['janeiro', 'março', 'segunda-feira', 'seg.']],
			['fi', ['tammikuu', 'tammi', 'maanantai', 'ma']]
		]
		for (const [language, words] of samples) for (const word of words) expect([language, word, has(language, word)]).toEqual([language, word, true])
	})

	test('every language’s full month and weekday names continue and wrap from any of them', () => {
		for (const list of nameLists().filter((l) => l.width === 'long')) {
			const preferred = { languages: [list.language] }
			const last = list.words.length - 1
			expect(next([list.words[last]], 2, preferred)).toEqual([list.words[0], list.words[1]])
		}
	})
})

describe('month names', () => {
	test('full and short names continue and wrap (Dec → Jan)', () => {
		expect(next(['Jan'])).toEqual(['Feb', 'Mar', 'Apr'])
		expect(next(['Nov'])).toEqual(['Dec', 'Jan', 'Feb'])
		expect(next(['October'])).toEqual(['November', 'December', 'January'])
	})

	test('the case is kept: JAN, Jan, jan', () => {
		expect(next(['JAN'])).toEqual(['FEB', 'MAR', 'APR'])
		expect(next(['jan'])).toEqual(['feb', 'mar', 'apr'])
		expect(next(['DECEMBER'], 1)).toEqual(['JANUARY'])
		// German nouns are capitalised; typed small they stay small.
		expect(next(['märz'], 1)).toEqual(['april'])
		// Danish months are small; typed capitalised they stay capitalised.
		expect(next(['Marts'], 1)).toEqual(['April'])
	})

	test('the dot is kept, but only on abbreviations: Danish `maj` is a whole word', () => {
		expect(next(['jan.'], 5)).toEqual(['feb.', 'mar.', 'apr.', 'maj', 'jun.'])
		expect(next(['Jan'], 4)).toEqual(['Feb', 'Mar', 'Apr', 'May'])
	})

	test('a word that is both a full name and a short one reads as full; a second cell settles it', () => {
		expect(next(['May'], 2)).toEqual(['June', 'July'])
		expect(next(['May', 'Jun'], 2)).toEqual(['Jul', 'Aug'])
	})

	test('a word several languages share still makes a series; more cells pick the language', () => {
		expect(next(['januar'], 2)).toEqual(['februar', 'marts'])
		expect(next(['februar', 'mars'], 2)).toEqual(['april', 'mai'])
		expect(next(['Januar'], 1, { languages: ['de'] })).toEqual(['Februar'])
		expect(next(['Februar'], 1, { languages: ['de'] })).toEqual(['März'])
	})

	test('French, Spanish, Italian, Dutch, Portuguese, Swedish, Finnish', () => {
		expect(next(['décembre'], 2)).toEqual(['janvier', 'février'])
		expect(next(['janv.'], 1)).toEqual(['févr.'])
		expect(next(['diciembre'], 1)).toEqual(['enero'])
		expect(next(['dicembre'], 1)).toEqual(['gennaio'])
		expect(next(['december', 'januari'], 1)).toEqual(['februari'])
		expect(next(['dezembro'], 1)).toEqual(['janeiro'])
		expect(next(['augusti'], 1)).toEqual(['september'])
		expect(next(['joulukuu'], 1)).toEqual(['tammikuu'])
	})

	test('a month with a year runs on through the years', () => {
		expect(next(['Nov 2026'], 3)).toEqual(['Dec 2026', 'Jan 2027', 'Feb 2027'])
		expect(next(['December-2026'], 1)).toEqual(['January-2027'])
		expect(next(['Jan 2026', 'Apr 2026'], 3)).toEqual(['Jul 2026', 'Oct 2026', 'Jan 2027'])
		expect(listSeries(['Jan 2026'])!(-1)).toBe('Dec 2025')
	})

	test('a year on some cells and not others is no series; nor is a year after a weekday', () => {
		expect(listSeries(['Jan 2026', 'Feb'])).toBeNull()
		expect(listSeries(['Monday 2026'])).toBeNull()
	})

	test('mixed languages in one line are no series; the same month twice is no series', () => {
		expect(listSeries(['January', 'februar'])).toBeNull()
		expect(listSeries(['Jan', 'Jan'])).toBeNull()
		expect(listSeries(['Jan', 'Feb', 'Apr'])).toBeNull()
	})

	test('two months set the step, through the wrap', () => {
		expect(next(['Jan', 'Mar'], 3)).toEqual(['May', 'Jul', 'Sep'])
		expect(next(['Nov', 'Jan'], 2)).toEqual(['Mar', 'May'])
		expect(next(['Mar', 'Jan'], 2)).toEqual(['Nov', 'Sep'])
	})
})

describe('weekday names', () => {
	test('full and short, wrapping Saturday → Sunday', () => {
		expect(next(['Friday'], 3)).toEqual(['Saturday', 'Sunday', 'Monday'])
		expect(next(['Sat'], 2)).toEqual(['Sun', 'Mon'])
		expect(next(['Mon', 'Wed'], 3)).toEqual(['Fri', 'Sun', 'Tue'])
	})

	test('Danish, German, Portuguese, Finnish', () => {
		expect(next(['lørdag'], 2)).toEqual(['søndag', 'mandag'])
		expect(next(['søn.'], 2)).toEqual(['man.', 'tirs.'])
		expect(next(['Sonntag'], 1)).toEqual(['Montag'])
		expect(next(['Segunda-feira'], 1)).toEqual(['Terça-feira'])
		expect(next(['sunnuntai'], 1)).toEqual(['maanantai'])
	})

	test('a lone undotted abbreviation counts on only in a preferred language', () => {
		expect(listSeries(['Mo'])).toBeNull()
		expect(next(['Mo'], 2, { languages: ['de'] })).toEqual(['Di', 'Mi'])
		expect(next(['Mo'], 1, { languages: ['de-DE'] })).toEqual(['Di'])
		expect(listSeries(['ma'])).toBeNull()
		expect(listSeries(['to'])).toBeNull()
		expect(listSeries(['out'])).toBeNull()
		expect(listSeries(['man'])).toBeNull()
		expect(next(['man'], 1, { languages: ['no'] })).toEqual(['tir'])
	})

	test('with a dot, or a second cell, an abbreviation in any language counts on', () => {
		expect(next(['man.'], 1)).toEqual(['tirs.'])
		expect(next(['Mo', 'Di'], 2)).toEqual(['Mi', 'Do'])
		expect(next(['ma', 'di'], 1)).toEqual(['wo'])
	})
})

describe('the user’s own lists', () => {
	const lists = [['Low', 'Medium', 'High'], ['North', 'East', 'South', 'West']]

	test('a matching cell continues its list and wraps', () => {
		expect(next(['Medium'], 3, { lists })).toEqual(['High', 'Low', 'Medium'])
		expect(next(['West'], 2, { lists })).toEqual(['North', 'East'])
	})

	test('matched case-insensitively; a case of the cell’s own is kept, the list’s own case otherwise', () => {
		expect(next(['low'], 2, { lists })).toEqual(['medium', 'high'])
		expect(next(['LOW'], 2, { lists })).toEqual(['MEDIUM', 'HIGH'])
		expect(next([' High '], 1, { lists })).toEqual(['Low'])
		expect(next(['iphone'], 1, { lists: [['iPhone', 'iPad']] })).toEqual(['ipad'])
		expect(next(['iPhone'], 1, { lists: [['iPhone', 'iPad']] })).toEqual(['iPad'])
		// Typed as the list writes it, the list's own case wins over the casing the word happens to have.
		expect(next(['USA'], 1, { lists: [['USA', 'Canada']] })).toEqual(['Canada'])
		expect(next(['usa'], 1, { lists: [['USA', 'Canada']] })).toEqual(['canada'])
	})

	test('two cells set the step', () => {
		expect(next(['North', 'South'], 2, { lists })).toEqual(['North', 'South'])
		expect(listSeries(['Low', 'Low'], { lists })).toBeNull()
	})

	test('no match, no list: a word in no list; a list of one word; empty words', () => {
		expect(listSeries(['Lowest'], { lists })).toBeNull()
		expect(listSeries(['Solo'], { lists: [['Solo']] })).toBeNull()
		expect(next(['a'], 2, { lists: [['a', '', ' ', 'b']] })).toEqual(['b', 'a'])
		expect(listSeries(['Medium'])).toBeNull()
	})

	test('the user’s lists come before built-in names, the first list holding every cell winning', () => {
		expect(next(['Jan'], 2, { lists: [['Jan', 'Kim', 'Ole']] })).toEqual(['Kim', 'Ole'])
		expect(next(['b', 'c'], 1, { lists: [['a', 'b', 'x'], ['a', 'b', 'c', 'd']] })).toEqual(['d'])
	})
})
