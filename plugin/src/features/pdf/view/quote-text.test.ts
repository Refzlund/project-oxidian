import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import { linkText } from '../core/link'
import { calloutWithSource, parseQuoteFooter } from '../core/source'
import type { HighlightAnnotation } from '../core/types'
import { quotedCounts, quotedIn, splitCachedLink, type NoteLink } from './backlinks'
import { newDrawingNote, writeDrawingNote } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'
import { pdfPartFromPaste } from '../../drawings/pdf-element'
import { readBlocks } from '../../variables/blocks'
import { findBraces } from '../../variables/brace'
import { scan } from '../../variables/scan'
import { shownByMarkdown } from '../../../testing/markdown-shown'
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

test('a passage of recognised words is linked by the box around its lines, not by numbers only this device has', () => {
	const { selection: _numbers, ...read } = part
	const lines = { ...read, quads: [[72.4, 697, 282, 712.2], [72, 683, 108, 698]] as [number, number, number, number][] }
	expect(passageTarget(lines, 'q7')).toEqual({ page: 3, rect: [72, 683, 282, 713], id: 'q7' })
	expect(passageTarget(lines, null)).toEqual({ page: 3, rect: [72, 683, 282, 713] })
	expect(passageTarget(part, null)).toEqual({ page: 3, selection: [12, 0, 14, 30] })
	// The link reads back, and its anchor keeps the lines without the numbers.
	const markdown = quoteMarkdown({ ...selection, parts: [lines] }, passageTarget(lines, 'q7'), source)
	expect(parseQuoteFooter(markdown.split('\n'))?.target).toEqual({ page: 3, rect: [72, 683, 282, 713], id: 'q7' })
	expect('selection' in anchorFor(emptyCompanion(), lines, () => 'q7').companion.annotations[0]).toBe(false)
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
		expect(safe).toBe('See &#33;\\[\\](https://tracker.example/x.png) and \\[\\[Secret\\]\\] &lt;iframe src="https://e.example">&lt;/iframe> &#37;&#37;hidden&#37;&#37; \\$x^2\\$ \\`code\\` \\\\ \\#tag a|b')
		// Every bracket, backtick and dollar is escaped (an even run of backslashes before one would undo it).
		expect(safe).not.toMatch(/(^|[^\\])(\\\\)*[[\]`$]/)
		expect(safe).not.toContain('%%')
	})

	test('Copy quote and Copy as footnote write the escaped words; the footnote still pastes', () => {
		const target = passageTarget(part, 'q7')
		const evil: PdfTextSelection = { parts: [part], text: 'Look ![](https://tracker.example/x.png)' }
		expect(quoteMarkdown(evil, target, source).split('\n')[1]).toBe('> Look &#33;\\[\\](https://tracker.example/x.png)')
		const copied = footnoteMarkdown(evil, target, source)
		expect(copied.startsWith('"Look &#33;\\[\\](https://tracker.example/x.png)"[^halliday-3]')).toBe(true)
		expect(footnotePaste(copied, '')?.inline).toBe('"Look &#33;\\[\\](https://tracker.example/x.png)"[^halliday-3]')
	})

	test('a numeric citation stays as written, so a search finds it; brackets that could link are escaped', () => {
		expect(escapeQuoted('as shown in [12] and [3, 5–7].')).toBe('as shown in [12] and [3, 5–7].')
		// A link, a reference, a link's definition, an embed, an inline footnote, a wikilink: escaped.
		expect(escapeQuoted('[12](https://t.example) [12][r] [12]: https://t.example ![12] ^[12] [[12]]')).toBe(
			'\\[12\\](https://t.example) \\[12\\]\\[r\\] \\[12\\]: https://t.example &#33;\\[12\\] ^\\[12\\] \\[\\[12\\]\\]'
		)
	})

	test('unescaping gives back the words as the PDF has them', () => {
		for (const words of [hostile, 'as shown in [12]', 'a \\[b\\] c', '\\', '100% of 5$ <b> #1', '{{x}} {\u200c{y}} &#123; AT&T &lbrace;'])
			expect(unescapeQuoted(escapeQuoted(words))).toBe(words)
	})

	test("custom formats escape the PDF's words and metadata (and | for table rows), never the link made here", () => {
		const values = { text: 'a|b ![](https://t.example/x)', link: '[[Physics.pdf#page=3&id=q7|p. 3]]', source: 'Title [x]', page: 3, file: 'Physics.pdf', title: 'T`', author: '$A' }
		expect(fillCopyFormat('| {text} | {link} | {source} | {title} {author} |', values)).toBe('| a\\|b &#33;\\[\\](https://t.example/x) | [[Physics.pdf#page=3&id=q7|p. 3]] | Title \\[x\\] | T\\` \\$A |')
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
		expect(filled).toBe('Cite: words (p. 1\\] &#33;\\[\\](https://t.example/x) \\[x; David Halliday, *Physics*, p. 1\\] &#33;\\[\\](https://t.example/x) \\[x)')
		expect(acts(filled)).toBe(false)
	})
})

