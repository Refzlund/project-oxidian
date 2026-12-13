import { expect, test } from 'bun:test'
import type { MarkdownPostProcessor } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { doc } from '../../../testing/obsidian-dom'
import { registerPdfLinkLabels } from './register'

/*
	PDF link labels in Reading view: the post-processor the feature registers, run over links as Obsidian
	renders them (an unaliased link's text is its `href` with ` > ` for the `#`; an aliased one has an
	`aria-label`).
*/

/** The vault's files, by link path. */
const files: Record<string, { name: string; extension: string }> = {
	'Paper.pdf': { name: 'Paper.pdf', extension: 'pdf' },
	Notes: { name: 'Notes.md', extension: 'md' }
}

/** The feature registered on a fake plugin: its post-processor, and whether PDFs are on. */
function registered() {
	const processors: MarkdownPostProcessor[] = []
	const editorExtensions: unknown[] = []
	const settings = { data: { pdf: { enabled: true } } }
	const plugin = {
		app: { metadataCache: { getFirstLinkpathDest: (linkpath: string) => files[linkpath] ?? null } },
		settings,
		registerMarkdownPostProcessor: (processor: MarkdownPostProcessor) => void processors.push(processor),
		registerEditorExtension: (extension: unknown) => void editorExtensions.push(extension)
	}
	registerPdfLinkLabels(plugin as unknown as OxidianPlugin, (_pdf, id) => (id === 'h1' ? 7 : null))
	return { processors, editorExtensions, settings }
}

/** Rendered links as Obsidian writes them, run through the post-processor. */
function render(processor: MarkdownPostProcessor, html: string): HTMLElement {
	const el = doc.createElement('div')
	el.innerHTML = html
	void processor(el, { sourcePath: 'Notes/Reading.md' } as never)
	return el
}

test('Reading view: an unaliased link to a place in a PDF reads its label, and says where it goes on hover', () => {
	const { processors, editorExtensions } = registered()
	expect([processors.length, editorExtensions.length]).toEqual([1, 1])
	const el = render(processors[0], '<a class="internal-link" data-href="Paper.pdf#page=3">Paper.pdf &gt; page=3</a> <a class="internal-link" data-href="Paper.pdf#id=h1">Paper.pdf &gt; id=h1</a>')
	const [page, annotation] = el.querySelectorAll('a')
	expect([page.textContent, page.getAttribute('aria-label')]).toEqual(['Paper, p. 3', 'Paper.pdf > page=3'])
	// An `#id=` link reads the page of its annotation, from a companion note already read.
	expect(annotation.textContent).toBe('Paper, p. 7')
})

test('Reading view: aliased links, notes, links without a place and Markdown links keep their text', () => {
	const { processors } = registered()
	const html = [
		'<a class="internal-link" data-href="Paper.pdf#page=3" aria-label="Paper.pdf > page=3">my label</a>',
		'<a class="internal-link" data-href="Notes#Heading">Notes &gt; Heading</a>',
		'<a class="internal-link" data-href="Paper.pdf">Paper.pdf</a>',
		'<a class="internal-link" data-href="Paper.pdf#page=3">the paper</a>'
	].join(' ')
	const el = render(processors[0], html)
	expect([...el.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['my label', 'Notes > Heading', 'Paper.pdf', 'the paper'])
})

test('Reading view: with PDFs off, links keep their text', () => {
	const { processors, settings } = registered()
	settings.data.pdf.enabled = false
	const el = render(processors[0], '<a class="internal-link" data-href="Paper.pdf#page=3">Paper.pdf &gt; page=3</a>')
	expect(el.querySelector('a')!.textContent).toBe('Paper.pdf > page=3')
})
