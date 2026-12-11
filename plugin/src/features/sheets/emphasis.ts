/*
	──────────────────────────────
	   Markdown emphasis on cells
	──────────────────────────────
	Bold, italic, strikethrough and highlight are written into a cell's input as Markdown (`**…**`,
	`*…*`, `~~…~~`, `==…==`), the way a note writes them: Ctrl/Cmd+B and the style bar wrap the whole
	cell, or the selected text while typing. The input is still read by what is inside
	(`engine/input.ts`), so `**=SUM(B4:B6)**` is a formula shown bold.

	→ KEY: underline has no Markdown form, so it stays a cell style. Bold, italic and strikethrough
	  can still be cell styles too (older files, Excel imports, empty cells): both forms show, both
	  count as "on", and turning one off takes both away.
	→ NOTE: an empty cell has nothing to wrap, so it gets the cell style (typing into it then shows
	  that look), as before; highlight has no cell style, so it skips empty cells.
*/

import type { CellRange } from './address'
import { cellAt, positionsIn, updateCells } from './edit'
import { bareEqualsAsText, emphasisMarkers, unwrapEmphasis, type EmphasisLayer, type EmphasisMark } from './engine/input'
import type { CellData, CellStyle, Spreadsheet } from './model'

/** The looks the emphasis round an input gives, each present only when on. */
export type Emphasis = Partial<Record<EmphasisMark, true>>

/** The cell style field that gives the same look, for the looks that have one. */
export const emphasisStyleKey: Partial<Record<EmphasisMark, 'bold' | 'italic' | 'strike'>> = { bold: 'bold', italic: 'italic', strike: 'strike' }

/** The markers that write a look, the one written by default first (`**` before `__`). */
const markersFor = (mark: EmphasisMark) => emphasisMarkers.filter((layer) => layer.mark === mark).map((layer) => layer.marker)

/** Emphasis by input (the grid asks for every cell it draws; most sheets repeat a few inputs). */
const emphases = new Map<string, Emphasis>()

/** The looks the emphasis wrapped round a whole input gives (`**~~5~~**` → bold and strike). */
export function emphasisOf(input: string | undefined): Emphasis {
	if (!input) return {}
	const known = emphases.get(input)
	if (known) return known
	const emphasis: Emphasis = {}
	for (const layer of unwrapEmphasis(input).layers) emphasis[layer.mark] = true
	if (emphases.size > 5000) emphases.clear()
	emphases.set(input, emphasis)
	return emphasis
}

/**
 * A cell's look with its emphasis counted in: its style with bold, italic and strike turned on where the
 * input's emphasis says so. Undefined for a plain cell. (Highlight is drawn apart: see `emphasisOf`.)
 */
export function shownStyle(cell: CellData | undefined): CellStyle | undefined {
	const emphasis = emphasisOf(cell?.input)
	if (!emphasis.bold && !emphasis.italic && !emphasis.strike) return cell?.style
	const style: CellStyle = { ...(cell?.style ?? {}) }
	if (emphasis.bold) style.bold = true
	if (emphasis.italic) style.italic = true
	if (emphasis.strike) style.strike = true
	return style
}

/** Whether a cell shows a look, from either its emphasis or its style. */
export function cellHasMark(cell: CellData | undefined, mark: EmphasisMark): boolean {
	const key = emphasisStyleKey[mark]
	return !!emphasisOf(cell?.input)[mark] || (!!key && !!cell?.style?.[key])
}

/** An input rebuilt from its parts: the text outside the markers, the layers (outermost first) and the content. */
function rebuild(input: string, layers: readonly EmphasisLayer[], add?: string): string {
	const { start, end, layers: had } = unwrapEmphasis(input)
	const open = had.reduce((size, layer) => size + layer.marker.length, 0)
	// (Without emphasis, `unwrapEmphasis` keeps spaces round the input in its content; leave them outside.)
	const content = had.length ? input.slice(start, end) : input.trim()
	const before = had.length ? input.slice(0, start - open) : input.slice(0, input.indexOf(content))
	const after = had.length ? input.slice(end + open) : input.slice(input.indexOf(content) + content.length)
	const markers = [...(add ? [add] : []), ...layers.map((layer) => layer.marker)]
	return before + markers.join('') + content + [...markers].reverse().join('') + after
}

