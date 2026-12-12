/*
	──────────────────────────────
	  Formatting whole texts at once
	──────────────────────────────
	Bold or italic (Ctrl/Cmd+B, I) on several selected elements, none being edited: each element's whole text
	is wrapped in the Markdown for it (`**…**`, `*…*`), or unwrapped when all of them already are. One
	selected text goes through Obsidian's own editor instead (`Drawing.svelte`'s hidden `formatter`).

	→ Line by line: Markdown emphasis can't span paragraphs. A line's list, heading or quote mark stays
	  outside the wrapper; table rows and blank lines are left as they are.
	→ A text's own rules section (its table cells' looks, at its end: `splitOwnRules`) is left as it is.
*/

import { splitOwnRules } from './format'

/** The kinds a whole text can be toggled to, with their Markdown. */
export const wholeTextMarkers = { bold: '**', italic: '*' } as const
export type WholeTextKind = keyof typeof wholeTextMarkers

/** A line's leading mark (list, task, heading, quote) and the text after it. */
const lead = /^(\s*(?:>\s*)*(?:[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+|#{1,6}\s+)?)(.*)$/

/** Whether a line can be wrapped at all (not blank, not a table row). */
const wrappable = (line: string) => {
	const body = lead.exec(line)![2].trim()
	return body !== '' && !line.trimStart().startsWith('|')
}

/** Whether `body` is wrapped in `marker` (italic's `*` not mistaken for bold's `**`, though `***x***` is both). */
function isWrapped(body: string, marker: string): boolean {
	const text = body.trim()
	if (text.length <= marker.length * 2 || !text.startsWith(marker) || !text.endsWith(marker)) return false
	if (marker === '*') {
		// Bold alone (`**x**`) isn't italic; bold italic (`***x***`) is.
		const bold = text.startsWith('**') && text.endsWith('**')
		const both = text.startsWith('***') && text.endsWith('***')
		return !bold || both
	}
	return true
}

/** The line with its body wrapped, or unwrapped. */
function rewrap(line: string, marker: string, wrap: boolean): string {
	const [, prefix, rest] = lead.exec(line)!
	const body = rest.trim()
	const trailing = rest.slice(rest.trimEnd().length)
	const next = wrap ? `${marker}${body}${marker}` : body.slice(marker.length, body.length - marker.length)
	return `${prefix}${next}${trailing}`
}

/** Whether every wrappable line of every text is already in `kind` (and there's at least one). */
export function allFormatted(texts: readonly string[], kind: WholeTextKind): boolean {
	const marker = wholeTextMarkers[kind]
	const lines = texts.flatMap((text) => splitOwnRules(text).body.split('\n')).filter(wrappable)
	return lines.length > 0 && lines.every((line) => isWrapped(lead.exec(line)![2], marker))
}

/**
 * The texts toggled to `kind` as a whole: unwrapped when all already are (`allFormatted`), otherwise each
 * line not yet in it wrapped. Texts come back in the same order; one with nothing to wrap is unchanged.
 */
export function toggleWholeTexts(texts: readonly string[], kind: WholeTextKind): string[] {
	const marker = wholeTextMarkers[kind]
	const unwrap = allFormatted(texts, kind)
	return texts.map((text) => {
		const { body, rules } = splitOwnRules(text)
		return (
			body
				.split('\n')
				.map((line) => {
					if (!wrappable(line)) return line
					const wrapped = isWrapped(lead.exec(line)![2], marker)
					if (unwrap) return wrapped ? rewrap(line, marker, false) : line
					return wrapped ? line : rewrap(line, marker, true)
				})
				.join('\n') + rules
		)
	})
}
