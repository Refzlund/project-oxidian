import { formatDate } from '../../../shared/date-format'

/*
	──────────────────────────────
	   A text snippet, worked out
	──────────────────────────────
	Text snippets may hold `{{date}}` and other variables, worked out when the snippet is placed (design →
	Snippets and signatures), so a "Received {{date}}" stamp says the day it was stamped, and keeps saying it.

	→ NOTE: this is not Variables' evaluation. Variables evaluates a whole note through its service (a
	  calculation engine with the note's values), with no pure entry for one text; a stamp needs only the
	  date, the time and the PDF's properties. Supported: `{{date}}`, `{{date:FORMAT}}`, `{{time}}`,
	  `{{time:FORMAT}}`, and `{{name}}` for a property of the PDF's companion note (`{{title}}`, `{{author}}`).
	  Anything else is left as written, so a snippet never loses text it doesn't understand.
	→ GOTCHA: in the snippet's own drawing note, Variables still sees `{{date}}` and may show it as unknown
	  there; only placed copies are worked out.
*/

/** What variables are worked out from. */
export interface SnippetTextContext {
	/** The moment it's placed. */
	now: Date
	/** Properties of the PDF's companion note (and anything else the caller adds), by name. */
	properties?: Record<string, unknown>
	/** The language month and day names are written in (`en`, `da`); the app's when missing. */
	locale?: string
}

/** The format `{{date}}` and `{{time}}` use without one. */
export const defaultDateFormat = 'YYYY-MM-DD'
export const defaultTimeFormat = 'HH:mm'

/** A property's value as text: lists joined with commas, links without their brackets. */
function propertyText(value: unknown): string | null {
	if (value === null || value === undefined) return null
	if (Array.isArray(value)) return value.map((v) => propertyText(v) ?? '').filter(Boolean).join(', ')
	if (typeof value === 'object') return null
	return String(value).replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) => alias ?? target)
}

/**
 * A text snippet's text with its variables worked out (see the file's notes).
 * @example resolveSnippetText('Received {{date:D MMM YYYY}}', { now: new Date(2026, 11, 12), locale: 'en' }) === 'Received 12 Dec 2026'
 */
export function resolveSnippetText(text: string, context: SnippetTextContext): string {
	const properties = context.properties ?? {}
	const byName = new Map(Object.keys(properties).map((key) => [key.toLowerCase(), properties[key]]))
	return text.replace(/\{\{\s*([^{}:]+?)\s*(?::([^{}]*))?\}\}/g, (whole, name: string, format: string | undefined) => {
		const key = name.toLowerCase()
		if (key === 'date') return formatDate(context.now, format?.trim() || defaultDateFormat, context.locale)
		if (key === 'time') return formatDate(context.now, format?.trim() || defaultTimeFormat, context.locale)
		if (format === undefined && byName.has(key)) return propertyText(byName.get(key)) ?? whole
		return whole
	})
}
