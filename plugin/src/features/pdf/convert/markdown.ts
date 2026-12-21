/*
	──────────────────────────────
	        PDF to Markdown
	──────────────────────────────
	Turns a PDF's text layer into a note (see `Docs/PDFs (design).md` → PDF to Markdown): headings from
	font sizes and bold lines, paragraphs joined across lines (hyphenation undone), lists, tables whose
	columns line up, safe links, image placeholders, page links back to the PDF, and optionally the
	highlights and comments from the companion note.

	The work is staged:
	  `markdown-lines.ts`   items → rows and segments (positions, spaces, links)
	  `markdown-layout.ts`  rows → blocks (headers/footers, columns, tables, paragraphs, lists)
	  this file             blocks → Markdown (heading levels, escaping, page links, annotations)

	→ KEY: pure and deterministic: the same input always gives the same note, byte for byte.
	→ NOTE: emphasis inside a paragraph (a bold or italic word) is not carried over; only whole bold lines
	  matter, as headings.
*/

import { regionOf } from '../core/coords'
import { writeTarget } from '../core/link'
import { breakBraces, entityStart, escapeAssignments, nonJoinersAsReferences, tagStart } from '../core/markdown-escape'
import type { HighlightAnnotation, PageNumber, UserPoint } from '../core/types'
import { bandBlocks, type Block, dropRepeatedRows, endsSentence, joinPieces, layoutPage, measureText, type PageImage, type TextBlock } from './markdown-layout'
import { buildRows, type FontStyle, isAllowedUrl, type PageLink, type Piece, piecesText, type TextItem } from './markdown-lines'

export type { FontStyle, PageImage, PageLink, TextItem }

/** One page of input: its text items and what the caller already extracted from it. */
export interface PageText {
	items: readonly TextItem[]
	/** The page's web links (other link kinds are dropped). */
	links?: readonly PageLink[]
	/** Image placeholders, already saved as attachments by the caller. */
	images?: readonly PageImage[]
}

/**
 * A comment thread to write under its highlight. Comments belong to the shared comments system
 * (`Docs/Comments (design).md`), not to the PDF's own annotations, so the caller adapts its threads to this.
 */
export interface CommentThread {
	/** Unique within the note's annotations, for a stable order. */
	id: string
	page: PageNumber
	/** The id of the highlight it is about; missing for a comment on the page itself. */
	anchor?: string
	/** Where a page comment points, in user space (orders loose comments top to bottom). */
	at?: UserPoint
	/** Markdown. */
	text: string
	/** ISO time it was written. */
	time: string
	replies?: { text: string; time: string }[]
}

/** The companion note's annotations to write at the end of the note. */
export interface AnnotationsInput {
	highlights?: readonly HighlightAnnotation[]
	comments?: readonly CommentThread[]
	/** The section's heading; `Annotations` by default. */
	heading?: string
}

/** Options for the conversion. */
export interface MarkdownOptions {
	/** The PDF's link path, for page links (`[[Paper.pdf#page=3|p. 3]]`) and annotation links. */
	file?: string
	/** Whether each page starts with a link back to it; on whenever `file` is given. */
	pageLinks?: boolean
	/** What is known about each PDF.js font id. */
	fonts?: Record<string, FontStyle>
	/** Highlights and comments to add at the end. */
	annotations?: AnnotationsInput
	/** Writes the link for an annotation; a `page=` (and `selection=`) wikilink to `file` by default. */
	annotationLink?: (annotation: HighlightAnnotation | CommentThread) => string
}

/** A block of the assembled note: a layout block, or a page link. */
type NoteBlock = Block | { kind: 'page'; page: number }

/**
 * @description Converts a PDF's pages to a Markdown note.
 * @param pages - every page, in order, each with its PDF.js text items.
 * @returns the note's text, ending in a newline (empty for a PDF with nothing to write).
 */
