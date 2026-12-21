import { describe, expect, test } from 'bun:test'
import type { HighlightAnnotation, UserRect } from '../core/types'
import type { CommentThread } from './markdown'
import { escapeInline, type PageText, pdfToMarkdown, type TextItem } from './markdown'
import { joinPieces } from './markdown-layout'
import { buildRows, isAllowedUrl, listMarker } from './markdown-lines'
import { findBraces } from '../../variables/brace'
import { scan } from '../../variables/scan'
import { shownByMarkdown } from '../../../testing/markdown-shown'

/*
	Fixtures are built the way PDF.js reports text: one item per run of text, positioned by its baseline in
	user space (y up), with an advance width. A character is half an em wide unless `width` says otherwise;
	a justified line is given the column's full width, as a typesetter would stretch it.
*/

/** Fonts as the caller would describe them from PDF.js's `commonObjs`. */
const fonts = {
	R: { name: 'ABCDEF+Times-Roman' },
	B: { name: 'ABCDEF+Times-Bold' },
	I: { name: 'ABCDEF+Times-Italic' }
}

/** One text item. */
function t(str: string, x: number, y: number, options: { size?: number; font?: string; width?: number } = {}): TextItem {
	const size = options.size ?? 10
	return { str, transform: [size, 0, 0, size, x, y], width: options.width ?? str.length * size * 0.5, height: size, fontName: options.font ?? 'R', hasEOL: false }
}

/**
 * A paragraph: every line but the last justified to `width`, `lead` points apart, the first line indented by
 * `indent`. With `runsOn`, the last line is justified too: its sentence goes on in the next column or page.
 */
function para(lines: string[], x: number, y: number, options: { width: number; lead?: number; size?: number; indent?: number; font?: string; runsOn?: boolean }): TextItem[] {
	const lead = options.lead ?? 12
	return lines.map((line, i) => {
		const indent = i === 0 ? (options.indent ?? 0) : 0
		const last = i === lines.length - 1 && !options.runsOn
		return t(line, x + indent, y - i * lead, { size: options.size, font: options.font, width: last ? undefined : options.width - indent })
	})
}

/** Page furniture repeated on every page: a running header and a page number. */
const furniture = (page: number) => [t('Journal of Tests, Vol. 3', 72, 760, { font: 'I' }), t(String(page), 300, 40)]

describe('a paper: title, abstract, sections, running headers', () => {
	const pages: PageText[] = [
		{
			items: [
				...furniture(1),
				t('A Study of Layout', 200, 700, { size: 18, font: 'B' }),
				t('Alice Smith and Bob Jones', 220, 675, { font: 'I' }),
				t('Abstract', 72, 640, { font: 'B' }),
				...para(['We study how text items become a note. The method joins', 'lines into paragraphs and removes hyphen-', 'ation at line ends.'], 72, 626, { width: 468 }),
				t('1 Introduction', 72, 590, { size: 14, font: 'B' }),
				...para(['Documents arrive as PDF files. Their text is stored as', 'positioned items.'], 72, 570, { width: 468 }),
				...para(['A second paragraph starts with an indent and runs on', 'to a second line.'], 72, 546, { width: 468, indent: 12 })
			]
		},
		{
			items: [
				...furniture(2),
				t('1.1 Background', 72, 700, { size: 12, font: 'B' }),
				...para(['The background is short. It continues on the next line and', 'ends with COVID-', '19 as a compound, then the method keeps going across the page'], 72, 680, {
					width: 468,
					runsOn: true
				})
			]
		},
		{
			items: [...furniture(3), t('break and finishes here.', 72, 700), t('2 Results', 72, 670, { size: 14, font: 'B' }), t('It works.', 72, 650)]
		}
	]

	const expected = `[[Paper.pdf#page=1|p. 1]]

# A Study of Layout

Alice Smith and Bob Jones

#### Abstract

We study how text items become a note. The method joins lines into paragraphs and removes hyphenation at line ends.

## 1 Introduction

Documents arrive as PDF files. Their text is stored as positioned items.

A second paragraph starts with an indent and runs on to a second line.

[[Paper.pdf#page=2|p. 2]]

### 1.1 Background

The background is short. It continues on the next line and ends with COVID-19 as a compound, then the method keeps going across the page break and finishes here.

[[Paper.pdf#page=3|p. 3]]

## 2 Results

It works.
`

	test('converts to the expected note', () => {
		expect(pdfToMarkdown(pages, { file: 'Paper.pdf', fonts })).toBe(expected)
	})

	test('item order within a page does not change the note', () => {
		const shuffled = pages.map((page) => ({ ...page, items: [...page.items].reverse() }))
		expect(pdfToMarkdown(shuffled, { file: 'Paper.pdf', fonts })).toBe(expected)
	})

	test('page links can be turned off', () => {
		const note = pdfToMarkdown(pages, { file: 'Paper.pdf', fonts, pageLinks: false })
		expect(note).not.toContain('[[Paper.pdf')
		expect(note.startsWith('# A Study of Layout\n')).toBe(true)
		// With no page link between them, the paragraph still runs across the page break.
		expect(note).toContain('across the page break and finishes here.')
	})

	test('the running header and the page numbers are gone, and nothing else', () => {
		const note = pdfToMarkdown(pages, { fonts })
		expect(note).not.toContain('Journal of Tests')
		expect(note).not.toMatch(/^\d+$/m)
		expect(note).toContain('It works.')
	})
})

