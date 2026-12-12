/*
	──────────────────────────────
	   The table style bar
	──────────────────────────────
	The spreadsheet's style bar for a Markdown table being edited in Live Preview: painter, bold, italic,
	underline, strikethrough, highlight, text colour, fill, alignment, borders, number format, decimals and
	merge, acting on the selected cells (or the cell being edited). The pickers are the spreadsheet's own
	(`sheets/style-pickers.ts`), driven through a `StyleTarget` made here; the edits are `table-style.ts`'s.

	→ KEY: one press is one edit of the note, the rules it needs written with it (`StyleWriter`), so one undo
	  takes it back. The cells are selected again afterwards, as the table options do.
	→ EXCEPT aligning whole columns: that goes through Obsidian's own table model (`setAlignment`, as the
	  table options do), whose alignments a rewritten alignment row wouldn't reach. A cell's own alignment
	  in those columns, if any, is then cleared as a second step.
	→ The bar is its own element (`dom`) with a palette button, placed by the note's formatting bar or by a
	  drawing's text box (whose text keeps its own rules: `ownSection`).
	→ GOTCHA: Obsidian's table model (`TableModel`) isn't in its typings; its rows' cells (`text`, `el`,
	  `getAbsoluteOffsets()`), `alignments`, `selectCells` and the table options' alignment are used
	  (Obsidian 1.15.1).
*/
import type { EditorView } from '@codemirror/view'
import { Notice, setIcon, type Menu } from 'obsidian'
import { fillCss, strokeCss } from '../../shared/colors'
import { StyleMenus } from '../../shared/style-menu'
import { pickerMenu } from '../../shared/visual-picker'
import { withDecimals } from '../sheets/commands'
import type { BorderSide, CellStyle, NumberFormat } from '../sheets/model'
import { alignSections, borderSections, colorSections, formatSections, type BorderPen, type StyleTarget } from '../sheets/style-pickers'
import { localCurrency } from '../sheets/style-menus'
import { numberFormatCode, readFormatCode } from '../sheets/xlsx-styles'
import { drawLookOn, typedNumber } from './cell-render'
import type { CellBorder } from './cell-look'
import type { TextStyle } from './extended'
import { withoutMarkTags } from './marks'
import { StyleWriter } from './format-section'
import { knownStyles } from './section-state'
import { runTableOption, selectionOf, tableOptions, type TableCell, type TableModel } from './table-options'
import {
	bordersFor,
	cellsIn,
	hasMerge,
	mergeEdits,
	mergeRefusal,
	readCell,
	restyleBordersOf,
	restyleCells,
	setLook,
	wholeColumns,
	type BorderChoice,
	type CellAt,
	type CellBounds,
	type CellContent,
	type TableEdit,
	type TableText
} from './table-style'

/** A cell of Obsidian's table model: its text and where it is (only what's read here). */
interface ModelCell {
	text: string
	getAbsoluteOffsets?(): { textStart: number; textEnd: number }
}

/** The table as text, read from Obsidian's model and the note it's in; null when the model can't say. */
export function tableTextOf(table: TableModel, view: EditorView): TableText | null {
	const { doc } = view.state
	const cells: TableText['cells'] = []
	for (const row of table.rows as ModelCell[][]) {
		const line: TableText['cells'][number] = []
		for (const cell of row) {
			const at = cell.getAbsoluteOffsets?.()
			if (!at) return null
			// (Right after an edit the model may still say where the cells were: then nothing is read, rather than
			// text at old places, which an edit would write over.)
			if (doc.sliceString(at.textStart, at.textEnd) !== cell.text) return null
			line.push({ text: doc.sliceString(at.textStart, at.textEnd), from: at.textStart, to: at.textEnd })
		}
		cells.push(line)
	}
	const alignments = table.alignments.map((a) => (a === 'left' || a === 'center' || a === 'right' ? a : null))
	return { cells, alignments }
}

/** What a toggle button switches: Markdown emphasis, or the mark's underline. */
type ToggleKey = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight'

