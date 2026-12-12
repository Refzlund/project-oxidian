/*
	──────────────────────────────
	   Drawing a table cell's look
	──────────────────────────────
	A rendered mark (`<o-5>` in Reading view, or in a Live Preview table's cell) whose rule has a cell look
	(`cell-look.ts`) styles the `<td>`/`<th>` around it: fill and borders as a sheet draws them (`cellCss`),
	text that reads on a `#hex` fill (`textOnFill`),
	alignment, its number shown in the rule's format, and a merge drawn as one cell spanning the others.

	→ KEY: a cell has one look: its outermost mark with a cell look decides it (a coloured word inside a
	  filled cell doesn't undo the fill). Each mark's number is its own.
	→ KEY: everything set here is undone before a cell is drawn again (a rule changed, or was removed), so a
	  cell never keeps an old look: what was set is kept on the cell, the cells a merge hides point back at
	  it, and a number's text as typed is kept on its mark.
	→ GOTCHA: Obsidian's Live Preview table clears a cell's whole `style` attribute a moment after a cell is
	  clicked into or left (`lockDimensions`), and redraws a cell's content without telling post-processors
	  when it's emptied. A watcher on each drawn table (`watchTable`) puts the look back, and clears it from a
	  cell left with no marks.
	→ GOTCHA: a merge hides the cells it covers (`display: none`) rather than removing them: Live Preview's
	  table is Obsidian's own editor, which finds cells by their place among their row's elements. It stays
	  in the cell's own part of the table (header or body): a header cell can't span body rows.
	→ GOTCHA: in Live Preview a cell's content is rendered before it is put into the table, so a mark not yet
	  in the page is looked at again on the next frames (unless it was styled again meanwhile).
*/
import { strokeCss } from '../../shared/colors'
import { cellCss } from '../sheets/display'
import type { CellStyle } from '../sheets/model'
import { formatCellDisplay } from '../sheets/number-format'
import { borderSides, hasCellLook, textOnFill, type CellLook } from './cell-look'

/** On a cell: the CSS this file set on it, as JSON `[property, value][]`. */
const cssAttribute = 'data-oxidian-cell-css'
/** On a merged cell: its merge's token; on the cells it hides: the same token. */
const mergeAttribute = 'data-oxidian-merge'
const coveredAttribute = 'data-oxidian-covered-by'
/** On a mark: its text as typed, while a number format shows it differently. */
const valueAttribute = 'data-oxidian-value'

/** How many frames a mark not yet in the page is waited for. */
const maxWaits = 10

let nextToken = 0
/** Kept apart from the tokens of an earlier load of the plugin, whose merges may still be in the page. */
const tokenPrefix = Math.random().toString(36).slice(2, 8)

/** Each mark's latest styling, so a mark waiting for a frame doesn't draw an older look over a newer one. */
const generations = new WeakMap<HTMLElement, number>()

/** A mark number's cell look; undefined when its rule has none. */
type LookOf = (id: number) => CellLook | undefined

const isMark = (el: Element) => /^o-\d{1,6}$/.test(el.localName)
const idOf = (mark: Element) => Number(mark.localName.slice(2))

/**
 * Draws (or clears) the cell looks of rendered marks, from their rules: each mark's number, and the look of
 * every cell holding one.
 * @param lookOf - A mark number's cell look; undefined when its rule has none (any earlier look is undone).
 */
export function styleRenderedCells(marks: readonly HTMLElement[], lookOf: LookOf) {
	const cells = new Set<HTMLTableCellElement>()
	for (const mark of marks) {
		const generation = (generations.get(mark) ?? 0) + 1
		generations.set(mark, generation)
		if (!mark.isConnected && hasCellLook(lookOf(idOf(mark)))) waitForPage(mark, lookOf, generation, 1)
		else styleMark(mark, lookOf, cells)
	}
	for (const cell of cells) drawCellLook(cell, lookOf)
}

/** Styles a mark once it's in the page, unless it was styled again meanwhile. */
function waitForPage(mark: HTMLElement, lookOf: LookOf, generation: number, waited: number) {
	const win = mark.ownerDocument.defaultView ?? window
	win.requestAnimationFrame(() => {
		if (generations.get(mark) !== generation) return
		if (!mark.isConnected && waited < maxWaits) return waitForPage(mark, lookOf, generation, waited + 1)
		const cells = new Set<HTMLTableCellElement>()
		styleMark(mark, lookOf, cells)
		for (const cell of cells) drawCellLook(cell, lookOf)
	})
}

