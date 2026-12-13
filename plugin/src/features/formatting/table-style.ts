/*
	──────────────────────────────
	   Styling a Markdown table's cells
	──────────────────────────────
	What the table style bar does to the selected cells of a Markdown table, as text edits. Pure: the table
	comes in as its cells' text and where each lies in the note (`TableText`), and the edits go out.

	A cell's content is read as its emphasis and its look:

		| <o-3>**1234.5**</o-3> |   →   bold; the look o-3's rule gives (colour, fill, borders, number, …)

	→ KEY: what Markdown can say stays Markdown: bold, italic, strikethrough and highlight are written
	  around the text (`**…**`, `*…*`, `~~…~~`, `==…==`), and the alignment of whole columns goes in the
	  table's alignment row (through Obsidian's table model: `table-style-bar.ts`). Only the rest goes into
	  a mark wrapping the cell's content, its rule holding the look (`cell-look.ts`). A cell whose look
	  comes to nothing loses its mark.
	→ KEY: only a mark around ALL of a cell's content is the cell's look. Marks on part of it (a coloured
	  word) are part of the content and stay as they are.
	→ GOTCHA: merging clears the cells the merge covers, as a spreadsheet does: their text would be hidden
	  under the merged cell, there but unseen. A merge can't take in both the header row and body rows
	  (a table draws its header apart from its body).
*/
import { anchorClose, anchorOpen } from './mark-tags'
import { findMarkSpans, styleText } from './marks'
import type { BorderChoice } from '../sheets/edit'
import { borderSides, type BorderSideName, type CellBorder, type CellLook } from './cell-look'
import type { TextStyle } from './extended'

/** A cell's place in the table: row 0 is the header row. */
export interface CellAt {
	row: number
	col: number
}

/** A rectangle of cells, inclusive. */
export interface CellBounds {
	minRow: number
	maxRow: number
	minCol: number
	maxCol: number
}

/** A table as it is in the note: each cell's text (as written, escapes and all) and where that text lies. */
export interface TableText {
	/** By row, the header row first. */
	cells: { text: string; from: number; to: number }[][]
	/** Each column's alignment as the alignment row says. */
	alignments: ('left' | 'center' | 'right' | null)[]
}

/** A text edit in the note: a cell's new text. */
export interface TableEdit {
	from: number
	to: number
	insert: string
	/** The cell it rewrites. */
	at: CellAt
}

/** A cell's content split into its emphasis, its look and the rest. */
export interface CellContent {
	/** The content inside the emphasis and the cell's mark, as written. */
	inner: string
	bold: boolean
	italic: boolean
	strike: boolean
	highlight: boolean
	/** The look of the mark around all of the content (empty without one). */
	style: TextStyle
	/**
	 * Thread ids of the comment anchors around all of the content, outermost first: kept through a restyle and
	 * written back outside the mark.
	 */
	anchors: string[]
}

/** Emphasis peeled off a cell's content, outermost first: each marker and what it says. */
const emphasisMarkers: readonly { marker: string; set: (c: CellContent) => void }[] = [
	{ marker: '==', set: (c) => (c.highlight = true) },
	{ marker: '~~', set: (c) => (c.strike = true) },
	{ marker: '**', set: (c) => (c.bold = true) },
	{ marker: '__', set: (c) => (c.bold = true) },
	{ marker: '*', set: (c) => (c.italic = true) },
	{ marker: '_', set: (c) => (c.italic = true) }
]

/**
 * Reads a cell's text into its content.
 * @param styleOf - A mark number's look (from the note's rules).
 * @example readCell('<o-3>**12**</o-3>', styleOf) // { inner: '12', bold: true, style: styleOf(3), … }
 * @example readCell('<oc-k3a9x2m1><o-3>12</o-3></oc-k3a9x2m1>', styleOf) // { inner: '12', anchors: ['k3a9x2m1'], … }
 */
export function readCell(text: string, styleOf: (id: number) => TextStyle | undefined): CellContent {
	const content: CellContent = { inner: text.trim(), bold: false, italic: false, strike: false, highlight: false, style: {}, anchors: [] }
	// Comment anchors around all of it first (outside the mark, as `writeCell` puts them), then the mark, then
	// anchors that were inside it.
	let marked = false
	for (;;) {
		const whole = findMarkSpans(content.inner, styleOf, undefined, 'all').find((span) => span.from === 0 && span.to === content.inner.length && (span.thread !== null || !marked))
		if (!whole) break
		if (whole.thread !== null) content.anchors.push(whole.thread)
		else {
			content.style = structuredClone(styleOf(whole.id) ?? {})
			marked = true
		}
		content.inner = content.inner.slice(whole.openTo, whole.closeFrom)
	}
	peelEmphasis(content)
	return content
}