describe("a line break in the PDF's metadata can't end a link's label or a format's line", () => {
	// A title, author or page label with a lone carriage return (PDF.js keeps the byte), then HTML.
	const hostile = 'T\r<img src="https://example.invalid/b.png">'
	const target = passageTarget(part, 'q1')
	const breaks = /[\r\u2028\u2029\u0085]/

	test('Copy quote: the source line stays one line', () => {
		const copied = quoteMarkdown(selection, target, { ...source, title: hostile, author: 'A\u2028<img src=x>', labels: ['iv\r<b>', 'iv\r<b>', 'iv\r<b>'] })
		expect(copied).not.toMatch(breaks)
		expect(copied.split('\n')).toHaveLength(3)
	})

	test('Copy as footnote: its definition stays one line', () => {
		const copied = footnoteMarkdown(selection, target, { ...source, title: hostile, author: undefined })
		expect(copied).not.toMatch(breaks)
		expect(copied.split('\n')).toHaveLength(3)
	})

	test('custom formats: the metadata fields are one line; the words keep their paragraphs', () => {
		const filled = fillCopyFormat('| {title} | {author} | {page} | {source} |\n{text}', { text: 'one\n\ntwo', link: '', source: hostile, page: 'iv\r<b>', file: 'P.pdf', title: hostile, author: 'A\u2028B' })
		expect(filled.split('\n')[0]).toBe('| T &lt;img src="https://example.invalid/b.png"> | A B | iv &lt;b> | T &lt;img src="https://example.invalid/b.png"> |')
		expect(filled.split('\n').slice(1)).toEqual(['one', '', 'two'])
		expect(filled).not.toMatch(breaks)
	})
})

describe('the footnote paste, which looks at every paste into any note', () => {
	test('reads what Copy as footnote wrote, and nothing shaped almost like it', () => {
		expect(footnotePaste('"a"[^k]\n\n[^k]: [[P.pdf#page=1|p. 1]]', '')).toEqual({ inline: '"a"[^k]', definition: '[^k]: [[P.pdf#page=1|p. 1]]' })
		// No words (a reference alone), and Windows line ends.
		expect(footnotePaste('""[^k]\r\n\r\n[^k]: [[P.pdf|p]]', '')?.inline).toBe('[^k]')
		// Two footnotes' worth: the words run to the last blank line before a definition.
		expect(footnotePaste('"a"[^j]\n\n[^j]: [[P.pdf|x]] then "b"[^k]\n\n[^k]: [[P.pdf|y]]', '')?.inline).toBe('"a"[^j]\n\n[^j]: [[P.pdf|x]] then "b"[^k]')
		for (const almost of ['"a"[^k]\n\n[^j]: [[P.pdf|p]]', 'a"[^k]\n\n[^k]: [[P.pdf|p]]', '"[^k]\n\n[^k]: [[P.pdf|p]]', '"a"[^k]\n\n[^k]: [[P.pdf|p\nq]]', '"a"[^k] [^k]: [[P.pdf|p]]'])
			expect(footnotePaste(almost, '')).toBeNull()
	})

	test('a long paste shaped to make a pattern backtrack is read in a moment', () => {
		// (The pattern this replaced took about 1.5 s on these 60,000 characters, growing with their square.)
		const hostile = `"${'"[^'.repeat(20_000)}\n\n[^a]: [[x|y]]`
		const started = performance.now()
		expect(footnotePaste(hostile, '')).toBeNull()
		expect(footnotePaste(`"${'"[^'.repeat(20_000)}`, '')).toBeNull()
		expect(performance.now() - started).toBeLessThan(100)
	})
})