describe('a two-column page', () => {
	const left = ['Column text fills the left column and', 'keeps on going down the page so the', 'reader follows it line after line until', 'it reaches the bottom of the column and', 'then the sentence goes on in the right', 'column, which the converter must find']
	const right = ['before it reads the other words here.', 'This second paragraph is only in the', 'right column. It also fills its lines to', 'the edge like any justified text does', 'and stops at the end of this short line.', 'Done.']
	const items = [
		t('Two Columns', 260, 720, { size: 16, font: 'B' }),
		...para(left, 72, 690, { width: 216, runsOn: true }),
		...para(right.slice(0, 1), 324, 690, { width: 216 }),
		...para(right.slice(1, 5), 324, 678, { width: 216, indent: 10 }),
		// Indented like the paragraph before it: the only sign a new paragraph starts after a full line.
		t(right[5], 334, 630)
	]

	test('reads the left column, then the right, joining the sentence that crosses the gutter', () => {
		expect(pdfToMarkdown([{ items }], { fonts })).toBe(`# Two Columns

${left.join(' ')} ${right[0]}

${right.slice(1, 5).join(' ')}

Done.
`)
	})

	test('a single column of short lines is not mistaken for two columns', () => {
		const lines = ['Short line one.', 'Short line two.', 'Short line three.', 'Short line four.', 'Short line five.', 'Short line six.', 'Short line seven.', 'Short line eight.']
		const note = pdfToMarkdown([{ items: lines.map((line, i) => t(line, 72, 700 - i * 30)) }])
		expect(note).toBe(`${lines.join('\n\n')}\n`)
	})
})

describe('a list page', () => {
	const items = [
		t('Things to bring:', 72, 700),
		// The bullet is its own item, set apart by a tab: it must not turn the list into a table.
		t('•', 80, 684),
		t('a tent that sleeps two people and keeps out the', 96, 684, { width: 444 }),
		t('rain', 96, 672),
		t('•', 80, 660),
		t('a stove', 96, 660),
		t('•', 80, 648),
		t('water', 96, 648),
		t('•', 80, 636),
		t('a map', 96, 636),
		t('Steps:', 72, 620),
		t('1.', 80, 604),
		t('Pack the bag.', 96, 604),
		t('2. Walk to the lake.', 80, 592),
		t('a) Take the north path.', 104, 580),
		t('b) Rest at the bridge.', 104, 568),
		t('3. Pitch the tent.', 80, 556),
		t('That is all.', 72, 530)
	]

	test('bullets, numbers and nested letters become Markdown lists', () => {
		expect(pdfToMarkdown([{ items }])).toBe(`Things to bring:

- a tent that sleeps two people and keeps out the rain
- a stove
- water
- a map

Steps:

1. Pack the bag.
2. Walk to the lake.
\t- a) Take the north path.
\t- b) Rest at the bridge.
3. Pitch the tent.

That is all.
`)
	})

	test('list markers are read only at the start of a line and only before text', () => {
		expect(listMarker('• item')).toEqual({ kind: 'bullet', raw: '•' })
		expect(listMarker('- item')).toEqual({ kind: 'bullet', raw: '-' })
		expect(listMarker('* item')).toEqual({ kind: 'bullet', raw: '*' })
		expect(listMarker('12) item')).toEqual({ kind: 'number', raw: '12)', number: 12 })
		expect(listMarker('(c) item')).toEqual({ kind: 'label', raw: '(c)' })
		expect(listMarker('iv. item')).toEqual({ kind: 'label', raw: 'iv.' })
		expect(listMarker('1.5 million people')).toBeNull()
		expect(listMarker('2019. The year')).toBeNull()
		expect(listMarker('i.e. this')).toBeNull()
		expect(listMarker('-5 degrees')).toBeNull()
		expect(listMarker('•')).toBeNull()
	})
})

