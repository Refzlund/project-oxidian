/*
	──────────────────────────────
	  Where Reading view shows a {{…}}
	──────────────────────────────
	Reading view pairs the `{{…}}` it finds on a rendered section with the note's, in order (see
	reading-view.ts). One the page doesn't show where it sits would take the pair of a later one, so the
	scan marks them from what is found here: text shown nowhere (a link's destination and title, an image,
	a wikilink's target or embed, an HTML tag, a link reference definition, a footnote nothing refers to),
	and footnotes, which Obsidian lists at the page's foot in the order they are first referred to.
	Measured against Obsidian's renderer (see page.test.ts).

	→ KEY: linear in the text. Brackets and parentheses are matched with one stack pass each, and every
	  search for a closer reads a table of "next such character" built once per paragraph, never a scan.
	→ NOTE: approximations, all in rare Markdown: a link inside a link's text, a `>` inside an HTML tag's
	  quoted attribute, a footnote inside an inline footnote (it shares the outer one's number).
*/

import type { Span } from './blocks'

/** What of a note Reading view shows elsewhere or nowhere (see the file's note). */
export interface PageLayout {
	/** 1 where the note's text shows nowhere on the page. */
	hidden: Uint8Array
	/**
	 * For each position inside a footnote, the number Obsidian lists it under at the page's foot (1 first);
	 * 0 elsewhere. Null when the page lists no footnotes.
	 */
	footnoteAt: Int32Array | null
}

/** A footnote definition (`[^label]: text`) and where its text is in the note. */
interface FootnoteDefinition {
	label: string
	from: number
	to: number
	/** Its place in the page's footnotes, once something refers to it. */
	number?: number
}

/** Something that numbers a footnote, at its place in the note: a reference (`[^label]`) or an inline footnote (`^[text]`). */
type FootnoteEvent = { at: number; label: string } | { at: number; from: number; to: number }

/**
 * Where in a note Reading view shows its text elsewhere or nowhere (see `PageLayout`).
 * @param paragraphs - each paragraph's, heading's or table cell's text, one span per line (see `NoteBlocks.paragraphs`)
 * @param inline - non-zero where inline maths or a code span covers the note: brackets there are no Markdown
 */
export function pageLayout(text: string, paragraphs: Span[][], inline: ArrayLike<number>): PageLayout {
	const hidden = new Uint8Array(text.length + 1)
	const definitions: FootnoteDefinition[] = []
	const events: FootnoteEvent[] = []
	for (const segments of paragraphs) readParagraph(text, segments, inline, hidden, definitions, events)
	return { hidden, footnoteAt: numberFootnotes(text.length, hidden, definitions, events) }
}

/** Numbers the footnotes as Obsidian lists them, and returns each footnote position's number (see `PageLayout.footnoteAt`). */
function numberFootnotes(
	length: number,
	hidden: Uint8Array,
	definitions: FootnoteDefinition[],
	events: FootnoteEvent[]
): Int32Array | null {
	if (!definitions.length && !events.length) return null
	// The first definition of a label is the one shown.
	const byLabel = new Map<string, FootnoteDefinition>()
	for (const definition of definitions) if (!byLabel.has(definition.label)) byLabel.set(definition.label, definition)

	// An inline footnote inside another one shows inside it here (see the file's note).
	const inlines: { from: number; to: number; number?: number }[] = []
	events.sort((a, b) => a.at - b.at)
	let next = 0
	let insideUntil = -1
	for (const event of events) {
		if ('label' in event) {
			const definition = byLabel.get(event.label)
			if (definition && definition.number === undefined) definition.number = ++next
		} else if (event.at >= insideUntil) {
			inlines.push({ from: event.from, to: event.to, number: ++next })
			insideUntil = event.to
		}
	}

	const footnoteAt = new Int32Array(length + 1)
	for (const definition of definitions) {
		const shown = byLabel.get(definition.label) === definition && definition.number !== undefined
		if (shown) footnoteAt.fill(definition.number!, definition.from, definition.to)
		else hidden.fill(1, definition.from, definition.to)
	}
	for (const { from, to, number } of inlines) footnoteAt.fill(number!, from, to)
	return footnoteAt
}