/**
 * An input with a look turned on (wrapped in its Markdown, outermost) or off (every layer giving it taken
 * away). On when it already has it, or off when it hasn't, the input comes back as it is; so does an empty
 * input, or one no marker of the look can wrap and still read as wrapped (`*` round `5*` → `_5*_`).
 */
export function withEmphasis(input: string, mark: EmphasisMark, on: boolean): string {
	if (!input.trim()) return input
	const { layers } = unwrapEmphasis(input)
	const has = layers.some((layer) => layer.mark === mark)
	if (has === on) return input
	if (!on) return bareEqualsAsText(rebuild(input, layers.filter((layer) => layer.mark !== mark)))
	for (const marker of markersFor(mark)) {
		const next = rebuild(input, layers, marker)
		// (`*` round `**5**` reads as `**` round `*5*`: the same looks, which is what counts.)
		const read = unwrapEmphasis(next).layers
		if (read.length === layers.length + 1 && read.some((layer) => layer.mark === mark)) return next
	}
	return input
}

/**
 * An input with what is inside its emphasis replaced and the emphasis kept round the new content (`**1**`
 * with `3` → `**3**`), for writers that change a cell's value but not its look (a fill series, a dragged
 * chart point, typing over the cell). When the same markers wouldn't read round the new content, its
 * looks are written afresh (`*x*` with `a*` → `_a*_`). Without emphasis, or with no new content, the
 * content alone comes back.
 */
export function withContent(input: string, content: string): string {
	const { start, end, layers } = unwrapEmphasis(input)
	if (!layers.length || !content.trim()) return content
	const next = input.slice(0, start) + content + input.slice(end)
	const read = unwrapEmphasis(next)
	if (read.layers.length === layers.length && next.slice(read.start, read.end) === content) return next
	return wrapInEmphasis(content, emphasisOf(input))
}

/**
 * What a writer that gives a cell a new value but keeps its look writes: the new input in the cell's
 * emphasis, as Sheets keeps a cell's formatting (`**5**` typed over with `7` → `**7**`), unless the new
 * input has emphasis of its own, which then wins. The writers: typing over a cell, Ctrl/Cmd+Enter into
 * several, Ctrl/Cmd+; (today's date), and pastes that keep the target's look (values only, plain text).
 *
 * @param stored - the cell's input before it is written
 */
export function keepingEmphasis(stored: string | undefined, input: string): string {
	if (!stored || unwrapEmphasis(input).layers.length) return input
	return withContent(stored, input)
}

/** Where the caret goes when a cell's input is opened for editing: at the end of what is inside its emphasis (`**=SUM(A1:A3)|**`). */
export function editCaret(input: string): number {
	return unwrapEmphasis(input).end
}

/**
 * A look turned on or off for every cell in some ranges: an input gets its Markdown wrapped round it or
 * taken off, and the cell style giving the same look is taken away in both cases (Markdown is the form
 * written now). A cell with no input gets or loses the cell style (highlight has none: it's left alone).
 */
export function setEmphasis(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[], mark: EmphasisMark, on: boolean): Spreadsheet {
	const key = emphasisStyleKey[mark]
	return updateCells(spreadsheet, sheetId, positionsIn(ranges), (cell) => {
		const input = cell?.input ?? ''
		const nextInput = input ? withEmphasis(input, mark, on) : input
		const styled = !!key && !!cell?.style?.[key]
		const wantStyle = !input && on && !!key
		if (nextInput === input && styled === wantStyle) return cell
		const next: CellData = { ...(cell ?? { sheet: sheetId, cell: '' }) }
		if (nextInput) next.input = nextInput
		if (key) {
			const style: CellStyle = { ...(cell?.style ?? {}) }
			if (wantStyle) style[key] = true
			else delete style[key]
			if (Object.keys(style).length) next.style = style
			else delete next.style
		}
		return next
	})
}

/**
 * Whether toggling a look turns it on: yes unless every selected cell with input already shows it (in
 * either form). With no input in the selection, as Sheets does: unless the active cell has it.
 */
