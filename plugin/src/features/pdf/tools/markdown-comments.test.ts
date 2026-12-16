import { describe, expect, test } from 'bun:test'
import type { CommentLine } from '@oxidian/comments/lines'
import { appendLines, applyEdits } from '@oxidian/comments/section'
import { emptyCompanion, writeCompanionNote } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { markdownComments } from './markdown-comments'

/** A highlight on a page; `none` is the colour a comment on text gives the text it marks. */
const highlight = (id: string, page: number, color: string, exact: string, top: number): Annotation =>
	({ id, type: 'highlight', page, map: 0, color, quads: [[72, top - 12, 200, top]], quote: { exact, prefix: '', suffix: '' } }) as Annotation

/** A comment's pin on a page, on an annotation or at a point. */
const pin = (id: string, thread: string, page: number, on?: string): Annotation =>
	({ id, type: 'comment', page, map: 0, x: 100, y: 300, w: 0, h: 0, thread, ...(on ? { on: { id: on, fx: 0, fy: 0 } } : {}) }) as Annotation

/** A thread line, and a message in it. */
const started = (id: string, at: string): CommentLine => ({ type: 'thread', id, by: 'ann', name: 'Ann', at })
const said = (id: string, thread: string, text: string, at: string, name = 'Ann'): CommentLine => ({ type: 'message', id, thread, text, by: name.toLowerCase(), name, at })

/** The companion note's text: the annotations block, then the comments section with `lines`, as the comments system writes it. */
function noteWith(companion: Companion, lines: readonly CommentLine[]): string {
	const text = writeCompanionNote(null, companion, 'Paper.pdf')
	return applyEdits(text, [appendLines(text, lines)])
}

describe('comment threads for PDF to Markdown', () => {
	const companion: Companion = {
		...emptyCompanion(),
		annotations: [
			highlight('h1', 1, 'yellow', 'Account number', 712),
			highlight('m1', 2, 'none', 'Contact', 512),
			pin('p1', 'thread01', 1, 'h1'),
			pin('p2', 'thread02', 2, 'm1'),
			pin('p3', 'thread03', 3),
			pin('p4', 'nolines0', 3)
		]
	}
	const lines = [
		started('thread01', '2026-12-01T10:00:00Z'),
		said('msg00001', 'thread01', 'Check this with @[Bob](oxidian-person:b0b00001).', '2026-12-01T10:00:00Z'),
		said('msg00002', 'thread01', 'Done.\nIt was **wrong**.', '2026-12-02T09:00:00Z', 'Bob'),
		started('thread02', '2026-12-01T11:00:00Z'),
		said('msg00003', 'thread02', 'Why <% tp.date.now() %>?', '2026-12-01T11:00:00Z'),
		started('thread03', '2026-12-01T12:00:00Z'),
		said('msg00004', 'thread03', '**Page** note', '2026-12-01T12:00:00Z'),
		started('detache1', '2026-12-01T13:00:00Z'),
		said('msg00005', 'detache1', 'On nothing now', '2026-12-01T13:00:00Z')
	]

	test('each thread where its pin is: under the highlight, under the text a comment on text marks, or on its page', () => {
		const { comments, passages } = markdownComments(noteWith(companion, lines), companion)
		expect(comments.map((c) => [c.id, c.page, c.anchor])).toEqual([
			['thread01', 1, 'h1'],
			['thread02', 2, 'm1'],
			['thread03', 3, undefined]
		])
		expect(comments[2].at).toEqual({ x: 100, y: 300 })
		// The text commented on comes along, as the quote the comment sits under.
		expect(passages.map((p) => p.id)).toEqual(['m1'])
	})

	test('its first message is the comment and the rest its replies, as Markdown the person wrote, mentions as typed', () => {
		const [thread] = markdownComments(noteWith(companion, lines), companion).comments
		expect(thread.text).toBe('Check this with @Bob.')
		expect(thread.time).toBe('2026-12-01T10:00:00Z')
		expect(thread.replies).toEqual([{ text: 'Done.\nIt was **wrong**.', time: '2026-12-02T09:00:00Z' }])
	})

	test('Templater’s opener can’t run when the note is created: written as a reference', () => {
		const comments = markdownComments(noteWith(companion, lines), companion).comments
		expect(comments[1].text).toBe('Why &lt;% tp.date.now() %>?')
	})

	test('left out: a thread with no pin (detached), a pin with no thread, and everything without a comments section', () => {
		const { comments } = markdownComments(noteWith(companion, lines), companion)
		expect(comments.map((c) => c.id)).not.toContain('detache1')
		expect(comments.map((c) => c.id)).not.toContain('nolines0')
		expect(markdownComments(writeCompanionNote(null, companion, 'Paper.pdf'), companion)).toEqual({ comments: [], passages: [] })
		expect(markdownComments(null, companion)).toEqual({ comments: [], passages: [] })
	})

	test('a thread with two pins (one copied) is written once, at its first', () => {
		const twice: Companion = { ...companion, annotations: [...companion.annotations, pin('p6', 'thread03', 1)] }
		expect(markdownComments(noteWith(twice, lines), twice).comments.filter((c) => c.id === 'thread03').map((c) => c.page)).toEqual([3])
	})

	test('a pin counted in an older page numbering is on the page it is on now', () => {
		const moved: Companion = {
			...companion,
			header: { ...companion.header, pageMap: 1, remaps: [{ id: 'r1', from: 0, to: 1, pages: [1, 2, null], sha256: 'new' }] },
			annotations: [pin('p3', 'thread03', 3), pin('p5', 'thread01', 2)]
		}
		// Page 3 was deleted; page 2 stayed page 2.
		expect(markdownComments(noteWith(moved, lines), moved).comments.map((c) => [c.id, c.page])).toEqual([['thread01', 2]])
	})
})
