/*
	──────────────────────────────
	   Clipboard: TSV, HTML, Markdown
	──────────────────────────────
	Turning what Google Sheets, Excel and Markdown notes put on the clipboard into rows of cell texts,
	and rows back into what they read. Pure apart from `DOMParser`, which can be passed in.

	→ KEY: `escapeTableCell` / `unescapeTableCell` escape a cell's Markdown for a table cell. The generated
	  values section (`format.ts`) uses them too, so a cell reads the same there as in a copied table.
	  `escapeTextCell` is the other way, for words that are never Markdown (risky text read from another
	  note). A PDF quote's words need neither: they are stored in a form `escapeTableCell` leaves as it is
	  (`quote-words.ts`).
	→ KEY: a copy holding a quote cell says so (`data-oxidian-sheet` on the table, `data-oxidian-quote` on the
	  cell), so a note's paste of it is Oxidian's own (`formatting/table-paste.ts`). Any other copy is written
	  exactly as before.
	→ GOTCHA: Sheets puts `color:#000000` and a white fill on every cell it copies. Those are dropped,
	  or every pasted cell would stay black on white in a dark theme.
*/

import { alphaOf, fullHex, withAlpha } from '../../shared/colors'
import type { Emphasis } from './emphasis'
import type { CellStyle, ColorName } from './model'
import { parseDelimited, toDelimited } from './csv'
import { escapeQuoted } from '../pdf/core/markdown-escape'

// ─── Tab-separated text ───────────────────────────────────────────────────────────────────

/**
 * Reads tab-separated clipboard text (as Sheets and Excel copy it) into rows of cell texts. Cells with
 * tabs, line breaks or quotes arrive quoted, `""` standing for a quote; a trailing line end (Excel adds
 * one) doesn't add an empty row.
 */
export function parseTsv(text: string): string[][] {
	return parseDelimited(text.startsWith('\uFEFF') ? text.slice(1) : text, '\t')
}

/** Writes rows as tab-separated text the way Sheets copies them: cells with tabs, line breaks or quotes are quoted. */
export function toTsv(rows: readonly (readonly string[])[]): string {
	return toDelimited(rows, '\t', '\n')
}

// ─── HTML tables ──────────────────────────────────────────────────────────────────────────

/** One pasted cell: its text and, when the HTML said so, how it looked. */
export interface PastedCell {
	/** The cell's text; `<br>` and block breaks become `\n`. */
	text: string
	/** Bold, italic, underline, strike, text colour and fill, when every bit of the cell's text had them. Absent when plain. */
	style?: CellStyle
	/** An Oxidian sheet's quote cell (`data-oxidian-quote`, `CopiedCell.quote`): its text is a PDF's words, stored safe. */
	quote?: true
}

/** `DOMParser`'s one method used here, so a test can pass happy-dom's. */
export type HtmlParser = Pick<DOMParser, 'parseFromString'>

/** The largest spans honoured, as in the HTML standard; bigger values would make a few bytes of HTML allocate a huge grid. */
const maxColspan = 1000
const maxRowspan = 65_534

/**
 * Reads the first table of clipboard HTML (Google Sheets, Excel, a web page) into rows of cell texts.
 * Merged cells (`colspan`, `rowspan`) take one cell, the others they cover are empty, so the grid stays
 * rectangular.
 *
 * @param parser - What parses the HTML; the global `DOMParser` by default.
 * @returns The rows, or null when the HTML holds no table.
 */
export function parseHtmlTable(html: string, parser?: HtmlParser): string[][] | null {
	return parseHtmlTableCells(html, parser)?.map((row) => row.map((cell) => cell.text)) ?? null
}

