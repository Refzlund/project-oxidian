import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseCell, parseRange } from './address'
import { arrivedCells, cellKey, contentOf } from './arrived-cells'
import { clearRanges, mergeCells, setFramePart, setFrozen, setHidden, setInput, setSizes, setStyle, updateSheet } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { dataRegion } from './filter'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { CellValue, Spreadsheet } from './model'
import { moveCells } from './move'
import { replayOp } from './op-replay'
import { removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'
import { lineOpBetween, type LineOp } from './sheet-ops'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'
import { addSheet, deleteSheet, moveSheet, renameSheetTo, setSheetColor } from './tabs'
import { beyondCellsNotice, besidesCellsNotice, carriedThrough, changedBeyondCells, changedSettings, judgeArrival, movedPast, movedPastNotice, reachOf, type JudgedMove } from './undo-past-moves'

/*
	What another device's changes of rows and columns do to this one's undo (`undo-past-moves.ts`), and what the person is
	told: each judgement alone, then two people with real sessions (`SheetSession`, compiled for bun), a change reaching
	the other live, with its rows and columns named, or at rest, as text alone. The view's part, that it hands the named
	changes over, is in `view.test.ts`.
*/

/** The sentences, as approved: why, then what could go wrong. */
const refused = (step: 'undo' | 'redo', why: string, lines: 'rows' | 'columns') => `your ${step} wasn't made: ${why}, so its values could end up in the wrong ${lines}.`
const named = (did: string, lines: 'rows' | 'columns' = 'rows') => `${lines} were ${did} elsewhere since that change`
const inAnother = (line: 'row' | 'column') => `what one ${line} of this spreadsheet held was in another ${line} after a change made elsewhere`
const partInAnother = 'what one row of this spreadsheet held in some of its columns was in another row after a change made elsewhere'
const doubted = (line: 'row' | 'column') => `every cell of a ${line} of this spreadsheet was changed elsewhere`
/** The same, where his step changed nothing typed: a size, a look, a comment. */
const lookRefused = (step: 'undo' | 'redo', why: string, lines: 'rows' | 'columns') => `your ${step} wasn't made: ${why}, so its changes could end up in the wrong ${lines}.`
const formulaRefused = (step: 'undo' | 'redo', why: string, lines: 'rows' | 'columns') => `your ${step} wasn't made: ${why}, so a formula it brings back could read the wrong ${lines}.`
const ended = (where: string) => `your earlier changes can't be undone any more: this spreadsheet was changed elsewhere ${where}.`
/** Where anything besides cells was changed elsewhere since: what he did there may belong elsewhere now. */
const besidesRefused = (step: 'undo' | 'redo', what: 'values' | 'changes' = 'values') => `your ${step} wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its ${what} belong.`

/** A change of a spreadsheet, as a command makes it. */
type Change = (spreadsheet: Spreadsheet) => Spreadsheet

/** Types `input` in `cell` of Sheet 1. */
const typeIn =
	(cell: string, input: string): Change =>
	(s) =>
		setInput(s, 's1', parseCell(cell)!, input)
/** Several changes as one. */
const all =
	(...changes: Change[]): Change =>
	(s) =>
		changes.reduce((sheet, change) => change(sheet), s)
const insertRow =
	(row: number): Change =>
	(s) =>
		insertLines(s, 's1', 'row', row - 1, 1)
const deleteRow =
	(row: number): Change =>
	(s) =>
		deleteLines(s, 's1', 'row', row - 1, 1)
/** What a cell of Sheet 1 holds, as a sort or Remove duplicates reads it. */
const inputOf = (s: Spreadsheet, cell: string) => s.cells.find((c) => c.sheet === 's1' && c.cell === cell)?.input ?? ''
const valueAt = (s: Spreadsheet) => (row: number, col: number) => inputOf(s, `${'ABCDEFGH'[col]}${row + 1}`)
/** Sorts `range` by column B, A to Z. */
const sortBy =
	(range: string): Change =>
	(s) =>
		sortRange(s, 's1', parseRange(range)!, [{ col: 1, descending: false }], false, valueAt(s))
/** Removes the rows of `range` that say again what a row above them says in column B. */
const removeDuplicatesIn =
	(range: string): Change =>
	(s) =>
		removeDuplicateRows(s, 's1', parseRange(range)!, { header: false, columns: [1] }, valueAt(s)).spreadsheet
/** Cuts `range` and pastes it at `to`. */
const cut =
	(range: string, to: string): Change =>
	(s) =>
		moveCells(s, 's1', parseRange(range)!, 's1', parseCell(to)!)

/** Four records under a header: a name, a value to sort by, and a note. */
const records = { A1: 'name', B1: 'qty', C1: 'note', A2: 'a', B2: '4', C2: 'na', A3: 'b', B3: '3', C3: 'nb', A4: 'c', B4: '2', C4: 'nc', A5: 'd', B5: '1', C5: 'nd' }

describe('whether a step can be gone to past the changes of rows and columns another device named', () => {
	const shown = spreadsheetWith(records)
	const frame = {}
	/** What keeps typing in B3 of `step` from being undone, `changes` made elsewhere since, one after another. */
	const keeps = (step: Spreadsheet, ...changes: Change[]) => {
		const other = typeIn('B3', 'mine')(step)
		let now = other
		const moves = changes.map((change, at) => {
			const next = change(now)
			const op = lineOpBetween(now, next)!
			now = next
			return { at, sheet: op.sheet, by: new Map([[frame, op]]) }
		})
		return movedPast(reachOf(step, other, {}), moves, frame)
	}

	test('one that moves or deletes a line the sheet has anything on does: an insertion, a deletion, a move, a sort, Remove duplicates, columns', () => {
		const doubled = typeIn('B4', '4')(shown)
		const changes: [Spreadsheet, Change, string, 'rows' | 'columns'][] = [
			[shown, insertRow(3), 'inserted', 'rows'],
			[shown, insertRow(5), 'inserted', 'rows'],
			[shown, deleteRow(5), 'deleted', 'rows'],
			[shown, (s) => moveLines(s, 's1', 'row', 1, 1, 3), 'moved', 'rows'],
			[shown, sortBy('A2:C5'), 'reordered', 'rows'],
			[doubled, removeDuplicatesIn('A2:C5'), 'removed', 'rows'],
			[shown, (s) => insertLines(s, 's1', 'col', 1, 1), 'inserted', 'columns'],
			[shown, (s) => deleteLines(s, 's1', 'col', 2, 1), 'deleted', 'columns'],
			[shown, (s) => moveLines(s, 's1', 'col', 0, 1, 1), 'moved', 'columns']
		]
		for (const [step, change, did, lines] of changes) expect(movedPastNotice(true, keeps(step, change)!)).toBe(refused('undo', named(did, lines), lines))
	})

	test('a cell only styled counts: the step has its style where it was', () => {
		expect(keeps(setStyle(shown, 's1', [parseRange('D8')!], { fill: 'red' }), insertRow(7))).not.toBeNull()
	})

	test('one below everything keeps nothing, nor one to the right of everything', () => {
		expect(keeps(shown, insertRow(6))).toBeNull()
		expect(keeps(shown, (s) => deleteLines(s, 's1', 'row', 5, 3))).toBeNull()
		expect(keeps(shown, (s) => insertLines(s, 's1', 'col', 3, 1))).toBeNull()
	})

	test('a range the sheet reads, with ends: a row inside it or at its last row counts, one just past it does not', () => {
		const summed = typeIn('D1', '=SUM(B1:B20)')(shown)
		for (const [row, counts] of [[10, true], [20, true], [21, false]] as const) {
			expect(keeps(summed, insertRow(row)) !== null).toBe(counts)
			// (Which is where the insertion rewrites it.)
			expect(inputOf(insertRow(row)(summed), 'D1') !== '=SUM(B1:B20)').toBe(counts)
		}
	})

	test('whole columns count for columns, never for rows, and whole rows the other way about', () => {
		const column = typeIn('A1', '=SUM(F:F)')(spreadsheetWith({}))
		expect(keeps(column, insertRow(4))).toBeNull()
		expect(keeps(column, (s) => insertLines(s, 's1', 'col', 3, 1))).not.toBeNull()
		const row = typeIn('A1', '=SUM(9:9)')(spreadsheetWith({}))
		expect(keeps(row, (s) => insertLines(s, 's1', 'col', 3, 1))).toBeNull()
		expect(keeps(row, insertRow(5))).not.toBeNull()
		// (`F6:F` is written with a row, though it runs to the last: rows moved above it rewrite it.)
		const open = typeIn('A1', '=SUM(F6:F)')(spreadsheetWith({}))
		expect(keeps(open, insertRow(5))).not.toBeNull()
		expect(keeps(open, insertRow(8))).toBeNull()
	})

	test('changes taken back exactly keep nothing: a row in and out, a move and its undo, a sort and its undo', () => {
		expect(keeps(shown, insertRow(3), deleteRow(3))).toBeNull()
		expect(keeps(shown, (s) => moveLines(s, 's1', 'row', 1, 2, 3), (s) => moveLines(s, 's1', 'row', 3, 2, 1))).toBeNull()
		const sorted = (order: number[]): Change => (s) => replayOp(s, { kind: 'rows', sheet: 's1', first: 1, cols: [0, 2], order })
		expect(keeps(shown, sorted([3, 1, 4, 2]), sorted([2, 4, 1, 3]))).toBeNull()
		expect(keeps(shown, sorted([3, 1, 4, 2]), sorted([2, 4, 3, 1]))).not.toBeNull()
	})

	test('changes taken back but for something keep it: two rows left swapped, a row out and another in, a sort of other columns', () => {
		const down = (s: Spreadsheet) => moveLines(s, 's1', 'row', 1, 1, 3)
		expect(keeps(shown, down, (s) => moveLines(s, 's1', 'row', 3, 1, 2))).toMatchObject({ by: { kind: 'move' } })
		expect(keeps(shown, deleteRow(3), insertRow(3))).toMatchObject({ by: { kind: 'lines', count: -1 } })
		expect(keeps(shown, insertRow(3), deleteRow(4))).toMatchObject({ by: { kind: 'lines', count: 1 } })
		const swap = (cols: [number, number]): Change => (s) => replayOp(s, { kind: 'rows', sheet: 's1', first: 1, cols, order: [2, 1] })
		expect(keeps(shown, swap([0, 1]), swap([2, 2]))).not.toBeNull()
		// (Every cell of A:B back in its row, and C's left swapped by the whole rows' move.)
		expect(keeps(shown, swap([0, 1]), (s) => moveLines(s, 's1', 'row', 1, 1, 2))).not.toBeNull()
	})

	test('one on a tab the step neither writes on nor reads keeps nothing; one on a tab a formula it brings back reads does', () => {
		const two = spreadsheetWith({ ...records, 'Data!A1': '5', 'Data!A2': '6' }, ['Data'])
		const above: Change = (s) => insertLines(s, 's2', 'row', 0, 1)
		expect(keeps(two, above)).toBeNull()
		const read = keeps(typeIn('B3', '=Data!A2')(two), above)!
		expect(movedPastNotice(true, read)).toBe(formulaRefused('undo', named('inserted'), 'rows'))
		expect(keeps(typeIn('B3', '=SUM(Data!A:A)')(two), above)).toBeNull()
		// (One it leaves as it is, or takes away, is not brought back.)
		expect(keeps(typeIn('D3', '=Data!A2')(two), above)).toBeNull()
	})

	test('whatever it allows leaves every cell of the step as it is, and its place: chance changes, one and two at a time', () => {
		let seed = 7
		const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max
		const formulas = all(typeIn('D2', '=SUM(B2:B7)'), typeIn('D3', '=SUM(B:B)'), typeIn('D4', '=B9+$A$2'))(shown)
		let allowed = 0
		for (let i = 0; i < 4000; i++) {
			const change = (): Change => {
				const axis = random(2) ? 'row' : 'col'
				const [at, count, to] = [random(11), 1 + random(2), random(11)]
				const kind = random(4)
				if (kind === 0) return (s) => insertLines(s, 's1', axis, at, count)
				if (kind === 1) return (s) => deleteLines(s, 's1', axis, at, count)
				if (kind === 2) return (s) => moveLines(s, 's1', axis, at, count, to === at ? at + 1 : to)
				const first = random(8)
				return (s) => replayOp(s, { kind: 'rows', sheet: 's1', first, cols: [0, random(5)], order: random(2) ? [first + 1, first] : [first, -1] })
			}
			const changes = random(2) ? [change()] : [change(), change()]
			if (keeps(formulas, ...changes)) continue
			allowed++
			const after = all(...changes)(formulas)
			for (const cell of formulas.cells) expect(contentOf(after.cells.find((one) => cellKey(one) === cellKey(cell)))).toBe(contentOf(cell))
		}
		expect(allowed).toBeGreaterThan(300)
	})
})

test('a change made elsewhere reads the same once this device undoes its own lines only where it lies wholly after them', () => {
	const own: LineOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 3, count: -2 }
	const at = (row: number): LineOp => ({ kind: 'lines', sheet: 's1', axis: 'row', at: row, count: 1 })
	expect(carriedThrough(at(9), own)).toEqual(at(7))
	expect(carriedThrough(at(4), own)).toBeNull()
	expect(carriedThrough(at(1), own)).toBeNull()
	expect(carriedThrough({ ...at(4), sheet: 's2' }, own)).toEqual({ ...at(4), sheet: 's2' })
	expect(carriedThrough({ kind: 'move', sheet: 's1', axis: 'row', at: 9, count: 1, to: 6 }, own)).toEqual({ kind: 'move', sheet: 's1', axis: 'row', at: 7, count: 1, to: 4 })
	expect(carriedThrough({ kind: 'rows', sheet: 's1', first: 7, cols: [0, 1], order: [8, -1] }, own)).toEqual({ kind: 'rows', sheet: 's1', first: 5, cols: [0, 1], order: [6, -1] })
})

