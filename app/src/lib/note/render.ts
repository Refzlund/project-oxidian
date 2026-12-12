/*
	──────────────────────────────
	   A note's text, shown simply
	──────────────────────────────
	Turns Markdown into plain blocks and styled text runs: headings, lists, to-dos, quotes, code,
	bold, italic, strike, highlight, and links shown as their text. The view renders the runs as
	TEXT NODES, so nothing in a note can ever become markup (no innerHTML anywhere).

	→ KEY: to-dos carry their index as the server counts them (`tasks.ts`), for `toggle-task`.
	→ Frontmatter is skipped; an `oxidian-drawing` block shows as one "Drawing" line.
	→ Hidden text is skipped: HTML comments, one-line or running over several lines (Oxidian's
	  `<!-- oxidian-comments` and `<!-- oxidian-format` sections), and Oxidian's inline tags, formatting marks
	  (`<o-3>`) and comment anchors (`<oc-k3a9x2m1>`), are taken off their text.
*/

import { tasks } from './tasks'

/** A run of text with its style. `text` is shown as-is: never parsed as HTML. */
export interface Run {
	text: string
	bold?: boolean
	italic?: boolean
	code?: boolean
	strike?: boolean
	mark?: boolean
	/** True for a link's text (shown, never followed). */
	link?: boolean
}

/** One block of the note. */
export type Block =
	| { kind: 'heading'; level: number; runs: Run[] }
	| { kind: 'paragraph'; runs: Run[] }
	| { kind: 'item'; depth: number; marker: string; runs: Run[]; task: { index: number; done: boolean; text: string } | null }
	| { kind: 'quote'; runs: Run[] }
	| { kind: 'code'; text: string }
	| { kind: 'drawing' }
	| { kind: 'rule' }

type Style = Omit<Run, 'text'>

