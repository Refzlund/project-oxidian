/*
	──────────────────────────────
	  A note's blocks, as Obsidian reads them
	──────────────────────────────
	Which lines of a note are code, raw HTML, table rows or paragraph text, following Obsidian's Reading
	view (measured against its own parser, see blocks.test.ts). Quotes (`>`) and list items are
	containers, nested in any order (`- > ```sh` is a code block in a quote in a list item), so a code
	block in a callout or under a list item is code too, and four more spaces than the container makes
	an indented code block.

	→ GOTCHA: Obsidian lets a fenced code block in a quote or list run on through a line that leaves the
	  container without starting a block of its own, where CommonMark would end the block. Reading view is
	  what the user sees, and reading more as code only ever assigns less.
	→ NOTE: tabs reach the next multiple of four columns, and a container needing part of a tab takes it all
	  (`LineCursor`), as Obsidian does.
*/

/** A stretch of the note, [from, to). */
export interface Span {
	from: number
	to: number
}

/** The parts of a note that are not ordinary Markdown text, and the paragraphs that are. */
export interface NoteBlocks {
	/** Frontmatter, fenced and indented code, and `<pre>`, `<script>`, `<style>` and `<textarea>` HTML: nothing in them is read. */
	code: Span[]
	/**
	 * `%%` comments, `$$` maths blocks and HTML comments, `<?…?>`, `<!X…>` and `<![CDATA[…]]>` blocks starting
	 * a line: hidden, maths or raw HTML, and a paragraph's end.
	 */
	commentsAndMaths: Span[]
	/** Other raw HTML blocks (`<div>` up to a blank line). Obsidian shows their text as is, so `**` isn't bold there. */
	html: Span[]
	/** Each line of a table, its header and delimiter row included. */
	tableRows: Span[]
	/** Lines of plain code blocks (no language, text or Markdown), each without its quote and list prefix. */
	plainLines: { start: number; content: string }[]
	/**
	 * Each paragraph's or heading's text, one span per line, without quote markers, list markers and the
	 * container's indentation: the text inline maths and code spans are read across.
	 */
	paragraphs: Span[][]
}

/** Code blocks scanned for assignments: no language, or plain text / Markdown (lower case). */
export const plainBlockLanguages: ReadonlySet<string> = new Set(['', 'md', 'markdown', 'txt', 'text', 'plain', 'plaintext'])

// Each pattern below reads a line's text from its first non-space character, after its containers; the
// indentation before it (at most three columns for any of them to apply) is checked apart.
// Comments, maths blocks and some HTML blocks, which run to their closer wherever it is.
const spanOpen = /^(%%|\$\$|<!--|<\?|<!\[CDATA\[|<![A-Za-z])/
/** Each span block's closer, by its opener (`<!X` for any letter X). */
const spanCloser: Record<string, string> = { '%%': '%%', $$: '$$', '<!--': '-->', '<?': '?>', '<![CDATA[': ']]>', '<!X': '>' }
const fenceOpen = /^(`{3,}|~{3,})[ \t]*(.*)$/
const fenceClose = /^(`+|~+)[ \t]*$/
const heading = /^#{1,6}(?:[ \t]+|$)/
const thematicBreak = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/
// Group 1: the marker.
const listMarker = /^([-*+]|\d{1,9}[.)])(?=[ \t]|$)/
const taskBox = /^\[.\][ \t]+/
// Raw HTML starting a block, by CommonMark's kinds. The first runs to its closing tag; the others to a blank line.
const htmlToClosingTag = /^<(pre|script|style|textarea)(?=[\s>]|$)/i
const htmlClosingTag = /<\/(?:pre|script|style|textarea)>/i
const htmlBlockTag =
	/^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[\s/>]|$)/i
// A lone tag on its line. It can't interrupt a paragraph.
const htmlLoneTag =
	/^(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)\s*$/
const tableDelimiter = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

interface Line {
	/** Offset of the line's first character in the note. */
	start: number
	/** The line without its newline and any `\r`. */
	content: string
}

/** An open container: a quote, or a list item whose text starts `indent` columns into its own container. */
type Container = { kind: 'quote' } | { kind: 'list'; indent: number }

interface Fence {
	char: string
	length: number
	plain: boolean
	from: number
}

interface Paragraph {
	/** How many containers hold it. */
	depth: number
	segments: Span[]
}

/** Reads a note's block structure: see `NoteBlocks`. */
export function readBlocks(text: string): NoteBlocks {
	return new BlockReader(text).read()
}

/**
 * A position in one line, as a character index and the column it counts as. Tabs reach the next multiple
 * of four, and a container that needs part of a tab takes all of it: as measured in Obsidian, the rest of
 * the tab is not indentation of what follows (`- $a = 1⏎⇥$b = 2` is maths across the two lines).
 */
