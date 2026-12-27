import { describe, expect, test } from 'bun:test'
import { parseCell, parseRange } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellShift } from './line-shift'
import type { Spreadsheet } from './model'
import { moveCells } from './move'
import type { LineOp } from './sheet-ops'
import { lineOpBetween } from './sheet-ops'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines, reorderRows } from './structure'
import { gridHash, maxDraftText, typingDraft, typingDraftOf } from './typing-draft'
import { arrivedBeside, keepVersionMs, placeAfter, SheetVersions, maxComparedCells } from './typing-place'

/*
	Where someone else's typing belongs in the sheet shown here (`typing-place.ts`), one change at a time, and what a
	draft says and how it is checked (`typing-draft.ts`).
*/

/** A list of records: a name in A, a quantity in B, nothing in C. */
const list = () => spreadsheetWith({ A1: 'name', B1: 'qty', A2: 'pen', B2: '3', A3: 'ink', B3: '1', A4: 'cap', B4: '2', A5: 'pad', B5: '7' })
/** The cell at an address. */
const at = (cell: string) => {
	const { row, col } = parseCell(cell)!
	return { row, col }
}
/** The same spreadsheet as another device's text gives it: other objects, nothing noted on them; `ops` beside it. */
function arriving(spreadsheet: Spreadsheet, ops: (LineOp | null)[] = []): Spreadsheet {
	const copy = structuredClone(spreadsheet)
	arrivedBeside(copy, ops.filter((op) => op !== null))
	return copy
}
/** One changed version of `list`, and it arriving from another device with the change beside it. */
function both(change: (s: Spreadsheet) => Spreadsheet) {
	const before = list()
	const own = change(before)
	return { before, own, arrived: arriving(own, [lineOpBetween(before, own)]), bare: arriving(own) }
}
const setAll = (s: Spreadsheet, cells: Record<string, string>) => Object.entries(cells).reduce((next, [cell, input]) => setInput(next, 's1', at(cell), input), s)

/** Each kind of change of rows or columns, and where it takes C4 (the third record's empty cell); null: gone. */
const changes: [string, (s: Spreadsheet) => Spreadsheet, string | null][] = [
	['rows inserted above', (s) => insertLines(s, 's1', 'row', 1, 2), 'C6'],
	['a row inserted below', (s) => insertLines(s, 's1', 'row', 4, 1), 'C4'],
	['a row deleted above', (s) => deleteLines(s, 's1', 'row', 1, 1), 'C3'],
	['the row deleted', (s) => deleteLines(s, 's1', 'row', 3, 1), null],
	['the row moved', (s) => moveLines(s, 's1', 'row', 3, 1, 1), 'C2'],
	['a column inserted before', (s) => insertLines(s, 's1', 'col', 0, 1), 'D4'],
	['the column deleted', (s) => deleteLines(s, 's1', 'col', 2, 1), 'C4'],
	['the list sorted', (s) => sortRange(s, 's1', parseRange('A2:C5')!, [{ col: 1 }], false, (row, col) => s.cells.find((c) => c.cell === `${'ABC'[col]}${row + 1}`)?.input ?? null), 'C3'],
	['Remove duplicates taking the row', (s) => reorderRows(s, 's1', 1, [0, 2], [0 + 1, 2, -1, 3]), null]
]

