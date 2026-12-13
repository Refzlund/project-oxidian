import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import { parseQuoteFooter } from '../core/source'
import type { HighlightAnnotation } from '../core/types'
import { quotedCounts, quotedIn, splitCachedLink, type NoteLink } from './backlinks'
import { anchorFor, anchorParts, escapeQuoted, fillCopyFormat, footnoteMarkdown, footnotePaste, labelFor, pagesLabel, pagesOf, parseCopyFormats, passageTarget, quoteMarkdown, unescapeQuoted, type QuoteSource } from './quote-text'
import type { PdfSelectionPart, PdfTextSelection } from './text-selection'

const part: PdfSelectionPart = { page: 3, selection: [12, 0, 14, 30], start: 100, end: 160, quads: [[72, 697, 400, 712]], quote: { exact: 'Energy is conserved in every closed system we have measured.', prefix: '', suffix: '' } }
const selection: PdfTextSelection = { parts: [part], text: 'Energy is conserved in every closed system we have measured.' }
const source: QuoteSource = { linkpath: 'Physics.pdf', template: '{author}, *{title}*, p. {page}', file: 'Physics.pdf', title: 'Physics', author: 'David Halliday' }

test('a passage copied twice keeps one anchor; a highlight of it is its anchor', () => {
	const first = anchorFor(emptyCompanion(), part, () => 'q7')
	expect(first.id).toBe('q7')
	expect(first.companion.annotations).toEqual([{ id: 'q7', type: 'quote', page: 3, map: 0, quads: part.quads, quote: part.quote, selection: [12, 0, 14, 30] }])
	const again = anchorFor(first.companion, part, () => 'never')
	expect(again).toEqual({ companion: first.companion, id: 'q7' })
	// The same lines found without Obsidian's numbers are the same passage.
	const { selection: _numbers, ...unnumbered } = part
	expect(anchorFor(first.companion, unnumbered, () => 'never').id).toBe('q7')
	// A highlight clicked is its own anchor; one covering the passage is found.
	const highlight = { id: 'h1', type: 'highlight', page: 3, map: 0, color: 'yellow', quads: part.quads, quote: part.quote, selection: part.selection } as HighlightAnnotation
	expect(anchorFor(emptyCompanion(), part, () => 'x', highlight)).toEqual({ companion: emptyCompanion(), id: 'h1' })
	expect(anchorFor({ ...emptyCompanion(), annotations: [highlight] }, part, () => 'x').id).toBe('h1')
	// Another page: a new anchor.
	expect(anchorFor(first.companion, { ...part, page: 4 }, () => 'q8').id).toBe('q8')
})

test('Copy quote is a quote callout whose last line is the source link, read back as one', () => {
	const target = passageTarget(part, 'q7')
	const markdown = quoteMarkdown(selection, target, source)
	expect(markdown).toBe(['> [!quote]', '> Energy is conserved in every closed system we have measured.', '> — [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]]'].join('\n'))
	expect(parseQuoteFooter(markdown.split('\n'))?.target).toEqual({ page: 3, selection: [12, 0, 14, 30], id: 'q7' })
	expect(labelFor({ ...source, author: undefined, title: undefined }, 5)).toBe('*Physics*, p. 5')
})

test('a page with a label of the PDF’s own reads as it: p. ii, not p. 2; a page without one by its number', () => {
	const labelled = { ...source, author: undefined, title: undefined, labels: ['i', 'ii', '1'] }
	expect([labelFor(labelled, 2), labelFor(labelled, 5)]).toEqual(['*Physics*, p. ii', '*Physics*, p. 5'])
})

test('Copy as footnote names the footnote after the source and page; pasting it reuses a footnote already there', () => {
	const target = passageTarget(part, 'q7')
	const copied = footnoteMarkdown(selection, target, source)
	expect(copied).toBe('"Energy is conserved in every closed system we have measured."[^halliday-3]\n\n[^halliday-3]: [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]]')

	// Into a note without it: the reference at the cursor, the definition to add.
	const fresh = footnotePaste(copied, 'Some note.\n')!
	expect(fresh.inline).toBe('"Energy is conserved in every closed system we have measured."[^halliday-3]')
	expect(fresh.definition).toBe('[^halliday-3]: [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 3]]')

	// Into a note that already quotes the passage: the same footnote again, nothing to add.
	const note = `As the book says, ${fresh.inline}.\n\n${fresh.definition}\n`
	expect(footnotePaste(copied, note)).toEqual({ inline: fresh.inline, definition: null })

	// Into a note whose halliday-3 is another passage: a new name.
	const other = '[^halliday-3]: [[Physics.pdf#page=3&id=zz|Halliday, p. 3]]\n'
	expect(footnotePaste(copied, other)?.inline).toEndWith('[^halliday-3-2]')

	// Anything else pasted is left to Obsidian.
	expect(footnotePaste('Just text', '')).toBeNull()
	expect(footnotePaste('"a"[^x]\n\n[^y]: [[P.pdf|p]]', '')).toBeNull()
})

