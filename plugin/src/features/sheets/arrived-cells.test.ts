import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { arrivedCells, changedCells, changesNotMadeNotice, leftAsItIsNotice, leftAsTheyAre, readsApartNotice, sameBesidesCells, takenAwayNotice, threadsChanged, typedCells, typedChanged, withArrivedCells } from './arrived-cells'
import { setEmphasis } from './emphasis'
import { spreadsheetWith } from './engine/workbook-fixture'
import { serializeSheet } from './format'
import type { CellData, Spreadsheet } from './model'

/*
	What keeps undo working past another device's change: which cells it changed (`arrivedCells`), and an
	undo step with those cells brought up to date (`withArrivedCells`).
*/

/** `spreadsheet` with its cells replaced. */
const withCells = (spreadsheet: Spreadsheet, cells: CellData[]): Spreadsheet => ({ ...spreadsheet, cells })

describe('the cells another device changed (arrivedCells)', () => {
	test('changed, added and emptied cells, each with its new line (null: gone)', () => {
		const before = spreadsheetWith({ A1: '1', A2: '2', A3: '3' })
		const after = spreadsheetWith({ A1: '1', A2: 'two', A4: '4' })
		expect(arrivedCells(before, after)).toEqual(
			new Map<string, CellData | null>([
				['s1!A2', { sheet: 's1', cell: 'A2', input: 'two' }],
				['s1!A4', { sheet: 's1', cell: 'A4', input: '4' }],
				['s1!A3', null]
			])
		)
	})

	test('the same cell built in another key order, or one that says nothing, is no change', () => {
		const before = withCells(spreadsheetWith({}), [{ sheet: 's1', cell: 'A1', input: '1', style: { bold: true, italic: true } }, { sheet: 's1', cell: 'B1', input: '' }])
		const after = withCells(spreadsheetWith({}), [{ style: { italic: true, bold: true }, input: '1', cell: 'A1', sheet: 's1' }])
		expect(arrivedCells(before, after)?.size).toBe(0)
	})

	test('anything besides cells changed: null', () => {
		const before = spreadsheetWith({ A1: '1' })
		expect(arrivedCells(before, { ...before, sheets: [{ ...before.sheets[0], name: 'Renamed' }] })).toBeNull()
		expect(arrivedCells(before, { ...before, names: [{ name: 'Total', range: "'Sheet 1'!A1" }] })).toBeNull()
	})
})

describe('what is the same besides cells (sameBesidesCells): as 0.8.0 compared it, whatever the difference', () => {
	/** 0.8.0's own comparison, word for word (`arrivedCells` at 71b8964a). */
	const sameIn080 = (before: Spreadsheet, after: Spreadsheet) => serializeSheet({ ...before, cells: [] }) === serializeSheet({ ...after, cells: [] })
	const start = spreadsheetWith({ A1: '1' })
	/** The start, its tab with `parts` as well. */
	const tab = (parts: object): Spreadsheet => ({ ...start, sheets: [{ ...start.sheets[0], ...parts }] })
	const filter = { range: 'A1:C5' }

	test('the same: cells apart, and the keys of a tab in another order', () => {
		for (const other of [withCells(start, []), { ...start, sheets: start.sheets.map(({ order, name, sheet }) => ({ order, name, sheet })) }]) expect([sameBesidesCells(start, other), sameIn080(start, other)]).toEqual([true, true])
	})

	test.each<[string, Spreadsheet, Spreadsheet]>([
		['a filter with no choice in it, and one without the part', tab({ filter: { ...filter, columns: {} } }), tab({ filter })],
		['no width in the widths, and no widths', tab({ cols: {} }), start],
		['no height in the heights, and no heights', tab({ rows: {} }), start],
		['a filter, and none', tab({ filter: { ...filter, columns: {} } }), start],
		['a filter with one choice, and with none', tab({ filter: { ...filter, columns: { '0': { hidden: ['a'] } } } }), tab({ filter: { ...filter, columns: {} } })],
		['a filter with one choice, and without the part', tab({ filter: { ...filter, columns: { '0': { hidden: ['a'] } } } }), tab({ filter })],
		['a filter whose one choice hides nothing, and with none', tab({ filter: { ...filter, columns: { '0': {} } } }), tab({ filter: { ...filter, columns: {} } })],
		['a filter over another range', tab({ filter: { ...filter, columns: {} } }), tab({ filter: { range: 'A1:C6', columns: {} } })],
		['a width, and none', tab({ cols: { '1': 90 } }), start],
		['a width, and another', tab({ cols: { '1': 90 } }), tab({ cols: { '1': 91 } })],
		['a width more', tab({ cols: { '1': 90 } }), tab({ cols: { '1': 90, '2': 90 } })],
		['a height of its own, and none', tab({ rows: { '3': 60 } }), start],
		['a height, and an empty part', tab({ rows: { '3': 60 } }), tab({ rows: {} })],
		['an empty list of hidden rows, and none', tab({ hiddenRows: [] }), start],
		['an empty part this version does not know, and none', tab({ theme: {} }), start],
		['the same parts written in another order', tab({ filter: { range: 'A1:C5', by: 1, columns: {} } }), tab({ filter: { by: 1, range: 'A1:C5', columns: {} } })],
		['a filter that is no filter, and none', tab({ filter: 'x' }), start]
	])('not the same, as in 0.8.0: %s', (_what, one, other) => {
		expect([sameBesidesCells(one, other), sameBesidesCells(other, one), sameIn080(one, other)]).toEqual([false, false, false])
	})

	test('a width set and taken away again: two changes, each one', () => {
		const wide = tab({ cols: { '1': 90 } })
		expect([sameBesidesCells(start, wide), sameBesidesCells(wide, tab({ cols: {} })), sameBesidesCells(wide, start)]).toEqual([false, false, false])
	})
})

