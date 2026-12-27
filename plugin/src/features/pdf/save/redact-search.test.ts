import { describe, expect, test } from 'bun:test'
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib'
import { asWritten } from '../core/companion'
import type { Annotation, RedactionAnnotation, UserRect } from '../core/types'
import { spreadRects, type PageText } from '../render/page-text'
import { pageTextsOf } from '../write/pdfjs-in-tests'
import { redactionsFromMatches } from '../write/redaction-marks'
import { changeMarks } from '../view/mark-history'
import { countsByPage, marksFor, matchLimit, pagesShowing, previewLine, searchPages, unmarkedWords, withMarks } from './redact-search'

const texts = ['Jane Doe wrote to\nJANE DOE.', 'Nothing here', 'Account 1234-5678, jane doe']

describe('searching', () => {
	test('words are found as Find finds them: without case, across a line break', () => {
		expect(searchPages(texts, { query: 'jane doe', mode: 'words', ignoreCase: false }).matches.map((m) => m.page)).toEqual([1, 1, 3])
		expect(searchPages(texts, { query: 'wrote to JANE', mode: 'words', ignoreCase: false }).matches).toHaveLength(1)
	})

	test('a pattern, with or without case', () => {
		expect(searchPages(texts, { query: '\\d{4}-\\d{4}', mode: 'pattern', ignoreCase: false }).matches).toEqual([{ page: 3, start: 8, end: 17 }])
		expect(searchPages(texts, { query: 'jane', mode: 'pattern', ignoreCase: false }).matches).toHaveLength(1)
		expect(searchPages(texts, { query: 'jane', mode: 'pattern', ignoreCase: true }).matches).toHaveLength(3)
	})

	test('a pattern that can’t be read says why, in words; a blank query finds nothing', () => {
		expect(searchPages(texts, { query: '(a)\\1', mode: 'pattern', ignoreCase: false })).toEqual({ matches: [], error: expect.stringContaining('aren\'t supported') })
		expect(searchPages(texts, { query: '  ', mode: 'pattern', ignoreCase: false })).toEqual({ matches: [] })
	})

	test('too many matches stop at the limit and say so; a costly pattern stops at its budget', () => {
		const many = searchPages(['a '.repeat(matchLimit + 10)], { query: 'a', mode: 'words', ignoreCase: false })
		expect([many.matches.length, many.stopped]).toEqual([matchLimit, 'limit'])
		expect(searchPages(['a'.repeat(3000)], { query: '(a|aa)*b', mode: 'pattern', ignoreCase: false }, 1000).stopped).toBe('budget')
	})
})

test('the preview counts matches by page', () => {
	const matches = [
		{ page: 3, start: 0, end: 1 },
		{ page: 1, start: 0, end: 1 },
		{ page: 3, start: 2, end: 3 }
	]
	expect(countsByPage(matches)).toEqual([
		{ page: 1, count: 1 },
		{ page: 3, count: 2 }
	])
	expect(previewLine(matches)).toBe('3 matches on 2 pages: page 1 (1), page 3 (2)')
	expect(previewLine([matches[0]])).toBe('1 match on 1 page: page 3 (1)')
	expect(previewLine([])).toBe('No matches')
})

test('marks cover their matches, and the same search twice adds nothing', async () => {
	const page: PageText = { text: 'Secret 1234\n', runs: [{ start: 0, end: 11, item: { str: 'Secret 1234', dir: 'ltr', width: 110, height: 10, transform: [10, 0, 0, 10, 100, 700], fontName: 'F1', hasEOL: true } }] }
	const match = { page: 1, start: 7, end: 11 }
	let n = 0
	const options = { map: 2, newId: () => `r${++n}` }
	const first = withMarks([], await marksFor([match], [page], null, options)).annotations
	expect(first).toMatchObject([{ id: 'r1', type: 'redaction', page: 1, map: 2, text: '1234' }])
	expect(withMarks(first, await marksFor([match], [page], null, options))).toEqual({ annotations: first, added: 0, moved: 0, dropped: 0 })
	// A match on a page whose text isn't here is skipped, not guessed.
	expect(await marksFor([{ page: 2, start: 0, end: 1 }], [page], null, options)).toEqual([])
	// (Its letters placed, a match is as wide as they are; on a text read anew since the search, it's where it was found.)
	const edges = [0, 9, 14, 19, 23, 28, 31, 34, 41, 48, 55, 110]
	const texts = (text: string) => ({ pages: async () => [page], placed: async () => ({ ...page, text, runs: [{ ...page.runs[0], edges }] }) })
	const across = async (text: string) => (await marksFor([match], [page], texts(text), { ...options, pad: 0 }))[0].mark.rects.map(([l, , r]) => [l, r])
	expect(await across(page.text)).toEqual([[134, 210]])
	expect(await across('Other words\n')).toEqual([[100, 210]])
})

