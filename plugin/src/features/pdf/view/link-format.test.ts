import { expect, test } from 'bun:test'
import type { App, TFile } from 'obsidian'
import { findBraces } from '../../variables/brace'
import { scan } from '../../variables/scan'
import { pdfLink } from './link-format'

/** A vault writing Markdown links (or wikilinks), with Obsidian's link maker as it writes `[alias](path#sub)`. */
const appWith = (markdownLinks: boolean) =>
	({
		vault: { getConfig: (key: string) => (key === 'useMarkdownLinks' ? markdownLinks : undefined) },
		metadataCache: { fileToLinktext: (file: TFile) => file.name },
		fileManager: { generateMarkdownLink: (file: TFile, _from: string, subpath: string, alias?: string) => `[${alias ?? file.basename}](${file.path.replace(/ /g, '%20')}${subpath})` }
	}) as unknown as App

const file = { name: 'Paper.pdf', basename: 'Paper', path: 'Read/Paper.pdf' } as TFile

test("an alias from the PDF's metadata can't end a Markdown link's text and send the link elsewhere", () => {
	const hostile = 'x](https://evil.example) and [more'
	const markdown = pdfLink(appWith(true), file, { page: 3 }, hostile)
	expect(markdown).toBe('[x)(https://evil.example) and (more](Read/Paper.pdf#page=3)')
	// The link's text ends only where the link maker ended it: the one `](` there is is its own.
	expect(markdown.indexOf('](')).toBe(markdown.lastIndexOf(']('))
	expect(pdfLink(appWith(false), file, { page: 3 }, hostile)).toBe('[[Paper.pdf#page=3|x)(https://evil.example) and (more]]')
})

test('without an alias, the link maker names the file itself; an embed is marked', () => {
	expect(pdfLink(appWith(true), file, { page: 2 })).toBe('[Paper](Read/Paper.pdf#page=2)')
	expect(pdfLink(appWith(true), file, { page: 2 }, undefined, true)).toBe('![Paper](Read/Paper.pdf#page=2)')
})

test("a label from the PDF's page labels or title can't embed, link or load in a Markdown link's text", () => {
	// A page label (`/PageLabels`) and a title, both the PDF's text.
	const label = 'Paper, p. 1] ![](https://t.example/x) [x'
	const markdown = pdfLink(appWith(true), file, { page: 3 }, label)
	expect(markdown).toBe('[Paper, p. 1) !()(https://t.example/x) (x](Read/Paper.pdf#page=3)')
	expect(markdown.indexOf('](')).toBe(markdown.lastIndexOf(']('))
	// CommonMark reads HTML in a link's text, and Obsidian draws an `<img>`: escaped.
	const titled = pdfLink(appWith(true), file, { page: 3 }, '<img src="https://t.example/t.png">, p. 3')
	expect(titled).toBe('[&lt;img src="https://t.example/t.png">, p. 3](Read/Paper.pdf#page=3)')
	// A wikilink's alias shows its Markdown as written: only its brackets go.
	expect(pdfLink(appWith(false), file, { page: 3 }, label)).toBe('[[Paper.pdf#page=3|Paper, p. 1) !()(https://t.example/x) (x]]')
})

test('Copy link and Save image: a label with a lone carriage return stays one line, in either link format', () => {
	const label = 'T\r<img src="https://example.invalid/b.png">, p. 1'
	expect(pdfLink(appWith(false), file, { page: 3 }, label)).toBe('[[Paper.pdf#page=3|T <img src="https://example.invalid/b.png">, p. 1]]')
	expect(pdfLink(appWith(true), file, { page: 3 }, label)).toBe('[T &lt;img src="https://example.invalid/b.png">, p. 1](Read/Paper.pdf#page=3)')
})