export function pdfToMarkdown(pages: readonly PageText[], options: MarkdownOptions = {}): string {
	const fonts = options.fonts ?? {}
	const rawRows = pages.map((page) => buildRows(page.items, fonts, page.links ?? []))
	const stats = measureText(rawRows)
	const rows = dropRepeatedRows(rawRows)
	const pageLinks = options.pageLinks ?? options.file !== undefined

	const note: NoteBlock[] = []
	rows.forEach((pageRows, index) => {
		if (pageLinks && options.file !== undefined) note.push({ kind: 'page', page: index + 1 })
		for (const band of layoutPage(pageRows, pages[index].images ?? [], stats)) {
			bandBlocks(band, stats).forEach((block, i) => {
				// A sentence running on from the previous column or page is joined, not split in two.
				const previous = i === 0 ? lastContent(note) : null
				if (previous && continuesAcross(previous, block)) previous.pieces = joinPieces(previous.pieces, (block as TextBlock).pieces)
				else note.push(block)
			})
		}
	})

	const levels = headingLevels(note, stats.body)
	const body = renderBlocks(note, levels, options.file)
	const annotations = options.annotations ? renderAnnotations(options.annotations, options) : ''
	return [body, annotations].filter(Boolean).join('\n\n') + (body || annotations ? '\n' : '')
}

/** The last paragraph or list item written, looking past page links; null when something else came last. */
function lastContent(note: NoteBlock[]): TextBlock | Extract<Block, { kind: 'item' }> | null {
	for (let i = note.length - 1; i >= 0; i--) {
		const block = note[i]
		if (block.kind === 'page') continue
		return block.kind === 'text' || block.kind === 'item' ? block : null
	}
	return null
}

/**
 * @description Whether a band's first block carries on the sentence of the block before it: that block
 * ran to its column's edge without ending a sentence, and this one is an unindented paragraph in the
 * same style.
 */
function continuesAcross(previous: TextBlock | Extract<Block, { kind: 'item' }>, block: Block): boolean {
	if (block.kind !== 'text' || block.large || block.indented) return false
	if (previous.kind === 'text' && previous.large) return false
	if (Math.abs(previous.size - block.size) > 0.6 || previous.bold !== block.bold) return false
	return previous.lastFilled && !endsSentence(piecesText(previous.pieces))
}

/** How a text block is written. */
type TextRole = { heading: number } | 'paragraph'

/**
 * @description Decides which text blocks are headings and at what level. Larger sizes are ranked over the
 * whole document, largest first (`#`, `##` …); a short whole-bold line at body size ranks below them all.
 * Only short blocks count: a long passage in a large font is a paragraph.
 */
function headingLevels(note: readonly NoteBlock[], body: number): Map<TextBlock, TextRole> {
	const text = note.filter((block): block is TextBlock => block.kind === 'text')
	const plain = (block: TextBlock) => piecesText(block.pieces)
	const isLargeHeading = (block: TextBlock) => block.large && block.lines <= 3 && plain(block).length <= 200
	const isBoldHeading = (block: TextBlock) => {
		const words = plain(block).split(/\s+/).filter(Boolean).length
		return !block.large && block.bold && Math.abs(block.size - body) <= 1 && block.lines <= 2 && words <= 15 && plain(block).length <= 100 && !/[,;]$/.test(plain(block))
	}

	const sizes = [...new Set(text.filter(isLargeHeading).map((block) => Math.round(block.size * 2) / 2))].sort((a, b) => b - a)
	const roles = new Map<TextBlock, TextRole>()
	for (const block of text) {
		if (isLargeHeading(block)) roles.set(block, { heading: Math.min(6, sizes.indexOf(Math.round(block.size * 2) / 2) + 1) })
		else if (isBoldHeading(block)) roles.set(block, { heading: Math.min(6, sizes.length + 1) })
		else roles.set(block, 'paragraph')
	}
	return roles
}

/** Writes the note's blocks: list items of one list on consecutive lines, everything else a blank line apart. */
function renderBlocks(note: readonly NoteBlock[], roles: Map<TextBlock, TextRole>, file: string | undefined): string {
	let out = ''
	note.forEach((block, i) => {
		const text = renderBlock(block, roles, file)
		if (!text) return
		const tight = block.kind === 'item' && note[i - 1]?.kind === 'item'
		out += out ? (tight ? '\n' : '\n\n') + text : text
	})
	return out
}