describe('one change to the sheet shown (placeAfter)', () => {
	for (const [name, change, to] of changes) {
		// (A column emptied by the deletion: C holds nothing, so the grid is the same and the typist's editor stays.)
		const expected = to === null ? null : at(to)
		test(`${name}, made here: exactly where the change takes the cell`, () => {
			const { before, own } = both(change)
			expect(placeAfter(before, own, 's1', at('C4'))).toEqual(expected)
		})
		test(`${name}, arriving with the change beside it: there, or hidden where the contents don't say so too`, () => {
			const { before, arrived } = both(change)
			const followed = cellShift(before, arrived, 's1').cell(at('C4'))
			const certain = !expected || 'ended' in followed ? null : expected
			expect(placeAfter(before, arrived, 's1', at('C4'))).toEqual(certain)
		})
		test(`${name}, arriving with nothing beside it (an older version, an outside edit): never moved`, () => {
			const { before, bare } = both(change)
			const place = placeAfter(before, bare, 's1', at('C4'))
			// (Kept only where the cell's own record still is.)
			expect(place).toEqual(to === 'C4' ? at('C4') : null)
		})
	}

	test('the arriving changes above are not all hidden: an insertion, a deletion, a move and a sort are followed', () => {
		const followed = changes.filter(([, change, to]) => {
			const { before, arrived } = both(change)
			return to && to !== 'C4' && placeAfter(before, arrived, 's1', at('C4'))
		})
		expect(followed.map(([name]) => name)).toEqual(['rows inserted above', 'a row deleted above', 'the row moved', 'a column inserted before', 'the list sorted'])
	})

	test('the change beside it and the contents saying two places: hidden (mutant: either alone believed)', () => {
		const before = list()
		const inserted = insertLines(before, 's1', 'row', 1, 1)
		// The entry names another insertion than the text shows (a second change raced it).
		const wrong: LineOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 1, count: 2 }
		expect(placeAfter(before, arriving(inserted, [wrong]), 's1', at('C4'))).toBeNull()
		expect(placeAfter(before, arriving(inserted, [lineOpBetween(before, inserted)]), 's1', at('C4'))).toEqual(at('C5'))
	})

	test('cells typed elsewhere, arriving: it stays, a change in its own row included; a change of the cell itself hides it', () => {
		const before = list()
		const next = (cells: Record<string, string>) => placeAfter(before, arriving(setAll(before, cells)), 's1', at('C4'))
		expect(next({ A9: 'new' })).toEqual(at('C4'))
		expect(next({ B4: '20' })).toEqual(at('C4'))
		expect(next({ C4: 'theirs' })).toBeNull()
	})

	test('a sheet too large to compare on top of reading it: hidden where contents would have to tell, still there where they need not', () => {
		const cells: Record<string, string> = {}
		for (let row = 1; row <= maxComparedCells / 2; row++) Object.assign(cells, { [`A${row}`]: `item ${row}`, [`B${row}`]: String(row) })
		const before = spreadsheetWith({ ...cells, C1: 'note' })
		expect(placeAfter(before, arriving(setAll(before, { B4: 'x' })), 's1', at('C4'))).toBeNull()
		// One cell filled in elsewhere, a record being added under the list included.
		expect(placeAfter(before, arriving(setAll(before, { B9: 'x' })), 's1', at('C4'))).toEqual(at('C4'))
		expect(placeAfter(before, arriving(setAll(before, { B9: 'x' })), 's1', at('C9000'))).toEqual(at('C9000'))
		// Several: its row and its column as they were; else hidden.
		expect(placeAfter(before, arriving(setAll(before, { B9: 'x', A12: 'y' })), 's1', at('C4'))).toEqual(at('C4'))
		expect(placeAfter(before, arriving(setAll(before, { B9: 'x', C12: 'y' })), 's1', at('C4'))).toBeNull()
		expect(placeAfter(before, arriving(setAll(before, { B9: 'x', A12: 'y' })), 's1', at('C9000'))).toBeNull()
		const smaller = spreadsheetWith(cells)
		expect(placeAfter(smaller, arriving(setAll(smaller, { B4: 'x' })), 's1', at('C4'))).toEqual(at('C4'))
	})

	/** Records with a heading over every column, the last being filled in from the left. */
	const table = () => spreadsheetWith({ A1: 'name', B1: 'qty', C1: 'price', D1: 'note', E1: 'owner', A2: 'pen', B2: '3', C2: '10', D2: 'blue', E2: 'Ann', A3: 'ink', B3: '1', C3: '20', D3: 'black', E3: 'Bo', A5: 'pad', B5: '7' })
	const columnChanges: [string, (s: Spreadsheet) => Spreadsheet][] = [
		['a column inserted before', (s) => insertLines(s, 's1', 'col', 3, 1)],
		['the column before deleted', (s) => deleteLines(s, 's1', 'col', 2, 1)],
		['the column itself deleted', (s) => deleteLines(s, 's1', 'col', 3, 1)],
		['the column moved', (s) => moveLines(s, 's1', 'col', 3, 1, 2)],
		['its cells cut and pasted elsewhere', (s) => moveCells(s, 's1', parseRange('D1:D3')!, 's1', { row: 0, col: 6 })],
		['two columns cut one to the right', (s) => moveCells(s, 's1', parseRange('D1:E3')!, 's1', { row: 0, col: 4 })]
	]
	for (const [name, change] of columnChanges) {
		test(`${name}, with nothing beside it, the row reading as it was: hidden, never under another heading`, () => {
			const before = table()
			const after = change(before)
			const row = (s: Spreadsheet) => s.cells.filter((cell) => cell.cell.endsWith('5')).map((cell) => cell.cell + cell.input).join()
			expect(row(after)).toBe(row(before))
			expect(placeAfter(before, arriving(after), 's1', at('D5'))).toBeNull()
		})
	}

	test('empty cells cut and pasted over the text change only a formula that read it: hidden, not taken for a cell filled in', () => {
		const before = spreadsheetWith({ A1: 'name', B1: 'qty', A2: 'pen', B2: '3', D1: 'sum', D2: '=B2+B7' })
		const after = moveCells(before, 's1', parseRange('A9:B9')!, 's1', { row: 6, col: 0 })
		expect(after.cells.find((cell) => cell.cell === 'D2')?.input).toBe('=B2+#REF!')
		// (The typist's own editor ends there too, so nothing says where it is.)
		expect(cellShift(before, arriving(after), 's1').cell(at('B7'))).toEqual({ ended: true })
		for (const version of [after, arriving(after)]) expect(placeAfter(before, version, 's1', at('B7'))).toBeNull()
		// (A formula typed where there was none, or over a value, is a cell filled in.)
		for (const cell of ['E2', 'B2']) expect(placeAfter(before, arriving(setAll(before, { [cell]: '=B1' })), 's1', at('C7'))).toEqual(at('C7'))
	})

	test('a text over cells this device cuts, or pastes over: hidden until its typist says where it is', () => {
		const before = table()
		expect(placeAfter(before, moveCells(before, 's1', parseRange('A5:D5')!, 's1', { row: 6, col: 0 }), 's1', at('D5'))).toBeNull()
		expect(placeAfter(before, moveCells(before, 's1', parseRange('A2:D2')!, 's1', { row: 4, col: 0 }), 's1', at('D5'))).toBeNull()
		// Though what was cut, or where it landed, was empty, and the contents say the text stayed (as it does for others).
		const over = moveCells(before, 's1', parseRange('D5')!, 's1', { row: 2, col: 4 })
		expect([placeAfter(before, over, 's1', at('D5')), placeAfter(before, arriving(over), 's1', at('D5'))]).toEqual([null, at('D5')])
	})

	/*
		A sort, or duplicates removed, moves only the columns of its range. A cell beside the table belongs to the record in its
		row all the same, for whoever types there: left where it was, the text stood beside another record on the sorter's own
		screen.
	*/
	const sortedBy = (col: number) => (s: Spreadsheet) => sortRange(s, 's1', parseRange('A2:B5')!, [{ col }], false, (row, at) => s.cells.find((c) => c.cell === `${'AB'[at]}${row + 1}`)?.input ?? null)
	for (const [name, change] of [
		['the list sorted by quantity', sortedBy(1)],
		['the list sorted by name', sortedBy(0)],
		['Remove duplicates taking its first record', (s: Spreadsheet) => reorderRows(s, 's1', 1, [0, 1], [-1, 1, 2, 3])]
	] as const) {
		test(`${name}, only its own columns, made here: a text in the empty column beside it is hidden, or beside its record (mutant: placed as the change says)`, () => {
			const before = list()
			const own = change(before)
			const record = (s: Spreadsheet, row: number) => s.cells.find((one) => one.cell === `A${row + 1}`)?.input
			for (const cell of ['C2', 'C3', 'C4', 'C5']) {
				const place = placeAfter(before, own, 's1', at(cell))
				if (place) expect(record(own, place.row)).toBe(record(before, at(cell).row))
			}
		})
	}

	test('the cell typed in cut and pasted into another row by someone else: hidden, not taken for a cell filled in there', () => {
		const before = setAll(list(), { C4: 'x' })
		expect(placeAfter(before, arriving(moveCells(before, 's1', parseRange('C4')!, 's1', at('C7'))), 's1', at('C4'))).toBeNull()
	})

	test('pasted over by an empty cell, made here: hidden, though the contents say it stayed', () => {
		const before = table()
		// (An empty block, whose last cell lands on it.)
		const over = moveCells(before, 's1', parseRange('F1:F3')!, 's1', at('D3'))
		expect([placeAfter(before, over, 's1', at('D5')), placeAfter(before, arriving(over), 's1', at('D5'))]).toEqual([null, at('D5')])
	})

	test('a cell cut on another tab and pasted on this one, away from the text: it stays', () => {
		const one = list()
		const before: Spreadsheet = { ...one, sheets: [...one.sheets, { ...one.sheets[0], sheet: 's2', name: 'Other' }], cells: [...one.cells, { sheet: 's2', cell: 'C4', input: 'q' }] }
		expect(placeAfter(before, moveCells(before, 's2', parseRange('C4')!, 's1', at('E9')), 's1', at('C4'))).toEqual(at('C4'))
	})

	test('an empty row reads the same whatever moved: only the contents may keep a text there', () => {
		const before = list()
		// (A record is being added in row 7; a row comes in above, and the text belongs a row further down.)
		expect(placeAfter(before, arriving(insertLines(before, 's1', 'row', 1, 1)), 's1', at('C6'))).toBeNull()
		expect(placeAfter(before, arriving(setAll(before, { B2: '4', B3: '5' })), 's1', at('C6'))).toEqual(at('C6'))
	})

	test('two tabs changed at once are each judged by their own cells', () => {
		const one = list()
		const before: Spreadsheet = { ...one, sheets: [...one.sheets, { ...one.sheets[0], sheet: 's2', name: 'Two' }], cells: [...one.cells, ...one.cells.map((cell) => ({ ...cell, sheet: 's2' }))] }
		// (On the first tab cells of C4's row change; on the second a row comes in above it.)
		const after = arriving(insertLines(setAll(before, { B4: '20', A2: 'pens' }), 's2', 'row', 1, 1))
		expect([placeAfter(before, after, 's1', at('C4')), placeAfter(before, after, 's2', at('C4')), placeAfter(before, after, 's1', at('C4'))]).toEqual([at('C4'), null, at('C4')])
	})

	test('the tab gone: nowhere', () => {
		const before = list()
		expect(placeAfter(before, { ...structuredClone(before), sheets: [{ sheet: 's2', name: 'Other', order: 0 }] }, 's1', at('C4'))).toBeNull()
	})

	/*
		The case left (the section note's GOTCHA). The record being typed in is deleted, and one alike in every column but
		the one typed in is added in the same arrival.
	*/
	test('the row typed in deleted and one alike but for that cell added at once: hidden at the change, then shown where the typist’s own editor goes', () => {
		const before = spreadsheetWith({ A1: 'pen', B1: 'x', C1: 'one', A2: 'ink', B2: 'y', C2: 'two', A3: 'cap', B3: 'z', C3: 'three' })
		const deleted = deleteLines(before, 's1', 'row', 0, 1)
		const after = setAll(deleted, { A3: 'pen', B3: 'x', C3: 'another' })
		// The typist's editor, judging by contents, follows to row 3: another record.
		expect(cellShift(before, arriving(after), 's1').cell(at('C1'))).toEqual({ at: at('C3') })
		// Here it is hidden, with the change beside it or without.
		expect(placeAfter(before, arriving(after, [lineOpBetween(before, deleted)]), 's1', at('C1'))).toBeNull()
		expect(placeAfter(before, arriving(after), 's1', at('C1'))).toBeNull()
		// Their next packet names that row in the grid both have: shown there, where the text will be written.
		expect(new SheetVersions(after).place('s1', gridHash(after, 's1'), at('C3'))).toEqual(at('C3'))
	})

	test('the row typed in deleted and one alike in every cell added, with nothing beside the text to tell: it stays, on a row that reads as its own', () => {
		const before = spreadsheetWith({ A1: 'ink', B1: 'y', A2: 'pen', B2: 'x', C2: 'two', A3: 'pen', B3: 'x', C3: 'two' })
		const deleted = deleteLines(before, 's1', 'row', 1, 1)
		const after = setAll(deleted, { A3: 'cap', B3: 'z' })
		expect(placeAfter(before, arriving(after), 's1', at('C2'))).toEqual(at('C2'))
		// (With the deletion beside it, it is hidden.)
		expect(placeAfter(before, arriving(after, [lineOpBetween(before, deleted)]), 's1', at('C2'))).toBeNull()
	})

	test('two rows alike all along but for the cell typed in, the typed one deleted: hidden, and the typist’s editor ends too', () => {
		const before = spreadsheetWith({ A1: 'pen', B1: 'x', C1: 'one', A2: 'pen', B2: 'x', C2: 'two', A3: 'ink', B3: 'y', C3: 'three' })
		const after = deleteLines(before, 's1', 'row', 0, 1)
		expect(cellShift(before, arriving(after), 's1').cell(at('C1'))).toEqual({ ended: true })
		expect(placeAfter(before, arriving(after, [lineOpBetween(before, after)]), 's1', at('C1'))).toBeNull()
		expect(placeAfter(before, arriving(after), 's1', at('C1'))).toBeNull()
	})
})

