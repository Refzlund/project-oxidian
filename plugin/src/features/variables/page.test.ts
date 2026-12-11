import { describe, expect, test } from 'bun:test'
import { scan } from './scan'

/*
	Where Reading view shows each `{{…}}` (see page.ts). The cases are Obsidian's own renderings, measured
	in its Reading view (`MarkdownRenderer.render`): what each one shows is in its comment. They use
	references (`{{\$a1}}`), which stay in the scan wherever they sit; a calculation the page shows nowhere
	is left out of it (see the last cases).
*/

/** Each `{{…}}` of the note by its text: where Reading view shows it. */
const places = (note: string) => {
	const s = scan(note)
	return [...s.references, ...(s.escaped ?? [])]
		.sort((a, b) => a.start - b.start)
		.map((r) => [r.raw, r.hidden ? 'hidden' : r.footnote ? `footnote ${r.footnote}` : 'shown'])
}

describe('a {{…}} shown nowhere on the page', () => {
	test('in a link’s destination or title, but not in its text', () => {
		// `<a href="u{{$a2}}">b</a>`, `<a href="p {{$a3}}" title="t {{$a4}}">c</a>`
		expect(places('[b](u{{\\$a2}}) and [c](<p {{\\$a3}}> "t {{\\$a4}}") and [label {{\\$a5}}](x)')).toEqual([
			['\\$a2', 'hidden'],
			['\\$a3', 'hidden'],
			['\\$a4', 'hidden'],
			['\\$a5', 'shown']
		])
		// `<a href="a(b){{$a18}}">x</a>`, `<a href="e{{$a19}}">z</a>`
		expect(places('[x](a(b){{\\$a18}}) [z]( e{{\\$a19}} ) [w]({{\\$a17}})')).toEqual([
			['\\$a18', 'hidden'],
			['\\$a19', 'hidden'],
			['\\$a17', 'hidden']
		])
	})

	test('no link: a destination holding a space, or a bracket and parenthesis apart, shows as text', () => {
		// `[a](x {{$a1}} y)`, `a [b {{$a15}}] (c) and [d](e` stay text.
		expect(places('[a](x {{\\$a1}} y) and [b {{\\$a15}}] (c) and [d]({{\\$a6}}')).toEqual([
			['\\$a1', 'shown'],
			['\\$a15', 'shown'],
			['\\$a6', 'shown']
		])
	})

	test('an image, an embed, and a wikilink’s target when it has an alias', () => {
		// `<span class="internal-embed" alt="alt {{$a5}}">`, `<a href="Note">al {{$a7}}</a>`, `<a href="No{{$a8}}te">No{{$a8}}te</a>`
		expect(places('![alt {{\\$a5}}](img.png) ![[pic.png|w {{\\$a6}}]] [[No{{\\$a9}}te|al {{\\$a7}}]] [[No{{\\$a8}}te]]')).toEqual([
			['\\$a5', 'hidden'],
			['\\$a6', 'hidden'],
			['\\$a9', 'hidden'],
			['\\$a7', 'shown'],
			['\\$a8', 'shown']
		])
	})

	test('an HTML tag, but not the text it holds', () => {
		// `<span title="{{$a9}}">in {{$a10}}</span>`
		expect(places('<span title="{{\\$a9}}">in {{\\$a10}}</span>')).toEqual([
			['\\$a9', 'hidden'],
			['\\$a10', 'shown']
		])
	})

	test('a link reference definition', () => {
		// The definition shows nothing; its title shows on the links using it, as a tooltip.
		expect(places('[id]: http://x "ti {{\\$a13}}"\n\n[ref][id] and [label {{\\$a14}}][id]')).toEqual([
			['\\$a13', 'hidden'],
			['\\$a14', 'shown']
		])
	})

	test('a reference inside inline maths or code read across lines', () => {
		expect(places('a `code\n{{\\$x}}` b and {{\\$y}}')).toEqual([
			['\\$x', 'hidden'],
			['\\$y', 'shown']
		])
	})
})

describe('a {{…}} in a footnote', () => {
	test('shows among the footnotes, numbered by first reference, inline ones too', () => {
		// `A[1] and B[2]`, then footnotes `1. inline {{$a11}}`, `2. def {{$a12}}`.
		const note = 'A^[inline {{\\$a11}}] and B[^1] then {{\\$a1}}\n\n[^1]: def {{\\$a12}}'
		expect(places(note)).toEqual([
			['\\$a11', 'footnote 1'],
			['\\$a1', 'shown'],
			['\\$a12', 'footnote 2']
		])
	})

	test('a definition nothing refers to shows nowhere; a later definition of the same label neither', () => {
		const note = 'See[^b]\n\n[^a]: unused {{\\$a1}}\n[^b]: used {{\\$a2}}\n[^b]: again {{\\$a3}}'
		expect(places(note)).toEqual([
			['\\$a1', 'hidden'],
			['\\$a2', 'footnote 1'],
			['\\$a3', 'hidden']
		])
	})

	test('a [^label] in code is no reference', () => {
		expect(places('`[^a]` and [^b]\n\n[^a]: first {{\\$a1}}\n[^b]: second {{\\$a2}}')).toEqual([
			['\\$a1', 'hidden'],
			['\\$a2', 'footnote 1']
		])
	})
})

describe('linear in the text', () => {
	test.each([
		['unclosed links', '[a](b '],
		['links in links', '[a]('],
		['unclosed titles', '[a](b "c '],
		['unclosed tags', '<span a="b" '],
		['unclosed wikilinks', '[[a|b '],
		['footnote references', '[^a] '],
		['inline footnotes', '^[a '],
		['definitions', '[^a]: b\n']
	])('%s', (_, piece) => {
		const note = `${piece.repeat(20000)}{{\\$a1}}`
		const started = performance.now()
		scan(note)
		expect(performance.now() - started).toBeLessThan(1500)
	})
})

describe('a calculation the page shows nowhere assigns nothing, as one in a raw HTML block', () => {
	const assigns = (note: string) => scan(note).assignments.map((a) => a.name)

	test.each([
		['a link’s title', '[a](u "{{\\$h = 1}}")', '[a {{\\$h = 1}}](u)'],
		['an HTML attribute', '<span title="{{\\$h = 2}}">t</span>', '<span>{{\\$h = 2}}</span>'],
		['an image’s alt text', '![{{\\$h = 5}}](i.png)', '[{{\\$h = 5}}](i.png)'],
		['a footnote nothing refers to', 'Text\n\n[^a]: {{\\$h = 3}}', 'Text[^a]\n\n[^a]: {{\\$h = 3}}']
	])('%s (and shown, it does)', (_, hidden, shown) => {
		expect(assigns(hidden)).toEqual([])
		expect(scan(hidden).references).toEqual([])
		expect(assigns(shown)).toEqual(['h'])
	})
})