class LineCursor {
	at = 0
	column = 0
	/** `columns[i]` is the column character `i` starts at. */
	private readonly columns: number[]
	/** The last character that can't be part of a thematic break (`- - -`), or -1. */
	private readonly lastNonBreak: number

	constructor(readonly text: string) {
		this.columns = [0]
		for (let i = 0; i < text.length; i++) {
			const column = this.columns[i]
			this.columns.push(text[i] === '\t' ? column + 4 - (column % 4) : column + 1)
		}
		this.lastNonBreak = text.search(/[^-*_ \t][-*_ \t]*$/)
	}

	/**
	 * Whether a thematic break (`***`, `- - -`) starts here. The cheap check first: on a line of 10,000
	 * list markers, testing the pattern after each one would take quadratic time.
	 */
	atThematicBreak(): boolean {
		return this.firstText() > this.lastNonBreak && thematicBreak.test(this.body())
	}

	/** Index of the first non-space character from the cursor on (the line's length if none). */
	firstText(): number {
		let i = this.at
		while (i < this.text.length && (this.text[i] === ' ' || this.text[i] === '\t')) i++
		return i
	}

	/** Columns of indentation between the cursor and the first non-space character. */
	indent(): number {
		return this.columns[this.firstText()] - this.column
	}

	/** The line's text from its first non-space character after the cursor. */
	body(): string {
		return this.text.slice(this.firstText())
	}

	blank(): boolean {
		return this.firstText() === this.text.length
	}

	/** Moves past `count` columns of indentation, and all of a tab that only partly fits. */
	skipColumns(count: number) {
		const target = this.column + count
		while (this.at < this.text.length && (this.text[this.at] === ' ' || this.text[this.at] === '\t')) {
			if (this.columns[this.at] >= target) break
			this.at++
		}
		this.column = this.columns[this.at]
	}

	/** Moves past `count` characters (a marker), to the column they end at. */
	skipCharacters(count: number) {
		this.at += count
		this.column = this.columns[this.at]
	}

	/**
	 * Moves past a quote marker (`>` and one optional space) if the line has one here, at most `maxIndent`
	 * columns in. As measured in Obsidian, a tab after `>` is no such space: `>⇥text` is indented code.
	 */
	skipQuoteMarker(maxIndent: number): boolean {
		const first = this.firstText()
		if (this.indent() > maxIndent || this.text[first] !== '>') return false
		this.skipCharacters(first + 1 - this.at)
		if (this.text[this.at] === ' ') this.skipCharacters(1)
		else if (this.text[this.at] === '\t') this.column--
		return true
	}
}

/** One pass over a note's lines, keeping the open containers and the block each line belongs to. */
class BlockReader {
	private readonly blocks: NoteBlocks = { code: [], commentsAndMaths: [], html: [], tableRows: [], plainLines: [], paragraphs: [] }
	private readonly lines: Line[]
	private containers: Container[] = []
	private fence: Fence | null = null
	private html: { from: number; closingTag: boolean } | null = null
	private inTable = false
	private paragraph: Paragraph | null = null

	constructor(private readonly text: string) {
		let start = 0
		this.lines = text.split('\n').map((line) => {
			const content = line.replace(/\r$/, '')
			const result = { start, content }
			start += line.length + 1
			return result
		})
	}

	read(): NoteBlocks {
		for (let i = this.skipFrontmatter(); i < this.lines.length; i++) {
			const line = this.lines[i]
			if (this.fence && this.continueFence(line)) continue
			if (this.html && this.continueHtml(line)) continue
			if (this.inTable && this.continueTable(line)) continue
			i += this.startLine(i)
		}

		const end = this.text.length
		if (this.fence) this.blocks.code.push({ from: this.fence.from, to: end })
		if (this.html) (this.html.closingTag ? this.blocks.code : this.blocks.html).push({ from: this.html.from, to: end })
		this.closeParagraph()
		return this.blocks
	}

	/** Frontmatter goes into `code`; returns the index of the first line after it. */
	private skipFrontmatter(): number {
		if (this.lines[0]?.content !== '---') return 0
		const close = this.lines.findIndex((line, i) => i > 0 && (line.content === '---' || line.content === '...'))
		const end = close === -1 ? this.text.length : this.lines[close].start + this.lines[close].content.length
		this.blocks.code.push({ from: 0, to: end })
		return close === -1 ? this.lines.length : close + 1
	}

