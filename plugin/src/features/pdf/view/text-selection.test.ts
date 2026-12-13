import { expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { findQuote } from '../core/anchor'
import { pageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import { lineQuads, quoteAt, rangeInLayer, selectionPart, selectionText } from './text-selection'

/** A horizontal run at (x, y), 12 pt type, 6 pt per character. */
const run = (str: string, x: number, y: number, hasEOL = false): TextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL })

/** A text layer as PDF.js builds it, with spans numbered as Obsidian's (an empty run has a number, no span). */
function layer(spans: [number, string][]): HTMLElement {
	const el = doc.createElement('div')
	for (const [idx, str] of spans) {
		const span = doc.createElement('span')
		span.setAttribute('data-idx', String(idx))
		span.textContent = str
		el.appendChild(span)
		el.appendChild(doc.createElement('br'))
	}
	doc.body.appendChild(el)
	return el
}

test('a DOM selection is numbered as Obsidian numbers it: runs, empty ones counted, offsets in their own run', () => {
	// Runs: 0 "Chapter 1", 1 "" (no span), 2 "The importance of being earnest".
	const el = layer([
		[0, 'Chapter 1'],
		[2, 'The importance of being earnest']
	])
	const [chapter, sentence] = [...el.querySelectorAll('span')]
	const range = doc.createRange()
	range.setStart(chapter.firstChild!, 8)
	range.setEnd(sentence.firstChild!, 14)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 8 }, end: { run: 2, offset: 14 } })

	// Boundaries on elements (a triple-click selects whole spans): a span's start and end.
	range.setStart(el, 0)
	range.setEnd(el, el.childNodes.length)
	expect(rangeInLayer(range, el)).toEqual({ begin: { run: 0, offset: 0 }, end: { run: 2, offset: 31 } })

	// A range elsewhere touches no text here.
	const other = doc.createElement('p')
	other.textContent = 'elsewhere'
	doc.body.appendChild(other)
	range.selectNodeContents(other)
	expect(rangeInLayer(range, el)).toBeNull()
})

test("a selection's part: its words, Obsidian's numbers, one rectangle per line, and a quote that finds it again", () => {
	const text = pageText({
		items: [run('Energy is conserved in', 72, 700), run(' every closed', 204, 700, true), run('', 0, 0), run('system we have measured.', 72, 686, true)],
		styles: {}
	})
	const part = selectionPart(3, text, { run: 0, offset: 10 }, { run: 3, offset: 6 })!
	expect(part.selection).toEqual([0, 10, 3, 6])
	expect(text.text.slice(part.start, part.end)).toBe('conserved in every closed\nsystem')
	// Two runs on the first line make one rectangle; the second line its own.
	expect(part.quads).toHaveLength(2)
	expect(part.quads[0][3]).toBeGreaterThan(part.quads[1][3])
	expect(part.quote).toEqual({ exact: 'conserved in every closed system', prefix: 'Energy is', suffix: 'we have measured.' })
	expect(findQuote(part.quote, [text.text], 1)).toMatchObject({ page: 1, start: part.start, end: part.end, fuzzy: false })
	expect(selectionText([part], [text])).toBe('conserved in every closed system')
	// Nothing selected: no part.
	expect(selectionPart(3, text, { run: 0, offset: 4 }, { run: 0, offset: 4 })).toBeNull()
})

test('a selection over a page break reads as one passage: one paragraph, a word hyphenated across it joined', () => {
	const page1 = pageText({ items: [run('Energy is conserved in every closed sys-', 72, 60, true)], styles: {} })
	const page2 = pageText({ items: [run('tem we have measured.', 72, 700, true), run('A new paragraph.', 72, 680)], styles: {} })
	const first = selectionPart(1, page1, { run: 0, offset: 0 }, { run: 0, offset: 40 })!
	const second = selectionPart(2, page2, { run: 0, offset: 0 }, { run: 0, offset: 21 })!
	expect(selectionText([first, second], [page1, page2])).toBe('Energy is conserved in every closed system we have measured.')
})

test('rectangles merge per line, but two columns on one line stay apart', () => {
	const left: [number, number, number, number] = [72, 697, 200, 712]
	const sameLine: [number, number, number, number] = [204, 697, 290, 712]
	const nextLine: [number, number, number, number] = [72, 683, 250, 698]
	const otherColumn: [number, number, number, number] = [320, 697, 500, 712]
	expect(lineQuads([nextLine, sameLine, left])).toEqual([
		[72, 697, 290, 712],
		[72, 683, 250, 698]
	])
	expect(lineQuads([left, otherColumn])).toHaveLength(2)
})

test("a quote's context is cut to its length, cleaned up as quotes are compared", () => {
	const text = 'a'.repeat(50) + ' exam-\nple ' + 'b'.repeat(50)
	const quote = quoteAt(text, 51, 61)
	expect(quote.exact).toBe('example')
	expect(quote.prefix).toHaveLength(32)
	expect(quote.suffix).toHaveLength(32)
})