/** Writes one block. */
function renderBlock(block: NoteBlock, roles: Map<TextBlock, TextRole>, file: string | undefined): string {
	switch (block.kind) {
		case 'page':
			return `[[${file}#page=${block.page}|p. ${block.page}]]`
		case 'image':
			return `![[${block.name}]]`
		case 'table': {
			const width = Math.max(...block.rows.map((row) => row.length))
			const cell = (pieces: Piece[] | undefined) => inline(pieces ?? []).replace(/\|/g, '\\|')
			const line = (row: Piece[][]) => `| ${Array.from({ length: width }, (_, i) => cell(row[i])).join(' | ')} |`
			const [head, ...rest] = block.rows
			return [line(head), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rest.map(line)].join('\n')
		}
		case 'item': {
			const marker = block.marker.kind === 'number' ? `${block.marker.number}.` : block.marker.kind === 'label' ? `- ${escapeInline(block.marker.raw)}` : '-'
			return `${'\t'.repeat(block.depth)}${marker} ${inline(block.pieces)}`
		}
		case 'text': {
			const role = roles.get(block) ?? 'paragraph'
			const text = inline(block.pieces)
			if (!text) return ''
			return role === 'paragraph' ? escapeLineStart(text) : `${'#'.repeat(role.heading)} ${text}`
		}
	}
}

/**
 * @description Escapes text so Markdown and Obsidian read it as written: no stray emphasis, maths (`$`),
 * code, links, embeds and wikilinks, comments (`%%`), highlights (`==`), tags (`#word`), block ids
 * (` ^id`), HTML (a tag's `<` written `&lt;`), Templater's `<%` (written `&lt;%`: Templater runs `<% … %>` as
 * code in a note as it's created, and *PDF to Markdown* creates one), or what Oxidian's note variables would
 * work out: a `{{…}}` (every `{` written `\{`, a zero-width non-joiner (`&#8204;`) between two of them and an
 * entity's `&` written `\&`, so the page shows none either, as `core/markdown-escape.ts` `escapeQuoted` says
 * why) or an assignment (an `=` after a variable's name written `\=`: `escapeAssignments`).
 *
 * → GOTCHA: every bracket is escaped, not only `[[`: a PDF's text can spell `![](https://…)`, which would make
 *   the note load a remote picture when it is opened (a tracking beacon), or `[text](url)`, a live link the
 *   allowlist (`isAllowedUrl`) never saw. The PDF's real links are written by `inline`, after that check.
 */
