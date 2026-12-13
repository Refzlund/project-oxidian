import { describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { fillCopyFormat, parseCopyFormats } from '../view/quote-text'
import { applyFormat, copyFootnote, copyFormatProblems, copyQuote, customFormats, formatPlaceholders, passageLink, withFootnoteDefinition, type QuoteOrigin } from './copy'
import { quoteBlocks } from './footer'
import { drawQuoteFooters } from './rendering'

const origin: QuoteOrigin = {
	linkpath: 'Physics.pdf',
	target: { page: 3, selection: [12, 0, 14, 30], id: 'q7' },
	meta: { file: 'Physics.pdf', author: 'David Halliday', title: 'Physics' },
	template: '{author}, *{title}*, p. {page}'
}

describe('copying a quote', () => {
	test('a callout whose last line is the source, the words joined into a paragraph', () => {
		expect(copyQuote('Energy is con-\nserved in every closed\nsystem.', origin)).toBe(
			'> [!quote]\n> Energy is conserved in every closed system.\n> — [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]]'
		)
		expect(passageLink(origin)).toBe('Physics.pdf#page=3&selection=12,0,14,30&id=q7')
	})

	test('a footnote named after the source and page, reused for the same passage', () => {
		const first = copyFootnote('Energy is conserved.', origin, 'My notes.')
		expect(first).toEqual({ key: 'halliday-3', inline: '"Energy is conserved."[^halliday-3]', definition: '[^halliday-3]: [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]]' })
		const note = withFootnoteDefinition('My notes.\n', first)
		expect(note).toBe('My notes.\n\n[^halliday-3]: [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]]\n')
		const again = copyFootnote('Energy', origin, note)
		expect(again.definition).toBeNull()
		expect(withFootnoteDefinition(note, again)).toBe(note)
	})

	test('another passage on the same page gets the next free name, under the last definition', () => {
		const note = withFootnoteDefinition('Text.', copyFootnote('a', origin, 'Text.'))
		const other = copyFootnote('b', { ...origin, target: { page: 3, selection: [20, 0, 21, 4], id: 'q8' } }, note)
		expect(other.key).toBe('halliday-3-2')
		expect(withFootnoteDefinition(note, other).endsWith(`]]\n${other.definition}\n`)).toBe(true)
	})

	test('custom formats from the setting, filled in', () => {
		const formats = customFormats('Cite: {text} ({source})\nbroken line\n: no name\nLinked: “{text}” {link}')
		expect(formats.map((f) => f.name)).toEqual(['Cite', 'Linked'])
		expect(applyFormat(formats[0].template, 'Energy is con-\nserved.', origin)).toBe('Energy is conserved. (David Halliday, *Physics*, p. 3)')
		expect(applyFormat('{link} {year}', 'x', origin)).toBe('[[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]] {year}')
	})
})

describe('finding quote footers in a note', () => {
	const lines = [
		'Intro',
		'> [!quote]',
		'> Energy is conserved — mostly.',
		'> — [[Physics.pdf#page=3|Halliday, p. 3]]',
		'',
		'> [!note]',
		'> — [[Physics.pdf#page=3]]',
		'',
		'> [!quote] Title',
		'> A line.',
		'> — no link here',
		'',
		'> [!cite]',
		'> Words',
		'> — [Halliday](Physics.pdf#page=3)',
		'>'
	]

	test('only quote callouts, only when the last line is a dash and a link', () => {
		expect(quoteBlocks(lines).map((b) => [b.start, b.footerLine, b.footer.link.linkpath])).toEqual([
			[1, 3, 'Physics.pdf'],
			[12, 14, 'Physics.pdf']
		])
	})

	test("Obsidian's `cite` callouts count, and trailing blank quoted lines are skipped", () => {
		const cite = quoteBlocks(lines.slice(12))
		expect(cite.map((b) => [b.start, b.footerLine])).toEqual([[0, 2]])
	})
})

/** A rendered callout as Reading view draws `> [!quote]\n> words\n> — [[link]]`. */
function callout(type: string, html: string): HTMLElement {
	const section = doc.createElement('div')
	section.innerHTML = `<div class="callout" data-callout="${type}"><div class="callout-title"><div class="callout-title-inner">Quote</div></div><div class="callout-content">${html}</div></div>`
	doc.body.appendChild(section)
	return section
}

describe('drawing the footer', () => {
	const link = '<a data-href="Physics.pdf#page=3&amp;id=q7" href="Physics.pdf#page=3&amp;id=q7" class="internal-link">Halliday, p. 3</a>'

	test('the last line becomes a <cite> under the words, and the words open the passage', () => {
		const section = callout('quote', `<p>Energy is conserved.<br>\n— ${link}</p>`)
		const opened: [string, boolean][] = []
		drawQuoteFooters(section, (linktext, newTab) => opened.push([linktext, newTab]))
		const cite = section.querySelector('cite.oxidian-quote-source')!
		expect(cite.textContent).toBe('— Halliday, p. 3')
		expect(section.querySelector('p')!.innerHTML).toBe('Energy is conserved.')
		expect(section.querySelector('.callout')!.classList.contains('oxidian-quote')).toBe(true)
		;(section.querySelector('p') as HTMLElement).click()
		expect(opened).toEqual([['Physics.pdf#page=3&id=q7', false]])
		// Its own link stays the link's.
		;(cite.querySelector('a') as HTMLElement).click()
		expect(opened).toHaveLength(1)
	})

	test('a source line that is its own paragraph', () => {
		const section = callout('quote', `<p>Energy is conserved.</p><p>— ${link}</p>`)
		drawQuoteFooters(section, () => {})
		expect(section.querySelectorAll('p')).toHaveLength(1)
		expect(section.querySelector('.callout-content > cite')?.textContent).toBe('— Halliday, p. 3')
	})

	test('other callouts, and quotes without a linked dash line, are left alone', () => {
		const note = callout('note', `<p>Words<br>— ${link}</p>`)
		const plain = callout('quote', '<p>Words<br>— Halliday</p>')
		const middle = callout('quote', `<p>— ${link}<br>Words after</p>`)
		for (const section of [note, plain, middle]) {
			const before = section.innerHTML
			drawQuoteFooters(section, () => {})
			expect(section.innerHTML).toBe(before)
		}
	})

	test('a callout drawn before Live Preview puts it in the editor still leaves its words to editing', () => {
		const section = callout('quote', `<p>Words<br>— ${link}</p>`)
		const opened: string[] = []
		drawQuoteFooters(section, (linktext) => opened.push(linktext))
		const view = doc.createElement('div')
		view.className = 'markdown-source-view'
		view.appendChild(section)
		;(section.querySelector('p') as HTMLElement).click()
		expect(opened).toEqual([])
	})

	test('in Live Preview the words are left to start editing', () => {
		const view = doc.createElement('div')
		view.className = 'markdown-source-view'
		const section = callout('quote', `<p>Words<br>— ${link}</p>`)
		view.appendChild(section)
		const opened: string[] = []
		drawQuoteFooters(section, (linktext) => opened.push(linktext))
		;(section.querySelector('p') as HTMLElement).click()
		expect(section.querySelector('cite')).not.toBeNull()
		expect(opened).toEqual([])
	})
})

describe('checking the copy formats setting', () => {
	test('formats that read well have no problems; blank lines are fine', () => {
		expect(copyFormatProblems('Cite: "{text}" ({source})\n\nLinked: {text} {link}\nTime: 10:30 {text}')).toEqual([])
	})

	test('a line without a name or a template says so, by line', () => {
		expect(copyFormatProblems('Cite {text}\n: {text}\nEmpty:   ')).toEqual(['Line 1 has no name: write it as Name: template.', 'Line 2 has no name: write it as Name: template.', 'Line 3 has no template after “Empty:”.'])
	})

	test('a placeholder no format fills, and a name used twice', () => {
		expect(copyFormatProblems('Cite: {text} ({year}) {year}\ncite: {link}')).toEqual([
			'Line 1: {year} isn’t a placeholder, so it’s copied as it is. Use {text}, {link}, {source}, {page}, {file}, {title} or {author}.',
			'Line 2: “cite” is already the name of a format above.'
		])
	})

	test('a line it passes is exactly a line the pop-up shows as a format', () => {
		const lines = ['A: {text}', 'B {text}', ': {text}', 'C:', 'D: {link}', '  E :  {source} ', 'Time: 10:30 {text}']
		for (const line of lines) expect([line, copyFormatProblems(line).length === 0]).toEqual([line, parseCopyFormats(line).length === 1])
	})

	test('the placeholders it accepts are the ones the pop-up fills, and no others', () => {
		const values = { text: 'T', link: 'L', source: 'S', page: 3, file: 'F.pdf', title: 'Ti', author: 'Au' }
		for (const key of formatPlaceholders) expect([key, fillCopyFormat(`{${key}}`, values)]).not.toEqual([key, `{${key}}`])
		expect(Object.keys(values).sort()).toEqual([...formatPlaceholders].sort())
		expect(fillCopyFormat('{year}', values)).toBe('{year}')
		expect(copyFormatProblems('Cite: {page} {file} {title} {author}')).toEqual([])
	})
})
