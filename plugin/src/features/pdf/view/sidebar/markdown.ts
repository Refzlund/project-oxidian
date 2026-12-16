/*
	──────────────────────────────
	  Copy all as Markdown
	──────────────────────────────
	The Notes tab's export: a list of quotes with links, readable without Oxidian. Highlights and quotes
	become `[!quote]` callouts whose last line is the source link (`core/source.ts`, the same form as
	*Copy quote*); other notes become list items starting with their link. The PDF's own annotations follow
	under *From the PDF*.

	→ KEY: words from the PDF (a highlight's or quote's words, the PDF's own annotations and their authors)
	  are escaped (`quote-text.ts` `escapeQuoted`), as every copy of them is: a hidden `![](https://…)` would
	  load a remote image whenever the note opens. Our own notes' words (comments, bookmarks) are the person's,
	  and keep their Markdown.
*/

import { linkText, writeTarget } from '../../core/link'
import { quoteCallout } from '../../core/source'
import { escapeQuoted, joinEscaped } from '../../core/markdown-escape'
import { kindNames, type NoteGroups } from './notes'
import type { NoteKind, SidebarNote } from './source'

/** What the export needs from the view. */
export interface MarkdownSource {
	/** The PDF as links name it (`Paper.pdf`). */
	linkpath: string
	/** A page's source label (`*Paper*, p. 3`). */
	sourceLabel(page: number): string
}

/** Kinds whose text is words from the page, so they export as quotes. */
const quotedKinds: ReadonlySet<NoteKind> = new Set(['highlight', 'quote'])

/** Whether a note's words are the PDF's (its page's words, or its own annotations), so untrusted. */
const fromThePdf = (note: SidebarNote) => note.origin === 'pdf' || quotedKinds.has(note.kind)

/** A note's words (and author) as Markdown: escaped when they're the PDF's (`fromThePdf`). */
const shown = (note: SidebarNote, text: string) => (fromThePdf(note) ? escapeQuoted(text) : text)

/**
 * A list item: the link, then the text and its author; the text's further lines indented so they stay in the item.
 * The first line is joined by `joinEscaped`: the PDF's words and its author, each escaped alone, could otherwise
 * make an assignment or an equation together (`Approved **$total + 1 *` by `2) = 7**`).
 */
function listItem(note: SidebarNote, source: MarkdownSource): string {
	const link = linkText(source.linkpath, note.target, source.sourceLabel(note.page))
	const pdf = fromThePdf(note)
	const words = shown(note, note.text.trim()) || kindNames[note.kind].one
	const author = note.author?.trim()
	const [first, ...rest] = words.split(/\r?\n/)
	const firstLine = joinEscaped([
		{ text: `- ${link}: `, fromPdf: false },
		{ text: first, fromPdf: pdf },
		...(author ? [{ text: ' (', fromPdf: false }, { text: shown(note, author), fromPdf: pdf }, { text: ')', fromPdf: false }] : [])
	])
	return [firstLine, ...rest.map((line) => (line.trim() ? `  ${line}` : ''))].join('\n')
}

/** One note's Markdown: a quote callout for page words, a list item for the rest. */
function noteMarkdown(note: SidebarNote, source: MarkdownSource): string {
	if (quotedKinds.has(note.kind) && note.text.trim()) {
		return quoteCallout(shown(note, note.text.trim()), source.linkpath + writeTarget(note.target), source.sourceLabel(note.page))
	}
	return listItem(note, source)
}

/**
 * Notes as Markdown, in the order given. Consecutive list items form one list; callouts stand apart, since
 * two callouts with nothing between them would merge.
 */
function blockMarkdown(notes: readonly SidebarNote[], source: MarkdownSource): string {
	const blocks: string[] = []
	let list: string[] = []
	const endList = () => {
		if (list.length) blocks.push(list.join('\n'))
		list = []
	}
	for (const note of notes) {
		const text = noteMarkdown(note, source)
		if (text.startsWith('- ')) list.push(text)
		else {
			endList()
			blocks.push(text)
		}
	}
	endList()
	return blocks.join('\n\n')
}

/**
 * The Notes tab's lists as Markdown: ours, then *From the PDF*. Empty when there are no notes.
 * @example notesMarkdown({ ours: [highlight], pdf: [] }, { linkpath: 'Paper.pdf', sourceLabel: (p) => `p. ${p}` })
 * // '> [!quote]\n> The words\n> — [[Paper.pdf#page=3&id=h1|p. 3]]'
 */
export function notesMarkdown(groups: NoteGroups, source: MarkdownSource): string {
	const parts: string[] = []
	if (groups.ours.length) parts.push(blockMarkdown(groups.ours, source))
	if (groups.pdf.length) parts.push(`**From the PDF**\n\n${blockMarkdown(groups.pdf, source)}`)
	return parts.join('\n\n')
}