	/**
	 * Moves `cursor` past the open containers the line goes on with, in order; returns how many it does.
	 * A blank line goes on with list items, not with a quote it has no `>` for.
	 */
	private matchContainers(cursor: LineCursor): number {
		let matched = 0
		for (const container of this.containers) {
			if (container.kind === 'quote') {
				// Obsidian goes on with a quote whose `>` is indented any amount.
				if (!cursor.skipQuoteMarker(Number.POSITIVE_INFINITY)) break
			} else if (cursor.blank()) {
				cursor.skipColumns(Math.min(container.indent, cursor.indent()))
			} else if (cursor.indent() >= container.indent) {
				cursor.skipColumns(container.indent)
			} else {
				break
			}
			matched++
		}
		return matched
	}

	/**
	 * A line while a fenced code block is open. Returns false when the line ends the block without being
	 * part of it (it leaves a container and starts a block, or is a blank line leaving a quote).
	 */
	private continueFence(line: Line): boolean {
		const fence = this.fence!
		const cursor = new LineCursor(line.content)
		const leaves = this.matchContainers(cursor) < this.containers.length
		if (leaves && (cursor.blank() || startsBlock(cursor))) {
			this.blocks.code.push({ from: fence.from, to: line.start - 1 })
			this.fence = null
			return false
		}

		const close = cursor.indent() <= 3 ? fenceClose.exec(cursor.body()) : null
		if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
			this.blocks.code.push({ from: fence.from, to: line.start + line.content.length })
			this.fence = null
		} else if (fence.plain) {
			this.blocks.plainLines.push({ start: line.start + cursor.at, content: line.content.slice(cursor.at) })
		}
		return true
	}

	/** A line while a raw HTML block is open. Returns false for the blank line ending a block that ends at one. */
	private continueHtml(line: Line): boolean {
		const html = this.html!
		if (html.closingTag) {
			if (htmlClosingTag.test(line.content)) {
				this.blocks.code.push({ from: html.from, to: line.start + line.content.length })
				this.html = null
			}
			return true
		}
		const cursor = new LineCursor(line.content)
		this.matchContainers(cursor)
		if (!cursor.blank()) return true
		this.blocks.html.push({ from: html.from, to: line.start - 1 })
		this.html = null
		return false
	}

	/** A line after a table's rows: one more row while it holds a `|`. */
	private continueTable(line: Line): boolean {
		const cursor = new LineCursor(line.content)
		this.matchContainers(cursor)
		if (cursor.blank() || !cursor.body().includes('|') || cursor.indent() >= 4) {
			this.inTable = false
			return false
		}
		this.blocks.tableRows.push({ from: line.start, to: line.start + line.content.length })
		return true
	}

	/**
	 * Line `index`, outside code, HTML and tables: it goes on with the open paragraph or opens containers
	 * and a block. Returns how many lines after it the block took too (a table's delimiter row, a comment's lines).
	 */
	private startLine(index: number): number {
		const line = this.lines[index]
		const end = line.start + line.content.length
		const cursor = new LineCursor(line.content)
		const matched = this.matchContainers(cursor)
		if (cursor.blank()) {
			this.closeParagraph()
			this.containers.length = matched
			return 0
		}

		const paragraph = this.paragraph
		if (paragraph && !interruptsParagraph(cursor) && !startsQuote(cursor)) {
			// A lazy line (missing some containers) loses up to the missing list items' indentation.
			const missing = this.containers.slice(matched, paragraph.depth)
			cursor.skipColumns(Math.min(cursor.indent(), missing.reduce((sum, c) => sum + (c.kind === 'list' ? c.indent : 0), 0)))
			paragraph.segments.push({ from: line.start + cursor.at, to: end })
			return 0
		}

		this.closeParagraph()
		this.containers.length = matched
		let afterMarker = false
		for (;;) {
			if (cursor.indent() >= 4) {
				this.blocks.code.push({ from: line.start, to: end })
				return 0
			}
			const body = cursor.body()
			const bodyAt = line.start + cursor.firstText()

			if (startsQuote(cursor)) {
				cursor.skipQuoteMarker(3)
				this.containers.push({ kind: 'quote' })
				afterMarker = false
				if (cursor.blank()) return 0
				continue
			}

			const opener = spanOpen.exec(body)
			const taken = opener && this.readSpanBlock(index, bodyAt, opener[1])
			if (taken !== null) return taken

			const fence = fenceOpen.exec(body)
			if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
				const language = (/^[^\s`]*/.exec(fence[2])?.[0] ?? '').toLowerCase()
				this.fence = { char: fence[1][0], length: fence[1].length, plain: plainBlockLanguages.has(language), from: line.start }
				return 0
			}

			if (htmlToClosingTag.test(body)) {
				if (htmlClosingTag.test(body)) this.blocks.code.push({ from: line.start, to: end })
				else this.html = { from: line.start, closingTag: true }
				return 0
			}
			if (htmlBlockTag.test(body) || htmlLoneTag.test(body)) {
				this.html = { from: line.start, closingTag: false }
				return 0
			}

			const headingMarker = heading.exec(body)
			if (headingMarker) {
				this.blocks.paragraphs.push([{ from: bodyAt + headingMarker[0].length, to: end }])
				return 0
			}
			if (cursor.atThematicBreak()) return 0

			const marker = listMarker.exec(body)
			if (marker) {
				this.openListItem(cursor, marker[1].length)
				afterMarker = true
				if (cursor.blank()) return 0
				continue
			}

			const next = this.lines[index + 1]
			if (body.includes('|') && next && this.isTableDelimiter(next)) {
				this.blocks.tableRows.push({ from: line.start, to: end }, { from: next.start, to: next.start + next.content.length })
				this.inTable = true
				return 1
			}

			const box = afterMarker ? (taskBox.exec(body)?.[0].length ?? 0) : 0
			const text = body.slice(box)
			this.paragraph = {
				depth: this.containers.length,
				segments: [{ from: bodyAt + box + (text.length - text.trimStart().length), to: end }]
			}
			return 0
		}
	}

	/**
	 * Opens a list item at the cursor's marker (`markerLength` characters) and moves the cursor to its text.
	 * The item's text starts one to four columns after the marker; with more, or none, one column after it.
	 */
	private openListItem(cursor: LineCursor, markerLength: number) {
		const before = cursor.indent()
		cursor.skipColumns(before)
		cursor.skipCharacters(markerLength)
		const spaces = cursor.blank() ? 0 : cursor.indent()
		const gap = spaces >= 1 && spaces <= 4 ? spaces : 1
		this.containers.push({ kind: 'list', indent: before + markerLength + gap })
		cursor.skipColumns(Math.min(gap, spaces))
	}

	/**
	 * A block running from its opener at `from` (on line `index`) to its closer anywhere after it (see
	 * `NoteBlocks.commentsAndMaths`); an HTML one takes the rest of its closer's line too. Returns how many
	 * more lines it took, or null for a `%%` comment closed on its own line, which is part of the paragraph.
	 */
	private readSpanBlock(index: number, from: number, opener: string): number | null {
		const isHtml = opener.startsWith('<')
		const closer = spanCloser[/^<![A-Za-z]$/.test(opener) ? '<!X' : opener]
		const close = this.text.indexOf(closer, from + opener.length)
		const lineEnd = this.lines[index].start + this.lines[index].content.length
		if (opener === '%%' && close !== -1 && close < lineEnd) return null

		let to = close === -1 ? this.text.length : close + closer.length
		let last = index
		while (last + 1 < this.lines.length && this.lines[last + 1].start < to) last++
		if (isHtml) to = Math.max(to, this.lines[last].start + this.lines[last].content.length)
		this.blocks.commentsAndMaths.push({ from, to })
		return last - index
	}

	/**
	 * Whether `line` is a table's delimiter row (`--|--`) for the header above it. Like a paragraph's line, it
	 * can leave the header's containers: Obsidian reads `> a | b⏎--|--` as a table in the quote.
	 */
	private isTableDelimiter(line: Line): boolean {
		const cursor = new LineCursor(line.content)
		this.matchContainers(cursor)
		if (cursor.indent() > 3) return false
		const row = cursor.body()
		return row.includes('|') && tableDelimiter.test(row)
	}

	private closeParagraph() {
		if (this.paragraph) this.blocks.paragraphs.push(this.paragraph.segments)
		this.paragraph = null
	}
}

/** Whether a quote starts at the cursor. */
function startsQuote(cursor: LineCursor): boolean {
	return cursor.indent() <= 3 && cursor.body().startsWith('>')
}

/** Whether the line at the cursor starts a block, so it can't be the lazy continuation of one. */
function startsBlock(cursor: LineCursor): boolean {
	if (interruptsParagraph(cursor) || startsQuote(cursor)) return true
	const body = cursor.body()
	return cursor.indent() <= 3 && (listMarker.test(body) || htmlLoneTag.test(body))
}

/** Whether the line at the cursor starts a block even right after a paragraph's line. */
function interruptsParagraph(cursor: LineCursor): boolean {
	if (cursor.indent() > 3) return false
	const body = cursor.body()
	return (
		fenceOpen.test(body) ||
		heading.test(body) ||
		cursor.atThematicBreak() ||
		htmlToClosingTag.test(body) ||
		htmlBlockTag.test(body) ||
		/^(?:<!--|<\?|<![A-Za-z[]|\$\$|%%(?!.*%%))/.test(body) ||
		/^(?:[-*+]|1[.)])[ \t]+\S/.test(body)
	)
}
