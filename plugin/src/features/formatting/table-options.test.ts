import { describe, expect, test } from 'bun:test'
import type { Editor } from 'obsidian'
import { runTableOption, selectionOf, tableCellOf, tableOptions, tableOptionState, type Bounds, type TableCell, type TableOption } from './table-options'

/** Moves an element, as Obsidian's helper does: out at `from`, back in at `to`. */
function move<T>(list: T[], from: number, to: number) {
	const [item] = list.splice(from, 1)
	list.splice(to, 0, item)
}

/**
 * A stand-in for Obsidian's table model whose methods do what Obsidian 1.15.1's do (read from its app
 * bundle), on cells that are plain strings: a new cell is `''`, a copied one keeps its text. Each write
 * of the table to the note is recorded, and deleting the table's Markdown too.
 */
class FakeTable {
	rows: string[][]
	alignments: (string | null)[]
	start = 10
	end = 50
	writes: [number | undefined, number | undefined][] = []
	removed: { from: number; to: number; insert: string }[] = []
	selection: Bounds | null = null
	selected: [unknown, unknown] | null = null
	editor = {
		cm: {
			dispatch: (spec: { changes: { from: number; to: number; insert: string } }) => this.removed.push(spec.changes),
			focus: () => {}
		}
	}

	constructor(rows: string[][], alignments?: (string | null)[]) {
		this.rows = rows
		this.alignments = alignments ?? rows[0].map(() => null)
	}

	getSelectionBounds() {
		return this.selection
	}
	selectCells(anchor: unknown, head: unknown) {
		this.selected = [anchor, head]
	}
	deselectCells() {
		this.selection = null
	}
	insertRow(at: number, col: number, copy?: boolean) {
		const source = copy ? this.rows[at] : null
		this.rows.splice(at, 0, this.alignments.map((_, c) => (source ? source[c] : '')))
		this.dispatchTable(copy ? at + 1 : at, col)
	}
	removeRow(at: number, col: number) {
		this.rows.splice(at, 1)
		this.dispatchTable(at - 1, col)
	}
	moveRow(from: number, to: number, col: number) {
		move(this.rows, from, to)
		this.dispatchTable(to, col)
	}
	insertColumn(row: number, at: number, alignment: string | null, copy?: boolean) {
		this.alignments.splice(at, 0, alignment)
		for (const r of this.rows) r.splice(at, 0, copy ? r[at] : '')
		this.dispatchTable(row, copy ? at + 1 : at)
	}
	removeColumn(row: number, at: number) {
		this.alignments.splice(at, 1)
		for (const r of this.rows) r.splice(at, 1)
		this.dispatchTable(row, at - 1)
	}
	moveColumn(from: number, to: number, row: number) {
		move(this.alignments, from, to)
		for (const r of this.rows) move(r, from, to)
		this.dispatchTable(row, to)
	}
	setAlignment(cols: number[], side: 'start' | 'center' | 'end') {
		for (const c of cols) this.alignments[c] = side === 'start' ? 'left' : side === 'end' ? 'right' : 'center'
		this.dispatchTable()
	}
	dispatchTable(row?: number, col?: number) {
		this.writes.push([row, col])
	}
}

/** A table whose cells name themselves: `r1c2` is row 1 (the first under the header), column 2. */
const grid = (rows: number, cols: number) => Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => `r${r}c${c}`))
const cellIn = (table: FakeTable, row = 1, col = 0): TableCell => ({ table: table as unknown as TableCell['table'], cell: { row, col } })
const select = (table: FakeTable, minRow: number, maxRow: number, minCol: number, maxCol: number) => (table.selection = { minRow, maxRow, minCol, maxCol })
const option = (id: string): TableOption => tableOptions.flat().find((o) => o.id === id)!
const column = (table: FakeTable, c: number) => table.rows.map((r) => r[c])

