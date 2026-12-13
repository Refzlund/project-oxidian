import { safeAlias, writeTarget } from '../core/link'
import { footnote, footnoteKey, quoteCallout, quoteText, sourceLabel, type Footnote, type SourceMeta } from '../core/source'
import type { PdfTarget } from '../core/types'

/*
	──────────────────────────────
	    Copying a quote
	──────────────────────────────
	What *Copy quote*, *Copy as footnote* and the custom *Link and quote formats* put on the clipboard (design
	→ Quotes; Arthur's choice 6: the callout first, the footnote second), as pure functions over the selection,
	the PDF's place and its metadata, for the selection pop-up (the PDF view's) to call. Nothing here touches
	the clipboard or the vault.

	→ KEY: every copy names the passage the same way: the PDF's link path and the target's subpath (`page`,
	  `selection`, `id`), so a quote, a footnote and a custom format of one selection point at one place, and
	  a footnote already in the note for that passage is reused (`core/source.ts` `footnote`).
*/

/** Where a quote is from. */
export interface QuoteOrigin {
	/** The PDF as links name it (`Physics.pdf`, or a path when the name isn't unique). */
	linkpath: string
	/** The passage: page, Obsidian's `selection=`, and the anchor's `id` in the companion note. */
	target: PdfTarget
	/** For the label: author, title, page, file (`SourceMeta`). */
	meta: SourceMeta
	/** The *Link and quote formats* source label (`settings.pdf.sourceLabel`). */
	template: string
}

/** The link path and subpath a quote's source names: `Physics.pdf#page=3&selection=12,0,14,30&id=q7`. */
export const passageLink = (origin: Pick<QuoteOrigin, 'linkpath' | 'target'>): string => `${origin.linkpath}${writeTarget(origin.target)}`

/** The source label for a quote (`Halliday, *Physics*, p. 3`), the page from the target when meta has none. */
export function quoteLabel(origin: QuoteOrigin): string {
	return sourceLabel(origin.template, { ...origin.meta, page: origin.meta.page ?? origin.target.page })
}

/**
 * *Copy quote*: the selected words in a `[!quote]` callout ending with its source line.
 * @param selected - the text as selected in the PDF (lines are joined into paragraphs)
 * @example copyQuote('Energy is con-\nserved.', origin) // '> [!quote]\n> Energy is conserved.\n> — [[Physics.pdf#page=3|…]]'
 */
export function copyQuote(selected: string, origin: QuoteOrigin): string {
	return quoteCallout(quoteText(selected), passageLink(origin), quoteLabel(origin))
}

/** *Copy as footnote*: the words with a footnote reference, and the definition the note still needs (if any). */
export function copyFootnote(selected: string, origin: QuoteOrigin, noteText: string): Footnote {
	const meta = { ...origin.meta, page: origin.meta.page ?? origin.target.page }
	return footnote({ text: quoteText(selected), link: passageLink(origin), label: quoteLabel(origin), key: footnoteKey(meta) }, noteText)
}

/**
 * The note with a footnote's definition added at its end (one blank line before it, or right under the
 * note's last footnote definition); the note as it was when the footnote reuses one it has.
 */
export function withFootnoteDefinition(noteText: string, note: Footnote): string {
	if (!note.definition) return noteText
	const trimmed = noteText.replace(/\s+$/, '')
	if (!trimmed) return `${note.definition}\n`
	const lastLine = trimmed.slice(trimmed.lastIndexOf('\n') + 1)
	const joiner = /^\[\^[^\]\s]+\]:/.test(lastLine) ? '\n' : '\n\n'
	return `${trimmed}${joiner}${note.definition}\n`
}

/** One of the *Link and quote formats* the selection pop-up offers. */
export interface CopyFormat {
	name: string
	template: string
}

/**
 * The custom formats of the `copyFormats` setting: one per line, `Name: template`. Lines without a name or a
 * template are skipped.
 * @example customFormats('Cite: {text} ({source})') // [{ name: 'Cite', template: '{text} ({source})' }]
 */
export function customFormats(setting: string): CopyFormat[] {
	const formats: CopyFormat[] = []
	for (const line of setting.split(/\r?\n/)) {
		const colon = line.indexOf(':')
		if (colon < 0) continue
		const name = line.slice(0, colon).trim()
		const template = line.slice(colon + 1).trim()
		if (name && template) formats.push({ name, template: template.replace(/\\n/g, '\n') })
	}
	return formats
}

/**
 * The placeholders the selection pop-up's custom formats fill (`fillCopyFormat` in `view/quote-text.ts`, which
 * a test holds this list to).
 */
export const formatPlaceholders = ['text', 'link', 'source', 'page', 'file', 'title', 'author'] as const

/** The placeholders as the settings page lists them: `{text}, {link} … or {author}`. */
const placeholderList = `${formatPlaceholders
	.slice(0, -1)
	.map((key) => `{${key}}`)
	.join(', ')} or {${formatPlaceholders.at(-1)}}`

/**
 * What's wrong with the `copyFormats` setting, line by line, as sentences for the settings page: a line the
 * pop-up skips (no name, or no template: `parseCopyFormats` in `view/quote-text.ts`), a placeholder no format
 * fills, a name used twice, capitals aside (`Cite` and `cite` would read as one choice). Blank lines are fine.
 * @returns the problems, in line order; none when every line is a format
 */
export function copyFormatProblems(setting: string): string[] {
	const problems: string[] = []
	const seen = new Set<string>()
	setting.split(/\r?\n/).forEach((line, i) => {
		if (!line.trim()) return
		const at = `Line ${i + 1}`
		const colon = line.indexOf(':')
		const name = colon < 0 ? '' : line.slice(0, colon).trim()
		const template = colon < 0 ? '' : line.slice(colon + 1).trim()
		if (!name) problems.push(`${at} has no name: write it as Name: template.`)
		else if (!template) problems.push(`${at} has no template after “${name}:”.`)
		if (!name || !template) return
		if (seen.has(name.toLowerCase())) problems.push(`${at}: “${name}” is already the name of a format above.`)
		seen.add(name.toLowerCase())
		const unknown = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((key) => !(formatPlaceholders as readonly string[]).includes(key))
		for (const key of new Set(unknown)) problems.push(`${at}: {${key}} isn’t a placeholder, so it’s copied as it is. Use ${placeholderList}.`)
	})
	return problems
}

/**
 * A custom format filled in: `{text}` the words, `{link}` a wikilink to the passage labelled with its source,
 * `{source}` the label alone. Other `{…}` are left as written. `\n` in the setting is a line break.
 */
export function applyFormat(template: string, selected: string, origin: QuoteOrigin): string {
	const label = quoteLabel(origin)
	const values: Record<string, string> = {
		text: quoteText(selected),
		link: `[[${passageLink(origin)}|${safeAlias(label)}]]`,
		source: label
	}
	return template.replace(/\{(text|link|source)\}/g, (_, key: string) => values[key])
}