/** As `parseHtmlTable`, with each cell's look as well. */
export function parseHtmlTableCells(html: string, parser: HtmlParser = new DOMParser()): PastedCell[][] | null {
	const doc = parser.parseFromString(html, 'text/html')
	const table = doc.querySelector('table')
	if (!table) return null

	const grid: PastedCell[][] = []
	// Rows of tables nested inside a cell belong to that cell, not to this grid.
	const rows = Array.from(table.querySelectorAll('tr')).filter((tr) => tr.closest('table') === table)
	rows.forEach((tr, r) => {
		grid[r] ??= []
		const rowInk = inkOf(tr, plainInk)
		let c = 0
		for (const cell of Array.from(tr.children)) {
			if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue
			while (grid[r][c]) c++
			const colspan = span(cell.getAttribute('colspan'), maxColspan)
			const rowspan = span(cell.getAttribute('rowspan'), maxRowspan)
			const look = readCell(cell, rowInk, fillOf(cell) ?? fillOf(tr))
			const read: PastedCell = cell.hasAttribute('data-oxidian-quote') ? { ...look, quote: true } : look
			for (let dr = 0; dr < rowspan; dr++) {
				grid[r + dr] ??= []
				for (let dc = 0; dc < colspan; dc++) grid[r + dr][c + dc] = dr === 0 && dc === 0 ? read : { text: '' }
			}
			c += colspan
		}
	})

	const width = Math.max(0, ...grid.map((row) => row.length))
	return Array.from(grid, (row) => Array.from({ length: width }, (_, c) => row?.[c] ?? { text: '' }))
}

/**
 * Writes rows as an HTML table, for the `text/html` part of a copy. Line breaks in a cell become `<br>`,
 * which Sheets, Excel and Obsidian all read back as line breaks.
 *
 * → The first row is a header row (`<thead>`/`<th>`): pasted into a note, Obsidian turns HTML into a
 *   Markdown table, and without a header row it puts an empty one on top. Its cells say
 *   `font-weight: normal`, so spreadsheets (ours included, `parseHtmlTableCells`) don't paste them bold.
 * → A copy holding a quote cell (`CopiedCell.quote`) says `data-oxidian-sheet` on the table, so it is
 *   spreadsheet HTML even when the quote is alone (`isSpreadsheetHtml`). Any other copy is written as before.
 */
export function toHtmlTable(rows: readonly (readonly string[])[], looks: readonly (readonly Emphasis[])[] = [], cells: readonly (readonly (CopiedCell | undefined)[])[] = []): string {
	const text = (value: string, r: number, c: number) => withTags(escapeHtml(value).replace(/\r?\n/g, '<br>'), value ? looks[r]?.[c] : undefined)
	const tr = (row: readonly string[], r: number, cell: (value: string, c: number) => string) =>
		`<tr>${row.map((value, c) => (cells[r]?.[c]?.covered ? '' : cell(value, c))).join('')}</tr>`
	const [head, ...body] = rows
	const thead = head ? `<thead>${tr(head, 0, (v, c) => `<th${cellAttributes(cells[0]?.[c], 'font-weight: normal')}>${text(v, 0, c)}</th>`)}</thead>` : ''
	const ours = cells.some((row) => row.some((cell) => cell?.quote)) ? ' data-oxidian-sheet' : ''
	return `<table${ours}>${thead}<tbody>${body.map((row, i) => tr(row, i + 1, (v, c) => `<td${cellAttributes(cells[i + 1]?.[c])}>${text(v, i + 1, c)}</td>`)).join('')}</tbody></table>`
}

/**
 * What a copied cell carries beyond its text, for `toHtmlTable`: its merge, and its look for a note that
 * pastes it (the formatting feature reads `data-oxidian-cell`; other apps read the inline CSS).
 */
export interface CopiedCell {
	/** Columns and rows a merge starting here spans in the copy (more than 1 only for a merge). */
	colspan?: number
	rowspan?: number
	/** Covered by a merge starting in another copied cell: left out of the HTML, as tables write merges. */
	covered?: true
	/** The cell's own style as stored (theme colour names such as `red` kept). */
	style?: CellStyle
	/** The raw number when the cell holds one. */
	value?: number
	/** The Excel format code of its number format; absent for automatic. */
	code?: string
	/** A quote cell (`quote-words.ts`), written `data-oxidian-quote`: a note's paste of it is Oxidian's own. */
	quote?: true
}

/**
 * A copied cell's attributes: spans, `data-oxidian-cell` (JSON of style, value and code) and inline CSS
 * for alignment and for its `#hex` text colour and fill (`hexColorCss`), which every app reads.
 */