describe('acting on every selected row', () => {
	test('deleting two selected rows deletes both, as one edit', () => {
		const table = new FakeTable(grid(4, 2))
		select(table, 1, 2, 0, 1)
		runTableOption(cellIn(table), option('row-delete'))
		expect(table.rows.map((r) => r[0])).toEqual(['r0c0', 'r3c0'])
		expect(table.writes).toEqual([[0, 0]])
	})

	test('deleting every row deletes the table', () => {
		const table = new FakeTable(grid(3, 2))
		select(table, 0, 2, 0, 0)
		runTableOption(cellIn(table), option('row-delete'))
		expect(table.removed).toEqual([{ from: 10, to: 50, insert: '' }])
		expect(table.writes).toEqual([])
	})

	test('adding rows above or below adds one per selected row, next to the selection', () => {
		const above = new FakeTable(grid(4, 1))
		select(above, 1, 2, 0, 0)
		runTableOption(cellIn(above), option('row-before'))
		expect(above.rows.map((r) => r[0])).toEqual(['r0c0', '', '', 'r1c0', 'r2c0', 'r3c0'])

		const below = new FakeTable(grid(4, 1))
		select(below, 1, 2, 0, 0)
		runTableOption(cellIn(below), option('row-after'))
		expect(below.rows.map((r) => r[0])).toEqual(['r0c0', 'r1c0', 'r2c0', '', '', 'r3c0'])
	})

	test('duplicating rows puts the copies, in order, below the selection, and selects them', () => {
		const table = new FakeTable(grid(4, 2))
		select(table, 1, 2, 0, 1)
		runTableOption(cellIn(table), option('row-copy'))
		expect(table.rows.map((r) => r[0])).toEqual(['r0c0', 'r1c0', 'r2c0', 'r1c0', 'r2c0', 'r3c0'])
		expect(table.selected).toEqual([table.rows[3][0], table.rows[4][1]])
		expect(table.writes).toEqual([[3, 0]])
	})

	test('moving rows moves the block one step, keeping it selected', () => {
		const up = new FakeTable(grid(4, 1))
		select(up, 2, 3, 0, 0)
		runTableOption(cellIn(up), option('row-up'))
		expect(up.rows.map((r) => r[0])).toEqual(['r0c0', 'r2c0', 'r3c0', 'r1c0'])
		expect(up.selected).toEqual(['r2c0', 'r3c0'])

		const down = new FakeTable(grid(4, 1))
		select(down, 1, 2, 0, 0)
		runTableOption(cellIn(down), option('row-down'))
		expect(down.rows.map((r) => r[0])).toEqual(['r0c0', 'r3c0', 'r1c0', 'r2c0'])
		expect(down.selected).toEqual(['r1c0', 'r2c0'])
	})
})

describe('acting on every selected column', () => {
	test('deleting two selected columns deletes both, and their alignments', () => {
		const table = new FakeTable(grid(2, 4), ['left', 'center', 'right', null])
		select(table, 0, 1, 1, 2)
		runTableOption(cellIn(table), option('col-delete'))
		expect(table.rows[0]).toEqual(['r0c0', 'r0c3'])
		expect(table.alignments).toEqual(['left', null])
		expect(table.writes).toEqual([[0, 0]])
	})

	test('deleting every column deletes the table', () => {
		const table = new FakeTable(grid(2, 3))
		select(table, 1, 1, 0, 2)
		runTableOption(cellIn(table), option('col-delete'))
		expect(table.removed).toHaveLength(1)
	})

	test('duplicating columns puts the copies, in order, right of the selection, with their alignments', () => {
		const table = new FakeTable(grid(2, 3), ['left', 'right', null])
		select(table, 0, 1, 0, 1)
		runTableOption(cellIn(table), option('col-copy'))
		expect(table.rows[1]).toEqual(['r1c0', 'r1c1', 'r1c0', 'r1c1', 'r1c2'])
		expect(table.alignments).toEqual(['left', 'right', 'left', 'right', null])
		expect(table.selected).toEqual([table.rows[0][2], table.rows[1][3]])
	})

	test('adding columns adds one per selected column', () => {
		const table = new FakeTable(grid(2, 3))
		select(table, 0, 1, 1, 2)
		runTableOption(cellIn(table), option('col-after'))
		expect(table.rows[0]).toEqual(['r0c0', 'r0c1', 'r0c2', '', ''])
	})

	test('moving columns moves the block one step', () => {
		const table = new FakeTable(grid(2, 4))
		select(table, 0, 1, 1, 2)
		runTableOption(cellIn(table), option('col-right'))
		expect(table.rows[0]).toEqual(['r0c0', 'r0c3', 'r0c1', 'r0c2'])
		expect(table.selected).toEqual(['r0c1', 'r1c2'])
		select(table, 0, 1, 2, 3)
		runTableOption(cellIn(table), option('col-left'))
		expect(table.rows[0]).toEqual(['r0c0', 'r0c1', 'r0c2', 'r0c3'])
	})

	test('aligning sets every selected column, as one edit', () => {
		const table = new FakeTable(grid(2, 4))
		select(table, 0, 1, 1, 3)
		runTableOption(cellIn(table), option('align-right'))
		expect(table.alignments).toEqual([null, 'right', 'right', 'right'])
		expect(table.writes).toHaveLength(1)
	})
})