describe('a change nobody named, judged by what the lines hold', () => {
	/** How the change from `before` to `after` reads. */
	const judged = (before: Spreadsheet, change: Change) => {
		const after = change(before)
		return judgeArrival(before, after, arrivedCells(before, after)!).get('s1') ?? null
	}
	const shown = spreadsheetWith(records)

	test("a line's content found in another line looks moved: an insertion, a deletion, a move, a sort, Remove duplicates, a column", () => {
		const doubled = typeIn('B3', '4')(shown)
		const changes: [Spreadsheet, Change, 'row' | 'col'][] = [
			[shown, insertRow(3), 'row'],
			[shown, deleteRow(3), 'row'],
			[shown, (s) => moveLines(s, 's1', 'row', 1, 1, 3), 'row'],
			[shown, sortBy('A2:C5'), 'row'],
			[doubled, removeDuplicatesIn('A2:C5'), 'row'],
			[shown, (s) => insertLines(s, 's1', 'col', 1, 1), 'col']
		]
		for (const [before, change, axis] of changes) expect(judged(before, change)).toEqual({ kind: 'whole', axis })
	})

	test('a row moved with an edit of one of its cells still leaves the others found', () => {
		expect(judged(shown, all(insertRow(3), typeIn('C4', 'hers')))).toEqual({ kind: 'whole', axis: 'row' })
	})

	test('a formula moved with its line is the same formula: compared as it reads its neighbours', () => {
		const formulas = spreadsheetWith({ A2: '2', B2: '=A2*10', A3: '3', B3: '=A3*7' })
		const after = insertRow(2)(formulas)
		expect(inputOf(after, 'B3')).toBe('=A3*10')
		expect(judged(formulas, insertRow(2))).toEqual({ kind: 'whole', axis: 'row' })
		// (The row's formulas alone: nothing typed as a value says it moved.)
		const alone = spreadsheetWith({ B2: '=A2*10', C2: '=B2+1', B3: '=A3*7', C3: '=B3+2' })
		expect(judged(alone, insertRow(2))).toEqual({ kind: 'whole', axis: 'row' })
	})

	test('a row moved past what its formula reads is found by the rest of the formula: an empty row put in, a row above taken out, a column', () => {
		const list = spreadsheetWith({ A1: 'item', B1: 'price', A2: 'Milk', B2: '5', A3: 'Eggs', B3: '7', A4: 'Total', B4: '=SUM(B2:B3)' })
		// (The formula reads the same rows after it, so relative to its own cell it reads others.)
		expect(inputOf(insertRow(4)(list), 'B5')).toBe('=SUM(B2:B3)')
		expect(judged(list, insertRow(4))).toEqual({ kind: 'whole', axis: 'row' })
		// (One reference moves with its row, the other doesn't; one loses its cells.)
		const mixed = spreadsheetWith({ A1: 'a', B1: '1', A2: 'b', B2: '=B1+B3', A3: 'c', B3: '3', A4: 'd', B4: '=B1*B2' })
		expect(judged(mixed, insertRow(3))).toEqual({ kind: 'whole', axis: 'row' })
		expect(inputOf(deleteRow(1)(mixed), 'B3')).toBe('=#REF!*B1')
		expect(judged(mixed, deleteRow(1))).toEqual({ kind: 'whole', axis: 'row' })
		// (Columns the same: a total to the right of the months it adds up.)
		const months = spreadsheetWith({ A1: 'jan', B1: 'feb', C1: 'sum', A2: '1', B2: '2', C2: '=SUM(A2:B2)' })
		expect(judged(months, (s) => insertLines(s, 's1', 'col', 2, 1))).toEqual({ kind: 'whole', axis: 'col' })
	})

	test('rows of nothing but lookups, alike but for what they read, are still told apart', () => {
		const lookups = spreadsheetWith({ A1: '=Data!A1', B1: '=Data!B1', A2: '=Data!A2', B2: '=Data!B2', A3: '=Data!A3', B3: '=Data!B3', 'Data!A1': 'x' }, ['Data'])
		expect(judged(lookups, (s) => moveLines(s, 's1', 'row', 0, 1, 2))).toEqual({ kind: 'whole', axis: 'row' })
	})

	test('a line emptied while an empty one is filled that holds one of its cells is in doubt: it may be the same one, typed in as it moved', () => {
		const emptied = all(typeIn('A5', ''), typeIn('B5', ''), typeIn('C5', ''))
		expect(judged(shown, all(insertRow(5), typeIn('B6', '40')))).toEqual({ kind: 'doubt', axis: 'row' })
		expect(judged(shown, all(emptied, typeIn('A8', 'e'), typeIn('B8', '40'), typeIn('C8', 'nd')))).toEqual({ kind: 'doubt', axis: 'row' })
		const total = spreadsheetWith({ A1: 'x', B1: '1', A2: 'Total', B2: '=SUM(B1:B1)' })
		expect(judged(total, all(insertRow(2), typeIn('A3', 'Sum')))).toEqual({ kind: 'doubt', axis: 'row' })
		// (A record cleared and another typed in at the end: nothing of it is there, or not in its column.)
		expect(judged(shown, all(emptied, typeIn('A8', 'e'), typeIn('B8', '40'), typeIn('C8', 'ne')))).toBeNull()
		expect(judged(shown, all(emptied, typeIn('B8', 'd')))).toBeNull()
		// (Emptied alone, or filled alone, it moved nothing.)
		expect(judged(shown, all(typeIn('A5', ''), typeIn('B5', ''), typeIn('C5', '')))).toBeNull()
		expect(judged(shown, all(typeIn('A6', 'e'), typeIn('B6', '0')))).toBeNull()
	})

	test('a line whose every cell changed, some still filled, is in doubt: a row, a column', () => {
		expect(judged(shown, all(typeIn('A3', 'x'), typeIn('B3', '9'), typeIn('C3', 'y')))).toEqual({ kind: 'doubt', axis: 'row' })
		const column = all(...[1, 2, 3, 4, 5].map((row) => typeIn(`C${row}`, `new${row}`)))
		expect(judged(shown, column)).toEqual({ kind: 'doubt', axis: 'col' })
	})

	test('cells typed over, cleared, or pasted beside others are cells', () => {
		const changes = [typeIn('B3', '9'), all(typeIn('A3', 'x'), typeIn('B3', '9')), all(typeIn('A5', ''), typeIn('B5', ''), typeIn('C5', '')), all(typeIn('B3', '4'), typeIn('C3', 'na'))]
		for (const change of changes) expect(judged(shown, change)).toBeNull()
	})

	test('a cell only made bold elsewhere holds what it held', () => {
		const bold = all(typeIn('A3', '**b**'), typeIn('B3', '**3**'), typeIn('C3', '**nb**'))
		expect(judged(shown, bold)).toBeNull()
	})

	test('part of a record cut and pasted is cells; the whole record looks moved', () => {
		expect(judged(shown, cut('B3:C3', 'E8'))).toBeNull()
		expect(judged(shown, cut('A3:C3', 'A8'))).toEqual({ kind: 'whole', axis: 'row' })
	})

	/** `rows` records under a title: a tag, a number, a word and a formula, each the same in every row where `alike`. */
	const long = (rows: number, alike: boolean) => {
		const cells = Array.from({ length: rows }, (_, i) => [`A${i + 2}`, `B${i + 2}`, `C${i + 2}`, `D${i + 2}`].map((cell, col) => ({ sheet: 's1', cell, input: ['r', '7', 'open', `=B${i + 2}*2`][col] + (alike || col > 1 ? '' : i) })))
		return { ...spreadsheetWith({ A1: 'tag' }), cells: [{ sheet: 's1', cell: 'A1', input: 'tag' }, ...cells.flat()] }
	}
	/** Column `col` of every row from the second to `last` holding `input` (null: nothing), whatever it held. */
	const column =
		(col: string, last: number, input: ((row: number) => string) | null): Change =>
		(s) => {
			const kept = s.cells.filter(({ cell }) => cell === `${col}1` || !cell.startsWith(col))
			return { ...s, cells: [...kept, ...(input ? Array.from({ length: last - 1 }, (_, i) => ({ sheet: 's1', cell: `${col}${i + 2}`, input: input(i + 2) })) : [])] }
		}

	test.each<[string, (rows: number) => Change]>([
		['filled', (rows) => column('E', rows + 1, () => 'done')],
		['typed over', (rows) => column('B', rows + 1, (row) => `x${row}`)],
		['typed over with one value', (rows) => column('B', rows + 1, () => 'x')],
		['emptied', (rows) => column('B', rows + 1, null)],
		['typed over with what every other row held', (rows) => column('A', rows + 1, (row) => (row % 2 ? 'r' : 'r0'))]
	])('a column %s down a long table is taken in by looking up each row, never each against every other', (_what, change) => {
		// (Counted, not timed: a fill down 5,000 rows once compared 25 million pairs of rows, 30 s of a frozen app.)
		const lookups = (rows: number, alike: boolean) => {
			const before = long(rows, alike)
			const after = change(rows)(before)
			const changed = arrivedCells(before, after)!
			const { get } = Map.prototype
			let count = 0
			Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
				count++
				return get.call(this, key)
			}
			try {
				judgeArrival(before, after, changed)
			} finally {
				Map.prototype.get = get
			}
			return count
		}
		for (const alike of [true, false]) {
			const [some, twice] = [lookups(400, alike), lookups(800, alike)]
			expect(some).toBeGreaterThan(400)
			expect(twice / some).toBeLessThan(2.2)
		}
	})

	test('a cut put back beside what stayed on its line is cells', () => {
		const taken = cut('B3', 'E8')(shown)
		expect(judged(taken, cut('E8', 'B3'))).toBeNull()
	})
})

describe('which part besides cells changed, and what it does to the history', () => {
	const shown = parseSheet(
		[
			'{"type":"oxidian-sheet","version":1}',
			'{"sheet":"s1","name":"Sheet 1","order":0}',
			'{"sheet":"s2","name":"Data","order":1}',
			'{"sheet":"s1","cell":"A1","input":"1"}',
			'{"name":"Rate","range":"\'Sheet 1\'!A1"}',
			'{"chart":"c1","sheet":"s1","anchor":{"cell":"A1","dx":0,"dy":0,"width":300,"height":200},"definition":{"type":"line","data":{"range":"A1"}}}',
			'{"future":"line"}'
		].join('\n')
	)
	const onSheet = (patch: object): Change => (s) => updateSheet(s, 's1', (sheet) => ({ ...sheet, ...patch }))
	const added = (...lines: string[]): Change => (s) => ({ ...s, broken: [...s.broken, ...lines] })

	test.each<[string, Change, ReturnType<typeof changedBeyondCells>]>([
		['a tab renamed', (s) => renameSheetTo(s, 's2', 'Rates'), 'tabs'],
		['a tab deleted', (s) => deleteSheet(s, 's2'), 'tabs'],
		['cells merged', (s) => mergeCells(s, 's1', [parseRange('A1:B1')!]), 'tabs'],
		['a field of a tab this version does not know', onSheet({ theme: 'night' }), 'unread'],
		['a field of the header this version does not know', (s) => ({ ...s, header: { ...s.header, locale: 'da' } }), 'unread'],
		['a line this version could not read', (s) => ({ ...s, broken: ['{"future":"line","more":1}'] }), 'unread'],
		['a named range renamed', (s) => ({ ...s, names: [{ name: 'Fee', range: "'Sheet 1'!A1" }] }), 'other'],
		['a tab added', (s) => addSheet(s, () => 0.5).spreadsheet, 'settings'],
		['the tabs reordered', (s) => moveSheet(s, 's2', 0), 'settings'],
		['a tab recoloured', (s) => setSheetColor(s, 's2', 'red'), 'settings'],
		['a column resized', (s) => setSizes(s, 's1', 'col', [1], 200), 'settings'],
		['a row resized', (s) => setSizes(s, 's1', 'row', [1], 60), 'settings'],
		['a row hidden', (s) => setHidden(s, 's1', 'row', [3], true), 'settings'],
		['a column hidden', (s) => setHidden(s, 's1', 'col', [3], true), 'settings'],
		['panes frozen', (s) => setFrozen(s, 's1', { rows: 1, cols: 1 }), 'settings'],
		['a filter', onSheet({ filter: { range: 'A1:B3', columns: {} } }), 'settings'],
		['the gridlines hidden', (s) => setFramePart(s, 's1', 'gridlines', false), 'settings'],
		['the headings hidden', (s) => setFramePart(s, 's1', 'headings', false), 'settings'],
		['a named range pointed elsewhere', (s) => ({ ...s, names: [{ name: 'Rate', range: "'Sheet 1'!A2" }] }), 'settings'],
		['a chart', (s) => ({ ...s, charts: s.charts.map((chart) => ({ ...chart, anchor: { ...chart.anchor, dx: 40 } })) }), 'settings'],
		['a line it cannot read', added('{"other":"line"}'), 'unread'],
		['rows of a table among the lines it cannot read', added('| 71 | r70 |', '| 72 | r71 |'), 'combined'],
		['the same of a sheet too big for tables: cells listed', added('D71: hers', 'B3: Rent \\$'), 'combined'],
		['a tab’s name, a chart, a plot, a PDF part and the rest of the section', added('**Sheet 1**', 'Chart: Sales (A1:B3)', 'Chart Spending: Money', 'Plot: Untitled', 'PDF part: a.pdf', '<!-- oxidian-sheet-values -->', '*Only cells with text are listed here; the rest is in the sheet.*'), 'combined'],
		['a cell listed and a line it cannot read', added('D71: hers', '{"other":"line"}'), 'unread'],
		['words that are none of those lines', added('my own words'), 'unread'],
		['such a row and a line it cannot read', added('| 71 | r70 |', '{"other":"line"}'), 'unread'],
		['such a row, and one it could not read gone', (s) => ({ ...s, broken: ['| 71 | r70 |'] }), 'unread'],
		['such a row and a resize', all(added('| 71 | r70 |'), (s) => setSizes(s, 's1', 'col', [1], 200)), 'combined'],
		['such a row and a rename', all(added('| 71 | r70 |'), (s) => renameSheetTo(s, 's2', 'Rates')), 'tabs'],
		['such a row and a named range renamed', all(added('| 71 | r70 |'), (s) => ({ ...s, names: [{ name: 'Fee', range: "'Sheet 1'!A1" }] })), 'other'],
		['a second line for a tab', added('{"sheet":"s1","name":"Sheet 1","order":0,"cols":{"1":90}}'), 'settings'],
		['a second line for a named range', added('{"name":"rate","range":"\'Sheet 1\'!A2"}'), 'settings'],
		['a second line for a chart, a plot, a PDF part', added('{"chart":"c1","sheet":"s1","anchor":{},"definition":{}}', '{"plot":"p1","on":"s1","anchor":{},"source":"y = x"}', '{"pdfPart":"d1","on":"s1","anchor":{},"link":"[[a.pdf]]"}'), 'settings'],
		['a second header', added('{"type":"oxidian-sheet","version":1}'), 'settings'],
		['a chart and a cell on a tab that is not there', added('{"chart":"c9","sheet":"s9","anchor":{},"definition":{}}', '{"sheet":"s9","cell":"A1","input":"x"}'), 'settings'],
		['a second line for a tab, and a line it cannot read', added('{"sheet":"s1","name":"Sheet 1"}', '{"other":"line"}'), 'unread'],
		['a second line for a tab, and a damaged one', added('{"sheet":"s1","name":"Sheet 1"}', '{"sheet":"s1","na'), 'unread'],
		['a second line for a tab, and a row of a table', added('{"sheet":"s1","name":"Sheet 1"}', '| 71 | r70 |'), 'combined'],
		['a rename and an unknown field', all(onSheet({ theme: 'night' }), (s) => renameSheetTo(s, 's2', 'Rates')), 'tabs'],
		['a resize and an unknown field', all(onSheet({ theme: 'night' }), (s) => setSizes(s, 's1', 'col', [1], 200)), 'unread'],
		['a cell alone', typeIn('A1', '2'), null]
	])('%s', (_label, change, part) => {
		// (As it arrives: written by the other device, and read here.)
		expect(changedBeyondCells(changedSettings(shown, parseSheet(serializeSheet(change(shown)))))).toBe(part)
	})

	test('rows of a table that stood among them taken away, some or all: a part it cannot read; one more of the same added: combined', () => {
		const left = added('| 71 | r70 |', '| 72 | r71 |')(shown)
		const change = (broken: string[]) => changedBeyondCells(changedSettings(left, { ...left, broken: [...shown.broken, ...broken] }))
		expect([change([]), change(['| 71 | r70 |'])]).toEqual(['unread', 'unread'])
		expect([change(['| 71 | r70 |', '| 72 | r71 |', '| 71 | r70 |']), change(['| 73 | r72 |'])]).toEqual(['combined', 'combined'])
		expect(change(['| 71 | r70 |', '| 72 | r71 |'])).toBeNull()
		// (The same lines in another order: something besides cells changed, and that is all that is known.)
		expect(change(['| 72 | r71 |', '| 71 | r70 |'])).toBe('settings')
	})

	test('a second line for a tab taken away again, as the next write of the sheet does: a setting', () => {
		const spare = '{"sheet":"s1","name":"Sheet 1","order":0,"cols":{"1":90}}'
		expect(changedBeyondCells(changedSettings(added(spare)(shown), shown))).toBe('settings')
	})
})

test('the sentences, word for word', () => {
	const row = (kind: JudgedMove['kind']) => movedPastNotice(true, { by: { kind, axis: 'row' }, harms: 'values' })
	expect(row('whole')).toBe("your undo wasn't made: what one row of this spreadsheet held was in another row after a change made elsewhere, so its values could end up in the wrong rows.")
	expect(row('part')).toBe("your undo wasn't made: what one row of this spreadsheet held in some of its columns was in another row after a change made elsewhere, so its values could end up in the wrong rows.")
	expect(row('doubt')).toBe("your undo wasn't made: every cell of a row of this spreadsheet was changed elsewhere, so its values could end up in the wrong rows.")
	const column = (kind: JudgedMove['kind']) => movedPastNotice(false, { by: { kind, axis: 'col' }, harms: 'values' })
	expect(column('whole')).toBe("your redo wasn't made: what one column of this spreadsheet held was in another column after a change made elsewhere, so its values could end up in the wrong columns.")
	expect(column('part')).toBe("your redo wasn't made: what one column of this spreadsheet held in some of its rows was in another column after a change made elsewhere, so its values could end up in the wrong columns.")
	expect(column('doubt')).toBe("your redo wasn't made: every cell of a column of this spreadsheet was changed elsewhere, so its values could end up in the wrong columns.")
	const by: LineOp = { kind: 'rows', sheet: 's1', first: 1, cols: [0, 2], order: [2, 1] }
	expect(movedPastNotice(true, { by, harms: 'values' })).toBe("your undo wasn't made: rows were reordered elsewhere since that change, so its values could end up in the wrong rows.")
	expect(movedPastNotice(true, { by, harms: 'changes' })).toBe("your undo wasn't made: rows were reordered elsewhere since that change, so its changes could end up in the wrong rows.")
	expect(movedPastNotice(true, { by, harms: 'formula' })).toBe("your undo wasn't made: rows were reordered elsewhere since that change, so a formula it brings back could read the wrong rows.")
	expect(movedPastNotice(true, { by: { kind: 'move', sheet: 's1', axis: 'row', at: 1, count: 1, to: 3 }, harms: 'chart' })).toBe("your undo wasn't made: rows were moved elsewhere since that change, so a chart it brings back could read the wrong rows.")
	expect(beyondCellsNotice('tabs')).toBe("your earlier changes can't be undone any more: this spreadsheet was changed elsewhere in its tabs' names, its tabs or its merged cells.")
	expect(beyondCellsNotice('unread')).toBe("your earlier changes can't be undone any more: this spreadsheet was changed elsewhere in a part this version of Oxidian can't read.")
	expect(beyondCellsNotice('other')).toBe("your earlier changes can't be undone any more: this spreadsheet was changed elsewhere in more than its cells.")
	expect(beyondCellsNotice('other', true)).toBe("your undone changes can't be made again any more: this spreadsheet was changed elsewhere in more than its cells.")
	expect(beyondCellsNotice('combined')).toBe("your earlier changes can't be undone any more: a change that touched many cells of this spreadsheet was combined with another one.")
	expect(beyondCellsNotice('combined', true)).toBe("your undone changes can't be made again any more: a change that touched many cells of this spreadsheet was combined with another one.")
	expect(besidesCellsNotice(true, true)).toBe("your undo wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its values belong.")
	expect(besidesCellsNotice(false, true)).toBe("your redo wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its values belong.")
	expect(besidesCellsNotice(true, false)).toBe("your undo wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its changes belong.")
	expect(besidesCellsNotice(false, false)).toBe("your redo wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its changes belong.")
})