function cellAttributes(cell: CopiedCell | undefined, extraCss = ''): string {
	const parts: string[] = []
	if (cell?.colspan && cell.colspan > 1) parts.push(`colspan="${cell.colspan}"`)
	if (cell?.rowspan && cell.rowspan > 1) parts.push(`rowspan="${cell.rowspan}"`)
	const data: { style?: CellStyle; value?: number; code?: string } = {}
	if (cell?.style && Object.keys(cell.style).length) data.style = cell.style
	if (cell?.value !== undefined) data.value = cell.value
	if (cell?.code) data.code = cell.code
	if (Object.keys(data).length) parts.push(`data-oxidian-cell="${escapeHtml(JSON.stringify(data))}"`)
	if (cell?.quote) parts.push('data-oxidian-quote')
	const css = [extraCss, ...hexColorCss(cell?.style), cell?.style?.align ? `text-align: ${cell.style.align}` : '', cell?.style?.valign ? `vertical-align: ${cell.style.valign}` : ''].filter(Boolean).join('; ')
	if (css) parts.push(`style="${css}"`)
	return parts.length ? ` ${parts.join(' ')}` : ''
}

/**
 * A cell's own `#hex` text colour and fill as CSS, for the apps that read a copy's inline CSS (a sheet
 * pasting it among them, `parseHtmlTableCells`): `#rrggbb`, or `rgba()` for a see-through one, which
 * `parseColor` reads back with its opacity (`#ff8800/40`).
 *
 * → Theme colours stay in the JSON only: they are CSS variables, which mean nothing outside Obsidian.
 * → GOTCHA: pasted into a sheet, black text and a white fill come back as none (`inkOf`, `fillOf`): Sheets
 *   writes those on every cell, so they can't be told from a choice.
 */
function hexColorCss(style: CellStyle | undefined): string[] {
	const css = (value: string | undefined) => {
		if (!value) return null
		const hex = fullHex(withAlpha(value, 100))
		if (!hex) return null
		const alpha = alphaOf(value)
		if (alpha >= 100) return hex
		const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16))
		return `rgba(${r}, ${g}, ${b}, ${alpha / 100})`
	}
	const color = css(style?.color)
	const fill = css(style?.fill)
	return [color ? `color: ${color}` : '', fill ? `background-color: ${fill}` : '']
}

/** HTML wrapped in the tags for a cell's Markdown emphasis (bold `<strong>`, italic `<em>`, strike `<del>`, highlight `<mark>`). */
function withTags(html: string, emphasis: Emphasis | undefined): string {
	if (!emphasis) return html
	const tags = (['mark', 'del', 'em', 'strong'] as const).filter((tag) => emphasis[emphasisOfTag[tag]])
	return tags.reduce((inner, tag) => `<${tag}>${inner}</${tag}>`, html)
}

/** The look each tag gives. */
const emphasisOfTag = { strong: 'bold', em: 'italic', del: 'strike', mark: 'highlight' } as const

/** A `colspan`/`rowspan` attribute as a count, at least 1 and at most `max`. */
function span(value: string | null, max: number): number {
	const n = Number.parseInt(value ?? '', 10)
	return Number.isFinite(n) && n > 1 ? Math.min(n, max) : 1
}

/** Escapes text for HTML content and attributes. */
function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The look a piece of text inherits from the elements around it. */
interface Ink {
	bold: boolean
	italic: boolean
	underline: boolean
	strike: boolean
	/** Text colour as `#rrggbb`, absent for the default. */
	color?: ColorName
	/** Whether white space is kept as written (`white-space: pre…`) instead of collapsed. */
	pre: boolean
}

const plainInk: Ink = { bold: false, italic: false, underline: false, strike: false, pre: false }

/** Elements that start a new line in a cell's text. */
const blockTags = new Set(['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'])

/**
 * A cell's text and look. Bold (and the rest) count only when all of its text is bold, since a cell has
 * one style.
 *
 * @param fill - The cell's background, already read from the cell or its row.
 */
function readCell(cell: Element, rowInk: Ink, fill: ColorName | undefined): PastedCell {
	const parts: string[] = []
	const inks: Ink[] = []
	walkText(cell, inkOf(cell, rowInk), parts, inks)

	const text = parts
		.join('')
		.replace(/[ \t]*\n[ \t]*/g, (match) => (inks.some((ink) => ink.pre) ? match : '\n'))
		.replace(/^\n+|\n+$/g, '')
	const trimmed = inks.some((ink) => ink.pre) ? text : text.trim()

	const style: CellStyle = {}
	const all = (key: 'bold' | 'italic' | 'underline' | 'strike') => inks.length > 0 && inks.every((ink) => ink[key])
	if (all('bold')) style.bold = true
	if (all('italic')) style.italic = true
	if (all('underline')) style.underline = true
	if (all('strike')) style.strike = true
	const color = inks[0]?.color
	if (color && inks.every((ink) => ink.color === color)) style.color = color
	if (fill) style.fill = fill
	return Object.keys(style).length ? { text: trimmed, style } : { text: trimmed }
}