describe('without a selection', () => {
	test("an option acts on the edited cell's row or column", () => {
		const table = new FakeTable(grid(3, 3))
		runTableOption(cellIn(table, 2, 1), option('col-delete'))
		expect(table.rows[2]).toEqual(['r2c0', 'r2c2'])
		runTableOption(cellIn(table, 1, 0), option('row-delete'))
		expect(table.rows.map((r) => r[0])).toEqual(['r0c0', 'r2c0'])
	})

	test('the selection is the cell itself', () => {
		expect(selectionOf(cellIn(new FakeTable(grid(3, 3)), 2, 1))).toEqual({ minRow: 2, maxRow: 2, minCol: 1, maxCol: 1 })
	})
})

describe("the options' states", () => {
	test('moves are unavailable at the edges of the selection', () => {
		const table = new FakeTable(grid(4, 3))
		select(table, 0, 1, 1, 2)
		const unavailable = tableOptions.flat().filter((o) => !tableOptionState(cellIn(table), o).available)
		expect(unavailable.map((o) => o.id)).toEqual(['row-up', 'col-right'])
	})

	test('an alignment is active only when every selected column has it', () => {
		const table = new FakeTable(grid(2, 3), ['center', 'center', 'left'])
		select(table, 0, 1, 0, 1)
		expect(tableOptionState(cellIn(table), option('align-center')).active).toBe(true)
		select(table, 0, 1, 1, 2)
		expect(tableOptionState(cellIn(table), option('align-center')).active).toBe(false)
		expect(tableOptionState(cellIn(table), option('align-left')).active).toBe(false)
	})

	test("without the model's methods (an Obsidian that changed them), nothing is available or runs", () => {
		const table = { rows: [['a']], alignments: [null], start: 0, end: 1, editor: { cm: { dispatch() {}, focus() {} } } }
		const cell = { table, cell: { row: 0, col: 0 } } as unknown as TableCell
		expect(tableOptions.flat().every((o) => !tableOptionState(cell, o).available)).toBe(true)
		expect(() => runTableOption(cell, option('row-delete'))).not.toThrow()
	})
})

describe('one edit per option', () => {
	test("the model's own method comes back afterwards", () => {
		const table = new FakeTable(grid(3, 2))
		select(table, 1, 2, 0, 0)
		runTableOption(cellIn(table), option('row-after'))
		expect(Object.prototype.hasOwnProperty.call(table, 'dispatchTable')).toBe(false)
		table.dispatchTable(1, 1)
		expect(table.writes.at(-1)).toEqual([1, 1])
	})
})

describe('finding the table cell', () => {
	test("reads the cell from the editor's component, and null outside a table", () => {
		const cell = cellIn(new FakeTable(grid(2, 2)))
		expect(tableCellOf({ editorComponent: { tableCell: cell } } as unknown as Editor)).toBe(cell)
		expect(tableCellOf({ editorComponent: { tableCell: null } } as unknown as Editor)).toBeNull()
		expect(tableCellOf(undefined)).toBeNull()
	})
})
