import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { arrivedCells, cellParts, cellsChangedBetween, cellSinceStep, changedParts, changesNotMadeNotice, leftAsItIsNotice, leftAsTheyAre, threadsChanged, typedCells, typedChanged, withArrivedCells } from './arrived-cells'
import { setEmphasis } from './emphasis'
import { spreadsheetWith } from './engine/workbook-fixture'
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

describe('a cell changed elsewhere, part by part (cellParts, changedParts, threadsChanged, cellSinceStep)', () => {
	/** A cell on Sheet 1 at B2 with these fields. */
	const b2 = (fields: Partial<CellData> = {}): CellData => ({ sheet: 's1', cell: 'B2', ...fields })

	test('its parts: the input, each style and number-format key, any other field; never its address or comments', () => {
		const parts = cellParts(b2({ input: 'x', style: { bold: true, italic: true }, format: { kind: 'percent', decimals: 1 }, note: 'kept', comments: [{ thread: 't1' }] }))
		expect([...parts]).toEqual([
			['input', 'x'],
			['style.bold', true],
			['style.italic', true],
			['format.kind', 'percent'],
			['format.decimals', 1],
			['note', 'kept']
		])
		expect(cellParts(b2({ input: '' })).size).toBe(0)
		expect(cellParts(null).size).toBe(0)
	})

	test('the parts that arrived changed, by key: a style key changed alone is that key alone', () => {
		const before = withCells(spreadsheetWith({}), [b2({ input: 'x', style: { bold: true } })])
		const changed = new Map<string, CellData | null>([
			['s1!B2', b2({ input: 'x', style: { bold: true, italic: true } })],
			['s1!C3', { sheet: 's1', cell: 'C3', input: 'new' }]
		])
		expect(changedParts(before, changed)).toEqual(
			new Map([
				['s1!B2', new Set(['style.italic'])],
				['s1!C3', new Set(['input'])]
			])
		)
	})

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

	test("put in for a step: the parts changed since as they are now, the rest the step's", () => {
		const step = b2({ input: 'old', style: { underline: true }, format: { kind: 'number' }, comments: [{ thread: 'mine' }, { thread: 'gone' }] })
		const arrived = {
			cell: b2({ input: 'new', style: { underline: true, italic: true }, format: { kind: 'number', decimals: 2 }, comments: [{ thread: 'mine' }, { thread: 'hers' }] }),
			partsAt: new Map([
				['input', 1],
				['style.italic', 3],
				['format.decimals', 3]
			]),
			typedAt: 1
		}
		const threadsAt = new Map([
			['gone', 3],
			['hers', 3]
		])
		// (The input arrived before the step, at 1: the step's. Italic, decimals and both threads after it, at 3.)
		expect(cellSinceStep('s1!B2', step, arrived, threadsAt, 2)).toEqual(
			b2({ input: 'old', style: { underline: true, italic: true }, format: { kind: 'number', decimals: 2 }, comments: [{ thread: 'mine' }, { thread: 'hers' }] })
		)
	})

	test("an input changed since in its emphasis only: the step's typed text inside the emphasis now; none where the step had none", () => {
		const arrived = { cell: b2({ input: '**mine**' }), partsAt: new Map([['input', 3]]), typedAt: 0 }
		expect(cellSinceStep('s1!B2', b2({ input: '*old*' }), arrived, new Map(), 2)?.input).toBe('**old**')
		expect(cellSinceStep('s1!B2', undefined, arrived, new Map(), 2)).toBeNull()
		// (Typed since: the input as it is now, whole.)
		expect(cellSinceStep('s1!B2', b2({ input: 'old' }), { ...arrived, typedAt: 3 }, new Map(), 2)?.input).toBe('**mine**')
	})
})

describe("cells an undo or redo leaves as they are (cellsChangedBetween, leftAsTheyAre, leftAsItIsNotice)", () => {
	test("the cells a change changed: those whose content differs, added and emptied too", () => {
		const before = spreadsheetWith({ A1: "x", A2: "same", A3: "gone" })
		const after = spreadsheetWith({ A1: "y", A2: "same", B1: "new" })
		expect(cellsChangedBetween(before, after)).toEqual(new Set(["s1!A1", "s1!A3", "s1!B1"]))
	})

	test("left as it is: a cell the step touched, would change, and is put in as it is now; never one partly put back or untouched", () => {
		const step = spreadsheetWith({ A1: "old", A2: "old", A3: "old", A4: "old" })
		const current = spreadsheetWith({ A1: "hers", A2: "hers", A3: "hers", A4: "old" })
		const since = new Map<string, CellData | null>([
			["s1!A1", { sheet: "s1", cell: "A1", input: "hers" }],
			["s1!A2", { sheet: "s1", cell: "A2", input: "hers", style: { bold: true } }],
			["s1!A3", { sheet: "s1", cell: "A3", input: "hers" }],
			["s1!A4", { sheet: "s1", cell: "A4", input: "old" }]
		])
		// (A1 left as it is. A2 put in otherwise than shown. A3 never touched by the step. A4 the step wouldn't change.)
		expect(leftAsTheyAre(since, new Set(["s1!A1", "s1!A2", "s1!A4"]), step, current)).toEqual(["s1!A1"])
	})

	test("what the person is told: the approved sentences, one cell or several", () => {
		expect(leftAsItIsNotice(true, ["Sheet 1!B2"])).toBe("Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made.")
		expect(leftAsItIsNotice(false, ["Sheet 1!B2"])).toBe("Your redo left Sheet 1!B2 as it is: it was changed elsewhere after the change was undone.")
		expect(leftAsItIsNotice(true, ["Sheet 1!B2", "Sheet 1!C3"])).toBe("Your undo left 2 cells as they are: they were changed elsewhere after the change was made: Sheet 1!B2; Sheet 1!C3.")
		expect(leftAsItIsNotice(false, ["Sheet 1!B2", "Sheet 1!C3"])).toBe("Your redo left 2 cells as they are: they were changed elsewhere after the change was undone: Sheet 1!B2; Sheet 1!C3.")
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