/** The inline patterns, tried left to right; the earliest match wins. */
const INLINE = /(!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\])|(\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\))|(`([^`]+)`)|(\*\*(.+?)\*\*|__(.+?)__)|(~~(.+?)~~)|(==(.+?)==)|(\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w]))/

/** Oxidian's inline tags, either family: formatting marks and comment anchors (an escaped `\<o-1>` stays text). */
const OXIDIAN_TAG = /(?<!\\)<\/?(?:o-\d{1,6}|oc-[a-z0-9]{8})>/g

/** A line that opens an HTML comment it doesn't close on the same line (an Oxidian section, say). */
const COMMENT_OPEN = /^\s{0,3}<!--(?!.*-->)/

/**
 * @description Splits a line's Markdown into styled runs.
 * @param text - one line (or a block's text)
 * @param style - the style the runs inherit (for nested emphasis)
 */
export function inlineRuns(text: string, style: Style = {}): Run[] {
	const out: Run[] = []
	let rest = text.replace(OXIDIAN_TAG, '')
	while (rest) {
		const m = INLINE.exec(rest)
		if (!m) {
			out.push({ ...style, text: rest })
			break
		}
		if (m.index > 0) out.push({ ...style, text: rest.slice(0, m.index) })
		if (m[1]) {
			// A wiki link or embed shows its alias or its note's name (headings after # kept).
			const target = m[2].replace(/\.md$/, '')
			const label = m[3] ?? target
			out.push({ ...style, link: true, text: m[1].startsWith('!') ? `[${label}]` : label })
		} else if (m[4]) out.push(...inlineRuns(m[5], { ...style, link: true }))
		else if (m[7]) out.push({ ...style, code: true, text: m[8] })
		else if (m[9]) out.push(...inlineRuns(m[10] ?? m[11], { ...style, bold: true }))
		else if (m[12]) out.push(...inlineRuns(m[13], { ...style, strike: true }))
		else if (m[14]) out.push(...inlineRuns(m[15], { ...style, mark: true }))
		else out.push(...inlineRuns(m[17] ?? m[18], { ...style, italic: true }))
		rest = rest.slice(m.index + m[0].length)
	}
	return mergeRuns(out)
}

/** Joins neighbouring runs of the same style. */
function mergeRuns(runs: Run[]): Run[] {
	const out: Run[] = []
	for (const run of runs) {
		const last = out[out.length - 1]
		const sameStyle = last && (['bold', 'italic', 'code', 'strike', 'mark', 'link'] as const).every((k) => !!last[k] === !!run[k])
		if (sameStyle) last.text += run.text
		else if (run.text) out.push({ ...run })
	}
	return out
}

/** Where the frontmatter ends: the line index after its closing `---`, or 0. */
function bodyStart(lines: string[]): number {
	if (lines[0]?.trim() !== '---') return 0
	for (let i = 1; i < lines.length; i++) if (/^(---|\.\.\.)\s*$/.test(lines[i])) return i + 1
	return 0
}

const LIST = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/
const TASK_BOX = /^\[([ xX])\][ \t]?(.*)$/

/**
 * @description Reads a note's whole text (frontmatter included) into blocks.
 * @returns the blocks, to-dos numbered as the server counts them
 */
export function renderNote(text: string): Block[] {
	// Only CRLF is a line break, as the server counts lines (a lone CR is not).
	const lines = text.replace(/\r\n/g, '\n').split('\n')
	const taskAt = new Map(tasks(text.replace(/\r\n/g, '\n')).map((t, index) => [t.line, { index, done: t.done, text: t.text }]))
	const blocks: Block[] = []
	let paragraph: string[] = []
	const flush = () => {
		if (paragraph.length) blocks.push({ kind: 'paragraph', runs: inlineRuns(paragraph.join(' ')) })
		paragraph = []
	}
	for (let i = bodyStart(lines); i < lines.length; i++) {
		const line = lines[i]
		const fence = /^[ \t]*(`{3,}|~{3,})\s*([\w-]*)/.exec(line)
		if (fence) {
			flush()
			const close = fence[1][0].repeat(fence[1].length)
			const body: string[] = []
			let j = i + 1
			while (j < lines.length && !lines[j].trimStart().startsWith(close)) body.push(lines[j++])
			blocks.push(fence[2] === 'oxidian-drawing' ? { kind: 'drawing' } : { kind: 'code', text: body.join('\n') })
			i = j
			continue
		}
		if (!line.trim() || /^<!--.*-->$/.test(line.trim())) {
			flush()
			continue
		}
		if (COMMENT_OPEN.test(line)) {
			// Hidden up to the line that closes it; one never closed hides the rest of the note, as it would render.
			flush()
			let close = i + 1
			while (close < lines.length && !lines[close].includes('-->')) close++
			i = close
			continue
		}
		const heading = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(line)
		if (heading) {
			flush()
			blocks.push({ kind: 'heading', level: heading[1].length, runs: inlineRuns(heading[2]) })
			continue
		}
		if (/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/.test(line)) {
			flush()
			blocks.push({ kind: 'rule' })
			continue
		}
		const list = LIST.exec(line)
		if (list) {
			flush()
			const depth = Math.floor(list[1].replace(/\t/g, '    ').length / 2)
			const box = TASK_BOX.exec(list[3])
			const task = taskAt.get(i) ?? null
			blocks.push({ kind: 'item', depth, marker: /\d/.test(list[2]) ? list[2] : '•', runs: inlineRuns(box && task ? box[2] : list[3]), task })
			continue
		}
		const quote = /^[ \t]*>[ \t]?(.*)$/.exec(line)
		if (quote) {
			flush()
			blocks.push({ kind: 'quote', runs: inlineRuns(quote[1].replace(/^\[![\w-]+\][+-]?\s*/, '')) })
			continue
		}
		paragraph.push(line.trim())
	}
	flush()
	return blocks
}

/** The first `max` characters of a note's text as plain words (for previews). */
export function plainPreview(text: string, max = 160): string {
	const words = renderNote(text)
		.map((b) => ('runs' in b ? b.runs.map((r) => r.text).join('') : b.kind === 'code' ? b.text : ''))
		.filter(Boolean)
		.join(' · ')
	return words.length > max ? `${words.slice(0, max - 1)}…` : words
}
