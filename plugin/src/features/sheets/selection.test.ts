import { describe, expect, test } from 'bun:test'
import { formatRange, parseCell, parseRange, type CellRange } from './address'
import { addCell, advance, end, extend, extendTo, home, move, page, selectAll, selectCell, selectColumns, selectLines, selectRows, type GridInfo, type Selection } from './selection'

/** A 20×10 grid with the given filled cells, merges and hidden rows/columns. */
function grid(options: { filled?: string[]; merges?: string[]; hiddenRows?: number[]; hiddenCols?: number[]; rows?: number; cols?: number } = {}): GridInfo {
	const filled = new Set((options.filled ?? []).map((a) => {
		const p = parseCell(a)!
		return `${p.row},${p.col}`
	}))
	const merges = (options.merges ?? []).map((m) => parseRange(m)!)
	let used = null as CellRange | null
	for (const key of filled) {
		const [row, col] = key.split(',').map(Number)
		used = { start: { row: 0, col: 0 }, end: { row: Math.max(used?.end.row ?? 0, row), col: Math.max(used?.end.col ?? 0, col) } }
	}
	return {
		rows: options.rows ?? 20,
		cols: options.cols ?? 10,
		isEmpty: (row, col) => !filled.has(`${row},${col}`),
		isRowHidden: (row) => options.hiddenRows?.includes(row) ?? false,
		isColHidden: (col) => options.hiddenCols?.includes(col) ?? false,
		mergeAt: (row, col) => merges.find((m) => row >= m.start.row && row <= m.end.row && col >= m.start.col && col <= m.end.col) ?? null,
		used,
		pageRows: 5
	}
}

const at = (address: string) => {
	const p = parseCell(address)!
	return { row: p.row, col: p.col }
}
const shown = (s: Selection) => ({ ranges: s.ranges.map(formatRange), active: formatRange({ start: s.active, end: s.active }) })

describe('moving with arrows', () => {
	test('one cell at a time, stopping at the edges', () => {
		const g = grid()
		let s = selectCell(at('A1'), g)
		s = move(s, 'up', g)
		expect(shown(s).active).toBe('A1')
		s = move(s, 'right', g)
		s = move(s, 'down', g)
		expect(shown(s)).toEqual({ ranges: ['B2'], active: 'B2' })
	})

	test('hidden rows and columns are stepped over', () => {
		const g = grid({ hiddenRows: [1, 2], hiddenCols: [1] })
		let s = selectCell(at('A1'), g)
		s = move(s, 'down', g)
		expect(shown(s).active).toBe('A4')
		s = move(s, 'right', g)
		expect(shown(s).active).toBe('C4')
	})

	test('into a merge lands on its top-left cell and selects it whole; out of it leaves from its far side', () => {
		const g = grid({ merges: ['B2:C3'] })
		let s = selectCell(at('A2'), g)
		s = move(s, 'right', g)
		expect(shown(s)).toEqual({ ranges: ['B2:C3'], active: 'B2' })
		s = move(s, 'right', g)
		expect(shown(s).active).toBe('D2')
		s = selectCell(at('B2'), g)
		s = move(s, 'down', g)
		expect(shown(s).active).toBe('B4')
	})
})

describe('Ctrl/Cmd+arrow: to the edge of the data', () => {
	const g = grid({ filled: ['A1', 'A2', 'A3', 'A6', 'A7'] })

	test('from a filled cell with a filled neighbour, to the end of the run', () => {
		expect(shown(move(selectCell(at('A1'), g), 'down', g, true)).active).toBe('A3')
	})

	test('from the end of a run, to the next filled cell', () => {
		expect(shown(move(selectCell(at('A3'), g), 'down', g, true)).active).toBe('A6')
	})

	test('past the last filled cell, to the edge of the grid', () => {
		expect(shown(move(selectCell(at('A7'), g), 'down', g, true)).active).toBe('A20')
		expect(shown(move(selectCell(at('A1'), g), 'right', g, true)).active).toBe('J1')
	})

	test('from an empty cell, to the next filled one', () => {
		expect(shown(move(selectCell(at('A5'), g), 'up', g, true)).active).toBe('A3')
	})
})

