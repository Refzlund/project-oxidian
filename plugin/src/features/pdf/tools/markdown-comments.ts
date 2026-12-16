/*
	──────────────────────────────
	  Comments in PDF to Markdown
	──────────────────────────────
	The companion note's comment threads as *PDF to Markdown* writes them (design → PDF to Markdown: highlights as
	quote callouts, and comments under them). Threads belong to the shared comments system and are read with its
	own reader (`@oxidian/comments` `readLines` and `foldThreads`); each goes where its pin is: under the highlight
	the pin is on, under the text a comment on text marks (that passage comes along as the quote it sits under),
	or on its page (`convert/markdown.ts` writes them).

	→ KEY: a comment's words are the person's, so they keep their Markdown, as the Notes tab's *Copy all as
	  Markdown* keeps our own notes' (`view/sidebar/markdown.ts`), never escaped as the PDF's words are. Two things
	  are written otherwise: a mention as it was typed (`@Bob`, the comments system's `toTyped`), not its stored
	  link to a person's id; and Templater's `<%` as `&lt;%`, since this note is created, and Templater runs
	  `<% … %>` in a note as it is created (another person's comment could run code here otherwise).
	→ GOTCHA: `&lt;%` reads as `<%` in the note, but inside a code span or block it shows as written.
	→ NOTE: a thread with no pin (detached: what it was on is gone, and the comments panel places it again) has no
	  page to go on, and is left out, as is a pin whose thread has no messages.
*/

import { foldThreads } from '@oxidian/comments/fold'
import { readLines } from '@oxidian/comments/section'
import { isPin, pinPoint } from '../../comments/hosts/pdf-pins'
import { toTyped } from '../../comments/mention-text'
import type { CommentThread } from '../convert/markdown'
import { placedAnnotations } from '../embed/layers'
import { isCommentMark, type Annotation, type Companion, type HighlightAnnotation } from '../core/types'

/** The threads to write, and the passages comments on text mark. */
export interface MarkdownComments {
	/** For `pdfToMarkdown`'s `annotations.comments`, in the order of their pins. */
	comments: CommentThread[]
	/** The text comments on text are about (highlights with no colour), to write as the quotes they sit under. */
	passages: HighlightAnnotation[]
}

/** A message's text as the note writes it: the person's Markdown, mentions as typed, Templater's opener made inert. */
const written = (stored: string) => toTyped(stored).text.trim().replaceAll('<%', '&lt;%')

/**
 * The companion note's threads, placed where their pins are now.
 *
 * @param noteText - the main companion note's text (it holds the comments section); null when there is no note
 */
export function markdownComments(noteText: string | null, companion: Companion): MarkdownComments {
	const threads = new Map(noteText === null ? [] : foldThreads(readLines(noteText)).map((thread) => [thread.id, thread]))
	const comments: CommentThread[] = []
	const passages: HighlightAnnotation[] = []
	if (!threads.size) return { comments, passages }
	// On the pages they are on now; those whose page is gone are left out.
	const placed = placedAnnotations(companion)
	const byId = new Map<string, Annotation>(placed.map((a) => [a.id, a]))
	const done = new Set<string>()
	for (const annotation of placed) {
		if (!isPin(annotation) || done.has(annotation.thread)) continue
		const thread = threads.get(annotation.thread)
		const [first, ...replies] = thread?.messages ?? []
		if (!thread || !first) continue
		done.add(thread.id)
		const { page, point, target } = pinPoint(annotation, byId)
		const onText = target?.type === 'highlight' ? (target as HighlightAnnotation) : undefined
		if (onText && isCommentMark(onText) && !passages.includes(onText)) passages.push(onText)
		comments.push({
			id: thread.id,
			page,
			at: point,
			...(onText ? { anchor: onText.id } : {}),
			text: written(first.text),
			time: first.at,
			...(replies.length ? { replies: replies.map((message) => ({ text: written(message.text), time: message.at })) } : {})
		})
	}
	return { comments, passages }
}