describe('a table page', () => {
	const row = (y: number, cells: [string, string, string], font = 'R') => [
		t(cells[0], 72, y, { font }),
		t(cells[1], 200, y, { font }),
		// Numbers are right-aligned at x = 400, so their left edges differ.
		t(cells[2], 400 - cells[2].length * 5, y, { font })
	]
	const items = [
		t('Results by city:', 72, 720),
		...row(700, ['City', 'Country', 'People'], 'B'),
		...row(686, ['Aarhus', 'Denmark', '285273']),
		...row(672, ['Oslo', 'Norway', '709037']),
		...row(658, ['Turku | Abo', 'Finland', '200526']),
		t('Source: national registers.', 72, 630)
	]

	test('rows whose columns line up become a Markdown table, with pipes escaped', () => {
		expect(pdfToMarkdown([{ items }], { fonts })).toBe(`Results by city:

| City | Country | People |
| --- | --- | --- |
| Aarhus | Denmark | 285273 |
| Oslo | Norway | 709037 |
| Turku \\| Abo | Finland | 200526 |

Source: national registers.
`)
	})

	test('two rows are not enough for a table', () => {
		const note = pdfToMarkdown([{ items: [...row(700, ['A', 'B', '1']), ...row(686, ['C', 'D', '2'])] }])
		expect(note).not.toContain('|')
	})

	test('rows where only one column lines up stay text', () => {
		// The labels share a left edge; the values after the wide gaps sit anywhere.
		const ragged = [t('Name', 72, 700), t('here', 150, 700), t('More', 72, 686), t('words', 260, 686), t('Last', 72, 672), t('text', 330, 672)]
		expect(pdfToMarkdown([{ items: ragged }])).not.toContain('|')
	})
})

describe('hyphenation and joining', () => {
	const join = (a: string, b: string) => joinPieces([{ text: a }], [{ text: b }]).map((p) => p.text).join('')

	test('a word broken at a line end is put back together only when the next line starts in lowercase', () => {
		expect(join('removes hyphen-', 'ation here')).toBe('removes hyphenation here')
		expect(join('the well-', 'Known case')).toBe('the well-Known case')
		expect(join('COVID-', '19 cases')).toBe('COVID-19 cases')
		expect(join('a soft hyph\u00AD', 'enation')).toBe('a soft hyphenation')
		expect(join('a dash -', 'then more')).toBe('a dash - then more')
		expect(join('plain', 'words')).toBe('plain words')
	})

	test('a short line ending a sentence ends its paragraph, even without an indent or extra space', () => {
		const items = [...para(['Block paragraphs have no indent at all, so a short last line', 'is the sign.'], 72, 700, { width: 468 }), ...para(['The next paragraph starts at the margin.'], 72, 676, { width: 468 })]
		expect(pdfToMarkdown([{ items }])).toBe('Block paragraphs have no indent at all, so a short last line is the sign.\n\nThe next paragraph starts at the margin.\n')
	})

	test('a full line that ends a sentence at a page end does not run into the next page', () => {
		const sentence = 'This line runs right to the margin and ends its sentence here.'
		const pages = [{ items: [t('Opening words of the page run on to the next line and', 72, 712, { width: 468 }), t(sentence, 72, 700, { width: 468 })] }, { items: [t('a new paragraph that happens to start in lowercase.', 72, 700)] }]
		expect(pdfToMarkdown(pages)).toBe(`Opening words of the page run on to the next line and ${sentence}\n\na new paragraph that happens to start in lowercase.\n`)
	})

	test('a link broken across two lines stays one link', () => {
		const joined = joinPieces([{ text: 'see ' }, { text: 'the', url: 'https://x.test' }], [{ text: 'docs', url: 'https://x.test' }, { text: ' now' }])
		expect(joined).toEqual([{ text: 'see ' }, { text: 'the docs', url: 'https://x.test' }, { text: ' now' }])
	})
})