describe('what was typed in a cell that arrived (typedChanged, typedCells)', () => {
	test('emphasis written into the input is a look, never typing: bold, italic, strikethrough, highlight, on or off, in any form', () => {
		for (const [before, after] of [
			['=B2*10', '**=B2*10**'],
			['**=B2*10**', '=B2*10'],
			['=B2*10', '*=B2*10*'],
			['=B2*10', '_=B2*10_'],
			['=B2*10', '~~**=B2*10**~~'],
			['7', '==7=='],
			['**7**', '__7__'],
			[undefined, ''],
			['', undefined]
		] as const)
			expect([before, after, typedChanged(before, after)]).toEqual([before, after, false])
	})

	test('a formula or value changed inside its emphasis, or put in or taken out, was typed', () => {
		for (const [before, after] of [
			['=B2*10', '=B3*10'],
			['**=B2*10**', '**=B3*10**'],
			['**=B2*10**', '*=B3*10*'],
			[undefined, '**d**'],
			['**d**', undefined],
			['*', '**']
		] as const)
			expect([before, after, typedChanged(before, after)]).toEqual([before, after, true])
	})

	test('the cells whose input arrived typed: Ctrl+B on a formula (setEmphasis) and a style alone are not', () => {
		const before = spreadsheetWith({ A1: '=B1*10', A2: '=B2*10', A3: 'c', A4: '=B4' })
		const bolded = setEmphasis(before, 's1', [parseRange('A1')!], 'bold', true)
		expect(bolded.cells.find((cell) => cell.cell === 'A1')?.input).toBe('**=B1*10**')
		const styled = withCells(bolded, bolded.cells.map((cell) => (cell.cell === 'A3' ? { ...cell, style: { italic: true } } : cell)))
		const after = withCells(styled, styled.cells.map((cell) => (cell.cell === 'A2' ? { ...cell, input: '=B3*10' } : cell)).filter((cell) => cell.cell !== 'A4'))
		expect([...typedCells(before, arrivedCells(before, after)!)]).toEqual(['s1!A2', 's1!A4'])
	})
})

describe('an undo step brought up to date (withArrivedCells)', () => {
	test("their cells replace the step's, in place; gone cells are dropped; the rest is the step's own", () => {
		const step = spreadsheetWith({ A1: 'old', A2: 'mine', A3: 'x' })
		const arrived = new Map<string, CellData | null>([
			['s1!A1', { sheet: 's1', cell: 'A1', input: 'theirs' }],
			['s1!A3', null],
			['s1!B9', { sheet: 's1', cell: 'B9', input: 'new' }]
		])
		expect(withArrivedCells(step, arrived, step).cells).toEqual([
			{ sheet: 's1', cell: 'A1', input: 'theirs' },
			{ sheet: 's1', cell: 'A2', input: 'mine' },
			{ sheet: 's1', cell: 'B9', input: 'new' }
		])
		expect(withArrivedCells(step, new Map(), step)).toBe(step)
	})

	test('cells typed elsewhere on a tab added after the step bring that tab back with them', () => {
		const step = spreadsheetWith({ A1: '1' })
		const current = spreadsheetWith({ A1: '1', 'Added!A1': 'theirs' }, ['Added'])
		const arrived = new Map<string, CellData | null>([['s2!A1', { sheet: 's2', cell: 'A1', input: 'theirs' }]])
		const back = withArrivedCells(step, arrived, current)
		expect(back.sheets.map((s) => s.name)).toEqual(['Sheet 1', 'Added'])
		expect(back.cells).toContainEqual({ sheet: 's2', cell: 'A1', input: 'theirs' })
	})
})

