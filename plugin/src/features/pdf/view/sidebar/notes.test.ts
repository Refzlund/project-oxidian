import { describe, expect, test } from 'bun:test'
import { readBlocks } from '../../../variables/blocks'
import { scan } from '../../../variables/scan'
import { notesMarkdown } from './markdown'
import { anyNote, colorKey, groupNotes, matchesFilter, noteFacets, toggleFilter } from './notes'
import type { SidebarNote } from './source'

/** A note with defaults; tests set what they look at. */
const note = (fields: Partial<SidebarNote> & Pick<SidebarNote, 'id'>): SidebarNote => ({
	kind: 'highlight',
	page: 1,
	top: 0,
	text: '',
	origin: 'oxidian',
	target: { page: fields.page ?? 1, id: fields.id },
	...fields
})

describe('colorKey', () => {
	test('drops the opacity and case', () => {
		expect(colorKey('yellow/50')).toBe('yellow')
		expect(colorKey('#FF8800')).toBe('#ff8800')
	})

	test('null for no colour', () => {
		expect(colorKey(undefined)).toBeNull()
		expect(colorKey('')).toBeNull()
		expect(colorKey('none')).toBeNull()
	})
})

describe('groupNotes', () => {
	test('reading order: page, then top to bottom', () => {
		const notes = [note({ id: 'c', page: 2, top: 0.1 }), note({ id: 'b', page: 1, top: 0.8 }), note({ id: 'a', page: 1, top: 0.2 })]
		expect(groupNotes([notes]).ours.map((n) => n.id)).toEqual(['a', 'b', 'c'])
	})

	test('equal places keep a steady order by kind, then id', () => {
		const notes = [note({ id: 'z', kind: 'drawing' }), note({ id: 'y', kind: 'highlight' }), note({ id: 'x', kind: 'drawing' })]
		expect(groupNotes([notes]).ours.map((n) => n.id)).toEqual(['y', 'x', 'z'])
	})

	test("the PDF's own annotations are listed apart", () => {
		const groups = groupNotes([[note({ id: 'ours' }), note({ id: 'theirs', origin: 'pdf' })]])
		expect(groups.ours.map((n) => n.id)).toEqual(['ours'])
		expect(groups.pdf.map((n) => n.id)).toEqual(['theirs'])
	})

	test("merges a provider's notes, each id once", () => {
		const view = [note({ id: 'h1', page: 3 })]
		const comments = [note({ id: 'c1', kind: 'comment', page: 1 }), note({ id: 'h1', page: 9 })]
		expect(groupNotes([view, comments]).ours.map((n) => `${n.id}@${n.page}`)).toEqual(['c1@1', 'h1@3'])
	})

	test('filters by kind and colour together', () => {
		const notes = [note({ id: 'y', color: 'yellow' }), note({ id: 'y50', color: 'yellow/50' }), note({ id: 'g', color: 'green' }), note({ id: 'd', kind: 'drawing', color: 'yellow' }), note({ id: 'plain' })]
		const filter = { colors: new Set(['yellow']), kinds: new Set(['highlight'] as const) }
		expect(groupNotes([notes], filter).ours.map((n) => n.id)).toEqual(['y', 'y50'])
	})
})

describe('matchesFilter', () => {
	test('a colour filter hides colourless notes; no filter shows everything', () => {
		const plain = note({ id: 'p' })
		expect(matchesFilter(plain, anyNote)).toBe(true)
		expect(matchesFilter(plain, { ...anyNote, colors: new Set(['red']) })).toBe(false)
	})
})

describe('noteFacets', () => {
	test('only what is present: theme colours in palette order, then hex codes, kinds in kind order', () => {
		const notes = [note({ id: '1', color: 'green' }), note({ id: '2', color: '#00aaff', kind: 'drawing' }), note({ id: '3', color: 'red/40', kind: 'comment' }), note({ id: '4', kind: 'bookmark' })]
		expect(noteFacets([notes])).toEqual({ colors: ['red', 'green', '#00aaff'], kinds: ['highlight', 'drawing', 'bookmark', 'comment'] })
	})
})

describe('toggleFilter', () => {
	test('switches a value on and off without changing the old filter', () => {
		const on = toggleFilter(anyNote, 'kinds', 'quote')
		expect([...on.kinds]).toEqual(['quote'])
		expect(anyNote.kinds.size).toBe(0)
		expect(toggleFilter(on, 'kinds', 'quote').kinds.size).toBe(0)
	})
})