/** Takes the emphasis around all of `content.inner` off it, noting what it was. */
function peelEmphasis(content: CellContent) {
	for (let peeled = true; peeled; ) {
		peeled = false
		const text = content.inner.trim()
		for (const { marker, set } of emphasisMarkers) {
			if (text.length <= marker.length * 2 || !text.startsWith(marker) || !text.endsWith(marker)) continue
			const inside = text.slice(marker.length, -marker.length)
			// (`**a** and **b**` starts and ends with `**` without being one bold stretch; in `*a\*` the last
			// star is text.)
			if (inside.includes(marker) || /^\s|\s$/.test(inside) || inside.endsWith('\\')) continue
			set(content)
			content.inner = inside
			peeled = true
			break
		}
	}
}

/** Whether a style says anything (a look worth a mark). */
const hasStyle = (style: TextStyle) => Object.keys(style).length > 0

/**
 * A cell's content written back: the emphasis around the text, the mark `markersFor` gives its look
 * around that (none when it has no look), and its comment anchors around all of it.
 */
export function writeCell(content: CellContent, markersFor: (style: TextStyle) => [string, string]): string {
	let text = content.inner
	if (text.trim()) {
		// Emphasis of a kind put round all of the text replaces that kind inside it (`**a** b` made bold is
		// `**a b**`, not `****a** b**`). Only markers that pair up as emphasis go: `2**10` and `a == b` stay.
		if (content.bold) text = withoutPairs(text, '**')
		if (content.italic) text = withoutPairs(text, '*')
		if (content.strike) text = withoutPairs(text, '~~')
		if (content.highlight) text = withoutPairs(text, '==')
		// Markers left are text, escaped so they can't end the emphasis put round them (`**2\*\*10**`).
		if (content.bold || content.italic) text = text.replace(/(?<!\\)\*/g, '\\*')
		if (content.strike) text = text.replace(/(?<!\\)~~/g, '\\~\\~')
		if (content.highlight) text = text.replace(/(?<!\\)==/g, '\\=\\=')
		const stars = content.bold && content.italic ? '***' : content.bold ? '**' : content.italic ? '*' : ''
		text = `${stars}${text}${stars}`
		if (content.strike) text = `~~${text}~~`
		if (content.highlight) text = `==${text}==`
	}
	const style = tidyStyle(content.style)
	if (hasStyle(style)) {
		const [open, close] = markersFor(style)
		text = `${open}${text}${close}`
	}
	// Comment anchors go outermost, the first read outermost again.
	for (const thread of [...content.anchors].reverse()) text = `${anchorOpen(thread)}${text}${anchorClose(thread)}`
	return text
}

/**
 * `text` with the pairs of `marker` that are emphasis taken out: an opener (not escaped, not followed by a
 * space) and the next closer after it (not preceded by a space). A `*` that is part of `**` is no `*` marker.
 * @example withoutPairs('**a** b', '**') // 'a b'
 * @example withoutPairs('2**10', '**') // '2**10' (no closer after it)
 */
export function withoutPairs(text: string, marker: string): string {
	const found: number[] = []
	for (let i = text.indexOf(marker); i !== -1; i = text.indexOf(marker, i + marker.length)) {
		if (text[i - 1] === '\\') continue
		// (A single `*` beside another star belongs to `**`.)
		if (marker === '*' && (text[i - 1] === '*' || text[i + 1] === '*')) continue
		found.push(i)
	}
	const remove: number[] = []
	for (let k = 0; k < found.length; k++) {
		const open = found[k]
		const next = text[open + marker.length]
		if (next === undefined || /\s/.test(next)) continue
		const close = found.slice(k + 1).find((at) => at > open + marker.length && !/\s/.test(text[at - 1]))
		if (close === undefined) continue
		remove.push(open, close)
		k = found.indexOf(close)
	}
	return remove
		.sort((a, b) => b - a)
		.reduce((out, at) => out.slice(0, at) + out.slice(at + marker.length), text)
}

/** A style without empty parts (an empty cell look, an empty border). */
function tidyStyle(style: TextStyle): TextStyle {
	const out: TextStyle = { ...style }
	const look = out.cell ? { ...out.cell } : undefined
	if (look?.border && !Object.keys(look.border).length) delete look.border
	if (look && Object.keys(look).length) out.cell = look
	else delete out.cell
	for (const key of Object.keys(out) as (keyof TextStyle)[]) if (out[key] === undefined) delete out[key]
	return out
}

/** What a content says, for telling whether a change changed it. */
const sameness = (c: CellContent) => JSON.stringify([c.inner, c.bold, c.italic, c.strike, c.highlight, styleText(tidyStyle(c.style))])