describe('the comment threads another device moved (threadsChanged)', () => {
	/** A cell on Sheet 1 at B2 with these fields. */
	const b2 = (fields: Partial<CellData> = {}): CellData => ({ sheet: 's1', cell: 'B2', ...fields })

	test('the threads a change moved: put on, taken off, to another cell or another spot; each with whether it is on a cell after', () => {
		const before = withCells(spreadsheetWith({}), [b2({ comments: [{ thread: 'off' }, { thread: 'moves' }, { thread: 'pin' }, { thread: 'same' }] })])
		const after = withCells(spreadsheetWith({}), [
			b2({ comments: [{ thread: 'pin', x: ['left', 3] }, { thread: 'same' }] }),
			{ sheet: 's1', cell: 'C3', comments: [{ thread: 'moves' }, { thread: 'new' }] }
		])
		expect(threadsChanged(before, after)).toEqual(
			new Map([
				['off', false],
				['moves', true],
				['pin', true],
				['new', true]
			])
		)
	})

	test('one gone with its cell, cleared or another cell’s content there now, isn’t taken off; one gone from a cell that says the same is, and from one that held nothing else', () => {
		const before = withCells(spreadsheetWith({}), [b2({ input: 'x', style: { bold: true }, comments: [{ thread: 't' }] })])
		const off = (after: CellData[], from = before) => threadsChanged(from, withCells(before, after)).get('t')
		expect([off([]), off([b2({ input: 'y' })]), off([b2({ input: 'x' })])]).toEqual([true, true, true])
		expect([off([b2({ style: { bold: true }, input: 'x' })]), off([], withCells(before, [b2({ comments: [{ thread: 't' }] })]))]).toEqual([false, false])
	})
})

describe("cells an undo or redo leaves as they are (changedCells, leftAsTheyAre, leftAsItIsNotice)", () => {
	test("the cells a change changed, each as it left them: those whose content differs, added and emptied too", () => {
		const before = spreadsheetWith({ A1: "x", A2: "same", A3: "gone" })
		const after = spreadsheetWith({ A1: "y", A2: "same", B1: "new" })
		expect(changedCells(before, after)).toEqual(
			new Map<string, CellData | null>([
				["s1!A1", { sheet: "s1", cell: "A1", input: "y" }],
				["s1!B1", { sheet: "s1", cell: "B1", input: "new" }],
				["s1!A3", null]
			])
		)
	})

	test("left as it is: a cell the step touched, would change, and is put in as it is now; never one put in otherwise, or untouched", () => {
		const step = spreadsheetWith({ A1: "old", A2: "old", A3: "old", A4: "old" })
		const current = spreadsheetWith({ A1: "hers", A2: "hers", A3: "hers", A4: "old" })
		const after = spreadsheetWith({ A1: "hers", A2: "old", A3: "hers", A4: "old" })
		// (A1 left as it is. A2 put in otherwise than shown. A3 never touched by the step. A4 the step wouldn't change.)
		expect(leftAsTheyAre(["s1!A1", "s1!A2", "s1!A3", "s1!A4"], new Set(["s1!A1", "s1!A2", "s1!A4"]), step, current, after)).toEqual(["s1!A1"])
	})

	test("what the person is told: the approved sentences, one cell or several", () => {
		expect(leftAsItIsNotice(true, ["Sheet 1!B2"])).toBe("Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.")
		expect(leftAsItIsNotice(false, ["Sheet 1!B2"])).toBe("Your redo left Sheet 1!B2 as it is: it was changed elsewhere after the change was undone.")
		expect(leftAsItIsNotice(true, ["Sheet 1!B2", "Sheet 1!C3"])).toBe("Your undo left 2 cells as they are: they were changed elsewhere after the change was made: Sheet 1!B2; Sheet 1!C3.")
		expect(leftAsItIsNotice(false, ["Sheet 1!B2", "Sheet 1!C3"])).toBe("Your redo left 2 cells as they are: they were changed elsewhere after the change was undone: Sheet 1!B2; Sheet 1!C3.")
	})
})

