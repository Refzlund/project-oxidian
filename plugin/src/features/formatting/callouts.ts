import { syntaxTree } from '@codemirror/language'
import type { EditorState, Line } from '@codemirror/state'

/** A callout's first line: `> [!type]+ Title`. As Obsidian reads it: a space or the line's end after `]`. */
const header = /^(\s*>\s?)\[!([^\]]+)\]([+-]?)(?:\s|$)/
/** The quote mark of a line inside a callout (only the first level; nested quotes keep theirs). */
const bodyPrefix = /^\s*>\s?/

export interface Callout {
	/** Lowercase, as Obsidian matches it (`data-callout`). */
	type: string
	/** Line numbers of its first and last line. */
	firstLine: number
	lastLine: number
	/** The hidden start of the first line (`> [!note]+ `), document positions. */
	header: [number, number]
	/** Whether the title is empty (Obsidian then shows the type as the title). */
	untitled: boolean
	/** The hidden `> ` of every other line (empty on a line without one). */
	prefixes: [number, number][]
}

/** Whether Obsidian's parser reads the line as quoted (so not inside a code block or frontmatter). */
function isQuoteLine(state: EditorState, line: Line): boolean {
	if (!bodyPrefix.test(line.text)) return false
	let quoted = false
	syntaxTree(state).iterate({
		from: line.from,
		to: Math.min(line.to, line.from + line.text.indexOf('>') + 1),
		enter: (node) => {
			if (node.type.name.split('_').includes('formatting-quote')) quoted = true
		}
	})
	return quoted
}

/**
 * A line without `>` that still belongs to the quote above it: Markdown's lazy continuation of the
 * quote's paragraph (`> one` then `two`). Obsidian's parser marks it as quote; rendered, it's inside.
 */
export function isLazyQuoteLine(state: EditorState, line: Line): boolean {
	if (bodyPrefix.test(line.text) || !line.text.trim()) return false
	let quote = false
	let mark = false
	syntaxTree(state).iterate({
		from: line.from,
		to: line.to,
		enter: (node) => {
			if (node.from >= node.to || node.from < line.from) return
			const names = node.type.name.split('_')
			if (names.includes('formatting-quote')) mark = true
			else if (names.includes('quote')) quote = true
		}
	})
	if (!quote || mark) return false
	const { doc } = state
	// The quote line it continues must end in paragraph text: after an empty `>` line, or inside a code
	// block in the quote, Markdown ends the quote there (Obsidian's editor still marks the line as quote).
	const quoted = quoteLineAbove(state, line.number)
	if (!quoted) return false
	const content = quoted.text.replace(/^(?:\s*>\s?)+/, '').trim()
	// Not after a heading or a code fence's line either: only a paragraph continues.
	if (!content || /^#{1,6}(?:\s|$)/.test(content) || fence.test(content)) return false
	let fences = 0
	for (let n = quoted.number, guard = 0; n >= 1 && guard < 1000 && doc.line(n).text.trim(); n--, guard++) {
		const text = doc.line(n).text
		if (bodyPrefix.test(text) && fence.test(text.replace(/^(?:\s*>\s?)+\s*/, ''))) fences++
	}
	return fences % 2 === 0
}

/** A code fence (a backtick fence's info string can't hold a backtick: then it's inline code). */
const fence = /^(?:`{3,}(?!.*`)|~{3,})/

/** The nearest line above `n` starting with `>`, over the lines (without one) between; null if none. */
export function quoteLineAbove(state: EditorState, n: number): Line | null {
	for (let k = n - 1, guard = 0; k >= 1 && guard < 1000; k--, guard++) {
		const line = state.doc.line(k)
		if (!line.text.trim()) return null
		if (bodyPrefix.test(line.text)) return line
	}
	return null
}

const inQuote = (state: EditorState, line: Line) => isQuoteLine(state, line) || isLazyQuoteLine(state, line)

/** The callouts on the lines from `from` to `to`, including ones that start above. */
export function calloutsIn(state: EditorState, from: number, to: number): Callout[] {
	const { doc } = state
	let n = doc.lineAt(from).number
	// Back to the start of a quote the range begins inside (bounded, for very long quotes).
	for (let guard = 0; guard < 1000 && n > 1 && inQuote(state, doc.line(n - 1)); guard++) n--
	const last = doc.lineAt(to).number
	const callouts: Callout[] = []
	while (n <= last) {
		const line = doc.line(n)
		// Only a quote's first line starts a callout: Obsidian reads `> [!tip]` further down as text.
		const first = n === 1 || !inQuote(state, doc.line(n - 1))
		const m = first && isQuoteLine(state, line) ? header.exec(line.text) : null
		if (!m) {
			n++
			continue
		}
		const callout: Callout = {
			type: m[2].trim().toLowerCase(),
			firstLine: n,
			lastLine: n,
			header: [line.from + m[1].length - m[1].trimStart().length, line.from + m[0].length],
			untitled: !line.text.slice(m[0].length).trim(),
			prefixes: []
		}
		// The quote mark starts the hidden part, wherever it is indented.
		callout.header[0] = line.from + line.text.indexOf('>')
		for (n++; n <= doc.lines; n++) {
			const next = doc.line(n)
			if (isQuoteLine(state, next)) {
				const p = bodyPrefix.exec(next.text)!
				callout.prefixes.push([next.from + next.text.indexOf('>'), next.from + p[0].length])
			} else if (isLazyQuoteLine(state, next)) {
				// No mark to hide: an empty range keeps `prefixes` one per line.
				callout.prefixes.push([next.from, next.from])
			} else break
			callout.lastLine = n
		}
		callouts.push(callout)
	}
	return callouts
}

/** Quote lines' marks (`>`, `> >`) on the lines from `from` to `to`, document positions. */
export function quoteMarks(state: EditorState, from: number, to: number): [number, number][] {
	const marks: [number, number][] = []
	syntaxTree(state).iterate({
		from,
		to,
		enter: (node) => {
			if (node.from < node.to && node.type.name.split('_').includes('formatting-quote')) marks.push([node.from, node.to])
		}
	})
	return marks
}
