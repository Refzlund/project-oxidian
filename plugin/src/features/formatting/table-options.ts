import type { Editor } from 'obsidian'

/*
	The table options (format-bar.ts): a bar of icons one row above the formatting button, shown while a
	table cell is being edited. Each acts on every selected row or column, or on the cell's own.

	→ They work through Obsidian's own table editor (the model behind a Live Preview table), calling the
	  same methods its right-click menu does, once per selected row or column: Obsidian keeps a table's
	  cells, alignments, widths and padding there, so editing the Markdown ourselves would fight it. Its
	  own commands (`editor:table-…`) only ever act on the one cell being edited.
	→ Each method writes the whole table to the note; during one option those writes are held back and
	  made once at the end, so an option is one edit (one undo), whatever it spans.
	→ GOTCHA: none of this is in Obsidian's typings (read from Obsidian 1.15.1's app bundle). Without a
	  method an option needs, the option is disabled rather than throwing.
*/

/** Obsidian's model of a Live Preview table (its internal table editor); only what the options use. */
export interface TableModel {
	/** Cells by row, the header row first. */
	rows: unknown[][]
	/** Per column: `left`, `center`, `right`, or null for none. */
	alignments: (string | null)[]
	tableEl?: HTMLElement | null
	/** Where the table's Markdown sits in the note. */
	start: number
	end: number
	editor: { cm: { dispatch(spec: { changes: { from: number; to: number; insert: string } }): void; focus(): void } }
	/** The selected cells' rectangle, or null when no cells are selected (just a cursor in one). */
	getSelectionBounds?(): Bounds | null
	selectCells?(anchor: unknown, head: unknown): void
	deselectCells?(): void
	/** At `at`, a new row, or (`copy`) a copy of the row there; `col` is the column to focus. */
	insertRow?(at: number, col: number, copy?: boolean): void
	removeRow?(at: number, col: number): void
	moveRow?(from: number, to: number, col: number): void
	insertColumn?(row: number, at: number, alignment: string | null, copy?: boolean): void
	removeColumn?(row: number, at: number): void
	moveColumn?(from: number, to: number, row: number): void
	/** `start`, `center` or `end`: start is left in left-to-right text. */
	setAlignment?(cols: number[], side: 'start' | 'center' | 'end'): void
	/** Writes the model to the note and focuses the cell at (row, col). */
	dispatchTable?(row?: number, col?: number): void
}

/** The cell Obsidian is editing in a Live Preview table (its internal `TableCellEditor`). */
export interface TableCell {
	table: TableModel
	cell: { row: number; col: number }
}

/** A rectangle of cells, inclusive. */
export interface Bounds {
	minRow: number
	maxRow: number
	minCol: number
	maxCol: number
}

/** The table cell being edited in a note's editor, or null when the cursor isn't in a table. */
export function tableCellOf(editor: Editor | undefined): TableCell | null {
	const component = (editor as unknown as { editorComponent?: { tableCell?: TableCell | null } } | undefined)?.editorComponent
	return component?.tableCell ?? null
}

/** What an option acts on: the selected cells, or the cell being edited when none are. */
export function selectionOf({ table, cell }: TableCell): Bounds {
	return table.getSelectionBounds?.() ?? { minRow: cell.row, maxRow: cell.row, minCol: cell.col, maxCol: cell.col }
}

/**
 * Where an option leaves the cursor, and the cells to select again (so a moved block can be moved
 * again); `removed` when it took the whole table away.
 */
type Outcome = { row: number; col: number; select?: Bounds } | 'removed'

/** One table option. */
export interface TableOption {
	id: string
	label: string
	icon: string
	/** For alignments: the alignment it sets, written for left-to-right text. */
	align?: 'left' | 'center' | 'right'
	/** The model's methods it calls. */
	needs: readonly (keyof TableModel)[]
	/** Whether it can act on this selection (moving the first column left can't). */
	allowed?: (table: TableModel, b: Bounds) => boolean
	run: (table: TableModel, b: Bounds) => Outcome
}

const count = (from: number, to: number) => to - from + 1
const repeat = (times: number, step: (i: number) => void) => {
	for (let i = 0; i < times; i++) step(i)
}
const shifted = (b: Bounds, rows: number, cols: number): Bounds => ({
	minRow: b.minRow + rows,
	maxRow: b.maxRow + rows,
	minCol: b.minCol + cols,
	maxCol: b.maxCol + cols
})

