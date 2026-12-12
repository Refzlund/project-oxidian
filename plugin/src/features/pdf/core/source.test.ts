import { describe, expect, test } from 'bun:test'
import { defaultSourceTemplate, footnote, footnoteKey, parseQuoteFooter, quoteCallout, quoteText, sourceLabel } from './source'

describe('sourceLabel', () => {
	const physics = { author: 'Halliday', title: 'Physics', page: 3, file: 'Books/Physics.pdf' }

	test('the default format', () => {
		expect(sourceLabel(defaultSourceTemplate, physics)).toBe('Halliday, *Physics*, p. 3')
	})

	test('missing fields drop out with their separator and their words', () => {
		expect(sourceLabel(defaultSourceTemplate, { file: 'Papers/Paper.pdf', page: 3 })).toBe('*Paper*, p. 3')
		expect(sourceLabel(defaultSourceTemplate, { ...physics, page: undefined })).toBe('Halliday, *Physics*')
		expect(sourceLabel(defaultSourceTemplate, { ...physics, author: '  ' })).toBe('*Physics*, p. 3')
		expect(sourceLabel('{title} ({year}), p. {page}', { ...physics })).toBe('Physics, p. 3')
		expect(sourceLabel('{title} ({year}), p. {page}', { ...physics, year: 1960 })).toBe('Physics (1960), p. 3')
		expect(sourceLabel('{author} – {title}', { file: 'X.pdf', title: 'T' })).toBe('T')
	})

	test('values with separators in them stay whole', () => {
		expect(sourceLabel(defaultSourceTemplate, { ...physics, author: 'Halliday, Resnick' })).toBe('Halliday, Resnick, *Physics*, p. 3')
	})

	test('literal text in a template is kept', () => {
		expect(sourceLabel('From {title}', physics)).toBe('From Physics')
		expect(sourceLabel('Source', physics)).toBe('Source')
	})
})

describe('quoteText', () => {
	test('joins lines and hyphenated words, keeps paragraphs', () => {
		expect(quoteText('Energy is con-\nserved in every\nclosed system.\n\nSecond  para.')).toBe('Energy is conserved in every closed system.\n\nSecond para.')
		expect(quoteText('  \r\n ')).toBe('')
	})
})

describe('quoteCallout', () => {
	test("the design's quote", () => {
		expect(quoteCallout('Energy is conserved in every closed system we have measured.', 'Physics.pdf#page=3&selection=12,0,14,30&id=q7', 'Halliday, *Physics*, p. 3')).toBe(
			['> [!quote]', '> Energy is conserved in every closed system we have measured.', '> — [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|Halliday, *Physics*, p. 3]]'].join('\n')
		)
	})

	test('paragraphs stay inside the callout; a label cannot break the link', () => {
		expect(quoteCallout('One.\n\nTwo.', 'P.pdf#page=1', 'a]]b')).toBe('> [!quote]\n> One.\n>\n> Two.\n> — [[P.pdf#page=1|a))b]]')
	})

	test('property: every callout written reads back with its words and its link', () => {
		let seed = 9
		const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
		const pieces = ['Energy', 'is', '— not', '[x]', '*em*', '|', '\n', '\n\n', '> q', '#', 'æ']
		for (let round = 0; round < 500; round++) {
			const text = quoteText(Array.from({ length: 1 + Math.floor(random() * 10) }, () => pieces[Math.floor(random() * pieces.length)]).join(' '))
			if (!text) continue
			const page = 1 + Math.floor(random() * 50)
			const label = sourceLabel(defaultSourceTemplate, { file: 'P.pdf', page, author: random() < 0.5 ? 'A | B' : undefined })
			const parsed = parseQuoteFooter(quoteCallout(text, `P.pdf#page=${page}&id=q${round}`, label).split('\n'))
			expect(parsed?.body.join('\n')).toBe(text)
			expect(parsed?.target).toEqual({ page, id: `q${round}` })
			expect(parsed?.link.alias).toBe(label)
		}
	})

	test('reads back as a quote with a footer', () => {
		const callout = quoteCallout('Line one.\nLine two.', 'Physics.pdf#page=3&id=q7', 'Halliday, p. 3')
		const parsed = parseQuoteFooter(callout.split('\n'))
		expect(parsed).toMatchObject({ type: 'quote', title: '', body: ['Line one.', 'Line two.'], footer: '[[Physics.pdf#page=3&id=q7|Halliday, p. 3]]', target: { page: 3, id: 'q7' } })
		expect(parsed?.link.alias).toBe('Halliday, p. 3')
	})
})

