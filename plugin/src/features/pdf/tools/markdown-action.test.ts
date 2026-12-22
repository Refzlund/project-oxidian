import { describe, expect, mock, test } from 'bun:test'
import type { CommentLine } from '@oxidian/comments/lines'
import { appendLines, applyEdits } from '@oxidian/comments/section'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import '../../../testing/obsidian-dom'
import { companionPathFor, emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { readEncryption } from '../write/load'
import { testDocumentParams } from '../write/pdfjs-in-tests'
import { FakeFile, fakeApp } from './fake-app'

mock.module('obsidian', () => ({
	TFile: FakeFile,
	Notice: class {
		hide() {}
	},
	Modal: class {},
	normalizePath: (path: string) => path,
	FuzzySuggestModal: class {},
	Platform: { isMobile: false },
	requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) }),
	// Obsidian's PDF.js stands in as pdfjs-dist, opened with the test fonts (`pdfjs-in-tests.ts`).
	loadPdfJs: async () => ({ ...pdfjs, getDocument: (params: object) => pdfjs.getDocument({ ...params, ...testDocumentParams }) })
}))

const { markdownAction } = await import('./actions')

/** A message in a thread, by Ann unless said. */
const said = (id: string, thread: string, text: string, at: string, name = 'Ann'): CommentLine => ({ type: 'message', id, thread, text, by: name.toLowerCase(), name, at })

/**
 * The corpus text PDF as Paper.pdf, its companion note holding a highlight on page 1 with a thread pinned on it
 * (a reply from Bob), a comment on text further down (its highlight has no colour), and a thread pinned on page 1
 * itself.
 */
async function paperWithComments() {
	const { bytes } = await corpusFile('text')
	const companion: Companion = {
		...emptyCompanion(),
		annotations: [
			{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[72, 690, 300, 702]], quote: { exact: 'Account number', prefix: '', suffix: '' } },
			{ id: 'p1', type: 'comment', page: 1, map: 0, x: 72, y: 702, w: 0, h: 0, thread: 'thread01', on: { id: 'h1', fx: 0, fy: 0 } },
			{ id: 'p2', type: 'comment', page: 1, map: 0, x: 400, y: 100, w: 0, h: 0, thread: 'thread02' },
			{ id: 'm1', type: 'highlight', page: 1, map: 0, color: 'none', quads: [[72, 600, 200, 612]], quote: { exact: 'Contact', prefix: '', suffix: '' }, comment: 'thread03' },
			{ id: 'p3', type: 'comment', page: 1, map: 0, x: 72, y: 612, w: 0, h: 0, thread: 'thread03', on: { id: 'm1', fx: 0, fy: 0 } }
		] as Annotation[]
	}
	const note = writeCompanionNote(null, companion, 'Paper.pdf')
	const lines: CommentLine[] = [
		{ type: 'thread', id: 'thread01', by: 'ann', name: 'Ann', at: '2026-12-01T10:00:00Z' },
		said('msg00001', 'thread01', 'Is this the **old** number?', '2026-12-01T10:00:00Z'),
		said('msg00002', 'thread01', 'Yes.\nIt changed in May.', '2026-12-02T09:00:00Z', 'Bob'),
		{ type: 'thread', id: 'thread02', by: 'ann', name: 'Ann', at: '2026-12-01T11:00:00Z' },
		said('msg00003', 'thread02', 'Ask about the footer.', '2026-12-01T11:00:00Z'),
		{ type: 'thread', id: 'thread03', by: 'ann', name: 'Ann', at: '2026-12-01T12:00:00Z' },
		said('msg00004', 'thread03', 'Who is this?', '2026-12-01T12:00:00Z')
	]
	const v = fakeApp({ 'Paper.pdf': bytes, [companionPathFor('Paper.pdf')]: applyEdits(note, [appendLines(note, lines)]) })
	const input = { file: v.file('Paper.pdf'), bytes, pages: 3, encryption: await readEncryption(bytes) }
	return { v, input }
}

/** The note *PDF to Markdown* makes, with these annotation choices. */
async function made(highlights: boolean, comments: boolean): Promise<string> {
	const { v, input } = await paperWithComments()
	const note = await markdownAction(v.app as never, input as never, { pageLinks: false, pictures: false, highlights, comments, recognise: false }, () => {})
	return v.textOf(note.path)!
}

describe('PDF to Markdown with comments', () => {
	test('a thread sits under the highlight it is on, its replies a list; a page’s thread is a note on that page', async () => {
		const text = await made(true, true)
		const annotations = text.slice(text.indexOf('## Annotations'))
		expect(annotations).toBe(
			[
				'## Annotations',
				'> [!quote] [[Paper.pdf#page=1&rect=72,690,300,702|p. 1]]\n> Account number',
				'Is this the **old** number?',
				'- Yes.\n  It changed in May.',
				// A comment on text: the text it is about, then the comment.
				'> [!quote] [[Paper.pdf#page=1&rect=72,600,200,612|p. 1]]\n> Contact',
				'Who is this?',
				'> [!note] [[Paper.pdf#page=1|p. 1]]\n> Ask about the footer.'
			].join('\n\n') + '\n'
		)
	})

	test('without comments, only the highlights; without highlights, the threads on their pages', async () => {
		const highlightsOnly = await made(true, false)
		expect(highlightsOnly).toContain('> Account number')
		expect(highlightsOnly).not.toContain('old** number')
		const commentsOnly = await made(false, true)
		// The highlight's quote is left out; the text a comment on text is about still comes with it.
		expect(commentsOnly).not.toContain('> Account number')
		expect(commentsOnly).toContain('> [!quote] [[Paper.pdf#page=1&rect=72,600,200,612|p. 1]]\n> Contact\n\nWho is this?')
		expect(commentsOnly).toContain('> [!note] [[Paper.pdf#page=1|p. 1]]\n> Is this the **old** number?\n\n- Yes.\n  It changed in May.')
	})
})