/*
	──────────────────────────────
	   Two people, real sessions
	──────────────────────────────
*/

let runes: CompiledRunes
let SheetSession: typeof Session

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
})

afterAll(() => runes.remove())

/** One person's device: a session on the note, its text as last written or taken in, the notices it showed. */
interface Device {
	session: Session
	text: string
	notices: string[]
}

/** Two people with one spreadsheet, each change reaching the other before the next is made. */
class Pair {
	arthur: Device
	basia: Device

	/**
	 * @param shown - the spreadsheet both start from
	 * @param live - whether a change of rows or columns arrives named, as bound live, or as text alone
	 */
	constructor(
		shown: Spreadsheet,
		readonly live: boolean
	) {
		const text = serializeSheet(shown)
		this.arthur = this.#device(text)
		this.basia = this.#device(text)
	}

	/** A device that opened the note `text`, its changes written over its own text as a view writes them. */
	#device(text: string): Device {
		const notices: string[] = []
		const host = { openLink() {}, notify: (message: string) => notices.push(message) }
		const made: Device = { text, notices, session: undefined as unknown as Session }
		made.session = new SheetSession(host as unknown as ConstructorParameters<typeof Session>[0], (spreadsheet) => {
			made.text = serializeSheet(spreadsheet)
		})
		made.session.load(parseSheet(text), true)
		return made
	}

	/** Basia makes `change`, or undoes her last, and Arthur takes it in. */
	basiaDoes(change: Change | 'undo') {
		this.#passOn(this.basia, this.arthur, () => (change === 'undo' ? this.basia.session.undo() : this.basia.session.apply(change)))
	}

	/** Basia makes several, or undoes one, and Arthur takes them in together: one arrival, every change of lines named. */
	basiaDoesTogether(...changes: (Change | 'undo')[]) {
		this.#passOn(this.basia, this.arthur, ...changes.map((change) => () => (change === 'undo' ? this.basia.session.undo() : this.basia.session.apply(change))))
	}

	/** Arthur makes `change`, or goes back or on a step, and Basia takes it in. */
	arthurDoes(step: Change | 'undo' | 'redo') {
		this.#passOn(this.arthur, this.basia, () => (typeof step === 'string' ? this.arthur.session[step]() : this.arthur.session.apply(step)))
	}

	/** `from` does each of `acts`; what they made reaches `to` at once, as a view takes it in (`view.ts` `#takeIn`). */
	#passOn(from: Device, to: Device, ...acts: (() => unknown)[]) {
		const base = from.text
		const ops = acts.flatMap((act) => {
			const before = from.session.spreadsheet
			act()
			return lineOpBetween(before, from.session.spreadsheet) ?? []
		})
		if (from.text === base && !ops.length) return
		const merged = mergeSheets(parseSheet(base), to.session.spreadsheet, parseSheet(from.text)).spreadsheet
		to.text = serializeSheet(merged)
		to.session.load(merged, false, { ops: this.live ? ops : [] })
	}
}

/** What Arthur's cell holds. */
const his = (pair: Pair, cell: string, sheet = 's1') => pair.arthur.session.spreadsheet.cells.find((c) => c.sheet === sheet && c.cell === cell)?.input ?? ''
/** Arthur's `step` changes nothing on either device, and he is told `why`; Basia is told nothing. */
const isRefused = (pair: Pair, step: 'undo' | 'redo', why: string) => {
	const was = [pair.arthur.text, pair.basia.text]
	pair.arthur.notices.length = 0
	pair.arthurDoes(step)
	expect(pair.arthur.notices).toEqual([why])
	expect([pair.arthur.text, pair.basia.text]).toEqual(was)
	expect(pair.arthur.text).toBe(pair.basia.text)
	expect(pair.basia.notices).toEqual([])
}
/** Arthur's `step` is made, nobody told anything, and both devices agree. */
const isMade = (pair: Pair, step: 'undo' | 'redo') => {
	const was = pair.arthur.text
	pair.arthurDoes(step)
	expect(pair.arthur.text).not.toBe(was)
	expect([pair.arthur.notices, pair.basia.notices]).toEqual([[], []])
	expect(pair.basia.text).toBe(pair.arthur.text)
}

/** What Arthur does now is undone and redone as ever, down to where he stands: `steps`, each of a kind of its own. */
const asEver = (pair: Pair, steps: Change[] = [typeIn('F4', 'later'), insertRow(4), cut('A2', 'F8'), (s) => setSizes(s, 's1', 'col', [6], 123)]) => {
	pair.arthur.notices.length = 0
	const from = pair.arthur.text
	for (const step of steps) pair.arthurDoes(step)
	const top = pair.arthur.text
	for (const _ of steps) isMade(pair, 'undo')
	expect(pair.arthur.text).toBe(from)
	for (const _ of steps) isMade(pair, 'redo')
	expect(pair.arthur.text).toBe(top)
	for (const _ of steps) isMade(pair, 'undo')
}

describe.each([
	['live, the change of rows named', true],
	['at rest, as text alone', false]
])('%s', (_label, live) => {
	const inserted = live ? named('inserted') : inAnother('row')

	test('a row inserted elsewhere above rows he sorted: nothing is said as it arrives; his undo of the sort is not made, told', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(sortBy('A2:C5'))
		pair.basiaDoes(insertRow(2))
		expect(pair.arthur.notices).toEqual([])
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
	})

	test('a row inserted elsewhere above what he typed: his undo is not made, told, and says so each time it is asked for', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('D3', 'mine'))
		pair.basiaDoes(insertRow(2))
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
		expect(his(pair, 'D4')).toBe('mine')
		expect([pair.arthur.session.history.canUndo, pair.arthur.session.history.canRedo]).toEqual([true, false])
	})

	test('a typed value he had undone: his redo, that would put it on another row, is not made, told', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('D3', 'mine'))
		pair.arthurDoes('undo')
		pair.basiaDoes(insertRow(2))
		isRefused(pair, 'redo', refused('redo', inserted, 'rows'))
	})

	test('what he does after it can be undone, down to the step that is not; then redone; then he types something new', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('D3', 'before'))
		pair.basiaDoes(insertRow(2))
		pair.arthurDoes(typeIn('D4', 'one'))
		pair.arthurDoes(typeIn('D4', 'two'))
		isMade(pair, 'undo')
		isMade(pair, 'undo')
		expect(his(pair, 'D4')).toBe('before')
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
		pair.arthur.notices.length = 0
		isMade(pair, 'redo')
		isMade(pair, 'redo')
		expect(his(pair, 'D4')).toBe('two')
		pair.arthurDoes('undo')
		pair.arthurDoes(typeIn('D4', 'new'))
		expect(pair.arthur.session.history.canRedo).toBe(false)
		isMade(pair, 'undo')
		expect(his(pair, 'D4')).toBe('one')
		isMade(pair, 'undo')
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
	})

	test('two changes of hers, one before and one after a step of his: each step is judged by what came after it alone', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('D3', 'first'))
		pair.basiaDoes(insertRow(2))
		pair.arthurDoes(typeIn('D6', 'second'))
		pair.basiaDoes((s) => insertLines(s, 's1', 'col', 1, 1))
		isRefused(pair, 'undo', refused('undo', live ? named('inserted', 'columns') : inAnother('column'), 'columns'))
		pair.arthur.notices.length = 0
		// (A step made since: undone and redone, it is judged by nothing, and the one behind it by her second change still.)
		pair.arthurDoes(typeIn('E5', 'third'))
		isMade(pair, 'undo')
		isMade(pair, 'redo')
		isMade(pair, 'undo')
		isRefused(pair, 'undo', refused('undo', live ? named('inserted', 'columns') : inAnother('column'), 'columns'))
	})

	test('rows and columns moved: the rows are told, which did move', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('D3', 'mine'))
		pair.basiaDoes((s) => insertLines(s, 's1', 'col', 0, 1))
		pair.basiaDoes(deleteRow(2))
		// (At rest each was judged as it arrived: the first is told.)
		isRefused(pair, 'undo', live ? refused('undo', named('deleted'), 'rows') : refused('undo', inAnother('column'), 'columns'))
	})

	test('a row added elsewhere below everything, and filled: his undo is made, each value beside its record', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.basiaDoes(all(insertRow(7), typeIn('A7', 'new')))
		isMade(pair, 'undo')
		expect([his(pair, 'C3'), his(pair, 'A7')]).toEqual(['nb', 'new'])
	})

	test('cells typed elsewhere, or part of a record cut: his undo is made', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.basiaDoes(typeIn('B4', 'hers'))
		pair.basiaDoes(cut('B5', 'E8'))
		isMade(pair, 'undo')
		expect([his(pair, 'C3'), his(pair, 'E8')]).toEqual(['nb', '1'])
	})

	test('he cuts a value, she adds a row below everything, fills it and types over the pasted value: his undo puts his value back and leaves hers, told; redone, hers stays', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(cut('B3', 'E3'))
		pair.basiaDoes(insertRow(7))
		pair.basiaDoes(typeIn('A7', 'new'))
		pair.basiaDoes(typeIn('E3', 'hers'))
		pair.arthurDoes('undo')
		const left = 'Your undo left Sheet 1!E3 as it is: it was also changed elsewhere.'
		const stands = () => [his(pair, 'B3'), his(pair, 'E3'), his(pair, 'A7'), his(pair, 'C3')]
		expect([stands(), pair.arthur.notices]).toEqual([['3', 'hers', 'new', 'nb'], [left]])
		pair.arthurDoes('redo')
		expect([stands(), pair.arthur.notices]).toEqual([['', 'hers', 'new', 'nb'], [left]])
		expect([pair.basia.text, pair.basia.notices]).toEqual([pair.arthur.text, []])
	})

	test('he cuts a value, she adds a row above it: his undo is not made, told', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(cut('B3', 'E3'))
		pair.basiaDoes(insertRow(2))
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
	})

	test('with nothing to undo, nothing is said', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.basiaDoes(insertRow(2))
		pair.basiaDoes((s) => renameSheetTo(s, 's1', 'Costs'))
		expect(pair.arthur.notices).toEqual([])
	})

	test('rows moved on another tab: his undo here is made, and her tab stays as she left it', () => {
		const pair = new Pair(spreadsheetWith({ ...records, 'Data!A1': 'x', 'Data!A2': 'y' }, ['Data']), live)
		pair.arthurDoes(typeIn('B3', 'mine'))
		pair.arthurDoes(insertRow(4))
		pair.basiaDoes((s) => insertLines(s, 's2', 'row', 0, 1))
		isMade(pair, 'undo')
		isMade(pair, 'undo')
		expect([his(pair, 'B3'), his(pair, 'A4'), his(pair, 'A1', 's2'), his(pair, 'A2', 's2'), his(pair, 'A3', 's2')]).toEqual(['3', 'c', '', 'x', 'y'])
		isMade(pair, 'redo')
		isMade(pair, 'redo')
		expect([his(pair, 'B3'), his(pair, 'A5'), his(pair, 'A2', 's2')]).toEqual(['mine', 'c', 'x'])
	})

	test('rows moved on another tab that a formula he typed over reads: his undo, that would bring the formula back, is not made, told', () => {
		const pair = new Pair(spreadsheetWith({ B2: '=Data!A2', 'Data!A1': 'x', 'Data!A2': 'y' }, ['Data']), live)
		pair.arthurDoes(typeIn('B2', '7'))
		pair.basiaDoes((s) => insertLines(s, 's2', 'row', 0, 1))
		isRefused(pair, 'undo', formulaRefused('undo', inserted, 'rows'))
	})

	test('both, on the tab he typed on and on one his formula reads: the values are told', () => {
		const pair = new Pair(spreadsheetWith({ ...records, B3: '=Data!A2', 'Data!A1': 'x', 'Data!A2': 'y' }, ['Data']), live)
		pair.arthurDoes(typeIn('B3', '7'))
		pair.basiaDoes((s) => insertLines(s, 's2', 'row', 0, 1))
		pair.basiaDoes(insertRow(2))
		isRefused(pair, 'undo', refused('undo', inserted, 'rows'))
	})

	test('a list retyped elsewhere, one entry on another row: his undo is not made, and he is never told a row moved: she typed them', () => {
		const pair = new Pair(spreadsheetWith({ A1: 'Milk', A2: 'Eggs', A3: 'Tea' }), live)
		pair.arthurDoes(typeIn('A3', 'Coffee'))
		pair.basiaDoes(all(typeIn('A1', 'Bread'), typeIn('A2', 'Milk')))
		isRefused(pair, 'undo', refused('undo', inAnother('row'), 'rows'))
	})

	test('all a row held cut to a free row elsewhere, and that taken back: not made, and told where it was, not where it is', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('D3', 'mine'))
		pair.basiaDoes(cut('A4:C4', 'A8'))
		pair.basiaDoes('undo')
		expect([his(pair, 'A4'), his(pair, 'A8')]).toEqual(['c', ''])
		isRefused(pair, 'undo', refused('undo', inAnother('row'), 'rows'))
	})

	test('every cell of a row typed over elsewhere at once: his undo is not made, told it may have moved', () => {
		const pair = new Pair(spreadsheetWith(records), live)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.basiaDoes(all(typeIn('A4', 'x'), typeIn('B4', 'y'), typeIn('C4', 'z')))
		isRefused(pair, 'undo', refused('undo', doubted('row'), 'rows'))
	})
})

describe.each([
	['live', true],
	['at rest', false]
])('his setting of a tab, a range or a chart, and rows or columns changed elsewhere since, %s: his undo gives what hers alone make, or is not made, told', (_label, live) => {
	const chart = { chart: 'c1', sheet: 's1', anchor: { cell: 'E2', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'line', data: { range: "'Sheet 1'!A2:B5" } } } as unknown as Spreadsheet['charts'][number]
	/** Records with a width, a height, a hidden row, two named ranges and a chart from before. */
	const start = all((s) => setSizes(s, 's1', 'col', [1], 90), (s) => setSizes(s, 's1', 'row', [2], 40), (s) => setHidden(s, 's1', 'row', [4], true))({
		...spreadsheetWith(records, [], [{ name: 'Area', range: "'Sheet 1'!A1:C3" }, { name: 'Sums', range: "'Sheet 1'!B1:B3" }]),
		charts: [chart]
	})
	const his: [string, Change][] = [
		["the tab's colour", (s) => setSheetColor(s, 's1', 'red')],
		["the tab's name", (s) => renameSheetTo(s, 's1', 'Costs')],
		['a width', (s) => setSizes(s, 's1', 'col', [2], 200)],
		['a height', (s) => setSizes(s, 's1', 'row', [3], 60)],
		['a row hidden', (s) => setHidden(s, 's1', 'row', [3], true)],
		['a named range pointed elsewhere', (s) => ({ ...s, names: s.names.map((name) => (name.name === 'Sums' ? { ...name, range: "'Sheet 1'!C2:C4" } : name)) })],
		['a chart moved', (s) => ({ ...s, charts: s.charts.map((one) => ({ ...one, anchor: { ...one.anchor, dx: 40 } })) })]
	]
	const hers: [string, Change][] = [
		['a row put in', insertRow(3)],
		['a row deleted', deleteRow(3)],
		['a row moved', (s) => moveLines(s, 's1', 'row', 1, 1, 3)],
		['the rows sorted', sortBy('A2:C5')],
		['a column put in', (s) => insertLines(s, 's1', 'col', 1, 1)],
		['a column deleted', (s) => deleteLines(s, 's1', 'col', 1, 1)],
		['a column moved', (s) => moveLines(s, 's1', 'col', 0, 1, 2)]
	]
	/** How many of his undos were asked for, and made. */
	const count = { asked: 0, made: 0 }

	test.each(his.flatMap(([setting, own]) => hers.flatMap(([change, theirs]) => [false, true].map((back) => ({ setting, change, back, own, theirs })))))('$setting; $change, and taken back: $back', ({ back, own, theirs }) => {
		const pair = new Pair(start, live)
		pair.arthurDoes(own)
		pair.basiaDoes(theirs)
		if (back) pair.basiaDoes('undo')
		const stood = [pair.arthur.text, pair.basia.text]
		pair.arthur.notices.length = 0
		pair.arthurDoes('undo')
		const told = [...pair.arthur.notices]
		expect(pair.basia.text).toBe(pair.arthur.text)
		count.asked++
		if (told.length) {
			// (As if never pressed: and pressed again, it says the same.)
			expect(told).toEqual([expect.stringContaining("your undo wasn't made: ")])
			expect([pair.arthur.text, pair.basia.text]).toEqual(stood)
			pair.arthurDoes('undo')
			expect(pair.arthur.notices).toEqual([...told, ...told])
			return
		}
		count.made++
		expect(pair.arthur.text).toBe(serializeSheet(back ? start : theirs(start)))
		pair.arthurDoes('redo')
		expect(pair.arthur.notices).toEqual([])
		expect([pair.arthur.text, pair.basia.text]).toEqual(stood)
	})

	test('made only past her sort, which moves cells alone, and only his colour and his width, which no row places', () => {
		// (Counted, so that neither more nor fewer are refused unseen. Every other change of hers here takes a width, a
		// height, a range or the chart along; every other setting of his is placed by rows, or names a range that is.)
		expect(count).toEqual({ asked: 98, made: 4 })
	})
})