describe('footnotes', () => {
	test('named after the source and page', () => {
		expect(footnoteKey({ author: 'David Halliday', page: 3, file: 'Physics.pdf' })).toBe('halliday-3')
		expect(footnoteKey({ author: 'Halliday, David', page: 3, file: 'Physics.pdf' })).toBe('halliday-3')
		expect(footnoteKey({ title: 'Ældre Søer', page: 12, file: 'x.pdf' })).toBe('ældre-søer-12')
		expect(footnoteKey({ file: 'Papers/Héllo World.pdf' })).toBe('hello-world')
		expect(footnoteKey({ file: '!!!.pdf', page: 1 })).toBe('source-1')
	})

	test("the design's footnote", () => {
		const note = 'As the book puts it, '
		const f = footnote({ text: 'energy is conserved in every closed system we have measured', link: 'Physics.pdf#page=3&selection=12,0,14,30&id=q7', label: 'Halliday, *Physics*, p. 3', key: 'halliday-3' }, note)
		expect(f).toEqual({
			key: 'halliday-3',
			inline: '"energy is conserved in every closed system we have measured"[^halliday-3]',
			definition: '[^halliday-3]: [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|Halliday, *Physics*, p. 3]]'
		})
	})

	test('the same passage quoted twice reuses its footnote, however its subpath was spelled', () => {
		const note = 'Text "a"[^halliday-3].\n\n[^halliday-3]: [[physics.PDF#selection=12,0,14,30&page=3&id=q7|Halliday, p. 3]]\n'
		const f = footnote({ text: 'again', link: 'Physics.pdf#page=3&selection=12,0,14,30&id=q7', label: 'Halliday, p. 3', key: 'halliday-3' }, note)
		expect(f).toEqual({ key: 'halliday-3', inline: '"again"[^halliday-3]', definition: null })
	})

	test('another passage with a taken name gets the next free one', () => {
		const note = '[^halliday-3]: [[Physics.pdf#page=3&id=q7|p. 3]]\n[^halliday-3-2]: [[Physics.pdf#page=3&id=q8|p. 3]]'
		const f = footnote({ text: '', link: 'Physics.pdf#page=3&id=q9', label: 'p. 3', key: 'halliday-3' }, note)
		expect(f.key).toBe('halliday-3-3')
		expect(f.inline).toBe('[^halliday-3-3]')
		expect(f.definition).toBe('[^halliday-3-3]: [[Physics.pdf#page=3&id=q9|p. 3]]')
	})
})

describe('parseQuoteFooter', () => {
	test('lines with or without their markers, a title, a Markdown link', () => {
		expect(parseQuoteFooter(['[!quote] On energy', 'Words.', '— [Halliday](Physics.pdf#page=3)'])).toMatchObject({ title: 'On energy', body: ['Words.'], target: { page: 3 } })
		expect(parseQuoteFooter(['> [!QUOTE]-', '> Words.', '> — [[Physics.pdf#page=3]]', '>', ''])).toMatchObject({ type: 'quote', body: ['Words.'] })
	})

	test('a link to a note is a source too, without a PDF target', () => {
		const parsed = parseQuoteFooter(['> [!quote]', '> Words.', '> — [[Book notes#Chapter 2]]'])
		expect(parsed?.link.linkpath).toBe('Book notes')
		expect(parsed?.target).toBeUndefined()
	})

	test("is null for anything else, including the vault's PDF++ quote", () => {
		expect(parseQuoteFooter(['> [!quote]', '> Words.', '> — no link here'])).toBeNull()
		expect(parseQuoteFooter(['> [!quote]', '> Words.', '> - [[Physics.pdf#page=3]]'])).toBeNull()
		expect(parseQuoteFooter(['> Words.', '> — [[Physics.pdf#page=3]]'])).toBeNull()
		expect(parseQuoteFooter(['> [!quote]'])).toBeNull()
		expect(parseQuoteFooter([])).toBeNull()
		expect(parseQuoteFooter(['> ([[Receipt-2368-4940.pdf#page=1&selection=76,15,76,16&color=yellow|p.1]])', '> Payment history'])).toBeNull()
	})
})