/** Shows a mark's number in its format, and notes the cell around it (to be drawn once for all its marks). */
function styleMark(mark: HTMLElement, lookOf: LookOf, cells: Set<HTMLTableCellElement>) {
	resetNumber(mark)
	const cell = mark.closest('td, th') as HTMLTableCellElement | null
	if (!cell) return
	cells.add(cell)
	const number = lookOf(idOf(mark))?.number
	if (number) showNumber(mark, number)
}

/** Draws a cell's look: its outermost mark's with one (marks come in document order, outer before inner). */
function drawCellLook(cell: HTMLTableCellElement, lookOf: LookOf) {
	drawLookOn(cell, Array.from(cell.querySelectorAll('*'), (el) => (isMark(el) ? lookOf(idOf(el)) : undefined)).find(hasCellLook))
}

/**
 * Draws a look on a cell, whatever marks it holds: the table style bar draws a cell it just styled at once,
 * while the cell is still being edited (Obsidian renders its content again only once it's left).
 */
export function drawLookOn(cell: HTMLTableCellElement, look: CellLook | undefined) {
	resetCell(cell)
	if (!hasCellLook(look)) return
	drawCell(cell, look)
	if (look.merge) mergeCell(cell, look.merge.cols, look.merge.rows)
	const table = cell.closest('table')
	if (table) watchTable(table)
}

/** Sets a cell's fill, borders and alignment, keeping what was set so it can be put back or taken off. */
function drawCell(cell: HTMLTableCellElement, look: CellLook) {
	const style: CellStyle = {}
	if (look.fill) style.fill = look.fill
	if (look.border) {
		style.border = {}
		for (const side of borderSides) {
			const b = look.border[side]
			if (b) style.border[side] = b.color ? { style: b.line, color: b.color } : { style: b.line }
		}
	}
	const css: [string, string][] = []
	for (const declaration of cellCss(style).split(';')) {
		const colon = declaration.indexOf(':')
		if (colon > 0) css.push([declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()])
	}
	const ink = look.fill ? textOnFill(look.fill) : undefined
	if (ink) css.push(['color', ink])
	if (look.align) css.push(['text-align', look.align])
	if (look.valign) css.push(['vertical-align', look.valign])
	if (!css.length) return
	cell.setAttribute(cssAttribute, JSON.stringify(css))
	applyCss(cell, css)
}

/** Sets each property that isn't already set to that value (so putting a look back changes nothing else). */
function applyCss(el: HTMLElement, css: readonly [string, string][]) {
	for (const [prop, value] of css) if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value)
}

/** The CSS `drawCell` kept on a cell. */
function keptCss(cell: Element): [string, string][] {
	const raw = cell.getAttribute(cssAttribute)
	if (!raw) return []
	try {
		const parsed: unknown = JSON.parse(raw)
		return Array.isArray(parsed) ? (parsed as [string, string][]) : []
	} catch {
		// Recovered: only this file writes the attribute; anything else there is treated as no look.
		return []
	}
}

/** Undoes `drawCell` and `mergeCell` on a cell. */
function resetCell(cell: HTMLTableCellElement) {
	const css = keptCss(cell)
	cell.removeAttribute(cssAttribute)
	for (const [prop] of css) cell.style.removeProperty(prop)
	const token = cell.getAttribute(mergeAttribute)
	if (token === null) return
	cell.removeAttribute(mergeAttribute)
	cell.colSpan = 1
	cell.rowSpan = 1
	const table = cell.closest('table')
	for (const hidden of table?.querySelectorAll<HTMLElement>(`[${coveredAttribute}="${token}"]`) ?? []) {
		hidden.removeAttribute(coveredAttribute)
		hidden.style.removeProperty('display')
	}
}

/**
 * Spans a cell over `cols` × `rows` cells (cut at the edge of the table, and of its header or body), hiding
 * the others. A cell already covered by another merge is left as it is.
 */