/*
	──────────────────────────────
	       Proved, or moved back
	──────────────────────────────
	Only a change that was named can be shown to have moved nothing, or to be taken back: these are live.
*/

describe('live, a whole column read by a formula', () => {
	/** Sheet 1's records, and on Totals only the sum of their column B. */
	const total = spreadsheetWith({ ...records, 'Totals!A1': "=SUM('Sheet 1'!B:B)" }, ['Totals'])
	/** What the formula on Totals reads, on Arthur's device. */
	const summed = (pair: Pair) => pair.arthur.session.workbook.value('s2', 0, 0)

	test.each<[string, Change, number]>([
		['added at the end', all(insertRow(6), typeIn('A6', 'e'), typeIn('B6', '20')), 30],
		['inserted in the middle', all(insertRow(3), typeIn('A3', 'e'), typeIn('B3', '20')), 30],
		['deleted', deleteRow(3), 7]
	])('a row %s: his undo of typing over the formula is made, its text and its total right', (_what, hers, sum) => {
		const pair = new Pair(total, true)
		pair.arthurDoes((s) => setInput(s, 's2', { row: 0, col: 0 }, 'typed over'))
		pair.basiaDoes(hers)
		const rows = his(pair, 'A6')
		isMade(pair, 'undo')
		expect([his(pair, 'A1', 's2'), summed(pair), his(pair, 'A6')]).toEqual(["=SUM('Sheet 1'!B:B)", sum, rows])
	})

	test('a column inserted before it: the formula would read another column, and his undo is not made, told', () => {
		const pair = new Pair(total, true)
		pair.arthurDoes((s) => setInput(s, 's2', { row: 0, col: 0 }, 'typed over'))
		pair.basiaDoes((s) => insertLines(s, 's1', 'col', 1, 1))
		isRefused(pair, 'undo', formulaRefused('undo', named('inserted', 'columns'), 'columns'))
	})

	test('on the tab he types on: a row added at the end lets his undo be made, one inserted in the middle does not', () => {
		const table = spreadsheetWith({ ...records, E1: '=SUM(B:B)' })
		const pair = new Pair(table, true)
		pair.arthurDoes(typeIn('B3', '5'))
		pair.basiaDoes(all(insertRow(6), typeIn('A6', 'e'), typeIn('B6', '20')))
		isMade(pair, 'undo')
		expect([his(pair, 'B3'), his(pair, 'E1'), pair.arthur.session.workbook.value('s1', 0, 4), his(pair, 'B6')]).toEqual(['3', '=SUM(B:B)', 30, '20'])
		const middle = new Pair(table, true)
		middle.arthurDoes(typeIn('B3', '5'))
		middle.basiaDoes(insertRow(4))
		isRefused(middle, 'undo', refused('undo', named('inserted'), 'rows'))
	})
})

test.each<[string, number, boolean]>([
	['inside it', 10, false],
	['at its last row', 20, false],
	['just past it', 21, true]
])('live, a formula summing B1:B20 and a row inserted %s', (_where, row, made) => {
	const pair = new Pair(spreadsheetWith({ ...records, 'Totals!A1': "=SUM('Sheet 1'!B1:B20)" }, ['Totals']), true)
	pair.arthurDoes((s) => setInput(s, 's2', { row: 0, col: 0 }, 'typed over'))
	pair.basiaDoes(insertRow(row))
	if (!made) return isRefused(pair, 'undo', formulaRefused('undo', named('inserted'), 'rows'))
	isMade(pair, 'undo')
	expect(pair.arthur.session.workbook.value('s2', 0, 0)).toBe(10)
})

describe('live, moved back', () => {
	/** Arthur types beside a record; Basia makes `changes`, one after another. */
	const after = (...changes: Change[]) => {
		const pair = new Pair(spreadsheetWith(records), true)
		pair.arthurDoes(typeIn('D3', 'mine'))
		for (const change of changes) pair.basiaDoes(change)
		return pair
	}
	const down: Change = (s) => moveLines(s, 's1', 'row', 1, 1, 3)

	test('exactly back: his undo is made again, and nothing else changes', () => {
		const pair = after(down)
		isRefused(pair, 'undo', refused('undo', named('moved'), 'rows'))
		pair.arthur.notices.length = 0
		pair.basiaDoes((s) => moveLines(s, 's1', 'row', 3, 1, 1))
		isMade(pair, 'undo')
		expect(pair.arthur.text).toBe(serializeSheet(spreadsheetWith(records)))
	})

	test('a sort and her undo of it: made again', () => {
		const pair = after(sortBy('A2:C5'))
		pair.basiaDoes('undo')
		isMade(pair, 'undo')
		expect(pair.arthur.text).toBe(serializeSheet(spreadsheetWith(records)))
	})

	test('back but for two rows left swapped, or a row out and a new one in its place: not made, told', () => {
		isRefused(after(down, (s) => moveLines(s, 's1', 'row', 3, 1, 2)), 'undo', refused('undo', named('moved'), 'rows'))
		isRefused(after(deleteRow(4), insertRow(4), typeIn('A4', 'new')), 'undo', refused('undo', named('deleted'), 'rows'))
	})

	test('back around a change of rows of his own: not made, as the two are not known to meet', () => {
		const pair = after(down)
		pair.arthurDoes(insertRow(3))
		pair.basiaDoes((s) => moveLines(s, 's1', 'row', 4, 1, 1))
		isRefused(pair, 'undo', refused('undo', named('moved'), 'rows'))
	})

	test('a row she added at the end while a row of his own stood: his older undos are made once that one is', () => {
		const pair = after()
		pair.arthurDoes(insertRow(3))
		pair.basiaDoes(all(insertRow(7), typeIn('A7', 'e')))
		isMade(pair, 'undo')
		expect(his(pair, 'A6')).toBe('e')
		isMade(pair, 'undo')
		expect(pair.arthur.text).toBe(serializeSheet(typeIn('A6', 'e')(spreadsheetWith(records))))
		isMade(pair, 'redo')
		isMade(pair, 'redo')
		expect([his(pair, 'D4'), his(pair, 'A7')]).toEqual(['mine', 'e'])
	})
})

describe('live, a column he deleted undone while the rows are changed elsewhere, nobody waiting for the others', () => {
	// (Found by the comparison with 0.8.0, seeds 1146 and 971. Undone there, the column came back with its cells
	// at the rows they had: a value of r2 beside an empty row, one of r5 on a row without a name, on every device, unsaid.
	// 0.8.0 didn't bring the column back at all, unsaid.)

	/**
	 * `change` made elsewhere reaches `to`, done on what it shows: named, as a live view does one, or (`raced`) as what the
	 * lines then hold, once a race with this device's own change of columns is settled.
	 */
	const arrives = (to: Device, change: Change, raced = false) => {
		const before = to.session.spreadsheet
		const next = change(before)
		const op = lineOpBetween(before, next)
		expect(op).not.toBeNull()
		to.text = serializeSheet(next)
		to.session.load(next, false, { ops: raced ? [] : [op!] })
	}
	const deleteColumn: Change = (s) => deleteLines(s, 's1', 'col', 1, 1)
	const toldInserted = refused('undo', named('inserted'), 'rows')

	test("seed 1146: a row inserted above r2 before he had it, r1's row moved as he undoes: his undo is not made, told, and r2's value isn't put beside another record", () => {
		// (Carl is this pair's Basia; the third person changes nothing.)
		const pair = new Pair(spreadsheetWith({ A1: 'cA', B1: 'cB', A2: 'r1', A3: 'r2', B3: 'r2B', A4: 'r3' }), true)
		const [arthur, carl] = [pair.arthur, pair.basia]
		carl.session.apply(insertRow(3))
		arthur.session.apply(deleteColumn)
		arrives(arthur, insertRow(3))

		const shown = arthur.text
		arthur.session.undo()
		expect([arthur.text, arthur.notices]).toEqual([shown, [toldInserted]])

		const moveR1: Change = (s) => moveLines(s, 's1', 'row', 1, 1, 3)
		carl.session.apply(moveR1)
		arrives(carl, deleteColumn)
		arrives(arthur, moveR1)
		expect(arthur.text).toBe(serializeSheet(spreadsheetWith({ A1: 'cA', A3: 'r2', A4: 'r1', A5: 'r3' })))
		expect(arthur.text).toBe(carl.text)
		// (Asked for again, it is held back still.)
		isRefused(pair, 'undo', toldInserted)
	})

	test("seed 971: r1's row deleted, a row inserted above r2 as he undoes: his undo is not made, told, and r5's value isn't put on a row without a name", () => {
		const pair = new Pair(spreadsheetWith({ A1: 'cA', B1: 'cE', A2: 'r1', A3: 'r2', A4: 'r5', B4: 'yes' }), true)
		const [arthur, basia] = [pair.arthur, pair.basia]
		arthur.session.apply(deleteColumn)
		basia.session.apply(deleteRow(2))
		arrives(basia, deleteColumn, true)
		arrives(arthur, deleteRow(2), true)

		const shown = arthur.text
		const toldMoved = refused('undo', inAnother('row'), 'rows')
		arthur.session.undo()
		expect([arthur.text, arthur.notices]).toEqual([shown, [toldMoved]])

		basia.session.apply(insertRow(2))
		arrives(arthur, insertRow(2))
		expect(arthur.text).toBe(serializeSheet(spreadsheetWith({ A1: 'cA', A3: 'r2', A4: 'r5' })))
		expect(arthur.text).toBe(basia.text)
		isRefused(pair, 'undo', toldMoved)
	})
})

test('live, empty rows inserted elsewhere above what only his redo holds: his redo is not made, told', () => {
	const pair = new Pair(spreadsheetWith(records), true)
	pair.arthurDoes(typeIn('B9', 'mine'))
	pair.arthurDoes('undo')
	pair.basiaDoes(insertRow(7))
	isRefused(pair, 'redo', refused('redo', named('inserted'), 'rows'))
})

test("this device's own write read back holds nothing back, whatever its cells look like", () => {
	const pair = new Pair(spreadsheetWith(records), true)
	const { session, notices } = pair.arthur
	session.apply(typeIn('C3', 'mine'))
	session.load(all(typeIn('A4', 'x'), typeIn('B4', 'y'), typeIn('C4', 'z'))(session.spreadsheet), false, { own: true })
	session.undo()
	expect(notices).toEqual([])
	expect([inputOf(session.spreadsheet, 'C3'), inputOf(session.spreadsheet, 'A4')]).toEqual(['nb', 'x'])
})

describe('an undo waiting for the others to agree', () => {
	/** Arthur inserts a row and asks to undo it, held back; Basia makes `change`; the others agree. */
	const heldWhile = (change: Change) => {
		const pair = new Pair(spreadsheetWith(records), true)
		const { session, notices } = pair.arthur
		pair.arthurDoes(insertRow(4))
		const held: (() => boolean)[] = []
		session.gate = (_before, _next, retry) => (held.push(retry), false)
		session.undo()
		expect([held.length, notices]).toEqual([1, []])
		pair.basiaDoes(change)
		expect(held[0]()).toBe(false)
		return notices
	}

	test('rows moved elsewhere meanwhile: not made, told why, once', () => {
		expect(heldWhile(insertRow(2))).toEqual([refused('undo', named('inserted'), 'rows')])
	})

	test('a column resized elsewhere meanwhile: not made, told why, once', () => {
		expect(heldWhile((s) => setSizes(s, 's1', 'col', [1], 200))).toEqual([besidesRefused('undo')])
	})

	test('its history ended meanwhile by a change besides cells: told as it ended, and nothing more', () => {
		expect(heldWhile((s) => renameSheetTo(s, 's1', 'Costs'))).toEqual([ended("in its tabs' names, its tabs or its merged cells")])
	})
})

/*
	──────────────────────────────
	  A step across lines she moved
	──────────────────────────────
	A column he deleted, emptied or filled spans every row, and one she reorders by the columns she sees holds no cell of
	it. Brought back by his undo, its cells stood beside other records on both devices, unsaid: a 9 a!, b 7 b! came back as
	d 3 a!, c 5 b! (0.6.0 to 0.8.0; round 3c of the history rebase, `make-column-probe.ts`). Each cell here names its
	record, so a row of two records shows.
*/

/**
 * Rows of `pair`'s devices that aren't one whole record's: cells of more than one in it (`a!` beside `b`; a title names
 * none), a record's cell and no name, or a name that stands in an earlier row too.
 */
const mixed = (pair: Pair) =>
	[pair.arthur, pair.basia].flatMap(({ session }) => {
		const rows = new Map<number, { records: Set<string>; name?: string }>()
		for (const { cell, input } of session.spreadsheet.cells) {
			if (!input || /^(tag|qty|note)$/.test(input)) continue
			const { row } = parseCell(cell)!
			const its = rows.get(row) ?? { records: new Set<string>() }
			if (/^[a-e]([^a-z]|$)/.test(input)) its.records.add(input[0])
			rows.set(row, /^[a-e]\d?$/.test(input) ? { ...its, name: input } : its)
		}
		const names = [...rows.values()].map(({ name }) => name)
		// (With the names' own column taken away, no row has one.)
		const named = names.some(Boolean)
		return [...rows.values()].filter(({ records, name }, i) => records.size > 1 || (named && !name) || (name && names.indexOf(name) < i))
	}).length

describe.each([
	['live', true],
	['at rest', false]
])('a column of notes taken away here, the rest reordered there, %s: the notes are never put beside another record', (_label, live) => {
	const qty = { a: '9', b: '7', c: '5', d: '3' }
	/** Four records under titles, their columns in this order. */
	const table = (columns: readonly ('tag' | 'qty' | 'note')[], twins: boolean) =>
		spreadsheetWith(
			Object.fromEntries(
				columns.flatMap((column, col) => {
					const cells = Object.entries(qty).map(([tag, value]) => (column === 'tag' ? tag : column === 'note' ? `${tag}!` : twins && tag === 'c' ? '9' : value))
					return [column, ...cells].map((input, row) => [`${columnName(col)}${row + 1}`, input])
				})
			)
		)
	const at = (s: Spreadsheet, row: number, col: number) => inputOf(s, `${columnName(col)}${row + 1}`)
	const away: Record<string, (col: number) => Change> = {
		'the column deleted': (col) => (s) => deleteLines(s, 's1', 'col', col, 1),
		'the column emptied': (col) => (s) => clearRanges(s, 's1', [{ start: { row: 1, col }, end: { row: 4, col } }], 'contents'),
		'the column and its title emptied': (col) => (s) => clearRanges(s, 's1', [{ start: { row: 0, col }, end: { row: 4, col } }], 'contents')
	}
	const reordered: Record<string, (range: string, col: number) => Change> = {
		sorted: (range, col) => (s) => sortRange(s, 's1', parseRange(range)!, [{ col, descending: false }], false, (row, c): CellValue => (at(s, row, c) === '' ? '' : Number(at(s, row, c)))),
		'their duplicates removed': (range, col) => (s) => removeDuplicateRows(s, 's1', parseRange(range)!, { header: false, columns: [col] }, (row, c) => at(s, row, c)).spreadsheet
	}
	const places = [
		['the last', ['tag', 'qty', 'note']],
		['the first', ['note', 'tag', 'qty']],
		['a middle', ['tag', 'note', 'qty']]
	] as const
	// (She takes the filled columns by hand, or the table as the app picks it round one of its cells: `dataRegion`.)
	const cases = places.flatMap(([place, columns]) =>
		([['the column deleted', false], ['the column emptied', true], ['the column emptied', false], ['the column and its title emptied', false]] as const).flatMap(([what, byHand]) =>
			(['sorted', 'their duplicates removed'] as const).map((how) => ({ place, columns, what, byHand, how }))
		)
	)

	test.each(cases)('$place, $what, rows $how, picked by hand: $byHand', ({ columns, what, byHand, how }) => {
		const pair = new Pair(table(columns, how !== 'sorted'), live)
		pair.arthurDoes(away[what](columns.indexOf('note')))
		const seen = pair.basia.session.spreadsheet
		// (The premise: no note is left on her sheet before she reorders it.)
		expect(seen.cells.filter((cell) => /^[a-d]!$/.test(cell.input ?? ''))).toEqual([])
		const filled = [0, 1, 2].filter((col) => at(seen, 1, col) !== '')
		const region = dataRegion({ row: 1, col: filled[0] }, (row, col) => at(seen, row, col) === '', { rows: 100, cols: 26 })
		const [from, to] = byHand ? [filled[0], filled.at(-1)!] : [region.start.col, region.end.col]
		pair.basiaDoes(reordered[how](`${columnName(from)}2:${columnName(to)}5`, [0, 1, 2].find((col) => at(seen, 0, col) === 'qty')!))

		// (The table she picks round a tag is the tags alone once the note between them and the numbers is gone, title and
		// all: she parts them from their numbers herself. At rest that reads as tags typed over, so his undo is made: each
		// note comes back beside the number it stood by.)
		if (from === to && !live) {
			isMade(pair, 'undo')
			const { spreadsheet } = pair.arthur.session
			for (const row of [1, 2, 3, 4]) expect(at(spreadsheet, row, 1)).toBe(`${'abcd'[row - 1]}!`)
			return
		}
		isRefused(pair, 'undo', live ? refused('undo', named(how === 'sorted' ? 'reordered' : 'removed'), 'rows') : refused('undo', inAnother('row'), 'rows'))
		if (from !== to) expect(mixed(pair)).toBe(0)
	})
})