/**
 * Collects the text under `node` into `parts`, and the ink of every piece that isn't blank into `inks`.
 * White space collapses to one space unless the ink keeps it; `<br>` and block elements break lines.
 */
function walkText(node: Node, ink: Ink, parts: string[], inks: Ink[]): void {
	for (const child of Array.from(node.childNodes)) {
		// 3: a text node, 1: an element. Constants rather than `Node.TEXT_NODE`, which needs a global `Node`.
		if (child.nodeType === 3) {
			const raw = (child.textContent ?? '').replace(/\u00a0/g, ' ')
			const text = ink.pre ? raw.replace(/\r\n?/g, '\n') : raw.replace(/\s+/g, ' ')
			if (!text) continue
			const last = parts.at(-1) ?? ''
			// Collapsed spaces don't double up across two text nodes.
			parts.push(!ink.pre && text.startsWith(' ') && (last.endsWith(' ') || last.endsWith('\n') || !last) ? text.slice(1) : text)
			if (text.trim()) inks.push(ink)
			continue
		}
		if (child.nodeType !== 1) continue
		const el = child as Element
		if (el.tagName === 'BR') {
			parts.push('\n')
			continue
		}
		if (el.tagName === 'STYLE' || el.tagName === 'SCRIPT') continue
		const block = blockTags.has(el.tagName)
		if (block && parts.length && !parts.at(-1)!.endsWith('\n')) parts.push('\n')
		walkText(el, inkOf(el, ink), parts, inks)
		if (block && parts.length && !parts.at(-1)!.endsWith('\n')) parts.push('\n')
	}
}

/**
 * The ink inside an element: its tag first (`<b>`, `<i>`, …), then its inline style, which wins, since
 * Google Docs wraps copies in `<b style="font-weight:normal">`.
 */
function inkOf(el: Element, outer: Ink): Ink {
	const ink: Ink = { ...outer }
	switch (el.tagName) {
		case 'B':
		case 'STRONG':
		case 'TH':
			ink.bold = true
			break
		case 'I':
		case 'EM':
			ink.italic = true
			break
		case 'U':
			ink.underline = true
			break
		case 'S':
		case 'STRIKE':
		case 'DEL':
			ink.strike = true
			break
		case 'PRE':
			ink.pre = true
			break
	}

	const style = inlineStyle(el)
	const weight = style.get('font-weight')
	if (weight) ink.bold = /^(bold|bolder|[6-9]00)$/.test(weight)
	const fontStyle = style.get('font-style')
	if (fontStyle) ink.italic = fontStyle === 'italic' || fontStyle === 'oblique'
	const decoration = style.get('text-decoration-line') ?? style.get('text-decoration')
	if (decoration) {
		ink.underline = decoration.includes('underline')
		ink.strike = decoration.includes('line-through')
	}
	const space = style.get('white-space')
	if (space) ink.pre = space.startsWith('pre') || space === 'break-spaces'
	const color = style.get('color')
	if (color !== undefined) {
		const parsed = parseColor(color)
		// Black text is the default in every source, not a choice, and would stay black in a dark theme.
		ink.color = parsed === '#000000' ? undefined : (parsed ?? ink.color)
	}
	return ink
}

/** An element's background colour, unless it is white or transparent (the default). */
function fillOf(el: Element): ColorName | undefined {
	const style = inlineStyle(el)
	const value = style.get('background-color') ?? style.get('background') ?? el.getAttribute('bgcolor') ?? undefined
	if (value === undefined) return undefined
	const color = parseColor(value)
	return color && color !== '#ffffff' ? color : undefined
}

/** An element's inline `style` attribute as lower-case property → value. */
function inlineStyle(el: Element): Map<string, string> {
	const map = new Map<string, string>()
	for (const declaration of (el.getAttribute('style') ?? '').split(';')) {
		const colon = declaration.indexOf(':')
		if (colon === -1) continue
		const key = declaration.slice(0, colon).trim().toLowerCase()
		const value = declaration
			.slice(colon + 1)
			.replace(/!important/i, '')
			.trim()
			.toLowerCase()
		if (key && value) map.set(key, value)
	}
	return map
}