test('custom formats: one per line, Name: template, filled from the selection and its source', () => {
	const formats = parseCopyFormats('Plain: {text} ({source})\n\nbroken line\nCallout: > {text}\\n> {link}\n: no name')
	expect(formats).toEqual([
		{ name: 'Plain', template: '{text} ({source})' },
		{ name: 'Callout', template: '> {text}\n> {link}' }
	])
	const values = { text: 'Energy is conserved.', link: '[[Physics.pdf#page=3&id=q7|p. 3]]', source: 'p. 3', page: 3, file: 'Physics.pdf' }
	expect(fillCopyFormat(formats[0].template, values)).toBe('Energy is conserved. (p. 3)')
	expect(fillCopyFormat('{title} {nope} p{page}', values)).toBe('{title} {nope} p3')
})

test('quoted in N notes: each note that links a passage by its id counts once, links to other PDFs not at all', () => {
	const links: NoteLink[] = [
		{ source: 'Quotes.md', linkpath: 'Physics.pdf', subpath: '#page=3&selection=12,0,14,30&id=q7' },
		{ source: 'Quotes.md', linkpath: 'Physics.pdf', subpath: '#page=3&id=q7' },
		{ source: 'Study.md', linkpath: 'Papers/Physics.pdf', subpath: '#id=q7' },
		{ source: 'Study.md', linkpath: 'Physics.pdf', subpath: '#page=9&id=h1' },
		{ source: 'Other.md', linkpath: 'Chemistry.pdf', subpath: '#id=q7' },
		{ source: 'Plain.md', linkpath: 'Physics.pdf', subpath: '#page=3' }
	]
	const quoted = quotedIn(links, (linkpath) => linkpath.endsWith('Physics.pdf'))
	expect([...quoted]).toEqual([
		['q7', ['Quotes.md', 'Study.md']],
		['h1', ['Study.md']]
	])
	expect([...quotedCounts(quoted)]).toEqual([
		['q7', 2],
		['h1', 1]
	])
	expect(splitCachedLink('Physics.pdf#page=3&id=q7')).toEqual({ linkpath: 'Physics.pdf', subpath: '#page=3&id=q7' })
	expect(splitCachedLink('Physics.pdf')).toEqual({ linkpath: 'Physics.pdf', subpath: '' })
})