export function escapeInline(text: string): string {
	const escaped = breakBraces(text.replace(/\u00AD/g, ''))
		.replace(/\\/g, '\\\\')
		.replace(/([`*${])/g, '\\$1')
		.replace(entityStart, '\\&')
		.replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
		.replace(/([[\]])/g, '\\$1')
		.replace(/%%/g, '&#37;&#37;')
		.replace(/==/g, '\\=\\=')
		.replace(/~~/g, '\\~\\~')
		// (A reference, never `\<`: a table writer's doubled backslash would bring the tag back. See `escapeQuoted`.)
		.replace(tagStart, '&lt;')
		.replace(/(^|\s)#(?=[^\s#])/g, '$1\\#')
		.replace(/(^|\s)\^(?=\S)/g, '$1\\^')
	// Last: an `=` of a `==` is already `\=`, so only an `=` a variable would read is left to find. (Not
	// `escapeStatements`: with every `*` and a word's edge `_` escaped no bold span is left, so no bold equation,
	// and this note writes none around the text.)
	return escapeAssignments(nonJoinersAsReferences(escaped))
}

/** Escapes what a line would otherwise start as a heading, quote, list or rule. */
function escapeLineStart(text: string): string {
	const numbered = /^(\d+)([.)])(\s)/.exec(text)
	if (numbered) return `${numbered[1]}\\${numbered[2]}${text.slice(numbered[1].length + 1)}`
	return /^(#|>|[-+](\s|$)|-{3,}|={3,}|\|)/.test(text) ? `\\${text}` : text
}

/**
 * Writes pieces as Markdown, a linked run as `[text](url)`.
 *
 * → GOTCHA: a `!` from the PDF's text right before one of its real links would make that link an image
 *   (`Look![here](https://…)`, a picture that loads when the note opens): it's written `&#33;` (not `\!`, which
 *   a table writer's doubled backslash would undo: `core/markdown-escape.ts`). That is the one
 *   place the PDF's text meets generated Markdown: links the allowlist drops never split the text
 *   (`markdown-lines.ts` filters them first), and pieces without a link are merged before this runs.
 */
function inline(pieces: readonly Piece[]): string {
	let written = ''
	for (const piece of pieces) {
		const text = escapeInline(piece.text)
		if (!piece.url || !isAllowedUrl(piece.url)) {
			written += text
			continue
		}
		// (Its brackets are escaped already, as all text's are.)
		const label = text
		const url = piece.url.trim().replace(/[\s()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
		// A link's own edge spaces stay outside the brackets, so "[ word](…)" never appears.
		const lead = label.match(/^\s*/)?.[0] ?? ''
		const trail = label.match(/\s*$/)?.[0] ?? ''
		if (!lead && written.endsWith('!')) written = `${written.slice(0, -1)}&#33;`
		written += `${lead}[${label.trim()}](${url})${trail}`
	}
	return written
}

/**
 * The default annotation link: `[[file#page=N&selection=…|p. N]]`, or plain `p. N` without a file. A highlight
 * without `selection=` numbers (words recognised on a page without text) is linked by the box around it.
 */
function defaultLink(annotation: HighlightAnnotation | CommentThread, file: string | undefined): string {
	const page = annotation.page
	if (file === undefined) return `p. ${page}`
	// (A comment thread has no `type`: only a highlight carries a text selection to link to.)
	const highlight = 'type' in annotation && annotation.type === 'highlight' ? annotation : null
	const rect = highlight && !highlight.selection ? regionOf(highlight.quads) : null
	return `[[${file}${writeTarget({ page, ...(highlight?.selection ? { selection: highlight.selection } : {}), ...(rect ? { rect } : {}) })}|p. ${page}]]`
}

/** The top edge of a highlight's first line, for reading order on its page. */
const highlightTop = (h: HighlightAnnotation) => Math.max(...h.quads.map((q) => q[3]), -Infinity)

/**
 * @description Writes the annotations section: each highlight as a quote callout with its link, the
 * comments on it below, then comments that belong to no highlight. Highlights read in page order, top
 * to bottom; comments in the order written.
 * @returns '' when there is nothing to write.
 */
function renderAnnotations(input: AnnotationsInput, options: MarkdownOptions): string {
	const link = (a: HighlightAnnotation | CommentThread) => (options.annotationLink ? options.annotationLink(a) : defaultLink(a, options.file))
	const highlights = [...(input.highlights ?? [])].sort((a, b) => a.page - b.page || highlightTop(b) - highlightTop(a) || (a.quads[0]?.[0] ?? 0) - (b.quads[0]?.[0] ?? 0) || compare(a.id, b.id))
	const comments = [...(input.comments ?? [])].sort((a, b) => compare(a.time, b.time) || compare(a.id, b.id))
	const ids = new Set(highlights.map((h) => h.id))
	const loose = comments.filter((c) => !c.anchor || !ids.has(c.anchor)).sort((a, b) => a.page - b.page || (b.at?.y ?? 0) - (a.at?.y ?? 0) || compare(a.time, b.time) || compare(a.id, b.id))
	if (!highlights.length && !loose.length) return ''

	const parts = [`## ${input.heading ?? 'Annotations'}`]
	for (const highlight of highlights) {
		const quote = highlight.quote.exact.split(/\r?\n/).map((line) => `> ${escapeInline(line)}`)
		parts.push([`> [!quote] ${link(highlight)}`, ...quote].join('\n'))
		for (const comment of comments.filter((c) => c.anchor === highlight.id)) parts.push(renderComment(comment))
	}
	for (const comment of loose) {
		const text = comment.text.split(/\r?\n/).map((line) => `> ${line}`)
		parts.push([`> [!note] ${link(comment)}`, ...text].join('\n'))
		if (comment.replies?.length) parts.push(renderReplies(comment))
	}
	return parts.join('\n\n')
}

/** A comment under its highlight: its own Markdown as written, then its replies. */
function renderComment(comment: CommentThread): string {
	return [comment.text.trim(), comment.replies?.length ? renderReplies(comment) : ''].filter(Boolean).join('\n\n')
}

/** A comment's replies as a list, a reply's later lines indented under it. */
function renderReplies(comment: CommentThread): string {
	return (comment.replies ?? []).map((reply) => `- ${reply.text.trim().replace(/\r?\n/g, '\n  ')}`).join('\n')
}

/** Code-point string order, independent of the runtime's locale. */
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