describe('repeated headers and footers', () => {
	const page = (n: number, extra: TextItem[] = []) => ({ items: [t('Running Title', 72, 760), ...extra, t(`Body text of page number ${n}.`, 72, 700), t(`Page ${n} of 5`, 280, 40)] })

	test('a header on every page and a numbered footer are dropped; the body stays', () => {
		const note = pdfToMarkdown([1, 2, 3, 4, 5].map((n) => page(n)))
		expect(note).not.toContain('Running Title')
		expect(note).not.toContain('of 5')
		for (const n of [1, 2, 3, 4, 5]) expect(note).toContain(`Body text of page number ${n}.`)
	})

	test('alternating headers (odd and even pages) are both dropped', () => {
		const pages = [1, 2, 3, 4, 5, 6].map((n) => ({ items: [t(n % 2 ? 'Book Title' : 'Chapter Name', 72, 760), t(`Text ${n}.`, 72, 700), t(String(n), 300, 40)] }))
		const note = pdfToMarkdown(pages)
		expect(note).not.toContain('Book Title')
		expect(note).not.toContain('Chapter Name')
		expect(note).toContain('Text 6.')
	})

	test('exactly 60% of the pages is enough: 3 of 5 drops the line', () => {
		const pages = [1, 2, 3, 4, 5].map((n) => ({ items: [t(n <= 3 ? 'Draft' : `Heading ${'x'.repeat(n)}`, 72, 760), t(`Text ${n}.`, 72, 700), t('Footer', 72, 40)] }))
		expect(pdfToMarkdown(pages)).not.toContain('Draft')
	})

	test('a line at the top of fewer than 60% of the pages is kept, and a single page keeps everything', () => {
		const pages = [1, 2, 3, 4, 5].map((n) => ({ items: [t(n <= 2 ? 'Draft' : `Heading ${'x'.repeat(n)}`, 72, 760), t(`Text ${n}.`, 72, 700), t('Footer', 72, 40)] }))
		expect(pdfToMarkdown(pages)).toContain('Draft')
		expect(pdfToMarkdown([page(1)])).toContain('Running Title')
	})
})

describe('lines and spacing', () => {
	test('spaces come from gaps between items, not from item boundaries', () => {
		const rows = buildRows([t('Hel', 72, 700), t('lo', 87, 700), t('world', 100, 700)])
		expect(rows[0].segments.map((s) => s.pieces.map((p) => p.text).join(''))).toEqual(['Hello world'])
	})

	test('a superscript joins its line instead of making a line of its own', () => {
		const note = pdfToMarkdown([{ items: [t('Energy is mc', 72, 700), t('2', 132, 704, { size: 6 }), t(' here.', 135, 700)] }])
		expect(note).toBe('Energy is mc2 here.\n')
	})

	test('text drawn twice to fake bold is read once', () => {
		const note = pdfToMarkdown([{ items: [t('Bold', 72, 700), t('Bold', 72.3, 700), t('words.', 96, 700)] }])
		expect(note).toBe('Bold words.\n')
	})

	test('rotated text (a margin stamp) is skipped', () => {
		const stamp: TextItem = { ...t('arXiv:2401.00001', 20, 300), transform: [0, 10, -10, 0, 20, 300] }
		expect(pdfToMarkdown([{ items: [stamp, t('Body.', 72, 700)] }])).toBe('Body.\n')
	})

	test('bold comes from the caller flag first, then the font name', () => {
		const items = [t('Heading Here', 72, 700, { font: 'X' }), t('Body text follows.', 72, 680)]
		expect(pdfToMarkdown([{ items }], { fonts: { X: { name: 'Plain', bold: true } } })).toBe('# Heading Here\n\nBody text follows.\n')
		expect(pdfToMarkdown([{ items }], { fonts: { X: { name: 'Inter-SemiBold' } } })).toBe('# Heading Here\n\nBody text follows.\n')
		expect(pdfToMarkdown([{ items }], { fonts: { X: { name: 'Inter-Regular' } } })).not.toContain('#')
	})

	test('a long passage in a large font is a paragraph, not a heading', () => {
		const big = para(['This introduction is set large on purpose and it runs', 'for several lines so it reads as text, not a title, and it', 'keeps going for a third line and then a fourth one', 'before it ends.'], 72, 700, { width: 468, size: 14, lead: 17 })
		const note = pdfToMarkdown([{ items: [...big, t('Body.', 72, 600)] }])
		expect(note.startsWith('This introduction')).toBe(true)
	})
})