describe("Templater's `<%`, which it runs as code in a note as it's created, never reaches one from a copy", () => {
	// Inert commands shaped as Templater reads them; nothing here runs Templater.
	const command = '<%* /* VERIFY-templater */ %> and <% tp.file.title %>'
	const hostile: PdfTextSelection = { parts: [part], text: `Words ${command}` }
	const target = passageTarget(part, 'q1')
	const titled: QuoteSource = { ...source, title: command, author: undefined }

	test('Copy quote, Copy as footnote and the custom formats', () => {
		expect(quoteMarkdown(hostile, target, titled)).not.toContain('<%')
		expect(footnoteMarkdown(hostile, target, titled)).not.toContain('<%')
		expect(fillCopyFormat('{text} {title} {source} {page}', { text: hostile.text, link: '', source: command, page: command, file: 'P.pdf', title: command })).not.toContain('<%')
	})

	test('a quote pasted into a drawing, written into a new drawing note', () => {
		const pasted = pdfPartFromPaste(quoteMarkdown(hostile, target, titled))
		expect(pasted?.type).toBe('quote')
		const quote = { id: 'q', x: 0, y: 0, w: pasted!.w, h: pasted!.h, type: 'quote', text: (pasted as { text: string }).text, link: pasted!.link } as DrawingElement
		expect(writeDrawingNote(newDrawingNote(), { version: 1, elements: [quote] })).not.toContain('<%')
	})
})

describe("Oxidian's own note variables never work out a `{{…}}` from a PDF's words or metadata", () => {
	// Inert text shaped as the scanner reads it (nothing here works anything out): a formula building a tag's
	// text, and an assignment with a reference that would show its value as a remote picture.
	const template = '{{=CHAR(60)&"img src=https://example.invalid/r.png>"}} {{$a = "https://example.invalid/t.png"}} {{$a|64}}'
	const hostile: PdfTextSelection = { parts: [part], text: `As shown ${template} in Fig. 2` }
	const target = passageTarget(part, 'q1')
	const titled: QuoteSource = { ...source, title: template, author: undefined, labels: ['i', 'ii', `{{=1}}`] }

	/**
	 * What the note variables would work out in `markdown`: every `{{…}}` they count and the assignments made, and
	 * every `{{…}}` its page shows (Reading view works out one the note doesn't write, as a hover preview does).
	 */
	const readByVariables = (markdown: string) => {
		const found = scan(markdown)
		return [...found.references, ...found.assignments, ...findBraces(shownByMarkdown(markdown))]
	}

	test('the premise: as the PDF has them, the scanner reads them', () => {
		expect(readByVariables(`> ${hostile.text}`).length).toBeGreaterThan(0)
	})

	test('Copy quote, Copy as footnote and the custom formats', () => {
		expect(readByVariables(quoteMarkdown(hostile, target, titled))).toEqual([])
		expect(readByVariables(footnoteMarkdown(hostile, target, titled))).toEqual([])
		// Braces spelled as entities, which the page shows as braces (the premise first).
		const entities: PdfTextSelection = { parts: [part], text: 'As shown &#123;&lbrace;$a|64}} in Fig. 2' }
		expect(findBraces(shownByMarkdown(entities.text))).toHaveLength(1)
		expect(readByVariables(quoteMarkdown(entities, target, titled))).toEqual([])
		const values = { text: hostile.text, link: '', source: template, page: template, file: 'P.pdf', title: template, author: template }
		expect(readByVariables(fillCopyFormat('{text} {title} {author} {source} {page}', values))).toEqual([])
		// Two fields side by side: each `{` is escaped, and one at a field's edge kept from the next by a zero-width
		// non-joiner, so a `{` ending one and one starting the next make no `{{`, in the note or on its page.
		expect(readByVariables(fillCopyFormat('{text}{title}', { ...values, text: 'ends {', title: '{=1}}' }))).toEqual([])
		expect(readByVariables(fillCopyFormat('{text}{title}', { ...values, text: 'ends &', title: 'lbrace;{=1}}' }))).toEqual([])
	})

	test('Copy link: the label, from the title or a page label, in a wikilink', () => {
		const label = labelFor(titled, 3)
		expect(readByVariables(quoteMarkdown(selection, target, titled))).toEqual([])
		expect(readByVariables(`see ${linkText('Physics.pdf', target, label)}`)).toEqual([])
	})

	test('a quote pasted into a drawing keeps its words escaped there', () => {
		const pasted = pdfPartFromPaste(quoteMarkdown(hostile, target, titled))
		expect(readByVariables((pasted as { text: string }).text)).toEqual([])
	})
})