/** Deletes the table's Markdown: what deleting all its rows or columns comes to (as in Obsidian's own). */
function removeTable(table: TableModel): Outcome {
	table.editor.cm.dispatch({ changes: { from: table.start, to: table.end, insert: '' } })
	table.editor.cm.focus()
	return 'removed'
}

function alignOption(align: 'left' | 'center' | 'right', label: string, icon: string): TableOption {
	return {
		id: `align-${align}`,
		label,
		icon,
		align,
		needs: ['setAlignment'],
		run: (table, b) => {
			const side = align === 'left' ? 'start' : align === 'right' ? 'end' : 'center'
			const cols = Array.from({ length: count(b.minCol, b.maxCol) }, (_, i) => b.minCol + i)
			table.setAlignment!(cols, side)
			return { row: b.minRow, col: b.minCol, select: b }
		}
	}
}

/** The options in their groups (a separator between groups), in the bar's order. */
export const tableOptions: readonly (readonly TableOption[])[] = [
	[alignOption('left', 'Align left', 'align-left'), alignOption('center', 'Align centre', 'align-center'), alignOption('right', 'Align right', 'align-right')],
	[
		{
			id: 'row-before',
			label: 'Add row above',
			icon: 'panel-top-close',
			needs: ['insertRow'],
			run: (table, b) => {
				repeat(count(b.minRow, b.maxRow), () => table.insertRow!(b.minRow, b.minCol))
				return { row: b.minRow, col: b.minCol }
			}
		},
		{
			id: 'row-after',
			label: 'Add row below',
			icon: 'panel-bottom-close',
			needs: ['insertRow'],
			run: (table, b) => {
				repeat(count(b.minRow, b.maxRow), () => table.insertRow!(b.maxRow + 1, b.minCol))
				return { row: b.maxRow + 1, col: b.minCol }
			}
		},
		{
			id: 'row-up',
			label: 'Move row up',
			icon: 'arrow-up',
			needs: ['moveRow'],
			allowed: (_, b) => b.minRow > 0,
			// The row above goes below the selection.
			run: (table, b) => {
				table.moveRow!(b.minRow - 1, b.maxRow, b.minCol)
				return { row: b.minRow - 1, col: b.minCol, select: shifted(b, -1, 0) }
			}
		},
		{
			id: 'row-down',
			label: 'Move row down',
			icon: 'arrow-down',
			needs: ['moveRow'],
			allowed: (table, b) => b.maxRow < table.rows.length - 1,
			run: (table, b) => {
				table.moveRow!(b.maxRow + 1, b.minRow, b.minCol)
				return { row: b.minRow + 1, col: b.minCol, select: shifted(b, 1, 0) }
			}
		},
		{
			id: 'row-copy',
			label: 'Duplicate row',
			icon: 'copy',
			needs: ['insertRow', 'moveRow'],
			// Obsidian copies a row in place (the copy above it); each copy then goes after the earlier ones,
			// below the selection, so the copies keep their order.
			run: (table, b) => {
				const rows = count(b.minRow, b.maxRow)
				repeat(rows, (i) => {
					table.insertRow!(b.minRow + i, b.minCol, true)
					table.moveRow!(b.minRow + i, b.maxRow + 1 + i, b.minCol)
				})
				return { row: b.maxRow + 1, col: b.minCol, select: shifted(b, rows, 0) }
			}
		},
		{
			id: 'row-delete',
			label: 'Delete row',
			icon: 'trash-2',
			needs: ['removeRow'],
			run: (table, b) => {
				const rows = count(b.minRow, b.maxRow)
				if (rows >= table.rows.length) return removeTable(table)
				repeat(rows, () => table.removeRow!(b.minRow, b.minCol))
				return { row: Math.max(0, b.minRow - 1), col: b.minCol }
			}
		}
	],
	[
		{
			id: 'col-before',
			label: 'Add column before',
			icon: 'panel-left-close',
			needs: ['insertColumn'],
			run: (table, b) => {
				const alignment = table.alignments[b.minCol] ?? null
				repeat(count(b.minCol, b.maxCol), () => table.insertColumn!(b.minRow, b.minCol, alignment))
				return { row: b.minRow, col: b.minCol }
			}
		},
		{
			id: 'col-after',
			label: 'Add column after',
			icon: 'panel-right-close',
			needs: ['insertColumn'],
			run: (table, b) => {
				const alignment = table.alignments[b.maxCol] ?? null
				repeat(count(b.minCol, b.maxCol), () => table.insertColumn!(b.minRow, b.maxCol + 1, alignment))
				return { row: b.minRow, col: b.maxCol + 1 }
			}
		},
		{
			id: 'col-left',
			label: 'Move column left',
			icon: 'arrow-left',
			needs: ['moveColumn'],
			allowed: (_, b) => b.minCol > 0,
			run: (table, b) => {
				table.moveColumn!(b.minCol - 1, b.maxCol, b.minRow)
				return { row: b.minRow, col: b.minCol - 1, select: shifted(b, 0, -1) }
			}
		},
		{
			id: 'col-right',
			label: 'Move column right',
			icon: 'arrow-right',
			needs: ['moveColumn'],
			allowed: (table, b) => b.maxCol < table.alignments.length - 1,
			run: (table, b) => {
				table.moveColumn!(b.maxCol + 1, b.minCol, b.minRow)
				return { row: b.minRow, col: b.minCol + 1, select: shifted(b, 0, 1) }
			}
		},
		{
			id: 'col-copy',
			label: 'Duplicate column',
			icon: 'copy',
			needs: ['insertColumn', 'moveColumn'],
			// As with rows: each in-place copy goes after the earlier ones, right of the selection.
			run: (table, b) => {
				const cols = count(b.minCol, b.maxCol)
				repeat(cols, (i) => {
					const at = b.minCol + i
					table.insertColumn!(b.minRow, at, table.alignments[at] ?? null, true)
					table.moveColumn!(at, b.maxCol + 1 + i, b.minRow)
				})
				return { row: b.minRow, col: b.maxCol + 1, select: shifted(b, 0, cols) }
			}
		},
		{
			id: 'col-delete',
			label: 'Delete column',
			icon: 'trash-2',
			needs: ['removeColumn'],
			run: (table, b) => {
				const cols = count(b.minCol, b.maxCol)
				if (cols >= table.alignments.length) return removeTable(table)
				repeat(cols, () => table.removeColumn!(b.minRow, b.minCol))
				return { row: b.minRow, col: Math.max(0, b.minCol - 1) }
			}
		}
	]
]

