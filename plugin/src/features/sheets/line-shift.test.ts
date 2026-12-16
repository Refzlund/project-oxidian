import { describe, expect, test } from 'bun:test'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellShift } from './line-shift'
import type { Spreadsheet } from './model'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'

/** Where row `row` (column A) went from `before` to `after`, or null when lost. */
const rowOf = (before: Spreadsheet, after: Spreadsheet, row: number) => cellShift(before, after, 's1')({ row, col: 0 })?.row ?? null

/** `count` rows of column A all holding `word`, from A1. */
const sameWord = (word: string, count: number): Spreadsheet => spreadsheetWith(Object.fromEntries(Array.from({ length: count }, (_, i) => [`A${i + 1}`, word])))

describe('where cells went when another version arrived', () => {
	test('every single-row move in a 10-row list: rows not moved stay, the moved one is followed', () => {
		const before = spreadsheetWith(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `item ${i}`])))
		const wrong: string[] = []
		for (let from = 0; from < 10; from++) {
			for (let to = 0; to < 10; to++) {
				if (to === from) continue
				const after = moveLines(before, 's1', 'row', from, 1, to)
				for (let row = 0; row < 10; row++) {
					const now = rowOf(before, after, row)
					const holds = now === null ? null : after.cells.find((cell) => cell.cell === `A${now + 1}`)?.input
					if (holds !== `item ${row}`) wrong.push(`${from}→${to}: row ${row} to ${now} (${holds})`)
				}
			}
		}
		expect(wrong).toEqual([])
	})

	test('rows alike in content: an insertion still moves the rows below it, and not those above', () => {
		const before = sameWord('x', 10)
		const after = insertLines(before, 's1', 'row', 5, 2)
		expect([rowOf(before, after, 3), rowOf(before, after, 7)]).toEqual([3, 9])
	})

	test('a row deleted is not read as a column moving, though a column now looks like its neighbour did', () => {
		// (After the deletion column B holds x and z, as column C did before: as many columns line up moved as not.)
		const before = spreadsheetWith({ B1: 'x', B2: 'y', B3: 'z', C1: 'x', C3: 'z' })
		const moved = cellShift(before, deleteLines(before, 's1', 'row', 1, 1), 's1')
		// (Columns B and C now share as much with B before: the tie goes to B staying B.)
		expect([moved({ row: 2, col: 2 }), moved({ row: 0, col: 1 })]).toEqual([{ row: 1, col: 2 }, { row: 0, col: 1 }])
	})

	test('a column inserted moves no row; the same values in other columns are another record', () => {
		const before = spreadsheetWith({ A1: 'x', B1: 'y', A2: 'y', B2: 'x', A3: 'z' })
		const inserted = insertLines(before, 's1', 'col', 0, 1)
		expect(cellShift(before, inserted, 's1')({ row: 1, col: 1 })).toEqual({ row: 1, col: 2 })
		// (Rows 1 and 2 hold x and y each, in swapped columns: swapping them is followed, not read as nothing.)
		const swapped = moveLines(before, 's1', 'row', 1, 1, 0)
		expect([rowOf(before, swapped, 0), rowOf(before, swapped, 1)]).toEqual([1, 0])
	})

	test('a column and a row inserted in one arrival: the cell follows both', () => {
		const before = spreadsheetWith(Object.fromEntries(['a', 'b', 'c', 'd', 'e'].flatMap((name, i) => [[`A${i + 1}`, name], [`B${i + 1}`, String(i)]])))
		const after = insertLines(insertLines(before, 's1', 'col', 0, 1), 's1', 'row', 1, 1)
		expect(cellShift(before, after, 's1')({ row: 3, col: 1 })).toEqual({ row: 4, col: 2 })
	})

	test("a row whose place another record took, with no telling where it went, is lost", () => {
		const before = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', A4: 'd', A5: 'e', A6: 'f' })
		// (Everything from row 2 on rewritten, and one of the new rows happens to hold what row 3 held.)
		const after = spreadsheetWith({ A1: 'a', A2: 'p', A3: 'q', A4: 'r', A5: 'c', A6: 's' })
		expect([rowOf(before, after, 0), rowOf(before, after, 2), rowOf(before, after, 4)]).toEqual([0, 4, null])
	})

	test('two records deleted and another inserted where they were: neither is taken for the new one', () => {
		const before = table([['a', '0'], ['b', '1'], ['c', '2'], ['d', '3']])
		const after = table([['a', '0'], ['x', '9'], ['d', '3']])
		expect([rowOf(before, after, 1), rowOf(before, after, 2)]).toEqual([null, null])
	})

	test('two records gone and one new record sharing a cell with both: neither is taken for it', () => {
		const before = table([['a', '0'], ['x', '1'], ['y', '1'], ['b', '0']])
		const after = table([['a', '0'], ['b', '0'], ['z', '1']])
		expect([rowOf(before, after, 1), rowOf(before, after, 2)]).toEqual([null, null])
	})

	test('a row changed where it stood, between rows that moved nowhere, stays', () => {
		const before = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c' })
		const after = spreadsheetWith({ A1: 'a', A2: 'B', A3: 'c' })
		expect(rowOf(before, after, 1)).toBe(1)
	})

	/*
		Several changes in one arrival (an offline device's session), and sorts with ties: wherever a cell is
		said to have gone must hold what it held (its record), or the cell is lost (null). Never another record.
	*/
	/** What the cell at `at` holds in `spreadsheet`, as typed. */
	const holds = (spreadsheet: Spreadsheet, at: { row: number; col: number }) => spreadsheet.cells.find((cell) => cell.cell === `${String.fromCharCode(65 + at.col)}${at.row + 1}`)?.input
	/** Rows of `[A, B]` as a spreadsheet. */
	const table = (rows: readonly (readonly string[])[]) => spreadsheetWith(Object.fromEntries(rows.flatMap((cells, r) => cells.map((input, c) => [`${String.fromCharCode(65 + c)}${r + 1}`, input]))))
	/** Sorts A1:B(n) by column A, descending, as the sort command does. */
	const sortedDescending = (spreadsheet: Spreadsheet, rows: number) => sortRange(spreadsheet, 's1', { start: { row: 0, col: 0 }, end: { row: rows - 1, col: 1 } }, [{ col: 0, descending: true }], false, (row, col) => holds(spreadsheet, { row, col }) ?? null)

	test('a sort with ties on repeated rows: the second c|1 lands on a c|1 row, never on another record', () => {
		const rows = ['b|0', 'a|0', 'b|0', 'c|1', 'b|0', 'c|1', 'a|0'].map((row) => row.split('|'))
		const before = table(rows)
		const after = sortedDescending(before, rows.length)
		const to = cellShift(before, after, 's1')({ row: 5, col: 1 })
		expect(to === null || (holds(after, { row: to.row, col: 0 }) === 'c' && holds(after, to) === '1')).toBe(true)
	})

	test('sorts with ties over many random lists: no row lands on another record', () => {
		let seed = 7
		const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
		const wrong: string[] = []
		for (let list = 0; list < 300; list++) {
			const rows = Array.from({ length: 3 + Math.floor(random() * 8) }, () => {
				const name = 'abc'[Math.floor(random() * 3)]
				return [name, String(Math.floor(random() * 2))]
			})
			const before = table(rows)
			const after = sortedDescending(before, rows.length)
			const moved = cellShift(before, after, 's1')
			rows.forEach((record, row) => {
				const to = moved({ row, col: 1 })
				if (to && (holds(after, { row: to.row, col: 0 }) !== record[0] || holds(after, to) !== record[1])) wrong.push(`${rows.join(' ')}: row ${row} → ${to.row}`)
			})
		}
		expect(wrong).toEqual([])
	})

	test('rows reordered and the record being typed in edited, in one arrival: followed, never another record', () => {
		const names = ['ann', 'bob', 'cat', 'dan', 'eve', 'fay']
		const permutations = (items: number[]): number[][] => (items.length <= 1 ? [items] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])))
		const before = table(names.map((name, i) => [name, String(10 + i)]))
		const wrong: string[] = []
		let lost = 0
		for (const order of permutations([0, 1, 2, 3, 4, 5])) {
			for (let mine = 0; mine < names.length; mine++) {
				// (Their arrival: the rows in `order`, and the name of the record being typed in changed.)
				const after = table(order.map((i) => [i === mine ? `${names[i]}!` : names[i], String(10 + i)]))
				const to = cellShift(before, after, 's1')({ row: mine, col: 1 })
				if (!to) lost++
				else if (holds(after, to) !== String(10 + mine)) wrong.push(`${order.join('')}, typing in ${mine}: → row ${to.row}`)
			}
		}
		// (Its price, unchanged, tells it apart: it is followed every time, not merely never misplaced.)
		expect([wrong, lost]).toEqual([[], 0])
	})

	test('a column inserted and a filled record inserted in one arrival: every cell follows its record or is lost', () => {
		const fruit = ['apple', 'banana', 'cherry', 'date', 'elder', 'fig', 'grape']
		const before = table(fruit.map((name, i) => [name, `${i + 1}.50`]))
		const wrong: string[] = []
		for (let col = 0; col <= 2; col++) {
			for (let row = 0; row <= fruit.length; row++) {
				const opened = insertLines(insertLines(before, 's1', 'col', col, 1), 's1', 'row', row, 1)
				const after = { ...opened, cells: [...opened.cells, { sheet: 's1', cell: `${String.fromCharCode(65 + (col === 0 ? 1 : 0))}${row + 1}`, input: 'date2' }, { sheet: 's1', cell: `${String.fromCharCode(65 + (col <= 1 ? 2 : 1))}${row + 1}`, input: '9.99' }] }
				const moved = cellShift(before, after, 's1')
				for (let r = 0; r < fruit.length; r++) {
					for (let c = 0; c < 2; c++) {
						const to = moved({ row: r, col: c })
						if (to && holds(after, to) !== holds(before, { row: r, col: c })) wrong.push(`col ${col} row ${row}: ${r},${c} → ${to.row},${to.col}`)
					}
				}
			}
		}
		expect(wrong).toEqual([])
	})

	test('the empty row under a list and the empty column right of it follow the list when a row or column is inserted above', () => {
		const before = table([['Name', 'Age'], ['ann', '30'], ['bob', '40']])
		const rowAbove = insertLines(before, 's1', 'row', 1, 1)
		expect(cellShift(before, rowAbove, 's1')({ row: 3, col: 0 })).toEqual({ row: 4, col: 0 })
		const colLeft = insertLines(before, 's1', 'col', 0, 1)
		expect(cellShift(before, colLeft, 's1')({ row: 1, col: 2 })).toEqual({ row: 1, col: 3 })
	})

	test('a cell far down costs nothing for the empty rows above it', () => {
		const before = spreadsheetWith({ A1: 'x', B2: 'y', A1048576: 'far' })
		const after = { ...before, cells: before.cells.map((cell) => (cell.cell === 'B2' ? { ...cell, input: 'z' } : cell)) }
		const started = performance.now()
		for (let i = 0; i < 20; i++) cellShift(before, after, 's1')({ row: 1048575, col: 0 })
		expect((performance.now() - started) / 20).toBeLessThan(5)
	})
})