describe('a place counted in a version of the sheet (SheetVersions)', () => {
	test('taken from the version with that grid through every change since; a grid not seen here gives none', () => {
		const first = list()
		const second = insertLines(first, 's1', 'row', 1, 1)
		const third = arriving(setAll(second, { A9: 'x' }))
		const versions = new SheetVersions(first)
		versions.replaced(second, 10)
		versions.replaced(third, 20)
		expect(versions.place('s1', gridHash(first, 's1'), at('C4'))).toEqual(at('C5'))
		expect(versions.place('s1', gridHash(third, 's1'), at('C4'))).toEqual(at('C4'))
		expect(versions.place('s1', gridHash(spreadsheetWith({ A1: 'else' }), 's1'), at('C4'))).toBeNull()
		expect(versions.place('gone', gridHash(first, 'gone'), at('C4'))).toBeNull()
	})

	test('the same grid twice: the latest counts, so a packet counted in the grid shown now is taken at its word', () => {
		const first = list()
		const versions = new SheetVersions(first)
		const moved = moveLines(first, 's1', 'row', 3, 1, 1)
		versions.replaced(moved, 10)
		const back = moveLines(moved, 's1', 'row', 1, 1, 3)
		versions.replaced(back, 20)
		expect(gridHash(back, 's1')).toBe(gridHash(first, 's1'))
		expect(versions.place('s1', gridHash(first, 's1'), at('C3'))).toEqual(at('C3'))
	})

	test('old versions are let go of, the one shown never', () => {
		const versions = new SheetVersions(list())
		for (let i = 0; i < 20; i++) versions.replaced(setAll(versions.shown, { C9: String(i) }), i)
		expect(versions.kept).toBeLessThanOrEqual(8)
		versions.forget(19 + keepVersionMs)
		expect(versions.kept).toBe(1)
	})
})