/**
 * A CSS colour as `#rrggbb`: `#rgb`, `#rrggbb`, `rgb()`/`rgba()`, `black` and `white`. A see-through
 * `rgba()` keeps its opacity as `/NN` (`rgba(255, 0, 0, 0.5)` → `#ff0000/50`, to the nearest whole
 * percent; 99.5% and up is solid). Null for anything else, and for a fully transparent colour.
 */
export function parseColor(value: string): ColorName | null {
	const text = value.trim().toLowerCase()
	if (text === 'black') return '#000000'
	if (text === 'white') return '#ffffff'
	const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text)
	if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
	if (/^#[0-9a-f]{6}$/.test(text)) return text
	const rgb = /^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(text)
	if (!rgb) return null
	const alpha = rgb[4] === undefined ? 1 : Number.parseFloat(rgb[4]) / (rgb[4].endsWith('%') ? 100 : 1)
	const percent = Math.round(Math.min(1, alpha) * 100)
	if (!(percent > 0)) return null
	const hex = (n: string) => Math.min(255, Number(n)).toString(16).padStart(2, '0')
	return withAlpha(`#${hex(rgb[1])}${hex(rgb[2])}${hex(rgb[3])}`, percent)
}

// ─── Markdown tables ──────────────────────────────────────────────────────────────────────

/** A column's alignment in a Markdown table, from its `:--`, `:-:`, `--:` marker; absent when it has none. */
export type ColumnAlignment = 'left' | 'center' | 'right' | undefined

/** A Markdown table read from text. */
export interface MarkdownTable {
	/** The header row first, then the body rows; every row as wide as the header. */
	rows: string[][]
	/** Each column's alignment. */
	align: ColumnAlignment[]
}

/**
 * Reads a GitHub-flavoured Markdown table. The whole text must be the table (blank lines around it are
 * fine): a header row, the alignment row, then body rows. Body rows are padded or cut to the header's
 * width, as GFM does. `\|` is a pipe inside a cell, and cells are unescaped with `unescapeTableCell`.
 *
 * @returns The table, or null when the text isn't one.
 * @example parseMarkdownTable('| a | b |\n| :- | -: |\n| 1 | 2 |') // { rows: [['a','b'],['1','2']], align: ['left','right'] }
 */
export function parseMarkdownTable(text: string): MarkdownTable | null {
	const lines = text.replace(/\r\n?/g, '\n').split('\n')
	while (lines.length && !lines[0].trim()) lines.shift()
	while (lines.length && !lines.at(-1)!.trim()) lines.pop()
	if (lines.length < 2 || !lines[0].includes('|') || !lines[1].includes('|')) return null
	if (lines.some((line) => !line.trim())) return null

	const header = splitTableRow(lines[0])
	const markers = splitTableRow(lines[1])
	if (header.length !== markers.length || !markers.every((m) => /^:?-+:?$/.test(m))) return null

	const width = header.length
	const fit = (cells: string[]) => Array.from({ length: width }, (_, c) => cells[c] ?? '')
	return {
		rows: [header, ...lines.slice(2).map((line) => fit(splitTableRow(line)))].map((row) => row.map(unescapeTableCell)),
		align: markers.map(alignmentOf)
	}
}

/**
 * Writes rows as a Markdown table, the first row as its header. Rows are padded to the widest; cells
 * are escaped with `escapeTableCell`.
 *
 * @param align - Each column's alignment, for the alignment row.
 * @returns The table, or an empty text when there are no cells.
 */
export function toMarkdownTable(rows: readonly (readonly string[])[], align: readonly ColumnAlignment[] = []): string {
	const width = Math.max(0, ...rows.map((row) => row.length))
	if (!rows.length || !width) return ''
	const line = (row: readonly string[]) =>
		`| ${Array.from({ length: width }, (_, c) => escapeTableCell(row[c] ?? '')).join(' | ')} |`
	const marker = (c: number) => {
		const alignment = align[c]
		return alignment ? alignmentMarkers[alignment] : '---'
	}
	const markers = `| ${Array.from({ length: width }, (_, c) => marker(c)).join(' | ')} |`
	return [line(rows[0]), markers, ...rows.slice(1).map(line)].join('\n')
}