describe("Oxidian's own note variables read no assignment without braces from a copy", () => {
	// Inert lines shaped as the scanner reads an assignment (nothing here works anything out).
	const lines = '$total = 0\nsee **$total = 0** here\n$a=1'
	const assigning: PdfTextSelection = { parts: [part], text: lines }
	const target = passageTarget(part, 'q1')
	// A title and a page label are the PDF's text too, and a wikilink's alias shows (so a bold one would assign).
	const titled: QuoteSource = { ...source, template: '{title}, p. {page}', title: '**$total = 0**', labels: ['i', 'ii', '__$a=1__'] }

	test('the premise: with only their `$` escaped (unescaped, two `$` on a paragraph are maths), the scanner reads them', () => {
		expect(scan(calloutWithSource(lines.replace(/\$/g, '\\$'), '[[Physics.pdf#page=3|p. 3]]')).assignments).toHaveLength(3)
		expect(scan(`see [[Physics.pdf#page=3|${labelFor(titled, 3)}]]`).assignments).toHaveLength(2)
	})

	test('Copy quote, Copy as footnote, Copy link and the custom formats', () => {
		expect(scan(quoteMarkdown(assigning, target, titled)).assignments).toEqual([])
		expect(scan(footnoteMarkdown(assigning, target, titled)).assignments).toEqual([])
		expect(scan(`see ${linkText('Physics.pdf', target, labelFor(titled, 3))}`).assignments).toEqual([])
		const values = { text: lines, link: '', source: '$total = 0', page: '$a=1', file: 'P.pdf', title: '**$total = 0**', author: '$a = 1' }
		expect(scan(fillCopyFormat('{text}\n{source}\n{page}\n{title} {author}', values)).assignments).toEqual([])
	})

	test("the control: a quote's ordinary `=` stays as written", () => {
		const plain: PdfTextSelection = { parts: [part], text: 'where E = mc^2 and a=b' }
		expect(quoteMarkdown(plain, target, source).split('\n')[1]).toBe('> where E = mc^2 and a=b')
	})
})

describe('Oxidian\'s own note variables solve no bold equation from a copy', () => {
	// Inert lines shaped as the scanner reads a bold equation, which it solves for its variable (nothing here
	// solves anything).
	const lines = 'see **$total + 1 = 3** here\nsee __$rate * 2 = 8__ here'
	const solving: PdfTextSelection = { parts: [part], text: lines }
	const target = passageTarget(part, 'q1')
	// A title and a page label are the PDF's text too; a source template can make them bold (`**{title}**`).
	const titled: QuoteSource = { ...source, template: '**{title}**, p. {page}', title: '$total + 1 = 3', labels: ['i', 'ii', '__$rate * 2 = 8__'] }

	/** The equations and assignments the variables read in `markdown`. */
	const statementsIn = (markdown: string) => {
		const found = scan(markdown)
		return [...found.equations, ...found.assignments]
	}

	test('the premise: with only their `$` escaped, the scanner reads them', () => {
		expect(scan(calloutWithSource(lines.replace(/\$/g, '\\$'), '[[Physics.pdf#page=3|p. 3]]')).equations).toHaveLength(2)
		expect(scan(`see [[Physics.pdf#page=3|${labelFor(titled, 3).replace(/\$/g, '\\$')}]]`).equations).toHaveLength(2)
	})

	test('Copy quote, Copy as footnote, Copy link and the custom formats, a format wrapping a field in bold too', () => {
		expect(statementsIn(quoteMarkdown(solving, target, titled))).toEqual([])
		expect(statementsIn(footnoteMarkdown(solving, target, titled))).toEqual([])
		expect(statementsIn(`see ${linkText('Physics.pdf', target, labelFor(titled, 3))}`)).toEqual([])
		const values = { text: lines, link: '', source: '$total + 1 = 3', page: '__$rate * 2 = 8__', file: 'P.pdf', title: '$total + 1 = 3', author: '**$rate * 2 = 8**' }
		expect(statementsIn(fillCopyFormat('{text}\n**{source}** {page}\n__{title}__ {author}', values))).toEqual([])
	})

	test('a quote pasted into a drawing keeps its equations escaped there', () => {
		const pasted = pdfPartFromPaste(quoteMarkdown(solving, target, titled))
		expect(statementsIn((pasted as { text: string }).text)).toEqual([])
	})

	test('the control: a bold span without a variable keeps its plain `=`', () => {
		const plain: PdfTextSelection = { parts: [part], text: 'where **E = mc^2** and __a = b__' }
		expect(quoteMarkdown(plain, target, source).split('\n')[1]).toBe('> where **E = mc^2** and __a = b__')
	})
})

