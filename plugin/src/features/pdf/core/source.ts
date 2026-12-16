import { parseTarget, safeAlias, scanLinks, writeTarget, type FoundLink } from './link'
import type { PdfTarget } from './types'

/*
	──────────────────────────────
	     Quotes with a source
	──────────────────────────────
	*Copy quote* and *Copy as footnote* (design → Quotes: text that remembers its source). A quote is real
	text in a `[!quote]` callout whose last line, starting with `— `, is the source link; or text followed by a
	footnote named after the source and page. Both are plain Markdown, readable without Oxidian.

	→ KEY: a source label drops the parts whose fields are empty, with their separator and their own words
	  (`p. ` goes with a missing page), so a PDF without metadata reads `Paper, p. 3`, not `, *Paper*, p. 3`.
	→ NOTE: a footnote is reused when the note already has one for the same passage (same PDF, same
	  subpath once read), so quoting a passage twice doesn't make two footnotes.
*/

/** The default *Link and quote formats* source label. */
// (No Markdown in it: Obsidian draws link aliases as plain text, so `*{title}*` showed its asterisks.)
export const defaultSourceTemplate = '{author}, {title}, p. {page}'

/** What a source label can say. */
export interface SourceMeta {
	/** The PDF's author (from its metadata). */
	author?: string
	/** The PDF's title; the file name stands in when it is empty. */
	title?: string
	/** The page quoted. */
	page?: number | string
	/** The PDF's file name or path. */
	file: string
	/** Any other field a custom format names (`{year}`). */
	[key: string]: unknown
}

/** A file's name without its folder and extension: `Papers/Paper.pdf` → `Paper`. */
const baseName = (file: string) => file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')

/** Separators between the parts of a label (`, `, `; `, ` · `, ` – `). */
const separator = /(\s*[,;·|]\s+|\s+[–—-]\s+)/