describe('the letters of what is marked', () => {
	/** Lines at 12 points, a page each, as the view reads them. */
	const read = async (...lines: string[]) => {
		const pdf = await PDFDocument.create()
		const font = await pdf.embedFont(StandardFonts.TimesRoman)
		for (const line of lines) pdf.addPage([612, 792]).drawText(line, { x: 72, y: 600, size: 12, font })
		/** Where some words of a line begin and end. */
		const across = (line: string, words: string) => [line.slice(0, line.indexOf(words)), line.slice(0, line.indexOf(words) + words.length)].map((text) => 72 + font.widthOfTextAtSize(text, 12))
		return { texts: await pageTextsOf(await pdf.save()), across }
	}
	const long = 'The following witnesses were heard on Monday morning: Jane Doe, Bill Hill, Jill Little.'
	const marked = (text: string) => ({ id: text, type: 'redaction', page: 9, map: 0, rects: [[0, 0, 1, 1]], text }) as unknown as Annotation

	test('are covered where they’re drawn, however wide the others of their line are', async () => {
		const { texts, across } = await read(long)
		const pages = await texts.pages()
		const [{ mark }] = await marksFor(searchPages(pages.map((page) => page.text), { query: 'jane doe', mode: 'words', ignoreCase: true }).matches, pages, texts, { map: 0, newId: () => 'n' })
		const [from, to] = across(long, 'Jane Doe')
		expect(mark.rects).toHaveLength(1)
		// (A mark reaches a little past its words.)
		for (const [edge, letter] of [[mark.rects[0][0], from], [mark.rects[0][2], to]]) expect(Math.abs(edge - letter)).toBeLessThan(4)
		expect(mark.rects[0][0]).toBeLessThan(from)
		expect(mark.rects[0][2]).toBeGreaterThan(to)
	})

	test('a text read anew since it was searched: the match is where it was found', async () => {
		const { texts } = await read(long)
		const pages = await texts.pages()
		const other = { pages: () => texts.pages(), placed: async () => ({ text: 'Other words', runs: [] }) }
		expect(await marksFor([{ page: 1, start: 0, end: 3 }], pages, other, { map: 0, newId: () => 'n' })).toMatchObject([{ mark: { text: 'The' } }])
	})

	test('marked words are found on every page, but where all their letters are under an area', async () => {
		const { texts, across } = await read(long, 'Dear Jane Doe,', 'Jane')
		const found = async (areas: Parameters<typeof unmarkedWords>[2], ...words: string[]) => (await unmarkedWords(texts, words.map(marked), areas)).map(({ page, text }) => [page, text])
		expect(await found([], 'Jane Doe')).toEqual([[1, 'Jane Doe'], [2, 'Jane Doe']])
		const [from, to] = across(long, 'Jane Doe')
		expect(await found([{ page: 1, rect: [from, 595, to, 612] }], 'Jane Doe')).toEqual([[2, 'Jane Doe']])
		expect(await found([{ page: 1, rect: [from, 595, to - 14, 612] }], 'Jane Doe')).toEqual([[1, 'Jane Doe'], [2, 'Jane Doe']])
		// (A part of what is found already isn't a place of its own.)
		expect(await found([], 'Jane Doe', 'Doe')).toEqual([[1, 'Jane Doe'], [2, 'Jane Doe']])
	})

	test('marks a search made earlier, spread evenly over their line, are moved onto them; all others stay', async () => {
		const { texts } = await read('Jane Doe: a will, if it is still filled in, of Jane Doe')
		const pages = await texts.pages()
		let n = 0
		const search = async () => marksFor(searchPages(pages.map((page) => page.text), { query: 'jane doe', mode: 'words', ignoreCase: true }).matches, pages, texts, { map: 0, newId: () => `new${++n}`, color: '#000000' })
		const made = await search()
		expect(made).toHaveLength(2)
		/** The second match's mark as it was made earlier, as the note holds it. */
		const earlier = (more: object = {}) => asWritten({ ...made[1].mark, id: 'old', rects: made[1].spread!, color: '#b22222', label: 'Name', ...more } as Annotation) as RedactionAnnotation
		expect(earlier().rects).not.toEqual(made[1].mark.rects)

		const first = withMarks([earlier()], made)
		expect(first).toEqual({ annotations: [{ ...earlier(), rects: made[1].mark.rects }, made[0].mark], added: 1, moved: 1, dropped: 0 })
		const held = first.annotations.map(asWritten)
		expect(withMarks(held, await search())).toEqual({ annotations: held, added: 0, moved: 0, dropped: 0 })
		// (Where the search was made again since, the earlier one goes: the words have their mark.)
		expect(withMarks([earlier(), ...held], made)).toEqual({ annotations: held, added: 0, moved: 0, dropped: 1 })
		// (Letters all as wide as each other: it is where it was made earlier.)
		expect(withMarks(held, made.map(({ mark }) => ({ mark, spread: mark.rects })))).toEqual({ annotations: held, added: 0, moved: 0, dropped: 0 })
		// (Of two in one place, the one on top is seen, and stays.)
		expect(withMarks([earlier(), earlier({ id: 'top', color: '#0000ff' })], made)).toEqual({ annotations: [{ ...earlier({ id: 'top', color: '#0000ff' }), rects: made[1].mark.rects }, made[0].mark], added: 1, moved: 1, dropped: 1 })

		const [[l, b, r, t]] = earlier().rects
		for (const other of [{ rects: [[l + 0.02, b, r, t]] }, { text: 'Jane' }, { text: undefined }, { page: 2 }, { map: 1 }, { unplaced: true }, { type: 'cover' }]) {
			const own = earlier(other)
			expect([other, withMarks([own], made)]).toEqual([other, { annotations: [own, made[0].mark, made[1].mark], added: 2, moved: 0, dropped: 0 }])
		}
	})

	test('every match has a mark after a search, also where its earlier place is that of another', async () => {
		/** Marks by where they begin and, for each match, where it begins and began earlier. */
		const after = (marks: number[], matches: [now: number, before: number][]) => {
			const mark = (x: number, id: string) => ({ id, type: 'redaction', page: 1, map: 0, text: '5名', rects: [[x, 0, x + 20, 12]] }) as RedactionAnnotation
			const { annotations, ...counts } = withMarks(marks.map((x, i) => mark(x, `old${i}`)), matches.map(([now, before], i) => ({ mark: mark(now, `new${i}`), spread: mark(before, '').rects })))
			return [annotations.map((a) => (a as RedactionAnnotation).rects[0][0]).sort((a, b) => a - b), Object.values(counts)]
		}
		const line: [number, number][] = [[87.5, 112.5], [112.5, 135]]
		expect(after([], line)).toEqual([[87.5, 112.5], [2, 0, 0]])
		expect(after([87.5, 112.5], line)).toEqual([[87.5, 112.5], [0, 0, 0]])
		expect(after([112.5, 135], line)).toEqual([[87.5, 112.5], [1, 0, 1]])
		expect(after([112.5], line)).toEqual([[87.5, 112.5], [1, 0, 0]])
		// (Two that were in one place earlier.)
		expect(after([50], [[10, 50], [30, 50]])).toEqual([[10, 30], [1, 1, 0]])
	})

	test('one step takes back all a search did with marks, and does it again', async () => {
		const { texts } = await read('Jane Doe: a will, if it is still filled in, of Jane Doe', 'Jane Doe: a will, if it is still filled in, of Jane Doe')
		const pages = await texts.pages()
		let n = 0
		const made = await marksFor(searchPages(pages.map((page) => page.text), { query: 'jane doe', mode: 'words', ignoreCase: true }).matches, pages, texts, { map: 0, newId: () => `new${++n}` })
		const earlier = (at: number, id: string) => asWritten({ ...made[at].mark, id, rects: made[at].spread!, label: 'Name' } as Annotation)
		// (One to move, one to take away beside its newer one, and two matches without any.)
		const before = [earlier(0, 'a'), marked('own'), earlier(3, 'b'), asWritten(made[3].mark)]
		const store = { companion: { annotations: before }, change: (edit: (c: never) => never) => ((store.companion = edit(store.companion as never)), true) }
		const steps: { undo(): unknown; redo(): unknown }[] = []
		expect(withMarks(before, made)).toMatchObject({ added: 2, moved: 1, dropped: 1 })
		changeMarks(() => store as never, { recordStep: (step: never) => void steps.push(step) } as never, (c) => ({ ...c, annotations: withMarks(c.annotations, made).annotations }))
		const after = store.companion.annotations
		expect(after.map(({ id }) => id)).toEqual(['a', 'own', ...[3, 1, 2].map((at) => made[at].mark.id)])
		expect(steps).toHaveLength(1)
		await steps[0].undo()
		expect(store.companion.annotations).toEqual(before)
		await steps[0].redo()
		expect(store.companion.annotations).toEqual(after)
	})

	test('a mark made earlier that covers other letters too stays where it is, beside the new one', async () => {
		const { texts } = await read('WWW MEMORANDUM: PIN 4711 to Jane Doe; Eli Hill will fill it in still, if ill')
		const pages = await texts.pages()
		const { matches } = searchPages(pages.map((page) => page.text), { query: 'jane doe', mode: 'words', ignoreCase: true })
		const [{ start, end }] = matches
		const made = await marksFor(matches, pages, texts, { map: 0, newId: () => 'new' })
		const rects = spreadRects(pages[0], await texts.placed(1), start, end)!
		const own = asWritten({ ...redactionsFromMatches([{ page: 1, rects, text: made[0].mark.text! }], { map: 0, newId: () => 'old' })[0] })
		expect(made).toMatchObject([{ spread: null }])
		expect(withMarks([own], made)).toEqual({ annotations: [own, made[0].mark], added: 1, moved: 0, dropped: 0 })
	})

	test('one that reaches only into a gap is moved, but not off a line there whose letters nobody can place', async () => {
		const item = { str: 'Jane Doe  WW', dir: 'ltr', width: 100, height: 10, transform: [10, 0, 0, 10, 100, 700], fontName: 'f', hasEOL: true }
		const run = { start: 0, end: 12, item }
		const searched = { text: 'Jane Doe  WW\n', runs: [run] } as unknown as PageText
		/** Whether the match's mark is one to move, with other runs on the page. */
		const moves = async (...others: object[]) => {
			const placed = { ...searched, runs: [{ ...run, edges: [0, 5, 10, 15, 20, 25, 30, 35, 40, 60, 80, 90, 100] }, ...others] } as unknown as PageText
			const [{ spread }] = await marksFor([{ page: 1, start: 0, end: 8 }], [searched], { pages: async () => [searched], placed: async () => placed }, { map: 0, newId: () => 'n' })
			return spread
		}
		const beside = (x: number) => ({ start: 20, end: 21, item: { ...item, str: 'I', width: 4, transform: [10, 0, 0, 10, x, 700] } })
		const [[, , end]] = (await moves())!
		expect(await moves(beside(150))).toBeNull()
		expect(await moves({ ...beside(150), edges: [0, 4] })).toBeNull()
		expect(await moves(beside(120), beside(175))).not.toBeNull()
		// (A sliver of a letter counts, but for rounding.)
		expect(await moves({ ...beside(end - 0.1), edges: [0, 4] })).toBeNull()
		expect(await moves({ ...beside(end - 0.01), edges: [0, 4] })).not.toBeNull()
		// (A gap within the words that is a run of its own has no letters to place.)
		expect(await moves({ ...beside(120), start: 4, end: 5, item: { ...beside(120).item, str: ' ' } })).not.toBeNull()
	})

	test('where the letters can’t be told apart, marks stay beside the new ones: some may have been made by hand', async () => {
		const search = async (texts: Parameters<typeof marksFor>[2] & {}) => {
			const pages = await texts.pages()
			return marksFor(searchPages(pages.map((page) => page.text), { query: 'jane doe', mode: 'words', ignoreCase: true }).matches, pages, texts, { map: 0, newId: () => 'n' })
		}
		const { texts } = await read(long)
		expect(await search({ pages: () => texts.pages(), placed: async () => (await texts.pages())[0] })).toMatchObject([{ spread: null }])
		// (A page whose letters are placed, but not those of this line: one at an angle.)
		const placed = async () => ({ ...(await texts.placed(1)), runs: (await texts.pages())[0].runs })
		expect(await search({ pages: () => texts.pages(), placed })).toMatchObject([{ spread: null }])
	})

	test('words too short to compare are marked by their place alone', async () => {
		const { texts } = await read(long)
		expect(await unmarkedWords(texts, [marked('M'), marked('an')], [])).toEqual([])
	})
})

test('a moved part shows words on the page it is on now, and the page it is from has them too', () => {
	const piece = () => ({ id: 'p', type: 'piece', page: 2, map: 0, x: 72, y: 400, w: 100, h: 24, from: { page: 1, map: 0, rect: [70, 592, 170, 616] } }) as never
	const words = { page: 1, rects: [[74, 597, 124, 611] as UserRect], text: 'Jane Doe' }
	expect(pagesShowing([words, { ...words, page: 4, rects: [] }], [])).toEqual([1, 4])
	expect(pagesShowing([words], [piece()])).toEqual([1, 2])
	expect(pagesShowing([{ ...words, rects: [[74, 297, 124, 311]] }], [piece()])).toEqual([1])
	expect(pagesShowing([{ ...words, page: 3 }], [piece()])).toEqual([3])
})