/** A content's look as the spreadsheet's pickers read a cell's style. */
export function cellStyleOf(content: CellContent, columnAlign: 'left' | 'center' | 'right' | null): CellStyle & { highlight: boolean } {
	const look = content.style.cell ?? {}
	const style: CellStyle & { highlight: boolean } = { highlight: content.highlight }
	if (content.bold) style.bold = true
	if (content.italic) style.italic = true
	if (content.strike) style.strike = true
	if (content.style.underline) style.underline = true
	if (content.style.color) style.color = content.style.color
	if (look.fill) style.fill = look.fill
	const align = look.align ?? columnAlign ?? undefined
	if (align) style.align = align
	if (look.valign) style.valign = look.valign
	if (look.border) {
		style.border = {}
		for (const [side, b] of Object.entries(look.border)) if (b) style.border[side as keyof typeof style.border] = b.color ? { style: b.line, color: b.color } : { style: b.line }
	}
	return style
}

/** A spreadsheet border side as a cell look's. */
const lookBorder = (side: BorderSide): CellBorder => (side.color ? { line: side.style, color: side.color } : { line: side.style })

/** What the bar needs from where it's shown. */
export interface TableStyleHost {
	/** The editor holding the table (a note's, or a drawing text box's). */
	view: () => EditorView | null
	/** The table cell being edited there, or null. */
	cell: () => TableCell | null
	/** Whether menus open when hovered with the mouse. */
	hover: () => boolean
	/** Whether, while closed, the bar still shows the active cell's styles. */
	showActive: () => boolean
	/** The editor's text keeps its own rules (a drawing's text box), rather than a note's. */
	ownSection?: boolean
}

/** One button of the bar. */
interface BarButton {
	el: HTMLElement
	/** Its look for the active cell's style. */
	update?: (style: CellStyle & { highlight: boolean }, merged: boolean) => void
}

/** Whether the style bar is open; shared by every note and drawing, so it stays open when switching. */
let barOpen = false
const openBars = new Set<TableStyleBar>()

export class TableStyleBar {
	readonly dom: HTMLElement
	readonly #menus: StyleMenus
	readonly #buttons: BarButton[] = []
	readonly #cleanups: (() => void)[] = []
	/** The border pen: the line and colour the next borders are drawn with. */
	#pen: BorderSide = { style: 'thin' }
	/** The look picked up by the format painter, and whether it keeps painting. */
	#painting: { content: CellContent; keep: boolean; from: string } | null = null