/** A placeholder with any markup or brackets right around it (`*{title}*`, `({year})`). */
const placeholder = /([*_"'“‘(\[]*)\{(\w+)\}([*_"'”’)\]]*)/g

/**
 * A source label from a template such as `{author}, *{title}*, p. {page}`. A part whose fields are all empty
 * is left out with its separator; an empty field inside a part that still says something is left out with
 * the markup around it.
 * @param meta - the title falls back to the file's name when empty
 * @example sourceLabel(defaultSourceTemplate, { file: 'Paper.pdf', page: 3 }) === '*Paper*, p. 3'
 */
export function sourceLabel(template: string, meta: SourceMeta): string {
	const value = (key: string): string => {
		const raw = key === 'title' ? meta.title?.trim() || baseName(meta.file) : meta[key]
		return raw === undefined || raw === null ? '' : String(raw).trim()
	}
	const pieces = template.split(separator)
	const kept: string[] = []
	for (let i = 0; i < pieces.length; i += 2) {
		const part = pieces[i]
		const keys = [...part.matchAll(placeholder)].map((m) => m[2])
		if (keys.length && keys.every((key) => !value(key))) continue
		const text = part
			.replace(placeholder, (_, before: string, key: string, after: string) => (value(key) ? before + value(key) + after : ''))
			.replace(/\s{2,}/g, ' ')
			.trim()
		if (!text) continue
		// The separator that came before this part, unless it is the first part kept.
		kept.push(kept.length ? (pieces[i - 1] ?? ' ') + text : text)
	}
	return kept.join('')
}

/**
 * Selected PDF text cleaned up for quoting: lines joined into paragraphs (a word broken by a hyphen at a
 * line end joined again), runs of spaces collapsed; blank lines stay paragraph breaks.
 */
export function quoteText(raw: string): string {
	return raw
		.replace(/\r\n?/g, '\n')
		.split(/\n[ \t]*\n/)
		.map((paragraph) =>
			paragraph
				.replace(/(\p{L})[-\u2010][ \t]*\n[ \t]*(?=\p{L})/gu, '$1')
				.replace(/\s+/g, ' ')
				.trim()
		)
		.filter(Boolean)
		.join('\n\n')
}

/** A wikilink to a place in a PDF with its label. */
const sourceLink = (link: string, label: string) => `[[${link}|${safeAlias(label)}]]`

/**
 * A quote callout: the text, then a last line `— [[link|label]]` that Oxidian draws as a muted source line.
 * @param text - the quoted words (see `quoteText`); line breaks are kept as lines of the callout
 * @param link - where the source points: the PDF's link path and subpath (`Physics.pdf#page=3&id=q7`)
 * @param label - the source as shown (`sourceLabel`)
 */
export function quoteCallout(text: string, link: string, label: string): string {
	return calloutWithSource(text, sourceLink(link, label))
}

/**
 * A quote callout around a source link already written: what `quoteCallout` writes, for a quote that kept its
 * link as it was pasted (a drawing's quote, whose link may be a vault's Markdown link).
 * @param text - the quoted words, already Markdown (escaped where they were first written)
 * @param source - the whole link, wikilink or Markdown link (`[[Physics.pdf#page=3|Halliday, p. 3]]`)
 */
export function calloutWithSource(text: string, source: string): string {
	const lines = text.split(/\r?\n/).map((line) => (line.trim() ? `> ${line}` : '>'))
	return ['> [!quote]', ...lines, `> — ${source}`].join('\n')
}

/** Text as a footnote name may hold it: letters and digits, lower case, accents dropped, anything else one `-`. */
const slugOf = (text: string) =>
	text
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '')

/**
 * A footnote name from the source and page: the author's surname (or the title, or the file name), then the
 * page, lower case: `halliday-3`, `halliday-iv`, `halliday-3-4`. Both parts are slugged (`slugOf`): the page
 * may be the PDF's own label, which is the PDF's text, and a name with a space or a bracket in it would end
 * the footnote early and leave the rest in the note as Markdown.
 */
export function footnoteKey(meta: SourceMeta): string {
	const author = meta.author?.trim()
	// "Halliday, David" names the surname first; "David Halliday" last.
	const surname = author ? (author.includes(',') ? author.split(',')[0] : author.split(/\s+/).at(-1)!) : ''
	const slug = slugOf(surname || meta.title?.trim() || baseName(meta.file))
	const page = meta.page === undefined ? '' : slugOf(String(meta.page))
	return [slug || 'source', page].filter(Boolean).join('-')
}

/** A footnote to add to a note, or to reuse. */
export interface Footnote {
	/** The footnote's name, unique in the note. */
	key: string
	/** The words with their reference, for the sentence: `"…"[^halliday-3]`. */
	inline: string
	/** The definition line to append: `[^halliday-3]: [[…|…]]`; null when an existing one is reused. */
	definition: string | null
}

/** The PDF passage a link names, comparable across spellings of one subpath. */
const passageOf = (linkpath: string, subpath: string) => `${linkpath.trim().toLowerCase()}${writeTarget(parseTarget(subpath))}`

/**
 * A footnote quoting a passage: reuses the note's footnote for the same passage, else names a new one after
 * the source and page (`-2`, `-3`, … when that name is taken).
 * @param quote.text - the quoted words (empty for a reference alone)
 * @param quote.link - the PDF's link path and subpath, as for `quoteCallout`
 * @param quote.label - the source as shown
 * @param quote.key - the name wanted (`footnoteKey`)
 * @param noteText - the note it goes into, searched for existing footnotes
 */
export function footnote(quote: { text: string; link: string; label: string; key: string }, noteText: string): Footnote {
	const definitions = [...noteText.matchAll(/^\[\^([^\]\s]+)\]:[ \t]*(.*)$/gm)].map((m) => ({ key: m[1], content: m[2] }))
	const hash = quote.link.indexOf('#')
	const wanted = passageOf(hash < 0 ? quote.link : quote.link.slice(0, hash), hash < 0 ? '' : quote.link.slice(hash))
	const existing = definitions.find((d) => scanLinks(d.content).some((l) => passageOf(l.linkpath, l.subpath) === wanted))

	let key = existing?.key ?? quote.key
	if (!existing) {
		const taken = new Set(definitions.map((d) => d.key))
		for (let n = 2; taken.has(key); n++) key = `${quote.key}-${n}`
	}
	const reference = `[^${key}]`
	return {
		key,
		inline: quote.text ? `"${quote.text}"${reference}` : reference,
		definition: existing ? null : `${reference}: ${sourceLink(quote.link, quote.label)}`
	}
}

/** A quote callout read back: its words and its source line. */
export interface QuoteFooter {
	/** The callout's type (`quote`). */
	type: string
	/** The callout's title, when it has one. */
	title: string
	/** The quoted lines, without `>` and without the source line. */
	body: string[]
	/** The source line after `— `. */
	footer: string
	/** The source line's first link (offsets within `footer`). */
	link: FoundLink
	/** The link's place in the PDF, when it points at a PDF. */
	target?: PdfTarget
}

/**
 * Recognises a quote callout whose last line is a source: it starts with `— ` and holds a link.
 * @param lines - the callout's lines, with or without their `>` markers, header line first
 * @returns the parts, or null when it isn't such a callout
 */
export function parseQuoteFooter(lines: readonly string[]): QuoteFooter | null {
	const stripped = lines.map((line) => line.replace(/^\s*>[ \t]?/, ''))
	while (stripped.length && !stripped.at(-1)!.trim()) stripped.pop()
	const header = /^\[!([\w-]+)\][+-]?[ \t]*(.*)$/.exec(stripped[0]?.trim() ?? '')
	if (!header || stripped.length < 2) return null
	const last = stripped.at(-1)!.trim()
	if (!last.startsWith('— ')) return null
	const footer = last.slice(2)
	const [link] = scanLinks(footer)
	if (!link) return null
	return {
		type: header[1].toLowerCase(),
		title: header[2],
		body: stripped.slice(1, -1),
		footer,
		link,
		...(/\.pdf$/i.test(link.linkpath) ? { target: parseTarget(link.subpath) } : {})
	}
}
