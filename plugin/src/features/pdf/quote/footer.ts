import { parseQuoteFooter, type QuoteFooter } from '../core/source'

/*
	──────────────────────────────
	    A quote's source footer
	──────────────────────────────
	Finding the `— [[Paper.pdf#…|Halliday, p. 3]]` line that ends a quote callout (design → Quotes: text that
	remembers its source), in source text for Live Preview and in rendered HTML for Reading view. Oxidian draws
	that line as a small muted `<cite>`; without Oxidian it is an ordinary last line with a link.

	→ KEY: only `quote` callouts (and `cite`, Obsidian's other name for them) count, and only when the LAST
	  line starts with `— ` and holds a link (`core/source.ts` `parseQuoteFooter`): a dash in the middle of a
	  quote is the author's.
*/

/** Callout types drawn as quotes. */
const quoteTypes = new Set(['quote', 'cite'])

/** A quote callout found in a note's lines. */
export interface QuoteBlock {
	/** The callout's header line (0-based). */
	start: number
	/** Its last line, the source line. */
	footerLine: number
	footer: QuoteFooter
}

/**
 * Every quote callout with a source line among `lines`: runs of lines starting with `>` (blank-quoted
 * lines included) whose first is a `[!quote]` header.
 * @param lines - a note's lines (or a stretch of them that starts outside any callout)
 */
export function quoteBlocks(lines: readonly string[]): QuoteBlock[] {
	const blocks: QuoteBlock[] = []
	let i = 0
	while (i < lines.length) {
		if (!/^\s*>/.test(lines[i])) {
			i++
			continue
		}
		const start = i
		while (i < lines.length && /^\s*>/.test(lines[i])) i++
		const footer = parseQuoteFooter(lines.slice(start, i))
		if (!footer || !quoteTypes.has(footer.type)) continue
		let last = i - 1
		while (last > start && !lines[last].replace(/^\s*>[ \t]?/, '').trim()) last--
		blocks.push({ start, footerLine: last, footer })
	}
	return blocks
}

/** Whether a rendered callout is a quote (`data-callout`, as Obsidian writes the type in lower case). */
export const isQuoteCallout = (type: string | null | undefined): boolean => quoteTypes.has((type ?? '').trim().toLowerCase())

/**
 * In a rendered callout's last paragraph, the nodes that make its source line: everything after its last
 * line break, when that text starts with `— ` and holds a link; the whole paragraph when it is the source
 * line alone. Null when the paragraph doesn't end with one.
 */
export function footerNodes(paragraph: Element): { nodes: ChildNode[]; lineBreak: Element | null } | null {
	const children = [...paragraph.childNodes]
	const breaks = children.filter((node): node is Element => node.nodeType === 1 && (node as Element).tagName === 'BR')
	const lineBreak = breaks.at(-1) ?? null
	const nodes = lineBreak ? children.slice(children.indexOf(lineBreak) + 1) : children
	const text = nodes.map((node) => node.textContent ?? '').join('')
	if (!text.trimStart().startsWith('— ')) return null
	const hasLink = nodes.some((node) => node.nodeType === 1 && ((node as Element).tagName === 'A' || !!(node as Element).querySelector('a')))
	return hasLink ? { nodes, lineBreak } : null
}
