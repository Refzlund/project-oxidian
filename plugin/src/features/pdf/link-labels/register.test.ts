import { expect, test } from 'bun:test'
import type { MarkdownPostProcessor } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { doc } from '../../../testing/obsidian-dom'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import { registerPdfLinkLabels } from './register'

/*
	PDF link labels in Reading view: the post-processor the feature registers, run over links as Obsidian
	renders them (an unaliased link's text is its `href` with ` > ` for the `#`; an aliased one has an
	`aria-label`).
*/

/** The vault's files, by link path. */
const files: Record<string, { path: string; name: string; extension: string; stat: { size: number } }> = {
	'Paper.pdf': { path: 'Paper.pdf', name: 'Paper.pdf', extension: 'pdf', stat: { size: 100 } },
	Notes: { path: 'Notes.md', name: 'Notes.md', extension: 'md', stat: { size: 1 } }
}

/** A companion note keeping these page labels for its PDF (`own/labels.ts`). */
const noteWith = (labels: string[]) => writeCompanionNote(null, { ...emptyCompanion(), header: { version: 1, pageMap: 0, remaps: [], sha256: 'abc', size: 100, pages: labels.length, pageLabels: { sha256: 'abc', labels } } }, 'Paper.pdf')

/**
 * The feature registered on a fake plugin: its post-processor, whether PDFs are on, and the vault's events.
 * @param notes - companion notes, by path
 */
function registered(notes: Record<string, string> = {}) {
	const processors: MarkdownPostProcessor[] = []
	const editorExtensions: unknown[] = []
	const events: string[] = []
	const settings = { data: { pdf: { enabled: true } } }
	const vault = {
		getFileByPath: (path: string) => (path in notes ? { path, stat: { mtime: 1, size: notes[path].length } } : null),
		cachedRead: async (file: { path: string }) => notes[file.path],
		on: (name: string) => name
	}
	const plugin = {
		app: { vault, metadataCache: { getFirstLinkpathDest: (linkpath: string) => files[linkpath] ?? null } },
		settings,
		registerEvent: (name: string) => void events.push(name),
		registerMarkdownPostProcessor: (processor: MarkdownPostProcessor) => void processors.push(processor),
		registerEditorExtension: (extension: unknown) => void editorExtensions.push(extension)
	}
	registerPdfLinkLabels(plugin as unknown as OxidianPlugin, (_pdf, id) => (id === 'h1' ? 7 : null))
	return { processors, editorExtensions, settings, events }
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

test('Reading view: a page reads as the PDF’s own label once its companion note is read; a hostile one as one plain line', async () => {
	const { processors, events } = registered({ 'Paper.pdf.annotations.md': noteWith(['i', '{{$a}}\r\n<img src="https://example.invalid/l.png">', 'iii']) })
	// The vault's changes are heard, so a note changed later is read again.
	expect(events).toEqual(['create', 'modify', 'delete'])
	const el = render(processors[0], '<a class="internal-link" data-href="Paper.pdf#page=3">Paper.pdf &gt; page=3</a> <a class="internal-link" data-href="Paper.pdf#page=2">Paper.pdf &gt; page=2</a>')
	const [third, second] = el.querySelectorAll('a')
	// (Drawn at once as numbers, and again once the note is read.)
	expect(third.textContent).toBe('Paper, p. 3')
	await new Promise((resolve) => setTimeout(resolve, 0))
	expect(third.textContent).toBe('Paper, p. iii')
	expect(second.textContent).toBe('Paper, p. \u200c{\u200c{$a}} <img src="https://example.invalid/l.png">')
	expect(second.querySelector('img')).toBeNull()
	// Read once: the next links to the PDF read its labels at once.
	const again = render(processors[0], '<a class="internal-link" data-href="Paper.pdf#page=1">Paper.pdf &gt; page=1</a>')
	expect(again.querySelector('a')!.textContent).toBe('Paper, p. i')
})

test('Reading view: a link whose text something else changed before the note was read keeps that text', async () => {
	const { processors } = registered({ 'Paper.pdf.annotations.md': noteWith(['i', 'ii', 'iii']) })
	const el = render(processors[0], '<a class="internal-link" data-href="Paper.pdf#page=3">Paper.pdf &gt; page=3</a>')
	const link = el.querySelector('a')!
	link.textContent = 'Changed'
	await new Promise((resolve) => setTimeout(resolve, 0))
	expect(link.textContent).toBe('Changed')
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