describe('notesMarkdown', () => {
	const source = { linkpath: 'Paper.pdf', sourceLabel: (page: number) => `*Paper*, p. ${page}` }

	test('a highlight is a quote callout with its source link', () => {
		const md = notesMarkdown({ ours: [note({ id: 'h1', page: 3, text: 'The words\nwrap here' })], pdf: [] }, source)
		expect(md).toBe('> [!quote]\n> The words\n> wrap here\n> — [[Paper.pdf#page=3&id=h1|*Paper*, p. 3]]')
	})

	test('other notes are one list, linked first, multi-line text kept in the item', () => {
		const ours = [note({ id: 'b1', kind: 'bookmark', page: 2, text: 'Results' }), note({ id: 'c1', kind: 'comment', page: 2, text: 'Check this\n\nand that', author: 'Arthur' }), note({ id: 'd1', kind: 'drawing', page: 4 })]
		expect(notesMarkdown({ ours, pdf: [] }, source)).toBe(
			['- [[Paper.pdf#page=2&id=b1|*Paper*, p. 2]]: Results', '- [[Paper.pdf#page=2&id=c1|*Paper*, p. 2]]: Check this (Arthur)', '', '  and that', '- [[Paper.pdf#page=4&id=d1|*Paper*, p. 4]]: Drawing'].join('\n')
		)
	})

	test('callouts and lists stand apart; the PDF part follows under its heading', () => {
		const ours = [note({ id: 'h1', text: 'Quoted' }), note({ id: 'b1', kind: 'bookmark', text: 'Mark' })]
		const pdf = [note({ id: 'p1', kind: 'comment', origin: 'pdf', text: 'Old note', target: { page: 1, annotation: '12R' } })]
		const md = notesMarkdown({ ours, pdf }, source)
		expect(md.split('\n\n')).toEqual([
			'> [!quote]\n> Quoted\n> — [[Paper.pdf#page=1&id=h1|*Paper*, p. 1]]',
			'- [[Paper.pdf#page=1&id=b1|*Paper*, p. 1]]: Mark',
			'**From the PDF**',
			'- [[Paper.pdf#page=1&annotation=12R|*Paper*, p. 1]]: Old note'
		])
	})

	test("the PDF's words and page labels can't embed or link; our own notes keep their Markdown", () => {
		// A page label (`/PageLabels`) is the PDF's text.
		const labelled = { linkpath: 'Paper.pdf', sourceLabel: () => '*Paper*, p. 1] ![](https://t.example/l) [x' }
		const ours = [note({ id: 'h1', text: 'Look ![](https://t.example/h)' }), note({ id: 'c1', kind: 'comment', text: 'See **[[Notes]]**' })]
		const pdf = [note({ id: 'p1', kind: 'comment', origin: 'pdf', text: '![](https://t.example/p)', author: '<img src=x>', target: { page: 1, annotation: '12R' } })]
		expect(notesMarkdown({ ours, pdf }, labelled).split('\n\n')).toEqual([
			'> [!quote]\n> Look &#33;\\[\\](https://t.example/h)\n> — [[Paper.pdf#page=1&id=h1|*Paper*, p. 1) !()(https://t.example/l) (x]]',
			'- [[Paper.pdf#page=1&id=c1|*Paper*, p. 1) !()(https://t.example/l) (x]]: See **[[Notes]]**',
			'**From the PDF**',
			'- [[Paper.pdf#page=1&annotation=12R|*Paper*, p. 1) !()(https://t.example/l) (x]]: &#33;\\[\\](https://t.example/p) (&lt;img src=x>)'
		])
	})

	test('Copy all as Markdown: a label with a lone carriage return stays one line in every link', () => {
		const labelled = { linkpath: 'Paper.pdf', sourceLabel: () => 'T\r<img src="https://example.invalid/b.png">, p. 1' }
		const md = notesMarkdown({ ours: [note({ id: 'h1', text: 'Words' }), note({ id: 'b1', kind: 'bookmark', text: 'Mark' })], pdf: [] }, labelled)
		expect(md).not.toMatch(/[\r\u2028\u2029]/)
		expect(md).toContain('|T <img src="https://example.invalid/b.png">, p. 1]]')
	})

	test('a highlight with no words is a list item; no notes is empty', () => {
		expect(notesMarkdown({ ours: [note({ id: 'h2', text: '  ' })], pdf: [] }, source)).toBe('- [[Paper.pdf#page=1&id=h2|*Paper*, p. 1]]: Highlight')
		expect(notesMarkdown({ ours: [], pdf: [] }, source)).toBe('')
	})
})

