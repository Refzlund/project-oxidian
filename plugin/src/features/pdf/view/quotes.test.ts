import { expect, test } from 'bun:test'
import type { TFile } from 'obsidian'
import { emptyCompanion } from '../core/companion'
import type { Companion, QuoteAnnotation } from '../core/types'
import type { PdfSelectionItem, PdfViewContext } from './extensions'
import { copyFormatsExtension, quotesExtension } from './quotes'
import type { PdfSelectionPart, PdfTextSelection } from './text-selection'

/*
	The pop-up's copy items as the view runs them: each writes the passage's anchor into the companion note
	first, then puts its text on the clipboard.
*/

const part: PdfSelectionPart = { page: 3, selection: [12, 0, 14, 30], quads: [[72, 697, 400, 712]], quote: { exact: 'Energy is conserved.', prefix: '', suffix: '' } }
const selection: PdfTextSelection = { parts: [part], text: 'Energy is conserved.' }
const file = { name: 'Physics.pdf', basename: 'Physics', path: 'Read/Physics.pdf' } as TFile

/** A view showing Physics.pdf (by David Halliday), its companion note accepting changes unless `waiting`. */
function viewWith(waiting = false) {
	let companion: Companion = emptyCompanion()
	const copied: { text: string; what: string }[] = []
	const ctx = {
		app: {
			vault: { getConfig: () => false },
			metadataCache: { fileToLinktext: (f: TFile) => f.name }
		},
		plugin: { settings: { data: { pdf: { sourceLabel: '{author}, *{title}*, p. {page}' } } } },
		file,
		pdf: {
			file,
			meta: { title: 'Physics', author: 'David Halliday' },
			store: {
				get companion() {
					return companion
				},
				change(edit: (c: Companion) => Companion) {
					if (waiting) return false
					companion = edit(companion)
					return true
				}
			}
		},
		copy: (text: string, what: string) => copied.push({ text, what })
	} as unknown as PdfViewContext
	return { ctx, copied, companion: () => companion }
}

const item = (id: string): PdfSelectionItem => quotesExtension.selectionItems!.find((i) => i.id === id)!

test('Copy quote anchors the passage, then copies a callout linking to that anchor', () => {
	const { ctx, copied, companion } = viewWith()
	void item('copy-quote').run(selection, ctx)
	const [anchor] = companion().annotations as QuoteAnnotation[]
	expect(anchor).toMatchObject({ type: 'quote', page: 3, quads: part.quads, selection: part.selection })
	expect(copied).toEqual([
		{
			text: `> [!quote]\n> Energy is conserved.\n> — [[Physics.pdf#page=3&selection=12,0,14,30&id=${anchor.id}|David Halliday, *Physics*, p. 3]]`,
			what: 'Quote copied'
		}
	])
})

test('Copy link and Copy as footnote reuse the anchor the quote made', () => {
	const { ctx, copied, companion } = viewWith()
	void item('copy-quote').run(selection, ctx)
	void item('copy-link').run(selection, ctx)
	void item('copy-footnote').run(selection, ctx)
	const anchors = companion().annotations
	expect(anchors).toHaveLength(1)
	const id = anchors[0].id
	expect(copied[1]).toEqual({ text: `[[Physics.pdf#page=3&selection=12,0,14,30&id=${id}|David Halliday, *Physics*, p. 3]]`, what: 'Link copied' })
	expect(copied[2].text).toBe(`"Energy is conserved."[^halliday-3]\n\n[^halliday-3]: [[Physics.pdf#page=3&selection=12,0,14,30&id=${id}|David Halliday, *Physics*, p. 3]]`)
})

test('a note waiting for its PDF takes no anchor: the link is copied without one', () => {
	const { ctx, copied, companion } = viewWith(true)
	void item('copy-link').run(selection, ctx)
	expect(companion().annotations).toEqual([])
	expect(copied[0].text).toBe('[[Physics.pdf#page=3&selection=12,0,14,30|David Halliday, *Physics*, p. 3]]')
})

test('a custom format is filled in with the anchored link', () => {
	const { ctx, copied, companion } = viewWith()
	const [format] = copyFormatsExtension('Cite: {text} — {link}').selectionItems!
	void format.run(selection, ctx)
	const id = companion().annotations[0].id
	expect(copied).toEqual([{ text: `Energy is conserved. — [[Physics.pdf#page=3&selection=12,0,14,30&id=${id}|David Halliday, *Physics*, p. 3]]`, what: 'Copied as Cite' }])
})

test('a passage over two pages: an anchor on each, the second continuing the first; the link goes to the first, the words and pages are whole', () => {
	const { ctx, copied, companion } = viewWith()
	const next: PdfSelectionPart = { page: 4, selection: [0, 0, 1, 12], quads: [[72, 760, 300, 772]], quote: { exact: 'we have measured.', prefix: '', suffix: '' } }
	const across: PdfTextSelection = { parts: [part, next], text: 'Energy is conserved. And we have measured.' }
	void item('copy-quote').run(across, ctx)
	const [first, second] = companion().annotations as QuoteAnnotation[]
	expect(first).toMatchObject({ page: 3, quads: part.quads })
	expect(first.continues).toBeUndefined()
	expect(second).toMatchObject({ page: 4, quads: next.quads, selection: next.selection, continues: first.id })
	expect(copied[0].text).toBe(
		`> [!quote]\n> Energy is conserved. And we have measured.\n> — [[Physics.pdf#page=3&selection=12,0,14,30&id=${first.id}|David Halliday, *Physics*, p. 3–4]]`
	)
	// Copied again: the same two anchors.
	void item('copy-footnote').run(across, ctx)
	expect(companion().annotations).toHaveLength(2)
	expect(copied[1].text).toStartWith('"Energy is conserved. And we have measured."[^halliday-3–4]')
})