/** The alignment-row marker written for each alignment. */
const alignmentMarkers: Record<NonNullable<ColumnAlignment>, string> = { left: ':--', center: ':-:', right: '--:' }

/** The alignment an alignment-row marker (`:-:`) stands for. */
function alignmentOf(marker: string): ColumnAlignment {
	const left = marker.startsWith(':')
	const right = marker.endsWith(':')
	if (left && right) return 'center'
	if (left) return 'left'
	if (right) return 'right'
	return undefined
}

/**
 * A table row's raw cells, trimmed and still escaped. It splits at every pipe not escaped with `\`
 * (GFM splits inside code spans too); one leading and one trailing pipe are optional.
 */
function splitTableRow(line: string): string[] {
	const text = line.trim()
	const cells: string[] = []
	let current = ''
	let endsWithPipe = false
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (ch === '\\' && i + 1 < text.length) {
			current += ch + text[++i]
			endsWithPipe = false
			continue
		}
		if (ch === '|') {
			cells.push(current)
			current = ''
			endsWithPipe = true
			continue
		}
		current += ch
		endsWithPipe = false
	}
	if (!endsWithPipe) cells.push(current)
	if (text.startsWith('|')) cells.shift()
	return cells.map((cell) => cell.trim())
}

/** Characters a backslash escapes in a table cell, so they read literally. */
const escapedChars = new Set(['\\', '|', '$', '%', '<', '!'])

/**
 * Escapes a cell's text for a Markdown table in an Obsidian note: `|` (would split the cell), `$` (would
 * start maths), the second `%` of `%%` (would start a comment hiding the rest of the note), the `!` of
 * `<!--` (would start an HTML comment; `<\!--` keeps the raw text free of `<!--`, so a cell can't end
 * the generated section early), the `<` of a literal `<br>` (would read back as a line break), and a
 * backslash in front of any of those. Line breaks become `<br>`. Everything else is left alone, since cell text is
 * Markdown: `**bold**` and `[[link|alias]]` keep working (the alias pipe becomes `\|`, which Obsidian
 * reads inside tables).
 *
 * `unescapeTableCell` undoes exactly this, so the two round-trip any text.
 */
export function escapeTableCell(text: string): string {
	let out = ''
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		const next = text[i + 1]
		if (ch === '\r' && next === '\n') continue
		if (ch === '\n' || ch === '\r') out += '<br>'
		else if (ch === '|' || ch === '$') out += `\\${ch}`
		else if (ch === '\\') out += next !== undefined && escapedChars.has(next) ? '\\\\' : '\\'
		else if (ch === '%') out += text[i - 1] === '%' ? '\\%' : '%'
		else if (ch === '<') out += /^<br\s*\/?>/i.test(text.slice(i)) ? '\\<' : '<'
		else if (ch === '!') out += text[i - 1] === '<' && text.startsWith('--', i + 1) ? '\\!' : '!'
		else out += ch
	}
	return out
}

/**
 * Escapes words that are never Markdown (risky text read from another note, `Workbook.readsOutsideText`) for a
 * Markdown table cell: once as words (`escapeQuoted`: no HTML, embed, link, code span, maths, comment or tag),
 * then only what a table needs, `|` as `\|` and a line break as `<br>`. Never through `escapeTableCell` as
 * well: that reads a backslash as text and doubles it, so `\<` would come out a backslash and then live HTML.
 */
export function escapeTextCell(text: string): string {
	return escapeQuoted(text)
		.replace(/\r\n?|\n/g, '<br>')
		.replace(/\|/g, '\\|')
}

/** Reads a cell escaped by `escapeTableCell` (or written by hand the same way) back into its text. */
export function unescapeTableCell(cell: string): string {
	let out = ''
	for (let i = 0; i < cell.length; i++) {
		const ch = cell[i]
		const next = cell[i + 1]
		if (ch === '\\' && next !== undefined && escapedChars.has(next)) {
			out += next
			i++
			continue
		}
		const br = ch === '<' ? /^<br\s*\/?>/i.exec(cell.slice(i)) : null
		if (br) {
			out += '\n'
			i += br[0].length - 1
			continue
		}
		out += ch
	}
	return out
}
