import { expect, test } from 'bun:test'
import type { App, TFile } from 'obsidian'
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