// A footnote definition and a link reference definition start a paragraph's line (the `y` flag reads from `lastIndex`).
const footnoteDefinitionHead = /\[\^([^\]\s]+)\]:/y
const referenceDefinitionHead = /\[(?!\^)(?:[^\]\\\n]|\\.)+\]:/y

/**
 * One paragraph: marks what it hides in `hidden`, and collects its footnote definitions and what numbers
 * footnotes. Its lines are read joined with `\n`, as Obsidian reads a paragraph.
 */
function readParagraph(
	text: string,
	segments: Span[],
	inline: ArrayLike<number>,
	hidden: Uint8Array,
	definitions: FootnoteDefinition[],
	events: FootnoteEvent[]
) {
	const joined = segments.map((s) => text.slice(s.from, s.to)).join('\n')
	// Everything found here starts with a bracket or an HTML tag.
	if (!joined.includes('[') && !joined.includes('<')) return
	const length = joined.length
	// Each joined position's place in the note; `length` maps to just after the last line.
	const toNote = new Int32Array(length + 1)
	const lineStarts: number[] = []
	let offset = 0
	for (const segment of segments) {
		lineStarts.push(offset)
		for (let i = segment.from; i <= segment.to; i++) toNote[offset + i - segment.from] = i
		offset += segment.to - segment.from + 1
	}
	const hide = (from: number, to: number) => hidden.fill(1, toNote[from], toNote[Math.min(to, length)])
	const isText = (i: number) => !inline[toNote[i]]

	const definitionHeads = readDefinitions(joined, segments, lineStarts, toNote, hide, definitions)
	const next = new NextTables(joined)
	const parenClose = matchParentheses(joined, isText)

	/**
	 * The `)` ending the inline link whose `(` is at `open` (`[a](dest "title")`), or -1 when what follows
	 * isn't a link's destination and title: a destination holds no space unless it is in `<…>`.
	 */
	const linkEnd = (open: number): number => {
		const close = parenClose[open]
		if (close === -1) return -1
		const start = next.nonSpace[open + 1]
		if (start === close) return close
		let end: number
		if (joined[start] === '<') {
			const gt = next.of('>', start + 1)
			if (gt >= close || next.of('\n', start) < gt || next.of('<', start + 1) < gt) return -1
			end = gt + 1
		} else {
			end = Math.min(next.space[start], close)
		}
		const title = next.nonSpace[end]
		if (title === close) return close
		if (title === end) return -1
		const quote = joined[title]
		const titleEnd = quote === '(' ? parenClose[title] : quote === '"' || quote === "'" ? next.of(quote, title + 1) : -1
		if (titleEnd === -1 || titleEnd >= close) return -1
		return next.nonSpace[titleEnd + 1] === close ? close : -1
	}

	const opens: number[] = []
	for (let i = 0; i < length; i++) {
		if (!isText(i)) continue
		const c = joined[i]
		if (c === '\\') {
			i++
		} else if (c === '[' && joined[i + 1] === '[') {
			const close = next.of(']]', i + 2)
			if (close < next.of('\n', i)) {
				// `![[…]]` shows the embed; `[[target|alias]]` shows the alias.
				if (joined[i - 1] === '!') hide(i - 1, close + 2)
				else if (next.of('|', i + 2) < close) hide(i, next.of('|', i + 2) + 1)
				i = close + 1
			} else {
				opens.push(i)
			}
		} else if (c === '[') {
			opens.push(i)
		} else if (c === ']' && opens.length) {
			const open = opens.pop()!
			if (joined[open + 1] === '^' && open + 2 < i && next.labelStop[open + 2] >= i) {
				// `[^label]`, unless it heads a definition.
				if (!definitionHeads.has(open)) events.push({ at: toNote[open], label: joined.slice(open + 2, i) })
			} else if (joined[open - 1] === '^') {
				// `^[text]`: the text shows among the footnotes.
				events.push({ at: toNote[open - 1], from: toNote[open + 1], to: toNote[i] })
			} else if (joined[i + 1] === '(') {
				const end = linkEnd(i + 1)
				if (end !== -1) hide(joined[open - 1] === '!' ? open - 1 : i + 1, end + 1)
			}
		} else if (c === '<') {
			const tagEnd = htmlTagEnd(joined, i, next)
			if (tagEnd !== -1) {
				hide(i, tagEnd + 1)
				i = tagEnd
			}
		}
	}
}

