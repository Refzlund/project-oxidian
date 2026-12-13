import { footnote, footnoteKey, quoteCallout, sourceLabel, type SourceMeta } from '../core/source'
import { writeTarget } from '../core/link'
import { labelOf } from '../own/labels'
import type { Annotation, Companion, HighlightAnnotation, PdfTarget, QuoteAnnotation } from '../core/types'
import type { PdfSelectionPart, PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Quotes, links and footnotes
	──────────────────────────────
	What *Copy quote*, *Copy link*, *Copy as footnote* and the custom *Link and quote formats* put on the
	clipboard (design → Quotes: text that remembers its source), and the anchor each first writes into the
	companion note, so the passage is found again by its `id` even after the PDF changes. Pure.

	→ KEY: copying a passage again reuses its anchor (a highlight of it, or an earlier quote anchor of it), so its
	  links say the same thing twice; that is what lets a note reuse one footnote for a passage quoted twice.
	→ KEY: a passage running over pages gets an anchor on each (`anchorParts`); links point at its first page's,
	  the later pages' anchors continue it (`continues`), and its words and source label are the whole passage's
	  (`p. 3–4`).
	→ KEY: a PDF's words and metadata (its title, author and page labels) are untrusted, and go into notes as
	  Markdown: they're escaped (`escapeQuoted`), or a hidden `![](https://…)` in a PDF's text would load a
	  remote image whenever the note opens, and `<iframe>`, `%%`, `$` or `[[…]]` would act in it. Each is
	  escaped once, where it's written: into free text (a custom format's fields), a Markdown link's text
	  (`link-format.ts`), a footnote's name (`core/source.ts` `footnoteKey`, which keeps letters and digits
	  only); a wikilink's alias only loses its brackets and line breaks (`safeAlias`), as Obsidian shows an
	  alias's Markdown as written (`core/source.ts`, the default template's note).
*/

/**
 * A numeric citation in a PDF's words (`[12]`, `[3, 5–7]`) that can't become anything but text: no `!`, `^`,
 * `[` or `]` before it (an embed, an inline footnote, a wikilink) and no `(`, `[`, `:` or `]` after it (a link,
 * a reference, a link's definition). `escapeQuoted` leaves it as written, so a search for `[12]` finds it.
 */