describe("Copy all as Markdown: the PDF's own comments give no note variable a value", () => {
	const source = { linkpath: 'Paper.pdf', sourceLabel: (page: number) => `*Paper*, p. ${page}` }
	/** The PDF's own comment, its words (`/Contents`) and author (`/T`) as the PDF has them. */
	const own = (text: string, author?: string) => note({ id: 'p1', kind: 'comment', origin: 'pdf', text, author, target: { page: 1, annotation: '12R' } })
	/** The export as pasted: Obsidian's editor reads a lone `\r` as a line break (CodeMirror's `/\r\n?|\n/`). */
	const pasted = (markdown: string) => markdown.split(/\r\n?|\n/).join('\n')
	/** The statements and code blocks the variables would read in the pasted export. */
	const readByVariables = (markdown: string) => {
		const text = pasted(markdown)
		const found = scan(text)
		return { statements: [...found.assignments, ...found.equations].map((s) => s.start), code: readBlocks(text).code.length }
	}

	// Inert lines shaped as the scanner reads them (nothing here works anything out): each whitespace the scanner's
	// widest reader takes before `=`, in a tilde fence; a lone `\r` splitting a line the escaper saw as one.
	const spaces = ['\u00a0', '\u000b', '\u3000', '\u2003', '\ufeff']
	const fenced = (space: string) => `Comment\n~~~\n$total${space}= 0\n~~~`
	const split = 'see **x\r**$total + 1 = 3** here'

	test('the premise: as the PDF has them (only `$` escaped), the scanner reads each', () => {
		for (const space of spaces) expect(readByVariables(fenced(space).replace(/\$/g, '\\$')).statements).not.toEqual([])
		expect(readByVariables(pasted(split).replace(/\$/g, '\\$')).statements).not.toEqual([])
	})

	test('a fence in a comment opens no code block, whatever the space before `=`, in its words or its author', () => {
		for (const space of spaces) {
			expect(readByVariables(notesMarkdown({ ours: [], pdf: [own(fenced(space))] }, source))).toEqual({ statements: [], code: 0 })
			expect(readByVariables(notesMarkdown({ ours: [], pdf: [own('Comment', fenced(space))] }, source))).toEqual({ statements: [], code: 0 })
		}
	})

	test('a lone `\\r` is a line break before the escaper looks, as it is once pasted', () => {
		const md = notesMarkdown({ ours: [], pdf: [own(split)] }, source)
		expect(md).not.toContain('\r')
		expect(readByVariables(md).statements).toEqual([])
	})

	test('a language fence (`~~~dataviewjs`) reaches no other plugin, in a comment or a quote', () => {
		const code = '~~~dataviewjs\nrequire("x").y("VERIFY-pdfsec3")\n~~~'
		expect(readBlocks(code).code.length).toBe(1)
		const ours = [note({ id: 'h1', text: code })]
		expect(readByVariables(notesMarkdown({ ours, pdf: [own(code)] }, source)).code).toBe(0)
	})

	test('a comment and its author written on one line make no statement together', () => {
		// Inert text shaped as the scanner reads a bold equation once the two meet (nothing here solves anything).
		const words = 'Approved **$total + 1 *'
		const author = '2) = 7**'
		// The premise: each alone is nothing, and the two as the line joins them, only `$` escaped, are an equation.
		expect(readByVariables(notesMarkdown({ ours: [], pdf: [own(words)] }, source)).statements).toEqual([])
		expect(readByVariables(notesMarkdown({ ours: [], pdf: [own('Approved', author)] }, source)).statements).toEqual([])
		expect(scan('- x: Approved **\\$total + 1 * (2) = 7**)').equations).toHaveLength(1)
		expect(readByVariables(notesMarkdown({ ours: [], pdf: [own(words, author)] }, source)).statements).toEqual([])
		// Our own comment keeps its Markdown: its statement is the person's.
		const mine = note({ id: 'c1', kind: 'comment', text: 'so **$rate + 1 = 3**', author: 'Arthur' })
		expect(readByVariables(notesMarkdown({ ours: [mine], pdf: [] }, source)).statements).toHaveLength(1)
	})
})