export function emphasisTurnsOn(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[], active: { row: number; col: number }, mark: EmphasisMark): boolean {
	let any = false
	for (const at of positionsIn(ranges)) {
		const cell = cellAt(spreadsheet, sheetId, at)
		if (!cell?.input) continue
		any = true
		if (!cellHasMark(cell, mark)) return true
	}
	return any ? false : !cellHasMark(cellAt(spreadsheet, sheetId, active), mark)
}

/** Text being typed, with its selection (`from` ≤ `to`; equal for a caret). */
export interface TextSelection {
	text: string
	from: number
	to: number
}

/**
 * Ctrl/Cmd+B (and the other looks) while typing in a cell, as a note's editor does it: a selection is
 * wrapped in the look's Markdown (and stays selected, inside it), or unwrapped when it already is or the
 * markers sit just round it. With nothing selected the whole input is toggled, as on the grid.
 */
export function toggleEmphasisInText(editing: TextSelection, mark: EmphasisMark): TextSelection {
	const { text } = editing
	let from = Math.min(editing.from, editing.to)
	let to = Math.max(editing.from, editing.to)
	const clamp = (at: number, size: number) => Math.max(0, Math.min(size, at))

	if (from === to) {
		const next = withEmphasis(text, mark, !emphasisOf(text)[mark])
		const shift = unwrapEmphasis(next).start - unwrapEmphasis(text).start
		return { text: next, from: clamp(from + shift, next.length), to: clamp(to + shift, next.length) }
	}

	const selected = text.slice(from, to)
	if (emphasisOf(selected)[mark]) {
		// (Part of the text: no `'` for a bare `=` left inside it, `a *=* b` → `a = b`; see `wholeEquals`.)
		const inner = rebuild(selected, unwrapEmphasis(selected).layers.filter((layer) => layer.mark !== mark))
		return wholeEquals({ text: text.slice(0, from) + inner + text.slice(to), from, to: from + inner.length })
	}

	for (const marker of markersFor(mark)) {
		const size = marker.length
		const char = marker[0]
		const run = Math.min(runBack(text, from, char), runOn(text, to, char))
		// Runs of `*` mix bold and italic: `***x***` is both; one `*` of a run of two is no italic.
		const present = char === '*' || char === '_' ? (size === 1 ? run % 2 === 1 : run >= 2) : run >= size
		if (!present) continue
		return wholeEquals({ text: text.slice(0, from - size) + selected + text.slice(to + size), from: from - size, to: to - size })
	}

	// Spaces at the selection's edges stay outside the markers (`** x**` isn't bold in Markdown).
	while (from < to && /\s/.test(text[from])) from++
	while (to > from && /\s/.test(text[to - 1])) to--
	if (from === to) return editing
	const marker = markersFor(mark)[0]
	const wrapped = marker + text.slice(from, to) + marker
	return { text: text.slice(0, from) + wrapped + text.slice(to), from: from + marker.length, to: to + marker.length }
}

/** Text left as a bare `=` (the whole cell) written `'=`, the text `=` rather than an empty formula; the selection moves with it. */
function wholeEquals(editing: TextSelection): TextSelection {
	if (editing.text !== '=') return editing
	return { text: bareEqualsAsText(editing.text), from: editing.from + 1, to: editing.to + 1 }
}

/** How many `char` come just before `at`. */
function runBack(text: string, at: number, char: string): number {
	let count = 0
	while (at - count - 1 >= 0 && text[at - count - 1] === char) count++
	return count
}

/** How many `char` come from `at` on. */
function runOn(text: string, at: number, char: string): number {
	let count = 0
	while (text[at + count] === char) count++
	return count
}

/** The marks an emphasis holds, outermost first, in the order `wrapInEmphasis` writes them (`**~~5~~**`: bold, then strike). */
export function emphasisLayers(emphasis: Emphasis): EmphasisMark[] {
	return (['bold', 'italic', 'strike', 'highlight'] as const).filter((mark) => emphasis[mark])
}

/** Text wrapped in the Markdown for its looks (for copies into notes): `**~~5~~**`. */
export function wrapInEmphasis(text: string, emphasis: Emphasis): string {
	if (!text) return text
	let out = text
	for (const mark of ['highlight', 'strike', 'italic', 'bold'] as const) if (emphasis[mark]) out = withEmphasis(out, mark, true)
	return out
}