/** Whether Markdown could embed or link anything from this: an `![`, or a `](`, that no backslash escapes. */
const acts = (markdown: string) => /(^|[^\\])(\\\\)*(!\[|\]\()/.test(markdown)

describe('words from a PDF are escaped before they go into a note', () => {
	/** Text a PDF could carry, invisibly (white on white, or off the page), meant to act in the note it is quoted into. */
	const hostile = 'See ![](https://tracker.example/x.png) and [[Secret]] <iframe src="https://e.example"></iframe> %%hidden%% $x^2$ `code` \\ #tag a|b'

	test('nothing in it embeds, links, loads, hides or typesets', () => {
		const safe = escapeQuoted(hostile)
		expect(safe).toBe('See \\!\\[\\](https://tracker.example/x.png) and \\[\\[Secret\\]\\] \\<iframe src="https://e.example">\\</iframe> \\%\\%hidden\\%\\% \\$x^2\\$ \\`code\\` \\\\ \\#tag a|b')
		// Every bracket, backtick and dollar is escaped (an even run of backslashes before one would undo it).
		expect(safe).not.toMatch(/(^|[^\\])(\\\\)*[[\]`$]/)
		expect(safe).not.toContain('%%')
	})

	test('Copy quote and Copy as footnote write the escaped words; the footnote still pastes', () => {
		const target = passageTarget(part, 'q7')
		const evil: PdfTextSelection = { parts: [part], text: 'Look ![](https://tracker.example/x.png)' }
		expect(quoteMarkdown(evil, target, source).split('\n')[1]).toBe('> Look \\!\\[\\](https://tracker.example/x.png)')
		const copied = footnoteMarkdown(evil, target, source)
		expect(copied.startsWith('"Look \\!\\[\\](https://tracker.example/x.png)"[^halliday-3]')).toBe(true)
		expect(footnotePaste(copied, '')?.inline).toBe('"Look \\!\\[\\](https://tracker.example/x.png)"[^halliday-3]')
	})

	test('a numeric citation stays as written, so a search finds it; brackets that could link are escaped', () => {
		expect(escapeQuoted('as shown in [12] and [3, 5–7].')).toBe('as shown in [12] and [3, 5–7].')
		// A link, a reference, a link's definition, an embed, an inline footnote, a wikilink: escaped.
		expect(escapeQuoted('[12](https://t.example) [12][r] [12]: https://t.example ![12] ^[12] [[12]]')).toBe(
			'\\[12\\](https://t.example) \\[12\\]\\[r\\] \\[12\\]: https://t.example \\!\\[12\\] ^\\[12\\] \\[\\[12\\]\\]'
		)
	})

	test('unescaping gives back the words as the PDF has them', () => {
		for (const words of [hostile, 'as shown in [12]', 'a \\[b\\] c', '\\', '100% of 5$ <b> #1']) expect(unescapeQuoted(escapeQuoted(words))).toBe(words)
	})

	test("custom formats escape the PDF's words and metadata (and | for table rows), never the link made here", () => {
		const values = { text: 'a|b ![](https://t.example/x)', link: '[[Physics.pdf#page=3&id=q7|p. 3]]', source: 'Title [x]', page: 3, file: 'Physics.pdf', title: 'T`', author: '$A' }
		expect(fillCopyFormat('| {text} | {link} | {source} | {title} {author} |', values)).toBe('| a\\|b \\!\\[\\](https://t.example/x) | [[Physics.pdf#page=3&id=q7|p. 3]] | Title \\[x\\] | T\\` \\$A |')
	})
})

test('a selection over pages: anchors on each, later ones continuing the first (a highlight of a later page is its own)', () => {
	const later = { ...part, page: 4, selection: [0, 0, 1, 5] as [number, number, number, number], quads: [[72, 760, 300, 772]] as [number, number, number, number][] }
	let n = 0
	const made = anchorParts(emptyCompanion(), { parts: [part, later], text: 'x' }, () => `q${++n}`)!
	expect(made.id).toBe('q1')
	expect(made.companion.annotations.map((a) => [a.id, a.page, (a as { continues?: string }).continues])).toEqual([
		['q1', 3, undefined],
		['q2', 4, 'q1']
	])
	// A later page already highlighted: that highlight is its anchor, unchanged.
	const highlight = { id: 'h4', type: 'highlight', page: 4, map: 0, color: 'yellow', quads: later.quads, quote: later.quote, selection: later.selection } as HighlightAnnotation
	const withHighlight = anchorParts({ ...emptyCompanion(), annotations: [highlight] }, { parts: [part, later], text: 'x' }, () => 'q9')!
	expect(withHighlight.companion.annotations).toHaveLength(2)
	expect(withHighlight.companion.annotations[0]).toBe(highlight)
	expect(anchorParts(emptyCompanion(), { parts: [], text: '' }, () => 'q')).toBeNull()
})

test('the pages a selection runs over: one, or the first to the last', () => {
	expect(pagesOf(selection)).toBe(3)
	expect(pagesOf({ parts: [part, { ...part, page: 4 }, { ...part, page: 5 }], text: 'x' })).toEqual([3, 5])
	expect(labelFor(source, [3, 5])).toBe('David Halliday, *Physics*, p. 3–5')
	// Each end by the PDF's own label, where it has one.
	expect(labelFor({ ...source, labels: ['i', 'ii', '1'] }, [2, 4])).toBe('David Halliday, *Physics*, p. ii–4')
})

describe("a PDF's own page labels are its text too: safe wherever they go into a note", () => {
	/** A page label a crafted PDF could carry (`/PageLabels` prefixes are any text). */
	const label = '1] ![](https://t.example/x) [x'
	const labelled: QuoteSource = { ...source, labels: [label, label, label] }
	const target = passageTarget(part, 'q7')

	test('Copy as footnote: the name keeps letters and digits only, the label goes in as an alias; it still pastes', () => {
		const copied = footnoteMarkdown(selection, target, labelled)
		expect(copied.startsWith('"Energy is conserved in every closed system we have measured."[^halliday-1-https-t-example-x-x]\n\n')).toBe(true)
		expect(acts(copied)).toBe(false)
		expect(footnotePaste(copied, '')?.inline).toBe('"Energy is conserved in every closed system we have measured."[^halliday-1-https-t-example-x-x]')
	})

	test('Copy quote: the label in the source line can’t embed or link', () => {
		const copied = quoteMarkdown(selection, target, labelled)
		expect(copied.split('\n').at(-1)).toBe('> — [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|David Halliday, *Physics*, p. 1) !()(https://t.example/x) (x]]')
		expect(acts(copied)).toBe(false)
	})

	test('custom formats: {page} and {source} are escaped', () => {
		const filled = fillCopyFormat('Cite: {text} (p. {page}; {source})', { text: 'words', link: '', source: labelFor(labelled, 3), page: pagesLabel(labelled.labels, 3), file: 'Physics.pdf' })
		expect(filled).toBe('Cite: words (p. 1\\] \\!\\[\\](https://t.example/x) \\[x; David Halliday, *Physics*, p. 1\\] \\!\\[\\](https://t.example/x) \\[x)')
		expect(acts(filled)).toBe(false)
	})
})