/**
 * The alignment a column shows as, written for left-to-right text: Obsidian stores the side
 * (`left`/`right`), and its "Align left" sets the start side, which is the right in right-to-left text.
 */
function shownAlignment(table: TableModel, col: number): string | null {
	const stored = table.alignments[col] ?? null
	const el = table.tableEl
	const rtl = !!el && el.ownerDocument.defaultView?.getComputedStyle(el).direction === 'rtl'
	if (!rtl || stored === 'center') return stored
	return stored === 'left' ? 'right' : stored === 'right' ? 'left' : null
}

/** How an option shows for the selection. */
export interface TableOptionState {
	/** It can act here (not, say, moving the first column left). */
	available: boolean
	/** An alignment every selected column has. */
	active: boolean
}

const hasAll = (table: TableModel, option: TableOption) => typeof table.dispatchTable === 'function' && option.needs.every((m) => typeof table[m] === 'function')

export function tableOptionState(cell: TableCell, option: TableOption): TableOptionState {
	const { table } = cell
	const b = selectionOf(cell)
	let active = !!option.align
	for (let col = b.minCol; active && col <= b.maxCol; col++) active = shownAlignment(table, col) === option.align
	return {
		available: hasAll(table, option) && (option.allowed?.(table, b) ?? true),
		active
	}
}

/**
 * Runs an option on the selection (or the cell), as one edit: the model's own writes are held back,
 * then the table is written once, the cursor put back and a moved or copied selection selected again.
 */
export function runTableOption(cell: TableCell, option: TableOption) {
	const { table } = cell
	if (!tableOptionState(cell, option).available) return
	const b = selectionOf(cell)
	// (Obsidian's own "Delete selection" lets go of the cells first: they may be about to go.)
	table.deselectCells?.()

	// The model's methods call `this.dispatchTable`: an own property shadows its class's method.
	const own = Object.prototype.hasOwnProperty.call(table, 'dispatchTable')
	const write = table.dispatchTable!
	table.dispatchTable = () => {}
	let outcome: Outcome
	try {
		outcome = option.run(table, b)
	} finally {
		if (own) table.dispatchTable = write
		else delete table.dispatchTable
	}
	if (outcome === 'removed') return

	write.call(table, outcome.row, outcome.col)
	const select = outcome.select
	const multiple = select && (select.minRow !== select.maxRow || select.minCol !== select.maxCol)
	if (multiple && table.selectCells) table.selectCells(table.rows[select.minRow]?.[select.minCol], table.rows[select.maxRow]?.[select.maxCol])
}