function mergeCell(cell: HTMLTableCellElement, cols: number, rows: number) {
	const row = cell.parentElement as HTMLTableRowElement | null
	const part = row?.parentElement
	if (!row || !part || cell.hasAttribute(coveredAttribute)) return
	const partRows = Array.from(part.children).filter((el): el is HTMLTableRowElement => el.tagName === 'TR')
	const top = partRows.indexOf(row)
	const left = Array.from(row.cells).indexOf(cell)
	const token = `${tokenPrefix}-${++nextToken}`
	let spanCols = 1
	let spanRows = 1
	for (let r = top; r < Math.min(partRows.length, top + rows); r++) {
		const cells = partRows[r].cells
		for (let c = left; c < Math.min(cells.length, left + cols); c++) {
			spanCols = Math.max(spanCols, c - left + 1)
			spanRows = Math.max(spanRows, r - top + 1)
			if (r === top && c === left) continue
			const other = cells[c]
			other.setAttribute(coveredAttribute, token)
			other.style.setProperty('display', 'none')
		}
	}
	cell.setAttribute(mergeAttribute, token)
	cell.colSpan = spanCols
	cell.rowSpan = spanRows
}

/*
	──────────────────────────────
	   Keeping looks through Live Preview's table editor
	──────────────────────────────
*/

/** One watcher per window, watching every table a look was drawn in. */
const watchers = new Map<Document, MutationObserver>()

/** Stops every watcher (when the plugin unloads: it would otherwise keep putting looks back). */
export function stopWatchingTables() {
	for (const watcher of watchers.values()) watcher.disconnect()
	watchers.clear()
}

/** Watches a table for its cells' styles being cleared, and for cells emptied of marks (see the GOTCHA above). */
function watchTable(table: HTMLTableElement) {
	const doc = table.ownerDocument
	const win = doc.defaultView
	if (!win?.MutationObserver) return
	let watcher = watchers.get(doc)
	if (!watcher) {
		watcher = new win.MutationObserver(onTableChange)
		watchers.set(doc, watcher)
	}
	// (Observing the same table again only renews its options.)
	watcher.observe(table, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] })
}

/** Puts back a drawn cell's cleared look, and clears the look of a cell left with no marks. */
export function onTableChange(records: readonly MutationRecord[]) {
	const emptied = new Set<HTMLTableCellElement>()
	for (const record of records) {
		const target = record.target as HTMLElement
		if (record.type === 'attributes') {
			if (target.hasAttribute(coveredAttribute)) applyCss(target, [['display', 'none']])
			else if (target.hasAttribute(cssAttribute)) applyCss(target, keptCss(target))
			continue
		}
		const cell = (target.closest?.('td, th') ?? null) as HTMLTableCellElement | null
		// (Not a cell being edited: what it shows is its editor, and its rendered content is from before the edit.)
		if (cell && (cell.hasAttribute(cssAttribute) || cell.hasAttribute(mergeAttribute)) && !cell.querySelector('.cm-editor')) emptied.add(cell)
	}
	for (const cell of emptied) if (!Array.from(cell.querySelectorAll('*')).some(isMark)) resetCell(cell)
}

/** The one text node holding a mark's text, when its text is in one (`<o-5>**12**</o-5>` is). */
function onlyText(mark: HTMLElement): Text | null {
	const walker = mark.ownerDocument.createTreeWalker(mark, 4)
	let found: Text | null = null
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.textContent?.trim()) continue
		if (found) return null
		found = node as Text
	}
	return found
}

/** A cell's text as a number, when it is one as typed (`1234.5`, `-3`, `1e6`); null otherwise. */
export function typedNumber(text: string): number | null {
	const t = text.trim()
	if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(t)) return null
	const n = Number(t)
	return Number.isFinite(n) ? n : null
}

/** Shows the mark's number in `code` (and in the colour a `[Red]` section gives it). */
function showNumber(mark: HTMLElement, code: string) {
	const node = onlyText(mark)
	const value = node ? typedNumber(node.data) : null
	if (!node || value === null) return
	const shown = formatCellDisplay(value, { kind: 'custom', code })
	mark.setAttribute(valueAttribute, node.data)
	node.data = shown.text
	if (shown.color) mark.style.setProperty('color', strokeCss(shown.color))
}

/** Puts back the text as typed that `showNumber` replaced. */
function resetNumber(mark: HTMLElement) {
	const typed = mark.getAttribute(valueAttribute)
	if (typed === null) return
	mark.removeAttribute(valueAttribute)
	const node = onlyText(mark)
	if (node) node.data = typed
}