/**
 * The paragraph's footnote definitions (a line starting `[^label]:`, running to the next one or the
 * paragraph's end) and link reference definitions (`[id]: url`, lines from its start), which show nowhere.
 * Returns where each footnote definition's `[` is in `joined`.
 */
function readDefinitions(
	joined: string,
	segments: Span[],
	lineStarts: number[],
	toNote: Int32Array,
	hide: (from: number, to: number) => void,
	definitions: FootnoteDefinition[]
): Set<number> {
	const heads = new Set<number>()
	let references = true
	let open: FootnoteDefinition | null = null
	for (let k = 0; k < segments.length; k++) {
		const start = lineStarts[k]
		footnoteDefinitionHead.lastIndex = start
		const footnote = footnoteDefinitionHead.exec(joined)
		referenceDefinitionHead.lastIndex = start
		references = references && !footnote && referenceDefinitionHead.test(joined)
		if (references) hide(start, start + segments[k].to - segments[k].from)
		if (footnote) {
			if (open) definitions.push(open)
			heads.add(start)
			// The label and colon show nowhere; the text is the footnote's.
			hide(start, start + footnote[0].length)
			open = { label: footnote[1], from: toNote[start + footnote[0].length], to: segments[k].to }
		} else if (open) {
			open.to = segments[k].to
		}
	}
	if (open) definitions.push(open)
	return heads
}

/** For each `(` at a text position, the `)` closing it (-1 for none); an escaped one is neither. */
function matchParentheses(joined: string, isText: (i: number) => boolean): Int32Array {
	const close = new Int32Array(joined.length + 1).fill(-1)
	const open: number[] = []
	for (let i = 0; i < joined.length; i++) {
		if (!isText(i)) continue
		const c = joined[i]
		if (c === '\\') i++
		else if (c === '(') open.push(i)
		else if (c === ')' && open.length) close[open.pop()!] = i
	}
	return close
}

const tagName = /[A-Za-z][A-Za-z0-9-]*/y

/** The `>` ending an HTML tag (`<span title="…">`, `</span>`) starting at `at`, or -1 when none starts there. */
function htmlTagEnd(joined: string, at: number, next: NextTables): number {
	tagName.lastIndex = joined[at + 1] === '/' ? at + 2 : at + 1
	const name = tagName.exec(joined)
	if (!name) return -1
	const after = joined[tagName.lastIndex]
	if (after !== undefined && !/[\s/>]/.test(after)) return -1
	const gt = next.of('>', tagName.lastIndex)
	return gt < joined.length && next.of('<', at + 1) > gt ? gt : -1
}

/**
 * Where the next character of a kind is, from any position of a paragraph's text (its length for
 * none): built once, in one backward pass each, so every lookup takes constant time.
 */
class NextTables {
	/** The next space, tab or line break. */
	readonly space: Int32Array
	/** The next character that isn't one. */
	readonly nonSpace: Int32Array
	/** The next whitespace or bracket: a footnote label (`[^label]`) has none. */
	readonly labelStop: Int32Array
	readonly #byText = new Map<string, Int32Array>()

	constructor(private readonly text: string) {
		this.space = this.#table((c) => /\s/.test(c))
		this.nonSpace = this.#table((c) => !/\s/.test(c))
		this.labelStop = this.#table((c) => /[\s[\]]/.test(c))
	}

	/** The next place `wanted` (one or two characters) starts at or after `from`. */
	of(wanted: string, from: number): number {
		let table = this.#byText.get(wanted)
		if (!table) {
			table = this.#table((_, i) => this.text.startsWith(wanted, i))
			this.#byText.set(wanted, table)
		}
		return table[Math.min(from, this.text.length)]
	}

	/** For each position, the first at or after it whose character `matches`, in one backward pass. */
	#table(matches: (c: string, i: number) => boolean): Int32Array {
		const table = new Int32Array(this.text.length + 1)
		table[this.text.length] = this.text.length
		for (let i = this.text.length - 1; i >= 0; i--) table[i] = matches(this.text[i], i) ? i : table[i + 1]
		return table
	}
}