	constructor(
		doc: Document,
		readonly host: TableStyleHost
	) {
		this.#menus = new StyleMenus(host.hover)
		this.dom = doc.createElement('div')
		this.dom.className = 'oxidian-format-bar oxidian-table-style-bar is-hidden'
		const list = this.dom.createDiv({ cls: 'oxidian-format-items' })
		const separator = () => list.createDiv({ cls: 'oxidian-format-separator' })

		this.#painter(list)
		separator()
		const toggles: { key: ToggleKey; label: string; icon: string }[] = [
			{ key: 'bold', label: 'Bold', icon: 'bold' },
			{ key: 'italic', label: 'Italic', icon: 'italic' },
			{ key: 'underline', label: 'Underline', icon: 'underline' },
			{ key: 'strike', label: 'Strikethrough', icon: 'strikethrough' },
			{ key: 'highlight', label: 'Highlight', icon: 'highlighter' }
		]
		for (const t of toggles) {
			const el = this.#button(list, t.label, t.icon, { run: () => this.toggle(t.key) })
			this.#buttons.push({ el, update: (style) => el.toggleClass('is-active', !!style[t.key]) })
		}
		separator()
		this.#colorButton(list, 'color', 'Text colour', 'baseline')
		this.#colorButton(list, 'fill', 'Fill', 'paint-bucket')
		separator()
		const align = this.#button(list, 'Align', 'align-left', { menu: () => pickerMenu('Align', () => alignSections(this.target)), clear: () => this.setStyle({ align: undefined, valign: undefined }) })
		this.#buttons.push({
			el: align,
			update: (style) => {
				setIcon(align, `align-${style.align ?? 'left'}`)
				// (A column's alignment shows in the table bar; this shows a cell's own.)
				const own = this.activeContent()?.style.cell
				align.toggleClass('is-active', !!own?.align || !!own?.valign)
			}
		})
		const borders = this.#button(list, 'Borders', 'table-2', { menu: () => this.#bordersMenu(), clear: () => this.setBorders('none', this.#pen) })
		this.#buttons.push({ el: borders, update: (style) => borders.toggleClass('is-active', !!style.border) })
		separator()
		const format = this.#button(list, 'Number format', 'hash', { menu: () => pickerMenu('Number format', () => formatSections(this.target, localCurrency())), clear: () => this.setFormat(undefined) })
		this.#buttons.push({ el: format, update: () => format.toggleClass('is-active', !!this.activeCode()) })
		this.#button(list, 'Fewer decimals', 'decimals-arrow-left', { run: () => this.changeDecimals(-1) })
		this.#button(list, 'More decimals', 'decimals-arrow-right', { run: () => this.changeDecimals(1) })
		separator()
		const merge = this.#button(list, 'Merge cells', 'table-cells-merge', { run: () => this.toggleMerge() })
		this.#buttons.push({
			el: merge,
			update: (_style, merged) => {
				merge.toggleClass('is-active', merged)
				merge.setAttr('aria-label', merged ? 'Unmerge cells' : 'Merge cells')
			}
		})

		const toggle = this.dom.createEl('button', { cls: ['oxidian-format-toggle', 'clickable-icon'], attr: { 'aria-label': 'Style', 'data-tooltip-position': 'top' } })
		setIcon(toggle, 'palette')
		this.#cleanups.push(
			this.#menus.attach(toggle, {
				run: () => {
					barOpen = !barOpen
					for (const bar of openBars) bar.refresh()
				}
			})
		)
		openBars.add(this)
	}

	/** A button wired as the style bars' buttons are (`StyleMenus`). */
	#button(list: HTMLElement, label: string, icon: string, spec: Parameters<StyleMenus['attach']>[1]): HTMLElement {
		const el = list.createEl('button', { cls: ['oxidian-format-item', 'clickable-icon'], attr: { 'aria-label': label, type: 'button' } })
		setIcon(el, icon)
		this.#cleanups.push(this.#menus.attach(el, spec))
		return el
	}

	/** Text colour or fill: a picker, its colour shown under the icon. */
	#colorButton(list: HTMLElement, key: 'color' | 'fill', label: string, icon: string) {
		const el = list.createEl('button', { cls: ['oxidian-format-item', 'clickable-icon'], attr: { 'aria-label': label, type: 'button' } })
		setIcon(el.createSpan(), icon)
		const swatch = el.createSpan({ cls: 'oxidian-format-color' })
		this.#cleanups.push(this.#menus.attach(el, { menu: () => pickerMenu(label, () => colorSections(this.target, key)), clear: () => this.setStyle({ [key]: undefined }) }))
		this.#buttons.push({
			el,
			update: (style) => {
				const value = style[key]
				el.toggleClass('is-active', !!value)
				swatch.style.setProperty('--oxidian-format-color', key === 'fill' ? (value ? fillCss(value) : 'transparent') : strokeCss(value))
			}
		})
	}

	/** The format painter: a click picks up the active cell's look for the next cells selected; a double-click keeps painting. */
	#painter(list: HTMLElement) {
		const el = this.#button(list, 'Paint format (double-click to keep painting)', 'paintbrush-vertical', { run: () => this.pickUp(false) })
		el.addEventListener('dblclick', () => this.pickUp(true))
		this.#buttons.push({ el, update: () => el.toggleClass('is-active', !!this.#painting) })
	}

	/** Borders, with the pen starting as the active cell's own border (so the picker shows what's there). */
	#bordersMenu(): Menu {
		const border = this.activeStyle()?.border
		const existing = border?.top ?? border?.right ?? border?.bottom ?? border?.left
		if (existing) this.#pen = { ...existing }
		const pen: BorderPen = { get: () => this.#pen, set: (side) => (this.#pen = side) }
		return pickerMenu('Borders', () => borderSections(this.target, pen))
	}

	/*
		──────────────────────────────
		   Reading the table
		──────────────────────────────
	*/

	/** The table being edited, as text, with the selection and the active cell; null when none is. */
	current(): { view: EditorView; cell: TableCell; table: TableText; bounds: CellBounds; active: CellAt } | null {
		const view = this.host.view()
		const cell = this.host.cell()
		if (!view || !cell) return null
		const table = tableTextOf(cell.table, view)
		if (!table) return null
		return { view, cell, table, bounds: selectionOf(cell), active: { row: cell.cell.row, col: cell.cell.col } }
	}

	/** A mark number's look in the editor's note (its rules). */
	styleOf(view: EditorView): (id: number) => TextStyle | undefined {
		const known = knownStyles(view.state)
		return (id) => known.get(id)
	}

	/** The active cell's content. */
	activeContent(): CellContent | null {
		const now = this.current()
		if (!now) return null
		const cell = now.table.cells[now.active.row]?.[now.active.col]
		return cell ? readCell(cell.text, this.styleOf(now.view)) : null
	}

	/** The active cell's look, as the pickers read it. */
	activeStyle(): (CellStyle & { highlight: boolean }) | null {
		const now = this.current()
		const content = this.activeContent()
		return now && content ? cellStyleOf(content, now.table.alignments[now.active.col] ?? null) : null
	}

	/** The active cell's number format code. */
	activeCode(): string | undefined {
		return this.activeContent()?.style.cell?.number
	}

	/** What the spreadsheet's pickers read and do. */
	readonly target: StyleTarget = {
		style: () => this.activeStyle() ?? {},
		format: () => {
			const code = this.activeCode()
			return code ? readFormatCode(code) : undefined
		},
		setStyle: (patch) => this.setStyle(patch),
		setBorders: (which, side) => this.setBorders(which, side),
		restyleBorders: (side) => this.edit((c) => restyleBordersOf(c, lookBorder(side))),
		setFormat: (format) => this.setFormat(format),
		setDecimals: (decimals) => this.edit((c) => withCellDecimals(c, () => decimals))
	}

	/*
		──────────────────────────────
		   Changing the cells
		──────────────────────────────
	*/

	/** Changes each selected cell's content, as one edit of the note with the rules it needs; then selects the cells again. */
	edit(change: (content: CellContent, at: CellAt) => void) {
		const now = this.current()
		if (!now) return
		const writer = new StyleWriter(now.view, true, this.host.ownSection)
		if (!writer.marks) {
			new Notice(needsStyles)
			return
		}
		const edits = restyleCells(now.table, now.bounds, change, this.styleOf(now.view), (style) => writer.markersFor(style))
		this.#apply(now, writer, edits)
	}

	#apply(now: NonNullable<ReturnType<TableStyleBar['current']>>, writer: StyleWriter, edits: TableEdit[]) {
		if (!edits.length) return
		edits.sort((a, b) => a.from - b.from)
		const { cell, bounds } = now
		const created = writer.allocator ? new Map(writer.allocator.created) : new Map<number, TextStyle>()
		now.view.dispatch({ changes: edits, effects: writer.effects(), userEvent: 'oxidian.table-style' })
		writer.finish()
		this.#drawAtOnce(now.view, cell, edits, created)
		const { table } = cell
		const multiple = bounds.minRow !== bounds.maxRow || bounds.minCol !== bounds.maxCol
		if (multiple && table.selectCells) table.selectCells(table.rows[bounds.minRow]?.[bounds.minCol], table.rows[bounds.maxRow]?.[bounds.maxCol])
		this.refresh()
	}

	/**
	 * Draws the rewritten cells' new looks on them now (see `drawLookOn`), from the edits' own text: Obsidian's
	 * table model still says where the cells were before the edit until it has taken it in.
	 */
	#drawAtOnce(view: EditorView, cell: TableCell, edits: readonly TableEdit[], created: ReadonlyMap<number, TextStyle>) {
		const known = this.styleOf(view)
		const styleOf = (id: number) => known(id) ?? created.get(id)
		for (const edit of edits) {
			const el = (cell.table.rows[edit.at.row]?.[edit.at.col] as { el?: HTMLTableCellElement } | undefined)?.el
			if (el) drawLookOn(el, readCell(edit.insert, styleOf).style.cell)
		}
	}

	/** Switches an emphasis (or underline) on for every selected cell, or off when the active cell has it. */
	toggle(key: ToggleKey) {
		const on = !this.activeStyle()?.[key]
		this.edit((c) => {
			if (key === 'underline') c.style = { ...c.style, underline: on ? 'underline' : undefined }
			else c[key] = on
		})
	}

	/** Sets style fields on the selection, as the spreadsheet's pickers do (undefined removes one). */
	setStyle(patch: Partial<CellStyle>) {
		const now = this.current()
		if (!now) return
		const columns = 'align' in patch && wholeColumns(now.table, now.bounds)
		if (columns && patch.align) alignColumns(now.cell, patch.align)
		this.edit(
			(c) => {
				for (const [key, value] of Object.entries(patch)) {
					if (key === 'bold' || key === 'italic' || key === 'strike') c[key] = !!value
					else if (key === 'underline') c.style = { ...c.style, underline: value ? 'underline' : undefined }
					else if (key === 'color') c.style = { ...c.style, color: value && value !== 'default' ? (value as string) : undefined }
					else if (key === 'fill') setLook(c, 'fill', value && value !== 'none' ? (value as string) : undefined)
					// (Whole columns line up in the table's alignment row instead: see `alignColumns`.)
					else if (key === 'align') setLook(c, 'align', columns ? undefined : (value as CellStyle['align']))
					else if (key === 'valign') setLook(c, 'valign', value === 'top' || value === 'middle' ? value : undefined)
				}
			}
		)
	}

	/** Borders on the selection, drawn with `side`. */
	setBorders(which: BorderChoice, side: BorderSide) {
		const now = this.current()
		if (!now) return
		this.edit((c, at) => bordersFor(c, at, now.bounds, which, lookBorder(side)))
	}

	/** A number format on the selection (undefined: none). */
	setFormat(format: NumberFormat | undefined) {
		const code = format ? numberFormatCode(format) : undefined
		this.edit((c) => setLook(c, 'number', code))
	}

	/** One decimal more or fewer on each selected number. */
	changeDecimals(delta: number) {
		this.edit((c) => withCellDecimals(c, (now) => now + delta))
	}

	/** Merges the selection, or unmerges the merges in it. */
	toggleMerge() {
		const now = this.current()
		if (!now) return
		const styleOf = this.styleOf(now.view)
		const refusal = hasMerge(now.table, now.bounds, styleOf) ? null : mergeRefusal(now.bounds)
		if (refusal) {
			new Notice(refusal)
			return
		}
		const writer = new StyleWriter(now.view, true, this.host.ownSection)
		if (!writer.marks) {
			new Notice(needsStyles)
			return
		}
		this.#apply(now, writer, mergeEdits(now.table, now.bounds, styleOf, (style) => writer.markersFor(style)))
	}

	/**
	 * Picks up the active cell's look for the next cells selected (a second click puts it down). It's painted
	 * once a selection is finished (the pointer let go, or a key let go after Shift+arrows), never while the
	 * editor is updating; leaving the table or Escape puts it down.
	 */
	pickUp(keep: boolean) {
		const now = this.current()
		const content = this.activeContent()
		if (!now || !content) return
		if (this.#painting && !keep) this.#stopPainting()
		else {
			this.#stopPainting()
			this.#painting = { content, keep, from: JSON.stringify(now.bounds) }
			const win = this.dom.ownerDocument.defaultView ?? window
			const settled = (event: Event) => {
				if (event instanceof KeyboardEvent && event.key === 'Escape') return this.#stopPainting()
				// (Shift+arrows: the selection is finished only once Shift is let go.)
				if (event instanceof KeyboardEvent && event.shiftKey && event.key !== 'Shift') return
				// (After the table has taken the click or key in: Obsidian moves its cell editor 10 ms after a click.)
				win.setTimeout(() => this.#paint(), 50)
			}
			win.addEventListener('pointerup', settled, true)
			win.addEventListener('keyup', settled, true)
			this.#stopListening = () => {
				win.removeEventListener('pointerup', settled, true)
				win.removeEventListener('keyup', settled, true)
			}
		}
		this.refresh()
	}

	/** Undoes `pickUp`'s listening. */
	#stopListening = () => {}

	/** Puts the picked-up look down. */
	#stopPainting() {
		const was = !!this.#painting
		this.#painting = null
		this.#stopListening()
		this.#stopListening = () => {}
		if (was) this.#buttons[0]?.el.removeClass('is-active')
	}

	/** Paints the picked-up look onto a new selection (once, unless it keeps painting). */
	#paint() {
		const now = this.current()
		const painting = this.#painting
		if (!painting) return
		if (!now) return this.#stopPainting()
		if (JSON.stringify(now.bounds) === painting.from) return
		const look = painting.content
		painting.from = JSON.stringify(now.bounds)
		if (!painting.keep) this.#stopPainting()
		this.edit((c) => {
			const merge = c.style.cell?.merge
			Object.assign(c, { bold: look.bold, italic: look.italic, strike: look.strike, highlight: look.highlight, style: structuredClone(look.style) })
			// (A look never brings or takes away a merge: that's the table's shape, not a look.)
			setLook(c, 'merge', merge)
		})
	}

	/** Shows the bar while a table cell is edited, each button showing the active cell's style. */
	refresh() {
		const now = this.current()
		this.dom.toggleClass('is-hidden', !now)
		this.dom.toggleClass('is-open', barOpen)
		if (!now) {
			if (this.#painting) this.#stopPainting()
			return
		}
		const style = this.activeStyle() ?? { highlight: false }
		const merged = hasMerge(now.table, now.bounds, this.styleOf(now.view))
		let anyActive = false
		for (const button of this.#buttons) {
			button.update?.(style, merged)
			anyActive ||= button.el.hasClass('is-active')
		}
		this.dom.toggleClass('has-active', !barOpen && this.host.showActive() && anyActive)
	}

	/** Takes the bar away. */
	destroy() {
		this.#stopPainting()
		for (const cleanup of this.#cleanups) cleanup()
		openBars.delete(this)
		this.dom.remove()
	}
}

const needsStyles = 'Styling table cells needs Oxidian’s text styles (Settings → Formatting).'

/**
 * A cell's number format with its decimals changed by `next`, from what it shows now, as a sheet's buttons
 * do (`withDecimals`: automatic becomes a number format, 0–10 decimals). Cells holding no number and having
 * no format are left as they are.
 */
export function withCellDecimals(c: CellContent, next: (now: number) => number) {
	const code = c.style.cell?.number
	const value = typedNumber(withoutMarkTags(c.inner))
	if (!code && value === null) return
	const shown: NumberFormat | undefined = code ? (readFormatCode(code) ?? { kind: 'custom', code }) : undefined
	setLook(c, 'number', numberFormatCode(withDecimals(shown, value, next)))
}

/**
 * Aligns whole columns through Obsidian's table model, as the table options' alignment does (it keeps its
 * model's alignments, which the next table edit writes back, and handles right-to-left text).
 */
function alignColumns(cell: TableCell, align: 'left' | 'center' | 'right') {
	const option = tableOptions.flat().find((o) => o.align === align)
	if (!option) return
	runTableOption(cell, option)
}