describe('which grid it is (gridHash): inputs and their places, nothing else', () => {
	test('the order of the cells means nothing; an input, a place or a cell more or less does', () => {
		const sheet = list()
		const hash = gridHash(sheet, 's1')
		expect(gridHash({ ...sheet, cells: [...sheet.cells].reverse() }, 's1')).toBe(hash)
		const others = [setAll(sheet, { B4: '20' }), setAll(sheet, { D4: 'x' }), setAll(sheet, { B4: '' }), insertLines(sheet, 's1', 'row', 0, 1), spreadsheetWith({ A1: '11' }), spreadsheetWith({ A11: '1' }), spreadsheetWith({ A1: '1', A2: '2' }), spreadsheetWith({ A1: '2', A2: '1' })]
		expect(new Set([hash, ...others.map((s) => gridHash(s, 's1'))]).size).toBe(others.length + 1)
	})

	/** The list with one thing changed that the hash leaves out. */
	const leftOut: [string, (s: Spreadsheet) => Spreadsheet][] = [
		['a colour', (s) => ({ ...s, cells: s.cells.map((c) => (c.cell === 'A3' ? { ...c, style: { fill: 'red' } } : c)) }) as Spreadsheet],
		['a coloured empty cell', (s) => ({ ...s, cells: [...s.cells, { sheet: 's1', cell: 'C2', style: { fill: 'red' } }] }) as Spreadsheet],
		['a number format', (s) => ({ ...s, cells: s.cells.map((c) => (c.cell === 'B3' ? { ...c, format: { kind: 'percent' } } : c)) }) as unknown as Spreadsheet],
		['a comment', (s) => ({ ...s, cells: s.cells.map((c) => (c.cell === 'A3' ? { ...c, comments: ['t1'] } : c)) }) as unknown as Spreadsheet],
		['a width and a height', (s) => ({ ...s, sheets: s.sheets.map((sheet) => ({ ...sheet, cols: { '1': 300 }, rows: { '2': 80 } })) })],
		['a hidden row, a merge, frozen rows', (s) => ({ ...s, sheets: s.sheets.map((sheet) => ({ ...sheet, hiddenRows: [1], merges: ['A7:B8'], frozenRows: 1 })) })],
		['the tab’s name', (s) => ({ ...s, sheets: s.sheets.map((sheet) => ({ ...sheet, name: 'Else' })) })],
		['a named range', (s) => ({ ...s, names: [{ name: 'Qty', range: "'Sheet 1'!B2:B5" }] })],
		['a row inserted where nothing is', (s) => insertLines(s, 's1', 'row', 8, 1)]
	]
	for (const [name, change] of leftOut) {
		test(`${name}: the same grid, and every cell where it was, for the typist’s own editor too (mutant: left out, yet moving a cell)`, () => {
			const before = list()
			const after = structuredClone(change(before))
			expect(gridHash(after, 's1')).toBe(gridHash(before, 's1'))
			for (const cell of ['C4', 'A3', 'B9', 'C12', 'F1']) {
				expect([cell, placeAfter(before, after, 's1', at(cell))]).toEqual([cell, at(cell)])
				expect([cell, cellShift(before, after, 's1').cell(at(cell))]).toEqual([cell, { at: at(cell) }])
			}
		})
	}
})