describe.each([
	['live', true],
	['at rest', false]
])('every kind of step of his, every change of rows of hers, %s: no row holds two records, whatever he undoes and redoes', (_label, live) => {
	const names = ['a', 'b', 'c', 'd', 'e']
	const table = spreadsheetWith(Object.fromEntries(names.flatMap((name, row) => [[`A${row + 1}`, `${name}${9 - row}`], [`B${row + 1}`, `${name}+`], [`C${row + 1}`, `${name}!`]])))
	const sortDown =
		(range: string, descending = true): Change =>
		(s) =>
			sortRange(s, 's1', parseRange(range)!, [{ col: parseRange(range)!.start.col, descending }], false, valueAt(s))
	const down = (col: string) => all(...names.map((name, row) => typeIn(`${col}${row + 1}`, `${name}*`)))
	const mine: [string, Change[]][] = [
		['typing in one cell', [typeIn('C2', 'b?')]],
		['typing in an empty cell', [typeIn('D2', 'b?')]],
		['the last column deleted', [(s) => deleteLines(s, 's1', 'col', 2, 1)]],
		['the first column deleted', [(s) => deleteLines(s, 's1', 'col', 0, 1)]],
		['the last column emptied', [(s) => clearRanges(s, 's1', [parseRange('C1:C5')!], 'contents')]],
		['a column inserted at the end and filled', [(s) => insertLines(s, 's1', 'col', 3, 1), down('D')]],
		['a column inserted first and filled', [(s) => insertLines(s, 's1', 'col', 0, 1), down('A')]],
		['the last column deleted, and typed again', [(s) => deleteLines(s, 's1', 'col', 2, 1), down('C')]],
		['the last column emptied, and typed again', [(s) => clearRanges(s, 's1', [parseRange('C1:C5')!], 'contents'), down('C')]],
		['a row deleted', [(s) => deleteLines(s, 's1', 'row', 2, 1)]],
		['his own sort', [sortDown('A1:C5')]],
		['a cell cut to the side', [cut('C2', 'F2')]]
	]
	/** Hers, over the columns she sees filled, or fewer. */
	const across = (s: Spreadsheet) => columnName(Math.max(...s.cells.filter((cell) => cell.input).map((cell) => parseCell(cell.cell)!.col)))
	const hers: [string, Change][] = [
		['sorts every column', (s) => sortDown(`A1:${across(s)}5`)(s)],
		['sorts the first two columns alone', sortDown('A1:B5')],
		['sorts some of the rows', sortDown('A2:B4')],
		['removes a duplicate she typed', (s) => removeDuplicateRows(typeInRow(s), 's1', parseRange('A1:B5')!, { header: false, columns: [0] }, valueAt(typeInRow(s))).spreadsheet],
		['moves a row', (s) => moveLines(s, 's1', 'row', 0, 1, 3)],
		['inserts a row above', insertRow(2)],
		['deletes a row', deleteRow(2)]
	]
	/** The third row's record typed again as the second's, whole, for Remove duplicates to find. */
	const typeInRow = (s: Spreadsheet) => all(...['A', 'B', 'C', 'D', 'F'].filter((col) => inputOf(s, `${col}3`)).map((col) => typeIn(`${col}3`, inputOf(s, `${col}2`))))(s)

	test.each(mine.flatMap(([step, his]) => hers.map(([change, hers]) => ({ step, change, his, hers }))))('$step; she $change', ({ his, hers }) => {
		for (const [undone, steps] of [
			[0, ['undo', 'undo', 'undo', 'redo', 'redo']],
			[his.length, ['redo', 'redo', 'undo', 'undo']]
		] as const) {
			const pair = new Pair(table, live)
			for (const change of his) pair.arthurDoes(change)
			for (let i = 0; i < undone; i++) pair.arthurDoes('undo')
			expect(mixed(pair)).toBe(0)
			const before = pair.arthur.text
			pair.basiaDoes(hers)
			// (Hers may find his step gone back to in the order she sorts to: then nothing arrived.)
			const moved = pair.arthur.text !== before
			// (A sort that leaves a column out parts its rows itself, as she sees: his undos must not part more.)
			const parted = mixed(pair)
			const was = pair.arthur.text
			for (const step of steps) {
				pair.arthurDoes(step)
				expect(mixed(pair)).toBeLessThanOrEqual(parted)
				expect(pair.basia.text).toBe(pair.arthur.text)
			}
			// (Nothing changed is nothing unsaid.)
			if (pair.arthur.text === was && moved) expect(pair.arthur.notices.length).toBeGreaterThan(0)
		}
	})
})

test('at rest, a record that came up into the row his Remove duplicates emptied, she having deleted the empty rows above it: his undo is not made, told truly', () => {
	// (Found by the designer's comparison: the sentence said x and 33 were "typed" there after his change. x was moved.)
	const pair = new Pair(spreadsheetWith({ A2: 'a', B2: '1', A3: 'a', B3: '1', A4: 'b', B4: '2', A8: 'x', B8: '3' }), false)
	pair.arthurDoes(removeDuplicatesIn('A2:B4'))
	expect([his(pair, 'A3'), his(pair, 'A4')]).toEqual(['b', ''])
	pair.basiaDoes(all((s) => deleteLines(s, 's1', 'row', 3, 4), typeIn('B4', '33')))
	// (Row 8, emptied, held x and 3; row 4, filled, held nothing.)
	isRefused(pair, 'undo', refused('undo', doubted('row'), 'rows'))
})

test('at rest, one cell of a record put into the row his Remove duplicates emptied: his undo is not made, told what it would take away and never that it was typed', () => {
	const pair = new Pair(spreadsheetWith({ A2: 'a', B2: '1', A3: 'a', B3: '1', A4: 'b', B4: '2', A8: 'x', B8: '3' }), false)
	pair.arthurDoes(removeDuplicatesIn('A2:B4'))
	pair.basiaDoes(all(cut('A8', 'A4'), typeIn('B4', '33')))
	expect([his(pair, 'A8'), his(pair, 'B8')]).toEqual(['', '3'])
	isRefused(pair, 'undo', "your undo wasn't made: it would take away 2 values that are in these cells now: x at Sheet 1!A4; 33 at Sheet 1!B4.")
})

test('at rest, a record cleared elsewhere and another typed in at the end, in one save: his undo is made, above it and below it', () => {
	for (const cell of ['C2', 'C5']) {
		const pair = new Pair(spreadsheetWith(records), false)
		pair.arthurDoes(typeIn(cell, 'mine'))
		pair.basiaDoes(all((s) => clearRanges(s, 's1', [parseRange('A4:C4')!], 'contents'), typeIn('A8', 'e'), typeIn('B8', '99'), typeIn('C8', 'ne')))
		isMade(pair, 'undo')
		expect([his(pair, 'C2'), his(pair, 'C5'), his(pair, 'A4'), his(pair, 'C8')]).toEqual(['na', 'nd', '', 'ne'])
	}
})

describe.each([
	['live', true],
	['at rest', false]
])('a total under a list, an empty row put in above it elsewhere, %s: his undo is not made, told', (_label, live) => {
	const list = spreadsheetWith({ A1: 'item', B1: 'price', C1: 'note', A2: 'Milk', B2: '5', A3: 'Eggs', B3: '7', A4: 'Total', B4: '=SUM(B2:B3)', C4: 'incl. VAT' })
	const right = spreadsheetWith({ A1: 'item', B1: 'jan', C1: 'feb', D1: 'sum', A2: 'Milk', B2: '5', C2: '6', D2: '=SUM(B2:C2)', D3: 'net' })
	test.each<[string, Change]>([
		['of clearing the note beside it', typeIn('C4', '')],
		['of clearing the total itself', typeIn('B4', '')],
		['of deleting its row', deleteRow(4)]
	])('%s', (_what, own) => {
		const pair = new Pair(list, live)
		pair.arthurDoes(own)
		// (Its row deleted, the empty one goes in above the record before it.)
		pair.basiaDoes(insertRow(his(pair, 'A4') ? 4 : 3))
		isRefused(pair, 'undo', refused('undo', live ? named('inserted') : inAnother('row'), 'rows'))
	})

	test('a total to the right of its months, an empty column put in before it', () => {
		const pair = new Pair(right, live)
		pair.arthurDoes(typeIn('D3', ''))
		pair.basiaDoes((s) => insertLines(s, 's1', 'col', 3, 1))
		isRefused(pair, 'undo', refused('undo', live ? named('inserted', 'columns') : inAnother('column'), 'columns'))
	})
})

test('at rest, a sort that leaves his new column out and one row where it was: part of a row is in another, told', () => {
	const pair = new Pair(spreadsheetWith({ A1: 'a5', B1: 'a+', C1: 'a!', A2: 'b1', B2: 'b+', C2: 'b!', A3: 'c3', B3: 'c+', C3: 'c!', A4: 'd4', B4: 'd+', C4: 'd!', A5: 'e2', B5: 'e+', C5: 'e!' }), false)
	pair.arthurDoes((s) => clearRanges(s, 's1', [parseRange('C1:C5')!], 'contents'))
	pair.arthurDoes(all(...[1, 2, 3, 4, 5].map((row) => typeIn(`C${row}`, `n${row}`))))
	pair.basiaDoes((s) => replayOp(s, { kind: 'rows', sheet: 's1', first: 0, cols: [0, 1], order: [4, 3, 2, 1, 0] }))
	isRefused(pair, 'undo', refused('undo', partInAnother, 'rows'))
})

describe.each([
	['live', true],
	['at rest', false]
])('a row he deleted, the columns moved elsewhere, %s: his undo is not made, told in columns', (_label, live) => {
	const table = spreadsheetWith({ A1: 'a1', B1: 'b1', C1: 'c1', A2: 'a2', B2: 'b2', C2: 'c2', A3: 'a3', B3: 'b3', C3: 'c3' })
	test.each<[string, Change, string]>([
		['a column moved', (s) => moveLines(s, 's1', 'col', 0, 1, 2), 'moved'],
		['a column inserted first', (s) => insertLines(s, 's1', 'col', 0, 1), 'inserted'],
		['the first column deleted', (s) => deleteLines(s, 's1', 'col', 0, 1), 'deleted']
	])('%s', (_what, hers, did) => {
		const pair = new Pair(table, live)
		pair.arthurDoes(deleteRow(2))
		pair.basiaDoes(hers)
		isRefused(pair, 'undo', refused('undo', live ? named(did, 'columns') : inAnother('column'), 'columns'))
	})
})

/*
	──────────────────────────────
	        Beyond cells
	──────────────────────────────
*/