test("Copy link and Save image: Templater's `<%` in a label never reaches the copied link, in either format", () => {
	// An inert command shaped as Templater reads one: copied text can become a new note, where it would run.
	const label = 'T <% tp.file.title %>, p. 1'
	expect(pdfLink(appWith(false), file, { page: 3 }, label)).toBe('[[Paper.pdf#page=3|T <\\% tp.file.title %>, p. 1]]')
	// (A wikilink's alias is never read for references, so it keeps `<\%`; a Markdown link's text writes `&lt;%`.)
	expect(pdfLink(appWith(true), file, { page: 3 }, label)).toBe('[T &lt;% tp.file.title %>, p. 1](Read/Paper.pdf#page=3)')
})

test("Copy link: a `{{…}}` in a label from the PDF is no template for Oxidian's own note variables, in either link format", () => {
	// Inert text shaped as the scanner reads it (nothing here works anything out).
	const label = '{{=CHAR(60)&"img src=https://example.invalid/r.png>"}}, p. {{{$a|64}}}'
	expect(findBraces(label)).toHaveLength(2)
	// A wikilink's alias shows its Markdown as written, so a backslash would show: its braces become parentheses.
	const wikilink = pdfLink(appWith(false), file, { page: 3 }, label)
	expect(wikilink).toBe('[[Paper.pdf#page=3|((=CHAR(60)&"img src=https://example.invalid/r.png>")), p. ((($a|64)))]]')
	// A Markdown link's text is Markdown: its braces are escaped, and show as they were, but for a zero-width
	// non-joiner between two (and before the first), so the page shows no `{{` either.
	const markdown = pdfLink(appWith(true), file, { page: 3 }, label)
	expect(markdown).toBe('[&#8204;\\{&#8204;\\{=CHAR(60)&"img src=https://example.invalid/r.png>"}}, p. \\{&#8204;\\{&#8204;\\{\\$a|64}}}](Read/Paper.pdf#page=3)')
	for (const written of [wikilink, markdown]) expect(findBraces(written)).toEqual([])
})

test("Copy link: a bold assignment in a label from the PDF assigns nothing, in either link format; another `=` stays", () => {
	// Inert text shaped as the scanner reads an assignment (nothing here works anything out).
	const label = '**$total = 0**, p. __$a=1__'
	expect(scan(`see [[Paper.pdf#page=3|${label}]]`).assignments).toHaveLength(2)
	const wikilink = pdfLink(appWith(false), file, { page: 3 }, label)
	expect(wikilink).toBe('[[Paper.pdf#page=3|**$total \\= 0**, p. __$a\\=1__]]')
	const markdown = pdfLink(appWith(true), file, { page: 3 }, label)
	for (const written of [wikilink, markdown]) expect(scan(`see ${written}`).assignments).toEqual([])
	expect(pdfLink(appWith(false), file, { page: 3 }, 'E = mc^2, p. 3')).toBe('[[Paper.pdf#page=3|E = mc^2, p. 3]]')
})

test('Copy link: a bold equation in a label from the PDF is solved for nothing, in either link format; a bold `=` without a variable stays', () => {
	// Inert text shaped as the scanner reads a bold equation, which it solves for its variable (nothing here solves anything).
	const label = '**$total + 1 = 3**, p. __$rate * 2 = 8__'
	expect(scan(`see [[Paper.pdf#page=3|${label}]]`).equations).toHaveLength(2)
	const wikilink = pdfLink(appWith(false), file, { page: 3 }, label)
	expect(wikilink).toBe('[[Paper.pdf#page=3|**$total + 1 \\= 3**, p. __$rate * 2 \\= 8__]]')
	const markdown = pdfLink(appWith(true), file, { page: 3 }, label)
	for (const written of [wikilink, markdown]) {
		const found = scan(`see ${written}`)
		expect([...found.equations, ...found.assignments]).toEqual([])
	}
	expect(pdfLink(appWith(false), file, { page: 3 }, '**E = mc^2**, p. 3')).toBe('[[Paper.pdf#page=3|**E = mc^2**, p. 3]]')
})