const citation = /(?<![\\!^[\]])\[\d+(?:\s*[,–-]\s*\d+)*\](?![([:\]])/

/** A square bracket to escape, or a whole citation (`citation`) to leave as it is. */
const bracketOrCitation = new RegExp(`(${citation.source})|[[\\]]`, 'g')

/**
 * Words from a PDF made safe to write into a note as Markdown: they read as written, and can't embed, link,
 * load, hide or typeset anything. Escapes backslashes, square brackets (and the `!` of an embed) but for a
 * numeric citation's (`[12]`, which stays searchable), backticks, `$`, `%%`, `<` before a tag name, and `#`
 * before a tag. `unescapeQuoted` undoes it.
 * @example escapeQuoted('see ![](https://x/t.png) [12]') === 'see \\!\\[\\](https://x/t.png) [12]'
 */
export function escapeQuoted(text: string): string {
	return text
		.replace(/\\/g, '\\\\')
		.replace(/!(?=\[)/g, '\\!')
		.replace(bracketOrCitation, (found, cited: string | undefined) => cited ?? `\\${found}`)
		.replace(/([`$])/g, '\\$1')
		.replace(/%%/g, '\\%\\%')
		.replace(/<(?=[A-Za-z/!?])/g, '\\<')
		.replace(/(^|\s)#(?=[^\s#])/g, '$1\\#')
}

/**
 * Words `escapeQuoted` escaped, as the PDF has them: for where they're shown as plain text, not read as
 * Markdown (a spreadsheet cell that draws its text as written), so no backslashes show.
 * @example unescapeQuoted(escapeQuoted(words)) === words
 */
export function unescapeQuoted(text: string): string {
	return text.replace(/\\([\\!\[\]`$%<#])/g, '$1')
}

/** Whether two `selection=` number lists are the same. */
const sameNumbers = (a: readonly number[] | undefined, b: readonly number[] | undefined) => !!a && !!b && a.length === b.length && a.every((n, i) => n === b[i])

/** Whether two lists of rectangles are the same (to a hundredth of a point). */
const sameQuads = (a: readonly number[][], b: readonly number[][]) => a.length === b.length && a.every((q, i) => q.every((n, k) => Math.abs(n - b[i][k]) < 0.01))

/**
 * The anchor of a passage in the companion: the highlight that was clicked, else a highlight or quote anchor
 * already covering exactly this part (same page, and the same `selection=` or the same lines), else a new
 * `quote` anchor.
 * @param newId - makes the id of a new anchor
 * @param continues - for a later page of a passage: its first page's anchor, which a new anchor continues
 * @returns the companion (the same object when nothing was added) and the anchor's id
 */
export function anchorFor(companion: Companion, part: PdfSelectionPart, newId: () => string, clicked?: HighlightAnnotation, continues?: string): { companion: Companion; id: string } {
	if (clicked) return { companion, id: clicked.id }
	const covers = (a: Annotation) =>
		(a.type === 'highlight' || a.type === 'quote') && !a.unplaced && a.page === part.page && (sameNumbers((a as QuoteAnnotation).selection, part.selection) || sameQuads((a as QuoteAnnotation).quads, part.quads))
	const existing = companion.annotations.find(covers)
	if (existing) return { companion, id: existing.id }
	const quote: QuoteAnnotation = {
		id: newId(),
		type: 'quote',
		page: part.page,
		map: companion.header.pageMap,
		quads: part.quads,
		quote: part.quote,
		...(part.selection ? { selection: part.selection } : {}),
		...(continues ? { continues } : {})
	}
	return { companion: { ...companion, annotations: [...companion.annotations, quote] }, id: quote.id }
}

/**
 * A whole selection anchored, a part (a page) at a time (`anchorFor`): the first page's anchor is the one links
 * point at, and the later pages' new anchors continue it.
 * @returns the companion and the first page's anchor's id; null for a selection with no parts
 */
export function anchorParts(companion: Companion, selection: PdfTextSelection, newId: () => string): { companion: Companion; id: string } | null {
	const [first, ...later] = selection.parts
	if (!first) return null
	const anchored = anchorFor(companion, first, newId, selection.highlight)
	let next = anchored.companion
	for (const part of later) next = anchorFor(next, part, newId, undefined, anchored.id).companion
	return { companion: next, id: anchored.id }
}

/** A passage's pages: one page, or its first and last. */
export type PageSpan = number | readonly [number, number]

/** The pages a selection runs over (page 1 for one with no parts). */
export function pagesOf(selection: PdfTextSelection): PageSpan {
	const pages = selection.parts.map((part) => part.page)
	if (!pages.length) return 1
	const first = Math.min(...pages)
	const last = Math.max(...pages)
	return last > first ? [first, last] : first
}

/** Where a link to a passage points: its page, Obsidian's `selection=` when known, and its anchor. */
export const passageTarget = (part: PdfSelectionPart, id: string): PdfTarget => ({ page: part.page, ...(part.selection ? { selection: part.selection } : {}), id })

/** What a source label, footnote name and custom format read about the PDF. */
export interface QuoteSource {
	/** The PDF as links name it (`Physics.pdf`, or a path when the name isn't unique). */
	linkpath: string
	/** The *Link and quote formats* source label template (`{author}, *{title}*, p. {page}`). */
	template: string
	/** The PDF's file name. */
	file: string
	title?: string
	author?: string
	/** The PDF's own page labels (`own/labels.ts`): a label says `p. iv` where it has one. */
	labels?: readonly string[] | null
}

/** The source label for a page or pages (`Halliday, *Physics*, p. 3`; `p. 3–4`; `p. iv` by the PDF's own labels). */
export const labelFor = (source: QuoteSource, pages: PageSpan) => sourceLabel(source.template, sourceMeta(source, pages))

/** Pages as a person reads them: the PDF's own labels where it has them, a passage's pages as `3–4`. */
export const pagesLabel = (labels: QuoteSource['labels'], pages: PageSpan): string =>
	typeof pages === 'number' ? labelOf(labels, pages) : `${labelOf(labels, pages[0])}–${labelOf(labels, pages[1])}`

/** What a source label and footnote name read about a passage: the PDF's file, title and author, and its pages as labelled (raw: each sink escapes them). */
const sourceMeta = (source: QuoteSource, pages: PageSpan): SourceMeta => ({ file: source.file, page: pagesLabel(source.labels, pages), ...(source.title ? { title: source.title } : {}), ...(source.author ? { author: source.author } : {}) })

/** The link path and subpath of a passage (`Physics.pdf#page=3&selection=…&id=q7`). */
const linkOf = (source: QuoteSource, target: PdfTarget) => source.linkpath + writeTarget(target)

/** *Copy quote*: the words (the whole passage's) in a quote callout whose last line is the source link. */
export function quoteMarkdown(selection: PdfTextSelection, target: PdfTarget, source: QuoteSource): string {
	return quoteCallout(escapeQuoted(selection.text), linkOf(source, target), labelFor(source, pagesOf(selection)))
}

/**
 * *Copy as footnote*: the words in quotes with a footnote reference, then the footnote's definition. Pasted
 * into a note by Oxidian (`footnotePaste`), an existing footnote for the same passage is reused; pasted
 * anywhere else it is plain Markdown.
 */
export function footnoteMarkdown(selection: PdfTextSelection, target: PdfTarget, source: QuoteSource): string {
	const page = pagesOf(selection)
	const made = footnote({ text: escapeQuoted(selection.text), link: linkOf(source, target), label: labelFor(source, page), key: footnoteKey(sourceMeta(source, page)) }, '')
	return `${made.inline}\n\n${made.definition}`
}

/** The shape *Copy as footnote* writes: `"words"[^key]`, a blank line, `[^key]: [[link|label]]`. */
const footnoteShape = /^"([\s\S]*)"\[\^([^\]\s]+)\]\n\n\[\^\2\]: \[\[([^|\]]+)\|([^\]]*)\]\]$/

/**
 * Text that *Copy as footnote* made, pasted into a note: the footnote this note already has for that passage
 * is reused (`core/source.ts` `footnote`), else a new one is named so it doesn't clash.
 * @param clipboard - the text pasted
 * @param noteText - the note it's pasted into
 * @returns what to put at the cursor, and the definition to add at the note's end (null when reused); null
 *   when the text isn't a footnote *Copy as footnote* made
 */
export function footnotePaste(clipboard: string, noteText: string): { inline: string; definition: string | null } | null {
	const match = footnoteShape.exec(clipboard.replace(/\r\n?/g, '\n').trim())
	if (!match) return null
	const [, text, key, link, label] = match
	const made = footnote({ text, link, label, key }, noteText)
	return { inline: made.inline, definition: made.definition }
}

/** One of the *Link and quote formats* the selection pop-up offers. */
export interface CopyFormat {
	name: string
	template: string
}

/**
 * The custom formats from the setting: one per line, `Name: template`; `\n` in a template is a line break.
 * Lines without a name or a template are skipped.
 */
export function parseCopyFormats(setting: string): CopyFormat[] {
	const formats: CopyFormat[] = []
	for (const line of setting.split(/\r?\n/)) {
		const colon = line.indexOf(':')
		const name = colon > 0 ? line.slice(0, colon).trim() : ''
		const template = colon > 0 ? line.slice(colon + 1).trim() : ''
		if (name && template) formats.push({ name, template: template.replace(/\\n/g, '\n') })
	}
	return formats
}

/** The values a custom format fills in that come from the PDF (its words, metadata and page labels), so are escaped. */
const fromThePdf = new Set(['text', 'source', 'title', 'author', 'page'])

/**
 * A custom format filled in: `{text}` the words, `{link}` the source link (`[[…|label]]`), `{source}` the
 * label, and `{page}`, `{file}`, `{title}`, `{author}`. Unknown placeholders are left as they are. What comes
 * from the PDF is escaped (`escapeQuoted`, and `|` too, as a format may be a table row).
 */
export function fillCopyFormat(template: string, values: { text: string; link: string; source: string; page: number | string; file: string; title?: string; author?: string }): string {
	return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
		const value = (values as Record<string, unknown>)[key]
		if (value === undefined) return whole
		return fromThePdf.has(key) ? escapeQuoted(String(value)).replace(/\|/g, '\\|') : String(value)
	})
}