describe('a change besides cells made elsewhere', () => {
	/** Arthur makes `steps`; Basia makes `change`. */
	const after = (change: Change, steps: Change[], live = true) => {
		const pair = new Pair(spreadsheetWith({ ...records, 'Data!A1': 'x', 'Data!A2': 'y' }, ['Data'], [{ name: 'Rate', range: "'Sheet 1'!B2" }]), live)
		for (const step of steps) pair.arthurDoes(step)
		pair.basiaDoes(change)
		return pair
	}
	const wider: Change = (s) => setSizes(s, 's1', 'col', [1], 200)
	const sizes = (pair: Pair, sheet = 0) => pair.arthur.session.spreadsheet.sheets[sheet]

	test.each<[string, Change, string]>([
		['a tab renamed', (s) => renameSheetTo(s, 's1', 'Costs'), "in its tabs' names, its tabs or its merged cells"],
		['a tab deleted', (s) => deleteSheet(s, 's2'), "in its tabs' names, its tabs or its merged cells"],
		['cells merged', (s) => mergeCells(s, 's1', [parseRange('E1:F1')!]), "in its tabs' names, its tabs or its merged cells"],
		['a part this version does not know', (s) => updateSheet(s, 's1', (sheet) => ({ ...sheet, theme: 'night' })), "in a part this version of Oxidian can't read"],
		['a field of the header this version does not know', (s) => ({ ...s, header: { ...s.header, locale: 'da' } }), "in a part this version of Oxidian can't read"],
		['a line this version cannot read', (s) => ({ ...s, broken: ['{"future":"line"}'] }), "in a part this version of Oxidian can't read"],
		['a named range renamed', (s) => ({ ...s, names: [{ name: 'Fee', range: "'Sheet 1'!B2" }] }), 'in more than its cells'],
		['a named range deleted', (s) => ({ ...s, names: [] }), 'in more than its cells']
	])('%s: his history ends, told what changed', (_what, change, where) => {
		for (const live of [true, false]) {
			const pair = after(change, [typeIn('C3', 'mine')], live)
			expect(pair.arthur.notices).toEqual([ended(where)])
			expect(pair.arthur.session.history.canUndo).toBe(false)
			pair.arthurDoes('undo')
			expect(his(pair, 'C3')).toBe('mine')
			expect(pair.arthur.notices).toEqual([ended(where)])
		}
	})

	test('a tab renamed once all of his is undone: told that it cannot be made again, never that it cannot be undone', () => {
		const pair = new Pair(spreadsheetWith(records), true)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.arthurDoes('undo')
		pair.basiaDoes((s) => renameSheetTo(s, 's1', 'Costs'))
		expect(pair.arthur.notices).toEqual(["your undone changes can't be made again any more: this spreadsheet was changed elsewhere in its tabs' names, its tabs or its merged cells."])
		expect(pair.arthur.session.history.canRedo).toBe(false)
	})

	test('a named range whose column is deleted elsewhere keeps its name: his history stays, the step from before it not made, told', () => {
		for (const live of [true, false]) {
			const pair = new Pair(spreadsheetWith(records, [], [{ name: 'Rate', range: "'Sheet 1'!E2" }]), live)
			pair.arthurDoes(typeIn('C3', 'mine'))
			pair.basiaDoes((s) => deleteLines(s, 's1', 'col', 4, 1))
			expect(pair.arthur.session.spreadsheet.names.map(({ name }) => name)).toEqual(['Rate'])
			isRefused(pair, 'undo', besidesRefused('undo'))
			asEver(pair)
		}
	})

	test('changed on another tab, or by him too, or the same change: whatever it is, the step from before it is not made', () => {
		const elsewhere = after((s) => setSizes(s, 's2', 'col', [1], 200), [typeIn('C3', 'mine')])
		isRefused(elsewhere, 'undo', besidesRefused('undo'))
		const both = after(wider, [typeIn('C3', 'mine'), (s) => setSizes(s, 's1', 'col', [2], 90)])
		isRefused(both, 'undo', besidesRefused('undo', 'changes'))
		expect(sizes(both).cols).toEqual({ '1': 200, '2': 90 })
		asEver(both)
	})

	test('her change taken in with one of his own not sent yet: only what she changed counts, his own width never', () => {
		const pair = new Pair(spreadsheetWith(records), true)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.arthurDoes(wider)
		// (Her text has his width in it, and a value of hers.)
		pair.basiaDoes(typeIn('B4', 'hers'))
		isMade(pair, 'undo')
		isMade(pair, 'undo')
		expect([his(pair, 'C3'), his(pair, 'B4')]).toEqual(['nb', 'hers'])
	})

	test('a width she changed and put back, and one she put back by hand: there is no exception', () => {
		for (const live of [true, false]) {
			for (const back of ['undo', (s: Spreadsheet) => setSizes(s, 's1', 'col', [1], undefined)] as const) {
				const pair = new Pair(spreadsheetWith(records), live)
				pair.arthurDoes(typeIn('C3', 'mine'))
				pair.arthurDoes((s) => setSizes(s, 's1', 'col', [2], 90))
				const was = pair.arthur.text
				pair.basiaDoes(wider)
				isRefused(pair, 'undo', besidesRefused('undo', 'changes'))
				pair.basiaDoes(back)
				expect(pair.arthur.text).toBe(was)
				isRefused(pair, 'undo', besidesRefused('undo', 'changes'))
			}
		}
	})

	test.each<[string, Change, string[]]>([
		['a column deleted', (s) => deleteLines(s, 's1', 'col', 1, 1), ["'Sheet 1'!A1:B3", "'Sheet 1'!B1:B3"]],
		['the first row deleted', deleteRow(1), ["'Sheet 1'!A1:B3", "'Sheet 1'!B1:B3"]],
		['the last row of the ranges deleted', deleteRow(3), ["'Sheet 1'!A1:B3", "'Sheet 1'!B1:B3"]],
		['a row with a height of its own deleted', deleteRow(2), ["'Sheet 1'!A1:B3", "'Sheet 1'!B1:B3"]],
		['a row put in', insertRow(2), ["'Sheet 1'!A1:B3", "'Sheet 1'!B1:B3"]]
	])('his colour of a tab, and %s elsewhere and that undone, live: the named ranges and heights stay as they are, his undo not made, told', (_what, hers, ranges) => {
		const start = setSizes(spreadsheetWith(records, [], [{ name: 'Area', range: "'Sheet 1'!A1:B3" }, { name: 'Sums', range: "'Sheet 1'!B1:B3" }]), 's1', 'row', [1], 60)
		const pair = new Pair(start, true)
		pair.arthurDoes((s) => setSheetColor(s, 's1', 'red'))
		pair.basiaDoes(hers)
		pair.basiaDoes('undo')
		const { spreadsheet } = pair.arthur.session
		expect([spreadsheet.names.map(({ range }) => range), sizes(pair).rows]).toEqual([ranges, { '1': 60 }])
		isRefused(pair, 'undo', besidesRefused('undo', 'changes'))
	})

	test('his colour of a tab, and a row put in elsewhere that moved nothing but cells: his undo is made, her row stays', () => {
		const pair = new Pair(spreadsheetWith(records), true)
		pair.arthurDoes((s) => setSheetColor(s, 's1', 'red'))
		pair.basiaDoes(insertRow(2))
		isMade(pair, 'undo')
		expect([sizes(pair).color, his(pair, 'A3')]).toEqual([undefined, 'a'])
	})

	test('at rest, his colour of a tab, a column put in elsewhere before one with a width: not made, told', () => {
		const pair = new Pair(setSizes(spreadsheetWith(records), 's1', 'col', [1], 200), false)
		pair.arthurDoes((s) => setSheetColor(s, 's1', 'red'))
		pair.basiaDoes((s) => insertLines(s, 's1', 'col', 1, 1))
		expect(sizes(pair).cols).toEqual({ '2': 200 })
		isRefused(pair, 'undo', besidesRefused('undo', 'changes'))
	})

	test('a row put in elsewhere below his: not made only where it moved something besides cells, told so; else made', () => {
		const chart = { chart: 'c1', sheet: 's1', anchor: { cell: 'A9', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'line', data: { range: "'Sheet 1'!A2:B5" } } } as unknown as Spreadsheet['charts'][number]
		const table = spreadsheetWith(records)
		const moved: [string, Spreadsheet, boolean][] = [
			['nothing there', table, false],
			['a chart below', { ...table, charts: [chart] }, true],
			['a chart above, reading only the records', { ...table, charts: [{ ...chart, anchor: { ...chart.anchor, cell: 'E1' } }] }, false],
			['a height of its own below', setSizes(table, 's1', 'row', [9], 60), true],
			['a height of its own above', setSizes(table, 's1', 'row', [2], 60), false],
			['a named range over the records', { ...table, names: [{ name: 'Area', range: "'Sheet 1'!A1:C5" }] }, false],
			['a named range that goes on below them', { ...table, names: [{ name: 'Area', range: "'Sheet 1'!A1:C20" }] }, true]
		]
		for (const [what, start, counts] of moved) {
			// (Typed on the first free row, it is a change of cells, whatever stands below.)
			const typed = new Pair(start, true)
			typed.arthurDoes(typeIn('C3', 'mine'))
			typed.basiaDoes(typeIn('A6', 'new'))
			isMade(typed, 'undo')
			const pair = new Pair(start, true)
			pair.arthurDoes(typeIn('C3', 'mine'))
			pair.basiaDoes(all(insertRow(6), typeIn('A6', 'new')))
			const was = pair.arthur.text
			pair.arthurDoes('undo')
			expect([what, pair.arthur.notices, pair.arthur.text === was]).toEqual([what, counts ? [besidesRefused('undo')] : [], counts])
		}
	})

	test('a step that changed only a size, a look or a comment never tells of values', () => {
		const looks: Change[] = [(s) => setStyle(s, 's1', [parseRange('A3')!], { fill: 'red' }), typeIn('A3', '**b**'), (s) => setSizes(s, 's1', 'row', [2], 60)]
		for (const look of looks) {
			const pair = new Pair(spreadsheetWith(records), false)
			pair.arthurDoes(look)
			pair.basiaDoes(insertRow(2))
			isRefused(pair, 'undo', lookRefused('undo', inAnother('row'), 'rows'))
		}
		// (By what the step itself changed: at its cell stands another record now, which holds other values.)
		const named = new Pair(spreadsheetWith(records), true)
		named.arthurDoes(looks[0])
		named.basiaDoes(insertRow(2))
		isRefused(named, 'undo', lookRefused('undo', 'rows were inserted elsewhere since that change', 'rows'))
	})

	test('his own resize, a row inserted elsewhere since: his undo is made, her row stays; with a named range the row moved, not', () => {
		const resize: Change = (s) => setSizes(s, 's1', 'col', [2], 90)
		const pair = new Pair(spreadsheetWith(records), true)
		pair.arthurDoes(resize)
		pair.basiaDoes(insertRow(2))
		isMade(pair, 'undo')
		expect([sizes(pair).cols, his(pair, 'A3')]).toEqual([undefined, 'a'])
		isRefused(after(insertRow(2), [resize]), 'undo', besidesRefused('undo', 'changes'))
	})

	test('his own setting that rows place, or columns, and any of those inserted elsewhere since: his undo is not made, told; one they do not place is', () => {
		const start = all((s) => setSizes(s, 's1', 'row', [3], 60), (s) => setSizes(s, 's1', 'col', [1], 90), (s) => ({ ...s, names: [{ name: 'Rate', range: "'Sheet 1'!B2:B3" }] }), (s) => mergeCells(s, 's1', [parseRange('E8:F8')!]))(spreadsheetWith(records))
		const insertCol: Change = (s) => insertLines(s, 's1', 'col', 7, 1)
		const [byRows, byCols] = [lookRefused('undo', named('inserted'), 'rows'), lookRefused('undo', named('inserted', 'columns'), 'columns')]
		// (Her line goes in below and beside everything, so nothing besides cells shows it.)
		const kinds: [string, Change, boolean, boolean][] = [
			['a height taken off', (s) => setSizes(s, 's1', 'row', [3], undefined), true, false],
			['a width', (s) => setSizes(s, 's1', 'col', [2], 200), false, true],
			['a row hidden', (s) => setHidden(s, 's1', 'row', [3], true), true, false],
			['a column hidden', (s) => setHidden(s, 's1', 'col', [2], true), false, true],
			['a row frozen', (s) => setFrozen(s, 's1', { rows: 1 }), true, false],
			['a filter', (s) => updateSheet(s, 's1', (one) => ({ ...one, filter: { range: 'A1:C5', columns: { '0': { hidden: ['a'] } } } })), true, true],
			['a merge', (s) => mergeCells(s, 's1', [parseRange('E9:F9')!]), true, true],
			['merged cells with nothing in them cut to another place', (s) => moveCells(s, 's1', parseRange('E8:F8')!, 's1', parseCell('E9')!), true, true],
			['a named range pointed elsewhere', (s) => ({ ...s, names: [{ name: 'Rate', range: "'Sheet 1'!C2:C3" }] }), true, true],
			['the colour', (s) => setSheetColor(s, 's1', 'red'), false, false],
			['the gridlines', (s) => setFramePart(s, 's1', 'gridlines', false), false, false]
		]
		for (const [what, own, rows, cols] of kinds) for (const [hers, placed, sentence] of [[insertRow(12), rows, byRows], [insertCol, cols, byCols]] as const) {
			const pair = new Pair(start, true)
			const before = pair.arthur.text
			pair.arthurDoes(own)
			pair.basiaDoes(hers)
			const was = pair.arthur.text
			pair.arthurDoes('undo')
			expect([what, pair.arthur.notices, pair.arthur.text]).toEqual([what, placed ? [sentence] : [], placed ? was : before])
			expect(pair.basia.text).toBe(pair.arthur.text)
		}
	})

	test('a last row deleted elsewhere and that undone, come together: nothing shows it, and his undo of a frozen row, that would leave a range and a filter a row short, is not made, told (review, R1)', () => {
		const start = updateSheet({ ...spreadsheetWith({ ...records, D1: '=SUM(Sums)' }), names: [{ name: 'Sums', range: "'Sheet 1'!B2:B5" }] }, 's1', (one) => ({ ...one, filter: { range: 'A1:C5', columns: {} } }))
		for (const [what, own, refusal] of [
			['a frozen row', (s: Spreadsheet) => setFrozen(s, 's1', { rows: 1 }), lookRefused('undo', named('deleted'), 'rows')],
			['the colour', (s: Spreadsheet) => setSheetColor(s, 's1', 'red'), null],
			// (Not needed, but told: a deletion and an insertion are never taken for one taken back, `firstMoving`.)
			['a value', typeIn('C3', 'mine'), refused('undo', named('deleted'), 'rows')]
		] as const) {
			const pair = new Pair(start, true)
			const before = pair.arthur.text
			pair.arthurDoes(own)
			const was = pair.arthur.text
			pair.basiaDoesTogether(deleteRow(5), 'undo')
			expect(pair.arthur.text).toBe(was)
			pair.arthurDoes('undo')
			expect([what, pair.arthur.notices, pair.arthur.text]).toEqual([what, refusal ? [refusal] : [], refusal ? was : before])
			expect([pair.arthur.session.spreadsheet.names[0].range, sizes(pair).filter?.range]).toEqual(["'Sheet 1'!B2:B5", 'A1:C5'])
		}
	})

	test.each<[string, string, Change, Change]>([
		['a row moved down (seed 628)', 'a width', (s) => moveLines(s, 's1', 'row', 1, 1, 3), (s) => setSizes(s, 's1', 'col', [1], 200)],
		['two rows deleted (seed 603)', 'a width', (s) => deleteLines(s, 's1', 'row', 4, 2), (s) => setSizes(s, 's1', 'col', [1], 200)],
		['a column of merged cells deleted (seed 192)', 'a height', (s) => deleteLines(s, 's1', 'col', 3, 1), (s) => setSizes(s, 's1', 'row', [2], 60)]
	])('%s elsewhere and that undone, come together: his undo of %s gives that back alone; the range, the filter and the merged cells stay as they are', (_what, _size, hers, own) => {
		const table = mergeCells({ ...spreadsheetWith({ ...records, A6: 'e', B6: '0', D1: '=SUM(Sums)' }), names: [{ name: 'Sums', range: "'Sheet 1'!B2:B6" }] }, 's1', [parseRange('D1:E1')!])
		const start = updateSheet(table, 's1', (one) => ({ ...one, filter: { range: 'A1:C6', columns: { '0': { hidden: ['z'] } } } }))
		const pair = new Pair(start, true)
		const before = pair.arthur.text
		pair.arthurDoes(own)
		pair.basiaDoesTogether(hers, 'undo')
		isMade(pair, 'undo')
		expect(pair.arthur.text).toBe(before)
		expect([pair.arthur.session.spreadsheet.names[0].range, sizes(pair).filter?.range, sizes(pair).merges]).toEqual(["'Sheet 1'!B2:B6", 'A1:C6', ['D1:E1']])
	})

	test('a column with a width, frozen, with merged cells and a named range on it, deleted elsewhere, that undone and a value typed, come together: his undo of a height gives that back alone, all of those stay (seed 192)', () => {
		const ranged = { ...spreadsheetWith(records), names: [{ name: 'Side', range: "'Sheet 1'!E1:E3" }] }
		const start = all((s) => mergeCells(s, 's1', [parseRange('D1:E1')!]), (s) => setSizes(s, 's1', 'col', [4], 200), (s) => setFrozen(s, 's1', { cols: 5 }))(ranged)
		const pair = new Pair(start, true)
		pair.arthurDoes((s) => setSizes(s, 's1', 'row', [1], 60))
		pair.basiaDoesTogether((s) => deleteLines(s, 's1', 'col', 4, 1), 'undo', typeIn('A10', 'hers'))
		isMade(pair, 'undo')
		expect(pair.arthur.text).toBe(serializeSheet(typeIn('A10', 'hers')(start)))
	})

	describe.each([
		['live', true],
		['at rest', false]
	])('his step on one tab, and a row put in elsewhere on another since, %s: his undo gives back all his step changed besides cells, his redo makes it again', (_label, live) => {
		const list = mergeCells(spreadsheetWith({ ...records, 'Data!A1': 'x', 'Data!A2': 'y', 'Data!D1': 'title' }, ['Data']), 's2', [parseRange('D1:E1')!])
		const start = all((s) => setSizes(s, 's2', 'row', [1], 60), (s) => setHidden(s, 's2', 'row', [3], true), (s) => updateSheet(s, 's2', (one) => ({ ...one, filter: { range: 'A1:B3', columns: {} } })))(list)

		test.each<[string, Change]>([
			['a tab added', (s) => addSheet(s, () => 0.5).spreadsheet],
			['the tab deleted', (s) => deleteSheet(s, 's2')],
			['the tab put before the other', (s) => moveSheet(s, 's2', 0)],
			['the tab recoloured', (s) => setSheetColor(s, 's2', 'red')],
			['a width', (s) => setSizes(s, 's2', 'col', [1], 200)],
			['a height taken off', (s) => setSizes(s, 's2', 'row', [1], undefined)],
			['a filter taken off', (s) => updateSheet(s, 's2', ({ filter: _off, ...one }) => one)],
			['cells merged', (s) => mergeCells(s, 's2', [parseRange('A5:B5')!])],
			['merged cells cut to another place', (s) => moveCells(s, 's2', parseRange('D1:E1')!, 's2', parseCell('D7')!)],
			['a row put in above all of it', (s) => insertLines(s, 's2', 'row', 0, 1)],
			['the row with the height deleted', (s) => deleteLines(s, 's2', 'row', 1, 1)]
		])('%s', (_what, own) => {
			const pair = new Pair(start, live)
			pair.arthurDoes(own)
			pair.basiaDoes(insertRow(2))
			const stood = pair.arthur.text
			const hers = serializeSheet(insertRow(2)(start))
			expect(stood).not.toBe(hers)
			pair.arthurDoes('undo')
			expect([pair.arthur.notices, pair.arthur.text, pair.basia.text]).toEqual([[], hers, hers])
			pair.arthurDoes('redo')
			expect([pair.arthur.notices, pair.arthur.text, pair.basia.text]).toEqual([[], stood, stood])

			// (Undone before her row came: only then does the redo go by what the step had changed besides cells.)
			const undone = new Pair(start, live)
			undone.arthurDoes(own)
			undone.arthurDoes('undo')
			undone.basiaDoes(insertRow(2))
			expect(undone.arthur.text).toBe(hers)
			undone.arthurDoes('redo')
			expect([undone.arthur.notices, undone.arthur.text, undone.basia.text]).toEqual([[], stood, stood])
		})
	})

	test('a row deleted elsewhere and that undone, each come by itself, and what he took off it before: his undo of a filter, a height or a hidden row, that came out a row short or was lost, is not made, told (review, R1)', () => {
		const chart = { chart: 'c1', sheet: 's1', anchor: { cell: 'E3', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'line', data: { range: "'Sheet 1'!A2:B5" } } } as unknown as Spreadsheet['charts'][number]
		const byRows = lookRefused('undo', named('deleted'), 'rows')
		const cases: [string, Change, Change, string][] = [
			['a filter', (s) => updateSheet(s, 's1', (one) => ({ ...one, filter: { range: 'A1:C5', columns: {} } })), (s) => updateSheet(s, 's1', ({ filter: _off, ...one }) => one), byRows],
			['a height', (s) => setSizes(s, 's1', 'row', [4], 70), (s) => setSizes(s, 's1', 'row', [4], undefined), byRows],
			['a hidden row', (s) => setHidden(s, 's1', 'row', [4], true), (s) => setHidden(s, 's1', 'row', [4], false), byRows],
			// (Right without: the chart reads its rows by what they are now. Told all the same, as every such part.)
			['a chart', (s) => ({ ...s, charts: [chart] }), (s) => ({ ...s, charts: [] }), `your undo wasn't made: ${named('deleted')}, so a chart it brings back could read the wrong rows.`]
		]
		for (const together of [false, true]) for (const [what, set, off, refusal] of cases) {
			const pair = new Pair(set(spreadsheetWith(records)), true)
			pair.arthurDoes(off)
			const was = pair.arthur.text
			if (together) pair.basiaDoesTogether(deleteRow(5), 'undo')
			else for (const act of [deleteRow(5), 'undo'] as const) pair.basiaDoes(act)
			expect([what, pair.arthur.text]).toEqual([what, was])
			isRefused(pair, 'undo', refusal)
			asEver(pair)
		}
	})

	test('a chart he moved and undid, a column deleted elsewhere and that undone, come together: his redo, that put it a column off, is not made, told (review, R1)', () => {
		const chart = { chart: 'c1', sheet: 's1', anchor: { cell: 'F2', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'line', data: { range: "'Sheet 1'!A2:B5" } } } as unknown as Spreadsheet['charts'][number]
		const pair = new Pair({ ...spreadsheetWith(records), charts: [chart] }, true)
		pair.arthurDoes((s) => ({ ...s, charts: s.charts.map((one) => ({ ...one, anchor: { ...one.anchor, cell: 'H9' } })) }))
		pair.arthurDoes('undo')
		pair.basiaDoesTogether((s) => deleteLines(s, 's1', 'col', 1, 1), 'undo')
		isRefused(pair, 'redo', `your redo wasn't made: ${named('deleted', 'columns')}, so a chart it brings back could read the wrong columns.`)
		expect(pair.arthur.session.spreadsheet.charts[0].anchor.cell).toBe('F2')
	})

	test('a filter just made, with no choice in it yet, and a value typed elsewhere taken in with it: nothing besides cells was changed elsewhere, and his undo is made', () => {
		// (Merged with a filter not sent yet, as the view merges: it stays as he made it, no choice in it yet.)
		const pair = new Pair(spreadsheetWith(records), true)
		const { session, notices } = pair.arthur
		const base = parseSheet(pair.arthur.text)
		session.apply((s) => updateSheet(s, 's1', (one) => ({ ...one, filter: { range: 'A1:C5', columns: {} } })))
		const merged = mergeSheets(base, session.spreadsheet, typeIn('C3', 'hers')(base)).spreadsheet
		expect(merged.sheets[0].filter).toEqual({ range: 'A1:C5', columns: {} })
		session.load(merged, false)
		session.undo()
		expect(notices).toEqual([])
		expect([session.spreadsheet.sheets[0].filter, inputOf(session.spreadsheet, 'C3')]).toEqual([undefined, 'hers'])
	})

	const chart = { chart: 'c1', sheet: 's2', anchor: { cell: 'A1', dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'line', data: { range: "'Sheet 1'!A2:B5" } } } as unknown as Spreadsheet['charts'][number]

	test('told of a chart only where one comes back: an undo of adding one, or a redo of deleting one, past a row put in elsewhere, tells of its changes', () => {
		const other = { ...chart, chart: 'c2' }
		const moved = { ...chart, anchor: { ...chart.anchor, cell: 'C3' } }
		const [byChart, byChanges] = ([['chart', 'a chart it brings back could read the wrong rows'], ['changes', 'its changes could end up in the wrong rows']] as const).map(([, so]) => (step: 'undo' | 'redo') => `your ${step} wasn't made: ${named('inserted')}, so ${so}.`)
		const cases: [string, Spreadsheet['charts'], Spreadsheet['charts'], (step: 'undo' | 'redo') => string, (step: 'undo' | 'redo') => string][] = [
			['one added', [], [chart], byChanges, byChart],
			['one added beside another', [chart], [chart, other], byChanges, byChart],
			['one deleted', [chart, other], [chart], byChart, byChanges],
			['one moved', [chart, other], [moved, other], byChart, byChart],
			['one put in another’s place', [chart], [other], byChart, byChart],
			['two put in its place', [chart], [other, { ...chart, chart: 'c3' }], byChart, byChart]
		]
		for (const [what, from, to, undo, redo] of cases) {
			const start = { ...spreadsheetWith({ ...records, 'Data!A1': 'x' }, ['Data']), charts: from }
			const undone = new Pair(start, true)
			undone.arthurDoes((s) => ({ ...s, charts: to }))
			undone.basiaDoes(insertRow(2))
			undone.arthurDoes('undo')
			const redone = new Pair(start, true)
			redone.arthurDoes((s) => ({ ...s, charts: to }))
			redone.arthurDoes('undo')
			redone.basiaDoes(insertRow(2))
			redone.arthurDoes('redo')
			expect([what, undone.arthur.notices, redone.arthur.notices]).toEqual([what, [undo('undo')], [redo('redo')]])
		}
	})

	test('a chart or a named range on another tab, reading the rows she moved, that his undo would bring back: not made, told', () => {
		const start = { ...spreadsheetWith({ ...records, 'Data!A1': 'x' }, ['Data'], [{ name: 'Rate', range: "'Sheet 1'!B2" }]), charts: [chart] }
		const byChart = `your undo wasn't made: ${named('inserted')}, so a chart it brings back could read the wrong rows.`
		const cases: [Partial<Spreadsheet>, string][] = [
			[{ charts: [] }, byChart],
			[{ names: [] }, lookRefused('undo', named('inserted'), 'rows')],
			[{ charts: [], names: [] }, byChart]
		]
		for (const [taken, refusal] of cases) {
			const pair = new Pair(start, true)
			pair.arthurDoes((s) => ({ ...s, ...taken }))
			pair.basiaDoes(insertRow(2))
			isRefused(pair, 'undo', refusal)
		}
	})

	test('the same at rest, where which rows moved is not known: not made, told', () => {
		const pair = new Pair({ ...spreadsheetWith({ ...records, 'Data!A1': 'x' }, ['Data']), charts: [chart] }, false)
		pair.arthurDoes((s) => ({ ...s, charts: [] }))
		pair.basiaDoes(insertRow(2))
		isRefused(pair, 'undo', `your undo wasn't made: ${inAnother('row')}, so a chart it brings back could read the wrong rows.`)
	})
})