describe('many cells in one notice: five named, then a count', () => {
	/** B2 and the cells below it, as a notice names them. */
	const column = (count: number) => Array.from({ length: count }, (_, i) => `Sheet 1!B${i + 2}`)
	const five = 'Sheet 1!B2; Sheet 1!B3; Sheet 1!B4; Sheet 1!B5; Sheet 1!B6'

	test('the sentence the coordinator approved, word for word: 100 cells left as they are', () => {
		expect(leftAsItIsNotice(true, column(100))).toBe(`Your undo left 100 cells as they are: they were changed elsewhere after the change was made: ${five}; and 95 other cells.`)
	})

	test('five are each named, a sixth is one other cell', () => {
		expect(leftAsItIsNotice(true, column(5))).toBe(`Your undo left 5 cells as they are: they were changed elsewhere after the change was made: ${five}.`)
		expect(leftAsItIsNotice(true, column(6))).toBe(`Your undo left 6 cells as they are: they were changed elsewhere after the change was made: ${five}; and 1 other cell.`)
	})

	test('the same for a redo, for "didn\'t give back" and for "didn\'t make its change"', () => {
		expect(leftAsItIsNotice(false, column(7))).toBe(`Your redo left 7 cells as they are: they were changed elsewhere after the change was undone: ${five}; and 2 other cells.`)
		expect(changesNotMadeNotice(true, column(7))).toBe(`Your undo didn't give back what 7 cells held before the change: they were changed elsewhere after the change was made: ${five}; and 2 other cells.`)
		expect(changesNotMadeNotice(false, column(7))).toBe(`Your redo didn't make its change to 7 cells: they were changed elsewhere after the change was undone: ${five}; and 2 other cells.`)
	})

	test('the same for an undo or redo not made: five values, or five formulas, each quoted, then a count', () => {
		/** `count` cells down column A from A4, each holding `value`. */
		const holding = (value: string, count: number) => Array.from({ length: count }, (_, i) => ({ value, at: `Sheet 1!A${i + 4}` }))
		const [xs, sums] = ['x', '=SUM(B2:B3)'].map((value) => holding(value, 5).map(({ at }) => `${value} at ${at}`).join('; '))
		expect(takenAwayNotice(true, holding('x', 100))).toBe(`your undo wasn't made: it would take away 100 values put in these cells after the change was made: ${xs}; and 95 other values.`)
		expect(takenAwayNotice(false, holding('x', 6))).toBe(`your redo wasn't made: it would take away 6 values put in these cells after the change was undone: ${xs}; and 1 other value.`)
		expect(takenAwayNotice(true, holding('x', 5))).toBe(`your undo wasn't made: it would take away 5 values put in these cells after the change was made: ${xs}.`)
		const reads = (count: number) => `it would move or take away cells ${count} formulas read, and the formulas can't be rewritten to keep reading them as they do now`
		expect(readsApartNotice(true, holding('=SUM(B2:B3)', 100))).toBe(`your undo wasn't made: ${reads(100)}: ${sums}; and 95 other formulas.`)
		expect(readsApartNotice(false, holding('=SUM(B2:B3)', 6))).toBe(`your redo wasn't made: ${reads(6)}: ${sums}; and 1 other formula.`)
		expect(readsApartNotice(true, holding('=SUM(B2:B3)', 5))).toBe(`your undo wasn't made: ${reads(5)}: ${sums}.`)
		// (Not taller than the window: an ordinary notice is 300 pixels wide and can't scroll, `sheet-notice.test.ts`.)
		expect(Math.max(takenAwayNotice(true, holding('x', 700)).length, readsApartNotice(true, holding('=SUM(B2:B3)', 700)).length)).toBeLessThan(400)
	})
})

describe("what a command's undo or redo is told of cells it couldn't change as it would (changesNotMadeNotice)", () => {
	test("the sentences the coordinator approved, word for word, one cell or several", () => {
		expect(changesNotMadeNotice(true, ["Sheet 1!C2"])).toBe("Your undo didn't give back what Sheet 1!C2 held before the change: it was changed elsewhere after the change was made.")
		expect(changesNotMadeNotice(true, ["Sheet 1!C2", "Sheet 1!C4"])).toBe("Your undo didn't give back what 2 cells held before the change: they were changed elsewhere after the change was made: Sheet 1!C2; Sheet 1!C4.")
		expect(changesNotMadeNotice(false, ["Sheet 1!C4"])).toBe("Your redo didn't make its change to Sheet 1!C4: it was changed elsewhere after the change was undone.")
		expect(changesNotMadeNotice(false, ["Sheet 1!C4", "Sheet 1!C5"])).toBe("Your redo didn't make its change to 2 cells: they were changed elsewhere after the change was undone: Sheet 1!C4; Sheet 1!C5.")
	})
})