describe('a draft received (typingDraftOf)', () => {
	const good = typingDraft(list(), { sheetId: 's1', row: 3, col: 2, text: 'hello' })

	test('reads back as sent, through JSON; anything else in it is left behind', () => {
		expect(typingDraftOf(JSON.parse(JSON.stringify(good)))).toEqual(good)
		expect(typingDraftOf({ ...good, html: '<img src=x>' })).toEqual(good)
	})

	test('a text past the cap goes as "typing…" only', () => {
		expect(typingDraft(list(), { sheetId: 's1', row: 0, col: 0, text: 'x'.repeat(maxDraftText) }).text).toHaveLength(maxDraftText)
		expect(typingDraft(list(), { sheetId: 's1', row: 0, col: 0, text: 'x'.repeat(maxDraftText + 1) })).toMatchObject({ text: '', long: true })
	})

	test('anything malformed shows nothing', () => {
		const bad = [null, 7, [], { ...good, g: 'fill' }, { ...good, sheet: '' }, { ...good, on: undefined }, { ...good, on: 'x'.repeat(201) }, { ...good, row: -1 }, { ...good, row: 1.5 }, { ...good, col: 1e9 }, { ...good, text: 5 }, { ...good, text: 'x'.repeat(maxDraftText + 1) }, { ...good, long: 'yes' }]
		for (const body of bad) expect([body, typingDraftOf(body)]).toEqual([body, null])
	})
})