describe.each([
	['live', true],
	['at rest, as after a restart', false]
])('every kind of change besides cells, %s: no step of his from before it is gone to, told; those since are, and hers stands', (_label, live) => {
	const sheet =
		(patch: object): Change =>
		(s) =>
			updateSheet(s, 's1', (one) => ({ ...one, ...patch }))
	const chartAt =
		(dx: number): Change =>
		(s) => ({ ...s, charts: [{ chart: 'c2', sheet: 's1', anchor: { cell: 'E1', dx, dy: 0, width: 300, height: 200 }, definition: { type: 'line', data: { range: 'A1:B2' } } } as unknown as Spreadsheet['charts'][number]] })
	const nameAt =
		(range: string): Change =>
		(s) => ({ ...s, names: s.names.map((one) => (one.name === 'Rate' ? { ...one, range } : one)) })
	const tabOf = (s: Spreadsheet) => s.sheets.find((one) => one.sheet === 's1')!
	/** Each kind: hers, his own of the same kind, and what shows them. Hers and his differ, and neither is as it was. */
	const kinds: [string, Change, Change, (s: Spreadsheet) => unknown][] = [
		['a column resized', (s) => setSizes(s, 's1', 'col', [1], 200), (s) => setSizes(s, 's1', 'col', [1], 90), (s) => tabOf(s).cols],
		['a row resized', (s) => setSizes(s, 's1', 'row', [1], 60), (s) => setSizes(s, 's1', 'row', [1], 40), (s) => tabOf(s).rows],
		['a column hidden', (s) => setHidden(s, 's1', 'col', [1], true), (s) => setHidden(s, 's1', 'col', [2], true), (s) => tabOf(s).hiddenCols],
		['a row hidden', (s) => setHidden(s, 's1', 'row', [1], true), (s) => setHidden(s, 's1', 'row', [2], true), (s) => tabOf(s).hiddenRows],
		['rows frozen', (s) => setFrozen(s, 's1', { rows: 1, cols: 0 }), (s) => setFrozen(s, 's1', { rows: 2, cols: 1 }), (s) => [tabOf(s).frozenRows, tabOf(s).frozenCols]],
		['columns frozen', (s) => setFrozen(s, 's1', { rows: 0, cols: 1 }), (s) => setFrozen(s, 's1', { rows: 1, cols: 2 }), (s) => [tabOf(s).frozenRows, tabOf(s).frozenCols]],
		['a filter', sheet({ filter: { range: 'A1:C2', columns: { '0': { hidden: ['a'] } } } }), sheet({ filter: { range: 'A1:B2', columns: { '1': { hidden: ['4'] } } } }), (s) => tabOf(s).filter],
		['the gridlines hidden', (s) => setFramePart(s, 's1', 'gridlines', false), (s) => setFramePart(s, 's1', 'headings', false), (s) => tabOf(s).gridlines],
		['the headings hidden', (s) => setFramePart(s, 's1', 'headings', false), (s) => setFramePart(s, 's1', 'gridlines', false), (s) => tabOf(s).headings],
		['a chart added', chartAt(0), chartAt(40), (s) => s.charts],
		['a chart moved', (s) => ({ ...s, charts: s.charts.map((one) => ({ ...one, anchor: { ...one.anchor, cell: 'H9' } })) }), (s) => ({ ...s, charts: s.charts.map((one) => ({ ...one, anchor: { ...one.anchor, dx: 40 } })) }), (s) => s.charts],
		['a chart deleted', (s) => ({ ...s, charts: [] }), chartAt(40), (s) => s.charts],
		['a tab added', (s) => addSheet(s, () => 0.5).spreadsheet, (s) => addSheet(s, () => 0.25).spreadsheet, (s) => s.sheets.map((one) => one.sheet)],
		['a tab moved', (s) => moveSheet(s, 's2', 0), (s) => setSheetColor(s, 's2', 'blue'), (s) => [...s.sheets].sort((a, b) => a.order - b.order).map((one) => one.sheet)],
		['a tab recoloured', (s) => setSheetColor(s, 's1', 'red'), (s) => setSheetColor(s, 's1', 'blue'), (s) => tabOf(s).color],
		['a named range added', (s) => ({ ...s, names: [...s.names, { name: 'Fee', range: "'Sheet 1'!A1" }] }), nameAt("'Sheet 1'!C1"), (s) => s.names],
		['a named range pointed elsewhere', nameAt("'Sheet 1'!A1"), nameAt("'Sheet 1'!C1"), (s) => s.names]
	]
	const start = { ...spreadsheetWith({ ...records, 'Data!A1': 'x' }, ['Data'], [{ name: 'Rate', range: "'Sheet 1'!B1" }]), charts: chartAt(0)(spreadsheetWith({})).charts.map((one) => ({ ...one, chart: 'c1' })) }
	/** What `read` finds on both devices, which must be the same. */
	const both = (pair: Pair, read: (s: Spreadsheet) => unknown) => {
		expect(pair.basia.text).toBe(pair.arthur.text)
		expect(read(pair.basia.session.spreadsheet)).toEqual(read(pair.arthur.session.spreadsheet))
		return read(pair.arthur.session.spreadsheet)
	}
	/** His steps, each of a kind of its own: a value, a sort, a row in and a row out (below what she changes), a cut. */
	const steps: Change[] = [typeIn('C5', 'mine'), sortBy('A3:C5'), insertRow(4), deleteRow(3), cut('A5', 'A9')]

	test.each(kinds)('%s', (_kind, hers, _same, read) => {
		const pair = new Pair(start, live)
		for (const step of steps) pair.arthurDoes(step)
		pair.arthurDoes('undo')
		const without = read(pair.arthur.session.spreadsheet)
		pair.basiaDoes(hers)
		// (Nothing is said as it arrives.)
		expect(pair.arthur.notices).toEqual([])
		const stands = both(pair, read)
		expect(stands).not.toEqual(without)
		// (Each time it is asked for, back or on, and the step stays where it is.)
		for (const step of ['undo', 'redo', 'undo', 'redo'] as const) isRefused(pair, step, besidesRefused(step))
		expect([pair.arthur.session.history.canUndo, pair.arthur.session.history.canRedo]).toEqual([true, true])
		asEver(pair)
		expect(both(pair, read)).toEqual(stands)
		isRefused(pair, 'undo', besidesRefused('undo'))
	})

	// (A tab he adds and takes away again ends her history, told: "a tab renamed or deleted", above.)
	test.each(kinds.filter(([kind]) => kind !== 'a tab added'))('%s, and his own of the same kind: before hers, his undo is not made, told; after hers, it gives hers back', (_kind, hers, same, read) => {
		const pair = new Pair(start, live)
		pair.arthurDoes(same)
		pair.basiaDoes(hers)
		const stands = both(pair, read)
		isRefused(pair, 'undo', besidesRefused('undo', 'changes'))
		expect(both(pair, read)).toEqual(stands)

		const after = new Pair(start, live)
		after.basiaDoes(hers)
		const text = after.arthur.text
		after.arthurDoes(same)
		isMade(after, 'undo')
		expect([after.arthur.text, after.basia.text]).toEqual([text, text])
		isMade(after, 'redo')
	})

	const wider = kinds[0][1]

	test.each<[string, Change, 'values' | 'changes']>([
		['a value typed', steps[0], 'values'],
		['a formula typed', typeIn('E1', '=SUM(B2:B5)'), 'values'],
		['a sort', steps[1], 'values'],
		['duplicates removed', all(removeDuplicatesIn('A2:C5')), 'values'],
		['a row in', steps[2], 'values'],
		['an empty row in, below everything', insertRow(12), 'values'],
		['a row out', steps[3], 'values'],
		['a row moved', (s) => moveLines(s, 's1', 'row', 1, 1, 3), 'values'],
		['a column in', (s) => insertLines(s, 's1', 'col', 1, 1), 'values'],
		['a cut', steps[4], 'values'],
		['a tab added', (s) => addSheet(s, () => 0.5).spreadsheet, 'changes'],
		['a look', (s) => setStyle(s, 's1', [parseRange('A3')!], { fill: 'red' }), 'changes'],
		['a value made bold', typeIn('A3', '**b**'), 'changes'],
		['a height', (s) => setSizes(s, 's1', 'row', [2], 60), 'changes'],
		["the tab's colour", (s) => setSheetColor(s, 's1', 'red'), 'changes']
	])('whatever step of his, and a column resized since: %s: neither its undo nor its redo is made, told', (_what, own, what) => {
		const doubled = typeIn('B4', '4')(start)
		const pair = new Pair(doubled, live)
		pair.arthurDoes(own)
		pair.basiaDoes(wider)
		isRefused(pair, 'undo', besidesRefused('undo', what))
		const undone = new Pair(doubled, live)
		undone.arthurDoes(own)
		undone.arthurDoes('undo')
		undone.basiaDoes(wider)
		isRefused(undone, 'redo', besidesRefused('redo', what))
	})

	test('two of hers, one before and one after a step of his, and a third between his undo and his redo: each step waits behind what came after it', () => {
		const pair = new Pair(start, live)
		pair.arthurDoes(steps[0])
		pair.basiaDoes(wider)
		pair.arthurDoes(typeIn('E4', 'one'))
		pair.arthurDoes(typeIn('E4', 'two'))
		isMade(pair, 'undo')
		pair.basiaDoes(kinds[3][1])
		isRefused(pair, 'redo', besidesRefused('redo'))
		isRefused(pair, 'undo', besidesRefused('undo'))
		asEver(pair)
		expect(both(pair, (s) => [tabOf(s).cols, tabOf(s).hiddenRows, inputOf(s, 'E4')])).toEqual([{ '1': 200 }, [1], 'one'])
	})

	test('rows moved elsewhere too, before it or after: the rows are told, as they say more', () => {
		for (const hers of [[insertRow(2), wider], [wider, insertRow(2)], [all(insertRow(2), wider)]]) {
			const pair = new Pair(spreadsheetWith(records), live)
			pair.arthurDoes(typeIn('C3', 'mine'))
			for (const change of hers) pair.basiaDoes(change)
			isRefused(pair, 'undo', refused('undo', live && hers.length > 1 ? named('inserted') : inAnother('row'), 'rows'))
		}
	})

	test('the note closed and opened again: nothing of his from before is left to undo, nothing said; what he does then is undone and redone as ever', () => {
		const pair = new Pair(start, live)
		const reopen = () => pair.arthur.session.load(parseSheet(pair.arthur.text), true)
		pair.arthurDoes(steps[0])
		pair.basiaDoes(wider)
		reopen()
		const was = pair.arthur.text
		pair.arthurDoes('undo')
		pair.arthurDoes('redo')
		expect([pair.arthur.text, pair.arthur.notices]).toEqual([was, []])
		asEver(pair)
		// (And opened again, a change of hers holds back only what came before it.)
		pair.arthurDoes(typeIn('E4', 'mine'))
		pair.basiaDoes(kinds[3][1])
		isRefused(pair, 'undo', besidesRefused('undo'))
		asEver(pair)
	})
})