/** The cells of a rectangle, row by row. */
export function cellsIn(b: CellBounds): CellAt[] {
	const out: CellAt[] = []
	for (let row = b.minRow; row <= b.maxRow; row++) for (let col = b.minCol; col <= b.maxCol; col++) out.push({ row, col })
	return out
}

/**
 * The edits that change each selected cell's content by `change` (cells it leaves the same aren't touched).
 * @param markersFor - A look's opening and closing tags (`StyleWriter.markersFor`, which also records new rules).
 */
export function restyleCells(
	table: TableText,
	b: CellBounds,
	change: (content: CellContent, at: CellAt) => void,
	styleOf: (id: number) => TextStyle | undefined,
	markersFor: (style: TextStyle) => [string, string]
): TableEdit[] {
	const edits: TableEdit[] = []
	for (const at of cellsIn(b)) {
		const cell = table.cells[at.row]?.[at.col]
		if (!cell) continue
		const content = readCell(cell.text, styleOf)
		const before = sameness(content)
		change(content, at)
		// (Compared as written: clearing a look a cell hasn't got changes nothing, and touches nothing.)
		if (sameness(content) === before) continue
		const insert = writeCell(content, markersFor)
		if (insert !== cell.text) edits.push({ from: cell.from, to: cell.to, insert, at })
	}
	return edits
}

/** Sets (or, undefined, removes) one part of a content's cell look. */
export function setLook<K extends keyof CellLook>(content: CellContent, key: K, value: CellLook[K] | undefined) {
	const look: CellLook = { ...(content.style.cell ?? {}) }
	if (value === undefined) delete look[key]
	else look[key] = value
	content.style = { ...content.style, cell: look }
}

export type { BorderChoice }

/**
 * Puts borders on the selection's cells: on every side (`all`), round the selection (`outer`), between its
 * cells (`inner`), on one side of it, or takes them all off (`none`); each drawn with `border`.
 */
export function bordersFor(content: CellContent, at: CellAt, b: CellBounds, which: BorderChoice, border: CellBorder) {
	const sides: Partial<Record<BorderSideName, CellBorder>> = { ...(content.style.cell?.border ?? {}) }
	const edge = { top: at.row === b.minRow, bottom: at.row === b.maxRow, left: at.col === b.minCol, right: at.col === b.maxCol }
	for (const side of borderSides) {
		const on = which === 'all' || (which === 'outer' && edge[side]) || (which === 'inner' && !edge[side]) || (which === side && edge[side])
		if (which === 'none') delete sides[side]
		else if (on) sides[side] = { ...border }
	}
	setLook(content, 'border', Object.keys(sides).length ? sides : undefined)
}

/** The borders a cell already has, redrawn with another line and colour. */
export function restyleBordersOf(content: CellContent, border: CellBorder) {
	const sides = content.style.cell?.border
	if (!sides) return
	setLook(content, 'border', Object.fromEntries(Object.keys(sides).map((side) => [side, { ...border }])))
}

/** Whether a selection takes in every row of its columns (header included): their alignment is the column's. */
export const wholeColumns = (table: TableText, b: CellBounds) => b.minRow === 0 && b.maxRow >= table.cells.length - 1

/** Why merging a selection isn't possible, or null when it is. */
export function mergeRefusal(b: CellBounds): string | null {
	if (b.minRow === b.maxRow && b.minCol === b.maxCol) return 'Select more than one cell to merge them.'
	if (b.minRow === 0 && b.maxRow > 0) return 'The header row can’t be merged with the rows below it.'
	return null
}

/** Whether any cell of the selection is a merge (merging there means unmerging). */
export function hasMerge(table: TableText, b: CellBounds, styleOf: (id: number) => TextStyle | undefined): boolean {
	return cellsIn(b).some((at) => {
		const cell = table.cells[at.row]?.[at.col]
		return !!cell && !!readCell(cell.text, styleOf).style.cell?.merge
	})
}

/**
 * Merges the selection into its top-left cell (the others cleared: see the GOTCHA above), or, where the
 * selection already holds merges, undoes them.
 */
export function mergeEdits(
	table: TableText,
	b: CellBounds,
	styleOf: (id: number) => TextStyle | undefined,
	markersFor: (style: TextStyle) => [string, string]
): TableEdit[] {
	if (hasMerge(table, b, styleOf)) return restyleCells(table, b, (c) => setLook(c, 'merge', undefined), styleOf, markersFor)
	const merge = { cols: b.maxCol - b.minCol + 1, rows: b.maxRow - b.minRow + 1 }
	return restyleCells(
		table,
		b,
		(c, at) => {
			if (at.row === b.minRow && at.col === b.minCol) return setLook(c, 'merge', merge)
			Object.assign(c, { inner: '', bold: false, italic: false, strike: false, highlight: false, style: {} })
		},
		styleOf,
		markersFor
	)
}