describe('links', () => {
	/** The rectangle a link annotation would have over `words` within `item`, assuming even character widths. */
	const span = (item: TextItem, words: string): UserRect => {
		const at = item.str.indexOf(words)
		const perChar = item.width / item.str.length
		const [x, y] = [item.transform[4], item.transform[5]]
		return [x + at * perChar, y - 3, x + (at + words.length) * perChar, y + 9]
	}

	test('web and mail links attach to their words; other schemes are dropped, keeping the text', () => {
		const items = [t('Read the docs or mail us or run this.', 72, 700)]
		const links = [
			{ rect: span(items[0], 'the docs'), url: 'https://example.com/a b' },
			{ rect: span(items[0], 'mail us'), url: 'mailto:us@example.com' },
			{ rect: span(items[0], 'run this.'), url: 'javascript:alert(1)' }
		]
		expect(pdfToMarkdown([{ items, links }])).toBe('Read [the docs](https://example.com/a%20b) or [mail us](mailto:us@example.com) or run this.\n')
	})

	test('text that spells an image or a link stays text: no remote picture loads, no link the allowlist never saw', () => {
		const items = [t('See ![](https://tracker.example/p.png) and [click](https://evil.example) here.', 72, 700)]
		const note = pdfToMarkdown([{ items }])
		expect(note).toBe('See !\\[\\](https://tracker.example/p.png) and \\[click\\](https://evil.example) here.\n')
		// No unescaped bracket is left to open a link or an embed.
		expect(note.replace(/\\[[\]]/g, '')).not.toMatch(/[[\]]/)
	})

	test('a ! from the PDF right before one of its real links stays text: the link never becomes an image', () => {
		const items = [t('Look!', 72, 700), t('here', 97, 700)]
		const links = [{ rect: span(items[1], 'here'), url: 'https://example.invalid/p.png' }]
		const note = pdfToMarkdown([{ items, links }])
		// (`&#33;`, not `\!`: a table writer's doubled backslash would bring the image back.)
		expect(note).toBe('Look&#33;[here](https://example.invalid/p.png)\n')
		// Every `!` before a `[` is escaped (an odd number of backslashes before it).
		expect(note).not.toMatch(/(^|[^\\])(\\\\)*!\[/)
		// A backslash of the PDF's own before the `!` is kept as text, and the `!` is still escaped.
		const slashed = [t('Look\\!', 72, 700), t('here', 102, 700)]
		expect(pdfToMarkdown([{ items: slashed, links: [{ rect: span(slashed[1], 'here'), url: 'https://example.invalid/p.png' }] }])).toBe('Look\\\\&#33;[here](https://example.invalid/p.png)\n')
	})

	test("the note PDF to Markdown creates never holds Templater's `<%`, even split across two text items", () => {
		// Inert commands shaped as Templater reads them; it runs `<% … %>` in a note as it's created.
		const whole = [t('Run <% tp.date.now() %> now', 72, 700)]
		expect(pdfToMarkdown([{ items: whole }])).not.toContain('<%')
		// A `<` ending one text item and a `%` starting the next, touching: merged into one piece, then escaped.
		// (Only a link splits text into pieces, and its `[` or `)` stands between them.)
		const split = [t('a <', 72, 680), t('% x %>', 87, 680)]
		const links = [{ rect: span(split[1], '% x %>'), url: 'https://example.invalid/' }]
		expect(pdfToMarkdown([{ items: split }])).toBe('a &lt;% x %>\n')
		expect(pdfToMarkdown([{ items: split, links }])).not.toContain('<%')
		expect(escapeInline('<%* x %>')).toBe('&lt;%\\* x %>')
	})

	test("Oxidian's own note variables read no `{{…}}` in the note PDF to Markdown creates, even split across two text items", () => {
		// Inert text shaped as the scanner reads it (nothing here works anything out).
		const template = '{{=CHAR(60)&"img src=https://example.invalid/r.png>"}} {{$a = "https://example.invalid/t.png"}} {{$a|64}}'
		/**
		 * What the note variables would work out in `markdown`: every `{{…}}` they count and the assignments made,
		 * and every `{{…}}` its page shows (Reading view works out one the note doesn't write, as a hover preview does).
		 */
		const readByVariables = (markdown: string) => {
			const found = scan(markdown)
			return [...found.references, ...found.assignments, ...findBraces(shownByMarkdown(markdown))]
		}
		expect(readByVariables(template).length).toBeGreaterThan(0)
		expect(readByVariables(pdfToMarkdown([{ items: [t(`Shown ${template} here`, 72, 700)] }]))).toEqual([])
		// A `{` ending one text item and a `{` starting the next, apart by a link's `[`, or merged into one piece.
		const split = [t('a {', 72, 680), t('{=1}}', 87, 680)]
		const links = [{ rect: span(split[1], '{=1}}'), url: 'https://example.invalid/' }]
		expect(readByVariables(pdfToMarkdown([{ items: split }]))).toEqual([])
		expect(readByVariables(pdfToMarkdown([{ items: split, links }]))).toEqual([])
		// (A zero-width non-joiner between two braces, and before the first, so the page shows no `{{` either.)
		expect(escapeInline('{{=1}}')).toBe('&#8204;\\{&#8204;\\{=1}}')
		expect(escapeInline('&#123;&lbrace;')).toBe('\\&#123;\\&lbrace;')
	})

	test("Oxidian's own note variables read no assignment without braces in the note PDF to Markdown creates; another `=` stays", () => {
		// Inert lines shaped as the scanner reads an assignment (nothing here works anything out).
		for (const line of ['$total = 0', 'see __$total = 0__ here', '$a=1']) {
			expect(scan(line).assignments).not.toEqual([])
			expect(scan(pdfToMarkdown([{ items: [t(line, 72, 700)] }])).assignments).toEqual([])
		}
		expect(escapeInline('$total = 0')).toBe('\\$total \\= 0')
		expect(pdfToMarkdown([{ items: [t('where E = mc^2 and a=b', 72, 700)] }])).toBe('where E = mc^2 and a=b\n')
	})

	test('nor a bold equation: its markers are escaped, so it is no bold span', () => {
		// Inert lines shaped as the scanner reads a bold equation, which it solves for its variable.
		for (const line of ['see **$total + 1 = 3** here', 'see __$total + 1 = 3__ here']) {
			expect(scan(line).equations).not.toEqual([])
			const found = scan(pdfToMarkdown([{ items: [t(line, 72, 700)] }]))
			expect([...found.equations, ...found.assignments]).toEqual([])
		}
	})

	test('a real link’s words keep their brackets escaped once', () => {
		const items = [t('See [1] here.', 72, 700)]
		const links = [{ rect: span(items[0], '[1]'), url: 'https://example.com/ref' }]
		expect(pdfToMarkdown([{ items, links }])).toBe('See [\\[1\\]](https://example.com/ref) here.\n')
	})

	test('only http, https and mailto pass', () => {
		expect(isAllowedUrl('HTTPS://example.com')).toBe(true)
		expect(isAllowedUrl('mailto:a@b.c')).toBe(true)
		expect(isAllowedUrl('javascript:alert(1)')).toBe(false)
		expect(isAllowedUrl('file:///etc/passwd')).toBe(false)
		expect(isAllowedUrl('obsidian://open?vault=x')).toBe(false)
		expect(isAllowedUrl('https://')).toBe(false)
		expect(isAllowedUrl('https://a.b/\u0000x')).toBe(false)
	})

	test('a link whose words wrap onto the next line is written once', () => {
		const items = para(['The guide at the project site explains the steps for each', 'release in detail.'], 72, 700, { width: 468 })
		const url = 'https://example.com/guide'
		const links = [
			{ rect: span(items[0], 'for each'), url },
			{ rect: span(items[1], 'release'), url }
		]
		expect(pdfToMarkdown([{ items, links }])).toBe(`The guide at the project site explains the steps [for each release](${url}) in detail.\n`)
	})
})

describe('images, escaping and output', () => {
	test('image placeholders sit at their place in the reading order', () => {
		const items = [t('Above the figure.', 72, 700), t('Below the figure.', 72, 500)]
		const note = pdfToMarkdown([{ items, images: [{ name: 'Paper-p1-img1.png', y: 680 }] }])
		expect(note).toBe('Above the figure.\n\n![[Paper-p1-img1.png]]\n\nBelow the figure.\n')
	})

	test('a page with no text still gets its page link and its image', () => {
		expect(pdfToMarkdown([{ items: [], images: [{ name: 'scan-1.png', y: 792 }] }], { file: 'Scan.pdf' })).toBe('[[Scan.pdf#page=1|p. 1]]\n\n![[scan-1.png]]\n')
	})

	test('an empty PDF gives an empty note', () => {
		expect(pdfToMarkdown([])).toBe('')
		expect(pdfToMarkdown([{ items: [] }])).toBe('')
	})

	test('Markdown and Obsidian syntax in the text is escaped', () => {
		expect(escapeInline('costs $5 and $10')).toBe('costs \\$5 and \\$10')
		expect(escapeInline('a [[link]] and %%note%%')).toBe('a \\[\\[link\\]\\] and &#37;&#37;note&#37;&#37;')
		expect(escapeInline('Smith* and *Jones')).toBe('Smith\\* and \\*Jones')
		expect(escapeInline('#tag and C# and x^2 and end ^block')).toBe('\\#tag and C# and x^2 and end \\^block')
		// Even inside a word: "a<b>c" would otherwise open a bold tag.
		expect(escapeInline('<script> a<b 1 < 2')).toBe('&lt;script> a&lt;b 1 < 2')
		expect(escapeInline('snake_case _under_')).toBe('snake_case \\_under\\_')
		expect(escapeInline('C:\\path')).toBe('C:\\\\path')
	})

	test('a paragraph that looks like a heading, quote or numbered list is escaped at its start', () => {
		const note = pdfToMarkdown([{ items: [t('> not a quote', 72, 700), t('2019. A year.', 72, 670), t('+ plus', 72, 640)] }])
		expect(note).toBe('\\> not a quote\n\n2019\\. A year.\n\n\\+ plus\n')
	})
})

describe('the annotations section', () => {
	const base = { map: 0 }
	const highlights: HighlightAnnotation[] = [
		{ ...base, id: 'h2', type: 'highlight', page: 3, color: 'yellow', quads: [[72, 500, 200, 512]], quote: { exact: 'second $quote', prefix: '', suffix: '' } },
		{ ...base, id: 'h1', type: 'highlight', page: 1, color: 'yellow', quads: [[72, 600, 300, 612]], quote: { exact: 'first line\nsecond line', prefix: '', suffix: '' }, selection: [1, 2, 3, 4] }
	]
	const comments: CommentThread[] = [
		{ id: 'c2', page: 1, anchor: 'h1', text: 'Later thought.', time: '2026-02-01T00:00:00Z' },
		{ id: 'c1', page: 1, anchor: 'h1', text: 'First **thought**.', time: '2026-01-01T00:00:00Z', replies: [{ text: 'A reply\nover two lines', time: '2026-01-02T00:00:00Z' }] },
		{ id: 'c3', page: 2, at: { x: 10, y: 10 }, text: 'A loose note.', time: '2026-01-05T00:00:00Z' }
	]

	test('highlights become quote callouts with links, in page order, with their comments under them', () => {
		const note = pdfToMarkdown([{ items: [t('Body.', 72, 700)] }], { file: 'P.pdf', pageLinks: false, annotations: { highlights, comments } })
		expect(note).toBe(`Body.

## Annotations

> [!quote] [[P.pdf#page=1&selection=1,2,3,4|p. 1]]
> first line
> second line

First **thought**.

- A reply
  over two lines

Later thought.

> [!quote] [[P.pdf#page=3&rect=72,500,200,512|p. 3]]
> second \\$quote

> [!note] [[P.pdf#page=2|p. 2]]
> A loose note.
`)
	})

	test('a custom link writer is used, and no annotations means no section', () => {
		const note = pdfToMarkdown([], { annotations: { highlights: highlights.slice(0, 1), heading: 'Highlights' }, annotationLink: (a) => `<${a.id}>` })
		expect(note).toBe('## Highlights\n\n> [!quote] <h2>\n> second \\$quote\n')
		expect(pdfToMarkdown([{ items: [t('Body.', 72, 700)] }], { annotations: {} })).toBe('Body.\n')
	})
})