/*
	──────────────────────────────
	  What a change of cells can hide
	──────────────────────────────
	As a file, a last row deleted reads as that row emptied, and another record typed there next as that row typed over:
	each is let through as a change of cells, as in 0.8.0. With anything besides cells changed as well, 0.8.0 had ended the
	history; rules that asked what the step does all let one of these through (`undo-past-moves.ts`). Found by the
	designer's whole-file check, by seed, and by the review of a6db68f9 (R1).
*/

describe.each([
	['live', true],
	['at rest', false]
])('a record gone from under his step, or another in its place, and something besides cells changed elsewhere since, %s: not made, told', (_label, live) => {
	const table = spreadsheetWith(records)
	const ranged: Spreadsheet = { ...table, names: [{ name: 'Area', range: "'Sheet 1'!A1:C5" }] }
	const sized = all((s) => setSizes(s, 's1', 'row', [4], 60), (s) => setSizes(s, 's1', 'col', [2], 90))(table)
	const wider: Change = (s) => setSizes(s, 's1', 'col', [0], 200)
	const lastRow = deleteRow(5)
	const lastCol: Change = (s) => deleteLines(s, 's1', 'col', 2, 1)
	const emptied = all(typeIn('A5', ''), typeIn('B5', ''))
	const record = all(typeIn('A5', 'Ham'), typeIn('B5', '9'))
	const noNote = typeIn('C5', '')
	const summed = typeIn('E1', '=SUM(B2:B5)')

	/** What he is told: live, that lines were deleted, where they were; else that something besides cells changed. */
	const told = (step: 'undo' | 'redo', deleted: 'rows' | 'columns' | null) => (live && deleted ? refused(step, named('deleted', deleted), deleted) : besidesRefused(step))

	/** Each of hers its own save. */
	test.each<[string, Spreadsheet, Change, Change[], 'undo' | 'redo', 'rows' | 'columns' | null]>([
		['a cell of the last record emptied; she deletes the row, a named range ends on it (seeds 1158, 1438)', ranged, noNote, [lastRow], 'undo', 'rows'],
		['the same, the row with a height of its own (seeds 1304, 12, 42)', sized, noNote, [lastRow], 'undo', 'rows'],
		['the same, she changes a width after', table, noNote, [lastRow, wider], 'undo', 'rows'],
		['the same, she changes a width before', table, noNote, [wider, lastRow], 'undo', 'rows'],
		['a value typed beside the last record, undone; she deletes the row', ranged, typeIn('D5', 'mine'), [lastRow], 'redo', 'rows'],
		['a cell of the last column emptied; she deletes the column, a named range ends on it', ranged, typeIn('C3', ''), [lastCol], 'undo', 'columns'],
		['the same, the column with a width of its own', sized, typeIn('C3', ''), [lastCol], 'undo', 'columns'],
		['a title emptied; she deletes the column, then types another', ranged, typeIn('C1', ''), [lastCol, all(typeIn('C2', 'p'), typeIn('C3', 'q'))], 'undo', 'columns'],
		['a cell emptied that stood alone on its row and column; she deletes the column, a named range ends on it (seed 1533)', { ...spreadsheetWith({ A2: 'a', B2: 'b', A3: 'c', B3: 'd', E1: 'x' }), names: [{ name: 'Area', range: "'Sheet 1'!A1:E3" }] }, typeIn('E1', ''), [(s) => deleteLines(s, 's1', 'col', 4, 1)], 'undo', 'columns'],
		['a value typed past the last column, undone; she deletes that column, a named range ends on it (seed 25)', ranged, typeIn('D3', 'x'), [lastCol], 'redo', 'columns'],
		['a record pasted on a new row, undone; she changes a width', table, all(typeIn('A6', 'd'), typeIn('B6', '1')), [wider], 'redo', null],
		['a whole record cleared; she changes a width', table, all(noNote, emptied), [wider], 'undo', null],
		['a note emptied; she deletes the row, a named range ends on it, then types another record (R1)', ranged, noNote, [lastRow, record], 'undo', 'rows'],
		['a note emptied; she changes a width, deletes the row, then types another record (R1)', table, noNote, [wider, lastRow, record], 'undo', 'rows'],
		['a note emptied; she deletes the row, then types another record and changes a width (R1)', table, noNote, [lastRow, all(record, wider)], 'undo', 'rows'],
		['a note emptied; she types another name over his, changes a width, types the number (R1)', table, noNote, [typeIn('A5', 'Ham'), wider, typeIn('B5', '9')], 'undo', null],
		['a note emptied; she empties the row, changes a width, types another record (R1, live)', table, noNote, [emptied, wider, record], 'undo', null],
		['a formula typed over; she deletes a row it reads, then types another record there (seed 116)', summed(ranged), typeIn('E1', 'x'), [lastRow, record], 'undo', 'rows'],
		['a formula typed and undone; she changes a width, deletes the last two rows, which it reads, then types another record there (seed 109)', deleteRow(5)(table), typeIn('D2', '=SUM(H2:H4)'), [wider, deleteRow(4), deleteRow(3), all(typeIn('A3', 'Ham'), typeIn('H3', '9'))], 'redo', 'rows']
	])('%s', (_what, start, own, hers, step, deleted) => {
		const pair = new Pair(start, live)
		pair.arthurDoes(own)
		if (step === 'redo') pair.arthurDoes('undo')
		for (const change of hers) pair.basiaDoes(change)
		expect(pair.arthur.notices).toEqual([])
		isRefused(pair, step, told(step, deleted))
		isRefused(pair, step, told(step, deleted))
		asEver(pair)
	})

	test('merged cells he made smaller; she sets a height and takes it off again, then deletes a row they were on: they stay as he made them (seed 37)', () => {
		const pair = new Pair(mergeCells(table, 's1', [parseRange('E5:F6')!]), live)
		pair.arthurDoes((s) => mergeCells(s, 's1', [parseRange('E5:F5')!]))
		pair.basiaDoes((s) => setSizes(s, 's1', 'row', [1], 60))
		pair.basiaDoes('undo')
		pair.basiaDoes(deleteRow(6))
		isRefused(pair, 'undo', live ? lookRefused('undo', named('deleted'), 'rows') : besidesRefused('undo', 'changes'))
		expect(pair.arthur.session.spreadsheet.sheets[0].merges).toEqual(['E5:F5'])
	})

	/** Reads `cell` in a plot that stands at `at`. */
	const plot = (cell: string, at = 'F5') => (s: Spreadsheet) => ({ ...s, charts: [{ chart: 'p1', sheet: 's1', anchor: { cell: at, dx: 0, dy: 0, width: 300, height: 200 }, definition: { type: 'plot', plot: `y = {{${cell}}}*x` } } as unknown as Spreadsheet['charts'][number]] })
	const listed = all(typeIn('B7', '5'), typeIn('B8', '6'))(table)

	test('a plot made to read another cell, two rows deleted elsewhere that it read, and his change undone: his undo is not made, told, where the rows are known; else her undo, that would leave it reading a third (seed 1324)', () => {
		const pair = new Pair(plot('B7')(listed), live)
		pair.arthurDoes(plot('A1'))
		pair.basiaDoes((s) => deleteLines(s, 's1', 'row', 6, 2))
		if (live) {
			isRefused(pair, 'undo', `your undo wasn't made: ${named('deleted')}, so a chart it brings back could read the wrong rows.`)
			pair.basiaDoes('undo')
			expect(pair.basia.notices).toEqual([])
			for (const { session } of [pair.arthur, pair.basia]) expect((session.spreadsheet.charts[0].definition as unknown as { plot: string }).plot).toBe('y = {{A1}}*x')
			return
		}
		pair.arthurDoes('undo')
		const was = [pair.arthur.text, pair.basia.text]
		pair.basia.notices.length = 0
		pair.basiaDoes('undo')
		expect([pair.arthur.text, pair.basia.text]).toEqual(was)
		expect(pair.basia.notices).toEqual([besidesRefused('undo')])
	})

	test('rows deleted elsewhere below his step that move a chart, and nothing else besides cells: his undo is not made, told; nor with them put back', () => {
		const pair = new Pair(plot('A1', 'A12')(table), live)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.basiaDoes(deleteRow(8))
		expect(pair.arthur.session.spreadsheet.charts[0].anchor.cell).toBe('A11')
		isRefused(pair, 'undo', besidesRefused('undo'))
		pair.basiaDoes('undo')
		expect(pair.arthur.session.spreadsheet.charts[0].anchor.cell).toBe('A12')
		isRefused(pair, 'undo', besidesRefused('undo'))
		asEver(pair)
	})

	test('nothing besides cells changed: at rest the last row deleted reads as that row emptied, and his undo is made, as in 0.8.0', () => {
		const pair = new Pair(table, live)
		pair.arthurDoes(noNote)
		pair.basiaDoes(lastRow)
		if (live) isRefused(pair, 'undo', told('undo', 'rows'))
		else isMade(pair, 'undo')
	})
})

/*
	──────────────────────────────
	  A column filled in beside his sort
	──────────────────────────────
	His sort moves the cells of its own columns. Notes she types since in the empty column beside them stand beside the
	records as they are now, so his undo, or his redo, that would reorder those again leaves her notes beside other ones.
*/

describe.each([
	['live', true],
	['at rest', false]
])('a column filled in elsewhere beside the rows his step reorders, %s', (_label, live) => {
	const list = spreadsheetWith({ A1: 'name', B1: 'qty', A2: 'a', B2: '9', A3: 'b', B3: '7', A4: 'c', B4: '7', A5: 'd', B5: '3' })
	const sort = sortBy('A2:B5')
	const notes = all(typeIn('C2', 'one'), typeIn('C3', 'two'))
	const filled = (columns: string, step: 'undo' | 'redo' = 'undo', does = 'reorder') => `your ${step} wasn't made: ${columns} filled in since, beside the rows it would ${does}, so those values could end up beside other rows.`

	test('he sorts, she types notes beside: his undo is not made, told, and her notes stay beside the rows she typed them for', () => {
		const pair = new Pair(list, live)
		pair.arthurDoes(sort)
		pair.basiaDoes(notes)
		isRefused(pair, 'undo', filled('column C on “Sheet 1” was'))
		expect([his(pair, 'A2'), his(pair, 'C2')]).toEqual(['d', 'one'])
	})

	test('she types beside a record without his sort, which stands beside another one here already: his undo, that would put it right, is not made either, told that it could end up wrong, never that it would (review, R1)', () => {
		for (const command of [sort, removeDuplicatesIn('A2:B5')]) {
			const pair = new Pair(list, false)
			const base = pair.basia.text
			pair.arthur.session.apply(command)
			pair.basia.session.apply(typeIn('C5', 'for d'))
			// (Hers is taken in at the address she typed it at, the sort never sent.)
			const merged = mergeSheets(parseSheet(base), pair.arthur.session.spreadsheet, parseSheet(pair.basia.text)).spreadsheet
			pair.arthur.session.load(merged, false)
			expect([his(pair, 'C5'), his(pair, 'A5')]).toEqual(['for d', command === sort ? 'a' : ''])
			pair.arthur.session.undo()
			expect(pair.arthur.notices).toEqual([filled('column C on “Sheet 1” was', 'undo', command === sort ? 'reorder' : 'move')])
			expect(pair.arthur.session.spreadsheet).toEqual(merged)
		}
	})

	test('he undid a sort, she types notes beside, in two columns: his redo is not made, told', () => {
		const pair = new Pair(list, live)
		pair.arthurDoes(sort)
		pair.arthurDoes('undo')
		pair.basiaDoes(all(notes, typeIn('D5', 'three')))
		isRefused(pair, 'redo', filled('columns C and D on “Sheet 1” were', 'redo'))
	})

	test('Remove duplicates, notes typed beside since: his undo, and his redo, are not made, told', () => {
		const pair = new Pair(list, live)
		pair.arthurDoes(removeDuplicatesIn('A2:B5'))
		pair.basiaDoes(typeIn('C4', 'one'))
		isRefused(pair, 'undo', filled('column C on “Sheet 1” was', 'undo', 'move'))
		const redone = new Pair(list, live)
		redone.arthurDoes(removeDuplicatesIn('A2:B5'))
		redone.arthurDoes('undo')
		redone.basiaDoes(typeIn('C5', 'one'))
		isRefused(redone, 'redo', filled('column C on “Sheet 1” was', 'redo', 'move'))
	})

	test('a title alone in the next column joins the one past it to the table', () => {
		const pair = new Pair(typeIn('C1', 'done')(list), live)
		pair.arthurDoes(sort)
		pair.basiaDoes(typeIn('D2', 'one'))
		isRefused(pair, 'undo', filled('column D on “Sheet 1” was'))
	})

	test('a row he moved takes her notes along: his undo is made, each beside its record', () => {
		const pair = new Pair(list, live)
		pair.arthurDoes((s) => moveLines(s, 's1', 'row', 1, 1, 3))
		pair.basiaDoes(typeIn('C4', 'for a'))
		isMade(pair, 'undo')
		expect([his(pair, 'A2'), his(pair, 'C2')]).toEqual(['a', 'for a'])
	})

	test('her notes cleared again: his undo is made', () => {
		const pair = new Pair(list, live)
		pair.arthurDoes(sort)
		pair.basiaDoes(typeIn('C2', 'one'))
		pair.basiaDoes(typeIn('C2', ''))
		isMade(pair, 'undo')
	})

	test('made, as it leaves nothing beside another record: past an empty column, on a row it leaves where it was, below the rows, and a cell filled before his sort and changed since', () => {
		for (const [start, cell] of [
			[list, 'D2'],
			[list, 'C6'],
			[list, 'C3'],
			[typeIn('C3', 'was here')(list), 'C3']
		] as const) {
			const pair = new Pair(start, live)
			pair.arthurDoes(sort)
			pair.basiaDoes(typeIn(cell, 'hers'))
			isMade(pair, 'undo')
			expect(his(pair, cell)).toBe('hers')
		}
	})
})

describe('at rest, merged cells that moved with their rows', () => {
	const merged = mergeCells(typeIn('A7', 'total')(spreadsheetWith(records)), 's1', [parseRange('A7:C7')!])

	test('a row inserted above them: his history stays, and his undo is not made, told the rows moved', () => {
		const pair = new Pair(merged, false)
		pair.arthurDoes(typeIn('C3', 'mine'))
		pair.basiaDoes(insertRow(2))
		expect(pair.arthur.notices).toEqual([])
		isRefused(pair, 'undo', refused('undo', inAnother('row'), 'rows'))
		pair.arthur.notices.length = 0
		pair.arthurDoes(typeIn('C4', 'after'))
		isMade(pair, 'undo')
		expect(pair.arthur.session.spreadsheet.sheets[0].merges).toEqual(['A8:C8'])
	})

	test('others merged elsewhere, or these moved with no row of them seen to move: his history ends, told what is known', () => {
		for (const [hers, told] of [
			[(s: Spreadsheet) => mergeCells(s, 's1', [parseRange('A9:C9')!]), ended("in its tabs' names, its tabs or its merged cells")],
			[
				(s: Spreadsheet) => updateSheet(s, 's1', (sheet) => ({ ...sheet, merges: ['A9:C9'] })),
				"your earlier changes can't be undone any more: merged cells of this spreadsheet are in another place after a change made elsewhere."
			]
		] as const) {
			const pair = new Pair(merged, false)
			pair.arthurDoes(typeIn('C3', 'mine'))
			pair.basiaDoes(hers)
			expect(pair.arthur.notices).toEqual([told])
		}
	})
})

test('live, a row inserted elsewhere above merged cells: nobody changed them, they moved with it, and his history stays; his undo is not made, told of the row', () => {
	const pair = new Pair(mergeCells(typeIn('A7', 'total')(spreadsheetWith(records)), 's1', [parseRange('A7:C7')!]), true)
	pair.arthurDoes(typeIn('C3', 'mine'))
	pair.basiaDoes(insertRow(2))
	expect([pair.arthur.session.spreadsheet.sheets[0].merges, pair.arthur.notices]).toEqual([['A8:C8'], []])
	isRefused(pair, 'undo', refused('undo', named('inserted'), 'rows'))
})