describe('Shift+arrows extend from the active cell', () => {
	test('the range grows and shrinks, the active cell stays', () => {
		const g = grid()
		let s = selectCell(at('B2'), g)
		s = extend(s, 'down', g)
		s = extend(s, 'right', g)
		expect(shown(s)).toEqual({ ranges: ['B2:C3'], active: 'B2' })
		s = extend(s, 'up', g)
		expect(shown(s)).toEqual({ ranges: ['B2:C2'], active: 'B2' })
		s = extend(s, 'up', g)
		expect(shown(s)).toEqual({ ranges: ['B1:C2'], active: 'B2' })
	})

	test('a range a merge made taller keeps growing past it', () => {
		const g = grid({ merges: ['B2:B4'] })
		let s = selectCell(at('A1'), g)
		s = extend(s, 'right', g)
		s = extend(s, 'down', g)
		expect(shown(s).ranges).toEqual(['A1:B4'])
		s = extend(s, 'down', g)
		expect(shown(s).ranges).toEqual(['A1:B5'])
	})

	test('Ctrl+Shift+arrow extends to the edge of the data', () => {
		const g = grid({ filled: ['A1', 'A2', 'A3'] })
		expect(shown(extend(selectCell(at('A1'), g), 'down', g, true)).ranges).toEqual(['A1:A3'])
	})

	test('Shift+click and Ctrl+click', () => {
		const g = grid()
		let s = extendTo(selectCell(at('B2'), g), at('D5'), g)
		expect(shown(s).ranges).toEqual(['B2:D5'])
		s = addCell(s, at('F1'), g)
		expect(shown(s)).toEqual({ ranges: ['B2:D5', 'F1'], active: 'F1' })
	})
})

describe('Home, End, Page Up and Down', () => {
	const g = grid({ filled: ['A1', 'D8'] })

	test('Home goes to column A, Ctrl+Home to A1', () => {
		expect(shown(home(selectCell(at('C5'), g), g, false)).active).toBe('A5')
		expect(shown(home(selectCell(at('C5'), g), g, true)).active).toBe('A1')
	})

	test('End goes to the last column with data, Ctrl+End to the last cell with data', () => {
		expect(shown(end(selectCell(at('A2'), g), g, false)).active).toBe('D2')
		expect(shown(end(selectCell(at('A2'), g), g, true)).active).toBe('D8')
	})

	test('Page Down moves a screen of rows, Shift+Page Down extends', () => {
		expect(shown(page(selectCell(at('B2'), g), true, g)).active).toBe('B7')
		expect(shown(page(selectCell(at('B2'), g), true, g, true)).ranges).toEqual(['B2:B7'])
		expect(shown(page(selectCell(at('B2'), g), false, g)).active).toBe('B1')
	})
})

describe('Tab and Enter', () => {
	test('Enter after a run of Tabs goes back to the column the run started in', () => {
		const g = grid()
		let s = selectCell(at('B2'), g)
		s = advance(s, 'tab', g)
		s = advance(s, 'tab', g)
		expect(shown(s).active).toBe('D2')
		s = advance(s, 'enter', g)
		expect(shown(s).active).toBe('B3')
		s = advance(s, 'enter', g)
		expect(shown(s).active).toBe('B4')
		expect(shown(advance(s, 'shift-enter', g)).active).toBe('B3')
	})

	test('inside a selection, Tab goes along rows and Enter down columns, wrapping, and the selection stays', () => {
		const g = grid()
		let s = extendTo(selectCell(at('A1'), g), at('B2'), g)
		const order: string[] = []
		for (let i = 0; i < 4; i++) {
			s = advance(s, 'tab', g)
			order.push(shown(s).active)
		}
		expect(order).toEqual(['B1', 'A2', 'B2', 'A1'])
		expect(shown(s).ranges).toEqual(['A1:B2'])
		s = advance(s, 'enter', g)
		expect(shown(s).active).toBe('A2')
		s = advance(s, 'shift-enter', g)
		expect(shown(s).active).toBe('A1')
		s = advance(s, 'shift-tab', g)
		expect(shown(s).active).toBe('B2')
	})

	test('cells covered by a merge are passed over', () => {
		const g = grid({ merges: ['B1:B2'] })
		let s = extendTo(selectCell(at('A1'), g), at('C2'), g)
		const order: string[] = []
		for (let i = 0; i < 5; i++) {
			s = advance(s, 'tab', g)
			order.push(shown(s).active)
		}
		expect(order).toEqual(['B1', 'C1', 'A2', 'C2', 'A1'])
	})
})

describe('whole rows, columns and the sheet', () => {
	const g = grid()

	test('Shift+Space selects rows, Ctrl+Space columns, Ctrl+A everything', () => {
		const s = extendTo(selectCell(at('B2'), g), at('C3'), g)
		expect(shown(selectRows(s, g)).ranges).toEqual(['A2:J3'])
		expect(shown(selectColumns(s, g)).ranges).toEqual(['B1:C20'])
		expect(shown(selectAll(s, g))).toEqual({ ranges: ['A1:J20'], active: 'B2' })
	})

	test('headers select lines, Ctrl adds more', () => {
		const s = selectLines(selectCell(at('A1'), g), 'col', 2, 3, g)
		expect(shown(s)).toEqual({ ranges: ['C1:D20'], active: 'C1' })
		expect(shown(selectLines(s, 'row', 4, 4, g, true)).ranges).toEqual(['C1:D20', 'A5:J5'])
	})
})