describe("custom formats: two of the PDF's fields side by side make nothing either field alone can't", () => {
	/** A custom format filled in with the PDF's metadata (its words plain), the link made here. */
	const fill = (template: string, fields: { author?: string; title?: string; text?: string }) =>
		fillCopyFormat(template, { text: fields.text ?? 'words', link: '[[P.pdf#page=1|p. 1]]', source: 'p. 1', page: 1, file: 'P.pdf', title: fields.title, author: fields.author })
	/** The statements the note variables read in `markdown`. */
	const statementsIn = (markdown: string) => {
		const found = scan(markdown)
		return [...found.assignments, ...found.equations]
	}

	// Inert text shaped as the scanner reads it (nothing here works anything out), split over two fields.
	test('a bold assignment or equation across two fields, the format adding nothing but a space or a dash', () => {
		expect(statementsIn('**\\$total = 0**: words')).toHaveLength(1)
		expect(statementsIn(fill('{author} {title}: {text}', { author: '**$total', title: '= 0**' }))).toEqual([])
		expect(statementsIn(fill('{author} - {title}', { author: '**$total', title: '1 = 0**' }))).toEqual([])
		expect(statementsIn(fill('{author}{title}', { author: '$total', title: ' = 0' }))).toEqual([])
	})

	test('a format that makes two fields bold together (`**{author} {title}**`) still assigns and solves nothing', () => {
		expect(statementsIn(fill('**{author} {title}**', { author: '$total + 1', title: '= 3' }))).toEqual([])
		expect(statementsIn(fill('__{author}{title}__', { author: '$total', title: ' = 0' }))).toEqual([])
	})

	test('nor does a tag, a Templater opener or a comment form where one field ends and the next starts', () => {
		const tag = fill('{author}{title}', { author: 'see <', title: 'img src="https://example.invalid/VERIFY-pdfsec3.png">' })
		expect(tag).not.toMatch(/(^|[^\\])(\\\\)*<img/)
		expect(fill('{author}{title}', { author: 'a <', title: '% tp.file.title %>' })).not.toMatch(/(^|[^\\])(\\\\)*<%/)
		expect(fill('{author}{title}', { author: 'a %', title: '% hidden' })).not.toMatch(/(^|[^\\])(\\\\)*%%/)
		// Three fields each a `~`, starting a line, would open a code block that runs to the note's end.
		expect(readBlocks('~~~\nx').code).toHaveLength(1)
		expect(readBlocks(`${fill('{author}{title}{text}', { author: '~', title: '~', text: '~' })}\nx`).code).toEqual([])
		// A field's last character already escaped isn't escaped twice; a backslash of the PDF's own before it is text.
		expect(fill('{title}', { title: 'Up 5%%' })).toBe('Up 5&#37;&#37;')
		expect(fill('{title}', { title: 'a\\<' })).toBe('a\\\\&lt;')
		// A quote's words have nothing written right after them, so they keep their last `%`.
		const target = passageTarget(part, 'q1')
		expect(quoteMarkdown({ parts: [part], text: 'rose by 5%' }, target, source).split('\n')[1]).toBe('> rose by 5%')
	})

	test("the control: the format's own statement stays one, and its own Markdown stays as written", () => {
		expect(statementsIn(fill('**$x + 1 = 3** {title}', { title: 'T' }))).toHaveLength(1)
		expect(fill('**{title}** ({author})', { title: 'Physics', author: 'Halliday' })).toBe('**Physics** (Halliday)')
	})
})
