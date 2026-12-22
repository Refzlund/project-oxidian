import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, formatCell, parseCell, parseRange } from './address'
import { setFormat, setInput, setStyle, updateCells } from './edit'
import { setEmphasis } from './emphasis'
import { unwrapEmphasis } from './engine/input'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { CellValue, Spreadsheet } from './model'
import { removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'
import { sortRange } from './sort'
import { deleteLines, insertLines } from './structure'

/*
	──────────────────────────────
	  What was typed elsewhere, through an undo of rows moved here
	──────────────────────────────
	A sort or a Remove duplicates moves rows within some columns (`reorderRows`): a formula moving with its row has its
	relative references shifted, as when copied, as Sheets does. An undo or redo of one takes the cells that arrived from
	elsewhere since through its op (`arrivedThrough`), a formula typed there among them, shifted the same. A step that would
	take away a value typed elsewhere since isn't made, said (`takenAwayNotice`).
	Drawn by hand with two devices: real sessions (`SheetSession`, compiled for bun) whose saves are written over their
	own text, versions meeting as the view takes one in (`view.ts` `#takeIn`: merged cell by cell, `mergeSheets`, then
	loaded), as `arrived-follows-commands.test.ts` draws its own.

	→ GOTCHA: a formula typed elsewhere since, reading another row than its own, reads another cell once the step is undone
	  or redone, on every device, and nobody is told: Basia's `=B2*10` at D3, c's price reading a's qty after a Remove
	  duplicates, reads the restored duplicate's. As in 0.8.0, a known limit, pinned below. That it goes on reading its cell
	  was built for 0.6.1 and taken out before release with the race repairs (`fix/sheets-races-later`; coordinator,
	  2026-12-22).
*/

let runes: CompiledRunes
let SheetSession: typeof Session

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
})

afterAll(() => runes.remove())

/** One person's device: a real session on the note, its text as it last wrote or took it in, what it was told. */
interface Device {
	/** The view's session: its commands, undo and take-in are the product's own. */
	session: Session
	/** The note's block as this device has it: rewritten on every save, replaced by every arrival it takes in. */
	text: string
	/** The notices it showed, in order. */
	notices: string[]
}

/**
 * @description A device that opened the note `text`, its saves written over its own text as a view writes them.
 * @param text - the note's block, format v1
 * @returns the device, its session loaded
 */
function device(text: string): Device {
	const notices: string[] = []
	const host = { openLink() {}, notify: (message: string) => notices.push(message) }
	const made: Device = { text, notices, session: undefined as unknown as Session }
	made.session = new SheetSession(host as unknown as ConstructorParameters<typeof Session>[0], (spreadsheet) => {
		made.text = serializeSheet(spreadsheet)
	})
	made.session.load(parseSheet(text), true)
	return made
}

/**
 * @description `to` takes in `text`, a version made from `base`: merged cell by cell with its own, and loaded as a view
 * takes in an arrival (`view.ts` `#takeIn`; with nothing of its own unsent, the merge is `text`'s spreadsheet).
 * @param base - the version both `to.text` and `text` were made from
 */
function receive(to: Device, text: string, base: string) {
	const merged = mergeSheets(parseSheet(base), to.session.spreadsheet, parseSheet(text)).spreadsheet
	to.text = serializeSheet(merged)
	to.session.load(merged, false)
}

/** The inputs a device shows on Sheet 1, by address. */
const shown = (made: Device) => Object.fromEntries(made.session.spreadsheet.cells.filter((cell) => cell.sheet === 's1' && cell.input).map((cell) => [cell.cell, cell.input]))

/** What was typed in each cell a device shows on Sheet 1, by address: its input inside any emphasis (`**=B2**` as `=B2`). */
const typedShown = (made: Device) =>
	Object.fromEntries(
		Object.entries(shown(made)).map(([at, input]) => {
			const { start, end } = unwrapEmphasis(input!)
			return [at, input!.slice(start, end)]
		})
	)

/** The value a device calculates at an address on Sheet 1 (`=B2*10` as 70). */
const valueAt = (made: Device, address: string) => {
	const at = parseCell(address)!
	return made.session.value(at.row, at.col, 's1')
}

/**
 * @description A note's block holding `rows` on Sheet 1, format v1: each non-empty input a cell by its address.
 * @param rows - the inputs, row by row ('' for none)
 * @param lines - more of the block's lines, after Sheet 1's (another sheet, a named range)
 * @returns the block
 */
function sheet(rows: readonly (readonly string[])[], lines: readonly string[] = []): string {
	return [
		'{"type":"oxidian-sheet","version":1}',
		'{"sheet":"s1","name":"Sheet 1","order":0}',
		...lines,
		...rows.flatMap((row, r) => row.flatMap((input, c) => (input ? [JSON.stringify({ sheet: 's1', cell: `${columnName(c)}${r + 1}`, input })] : [])))
	].join('\n')
}

/** Labels tag, qty, note and price; a (qty 7), a again (qty 5, a's duplicate by tag) and c (qty 2, its note n). */
const withDuplicate = sheet([
	['tag', 'qty', 'note', 'price'],
	['a', '7', '', ''],
	['a', '5', '', ''],
	['c', '2', 'n', '']
])

/** Labels tag, qty, note and price; a (qty 7), b (qty 5) and c (qty 2), no two alike. */
const threeRecords = sheet([
	['tag', 'qty', 'note', 'price'],
	['a', '7', '', ''],
	['b', '5', '', ''],
	['c', '2', 'n', '']
])

/** Labels tag, qty and total; a (qty 7), a again (qty 5, a's duplicate by tag) and c (qty 2), each total the one above plus its qty. */
const runningTotals = sheet([
	['tag', 'qty', 'total'],
	['a', '7', '=B2'],
	['a', '5', '=C2+B3'],
	['c', '2', '=C3+B4']
])

/**
 * The changes from elsewhere that leave what was typed in every cell as it was, each over cells of one column of Sheet 1:
 * bold and italic as Ctrl+B and Ctrl+I write them (`setEmphasis`, `commands.ts` `toggleEmphasis`: Markdown round the
 * input, `**=C2+B3**`, or a cell style on an empty cell), an underline (a cell style), a number format and a comment.
 * Each is a change to the cell, noted as having arrived, as typing is.
 */
const inputKept = [
	['made bold', (s: Spreadsheet, range: string) => setEmphasis(s, 's1', [parseRange(range)!], 'bold', true)],
	['made italic', (s: Spreadsheet, range: string) => setEmphasis(s, 's1', [parseRange(range)!], 'italic', true)],
	['underlined', (s: Spreadsheet, range: string) => setStyle(s, 's1', [parseRange(range)!], { underline: true })],
	['given a number format', (s: Spreadsheet, range: string) => setFormat(s, 's1', [parseRange(range)!], { kind: 'number', decimals: 2 })],
	[
		'given a comment',
		(s: Spreadsheet, range: string) => {
			const { start, end } = parseRange(range)!
			const at = Array.from({ length: end.row - start.row + 1 }, (_, i) => ({ row: start.row + i, col: start.col }))
			return updateCells(s, 's1', at, (cell, place) => ({ ...(cell ?? { sheet: 's1', cell: formatCell(place) }), comments: [{ thread: 'k3a9x2m1' }] }))
		}
	]
] as const

/**
 * @description `made`'s Remove duplicates of rows 2 to 4 by tag: the second a goes, c moves up to row 3.
 * @param made - the device that runs it
 */
const removesDuplicates = (made: Device) => made.session.apply((s) => removeDuplicateRows(s, 's1', parseRange('A2:D4')!, { header: false, columns: [0] }, (row, col) => made.session.shown(row, col, 's1')).spreadsheet)

/**
 * @description A sort of rows 2 to 4 by qty, ascending: a (7) and c (2) swap rows, b (5) stays in row 3.
 * @param s - the spreadsheet sorted
 * @returns it sorted
 */
function byQty(s: Spreadsheet): Spreadsheet {
	const valueOf = (row: number, col: number): CellValue => {
		const input = s.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input
		return input === undefined ? '' : Number(input)
	}
	return sortRange(s, 's1', parseRange('A2:D4')!, [{ col: 1, descending: false }], false, valueOf)
}

/**
 * @description Arthur runs `command`; Basia takes it in and types `formula` at `at`; Arthur takes that in and undoes
 * the command, with nothing between; Basia takes the undo in.
 * @param start - the note both open
 * @param command - Arthur's command
 * @param at - where Basia types, as she shows the note after the command
 * @param formula - what she types there
 * @returns both devices, each after the last take-in, and what each showed at `at` before the undo
 */
function typedThenUndone(start: string, command: (made: Device) => unknown, at: string, formula: string) {
	const [arthur, basia] = [device(start), device(start)]
	command(arthur)
	const commanded = arthur.text
	receive(basia, commanded, start)
	basia.session.apply((s) => setInput(s, 's1', parseCell(at)!, formula))
	const typed = basia.text
	receive(arthur, typed, commanded)
	const before = [valueAt(arthur, at), valueAt(basia, at)]
	arthur.session.undo()
	receive(basia, arthur.text, typed)
	return { arthur, basia, before }
}

// (Three known limits, pinned as they are in 0.8.0: each formula read a's or c's qty as it was typed, and reads another cell after.)
describe('a formula typed elsewhere goes through an undo or redo of rows moved here as any formula in them does, shifted as when copied', () => {
	test("Remove duplicates undone: Basia's =B2*10 in c's price, reading a's qty, reads the restored duplicate's (50), nobody told", () => {
		const { arthur, basia, before } = typedThenUndone(withDuplicate, removesDuplicates, 'D3', '=B2*10')
		expect(before).toEqual([70, 70])
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '7', A3: 'a', B3: '5', A4: 'c', B4: '2', C4: 'n', D4: '=B3*10' }
		for (const made of [arthur, basia]) {
			expect([shown(made), made.notices]).toEqual([settled, []])
			expect(valueAt(made, 'D4')).toBe(50)
		}
	})

	test("a sort undone: Basia's =B4*10 in c's price (row 2 once sorted), reading a's qty in row 4, reads below the records, nobody told", () => {
		const { arthur, basia, before } = typedThenUndone(threeRecords, (made) => made.session.apply(byQty), 'D2', '=B4*10')
		expect(before).toEqual([70, 70])
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '7', A3: 'b', B3: '5', A4: 'c', B4: '2', C4: 'n', D4: '=B6*10' }
		for (const made of [arthur, basia]) {
			expect([shown(made), made.notices]).toEqual([settled, []])
			expect(valueAt(made, 'D4')).toBe(0)
		}
	})

	test("a sort redone: Basia's =B4*10 in a's price, typed while the sort was undone and reading c's qty, reads below the records, nobody told", () => {
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		arthur.session.apply(byQty)
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, threeRecords)
		basia.session.apply((s) => setInput(s, 's1', parseCell('D2')!, '=B4*10'))
		const typed = basia.text
		receive(arthur, typed, undone)
		expect([valueAt(arthur, 'D2'), valueAt(basia, 'D2')]).toEqual([20, 20])
		arthur.session.redo()
		receive(basia, arthur.text, typed)
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'c', B2: '2', C2: 'n', A3: 'b', B3: '5', A4: 'a', B4: '7', D4: '=B6*10' }
		for (const made of [arthur, basia]) {
			expect([shown(made), made.notices]).toEqual([settled, []])
			expect(valueAt(made, 'D4')).toBe(0)
		}
	})

	// (A range, and a name over the rows: the first shifted with the formula, the second standing still, both over other
	// cells than Basia read.)
	test("Remove duplicates undone: Basia's =SUM(B2:B3) in c's price, over a's and c's qty, adds the duplicate's and c's, nobody told", () => {
		const { arthur, basia, before } = typedThenUndone(withDuplicate, removesDuplicates, 'D3', '=SUM(B2:B3)')
		expect(before).toEqual([9, 9])
		for (const made of [arthur, basia]) {
			expect([shown(made).A4, shown(made).D4, made.notices]).toEqual(['c', '=SUM(B3:B4)', []])
			expect(valueAt(made, 'D4')).toBe(7)
		}
	})

	test("a sort undone: Basia's =INDEX(qtys,1) in b's price, qtys over every qty, reads the first qty as the undo puts it back, nobody told", () => {
		const start = sheet(
			[
				['tag', 'qty', 'note', 'price'],
				['a', '7', '', ''],
				['b', '5', '', ''],
				['c', '2', 'n', '']
			],
			[JSON.stringify({ name: 'qtys', range: "'Sheet 1'!B2:B4" })]
		)
		const { arthur, basia, before } = typedThenUndone(start, (made) => made.session.apply(byQty), 'D3', '=INDEX(qtys,1)')
		expect(before).toEqual([2, 2])
		for (const made of [arthur, basia]) {
			expect([shown(made).A2, shown(made).D3, made.notices]).toEqual(['a', '=INDEX(qtys,1)', []])
			expect(valueAt(made, 'D3')).toBe(7)
		}
	})

	// (A reference to its own row moves with it: the case that goes on reading the same cell.)
	test("guard: Basia's =B3*10 in c's price, reading c's own qty, comes back reading it as before", () => {
		const { arthur, basia, before } = typedThenUndone(withDuplicate, removesDuplicates, 'D3', '=B3*10')
		expect(before).toEqual([20, 20])
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '7', A3: 'a', B3: '5', A4: 'c', B4: '2', C4: 'n', D4: '=B4*10' }
		for (const made of [arthur, basia]) {
			expect([shown(made), made.notices]).toEqual([settled, []])
			expect(valueAt(made, 'D4')).toBe(20)
		}
	})

	// (Arthur's own sort moves a formula already there with its row, its references shifted as when copied, as Sheets
	// does; its undo puts it back as the step had it, off the grid or not.)
	test('guard: a sort here still shifts a formula that arrived before it as when copied, and its undo puts it back as it was', () => {
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		basia.session.apply((s) => setInput(s, 's1', parseCell('D4')!, '=B2*10'))
		const typed = basia.text
		receive(arthur, typed, threeRecords)
		arthur.session.apply(byQty)
		// (c's price moves from row 4 to row 2 with c, and reads two rows up from B2: off the grid.)
		expect(shown(arthur)).toMatchObject({ A2: 'c', D2: '=#REF!*10' })
		arthur.session.undo()
		expect([shown(arthur), arthur.notices]).toEqual([{ A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '7', A3: 'b', B3: '5', A4: 'c', B4: '2', C4: 'n', D4: '=B2*10' }, []])
	})

	test('guard: a sort here of rows holding a formula that arrived before it shifts it as when copied', () => {
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		basia.session.apply((s) => setInput(s, 's1', parseCell('D2')!, '=B3*10'))
		receive(arthur, basia.text, threeRecords)
		arthur.session.apply(byQty)
		// (a's price moves from row 2 to row 4 with a, and reads two rows down from B3: B5, past the records.)
		expect(shown(arthur)).toMatchObject({ A4: 'a', D4: '=B5*10' })
	})

	// (One that arrived before the sort went through it as copied, so the sort's undo takes it back as copied: a step
	// further back puts it in as typed.)
	test('guard: a formula that arrived before a sort comes back as typed when the sort and an older step are undone', () => {
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		arthur.session.apply((s) => setInput(s, 's1', parseCell('C3')!, 'mine'))
		const mine = arthur.text
		receive(basia, mine, threeRecords)
		basia.session.apply((s) => setInput(s, 's1', parseCell('D2')!, '=B4*10'))
		receive(arthur, basia.text, mine)
		arthur.session.apply(byQty)
		expect(shown(arthur)).toMatchObject({ A4: 'a', D4: '=B6*10' })
		arthur.session.undo()
		arthur.session.undo()
		expect([shown(arthur), arthur.notices]).toEqual([{ A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '7', D2: '=B4*10', A3: 'b', B3: '5', A4: 'c', B4: '2', C4: 'n' }, []])
		expect(valueAt(arthur, 'D2')).toBe(20)
	})

	// (One that arrived before the command, outside its columns, still reads its rows as it did before the command once it
	// is undone: the step has it so. Arthur types first: with no history, an arrival is noted nowhere.)
	test("guard: Remove duplicates undone with a formula beside the table that arrived before it: made, the formula as it was", () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		arthur.session.apply((s) => setInput(s, 's1', parseCell('C2')!, 'mine'))
		basia.session.apply((s) => setInput(s, 's1', parseCell('E2')!, '=SUM(B2:B3)'))
		receive(arthur, basia.text, withDuplicate)
		removesDuplicates(arthur)
		expect([shown(arthur).E2, valueAt(arthur, 'E2')]).toEqual(['=SUM(B2:B3)', 9])
		arthur.session.undo()
		expect([shown(arthur).E2, shown(arthur).C2, shown(arthur).A3, arthur.notices]).toEqual(['=SUM(B2:B3)', 'mine', 'a', []])
		expect(valueAt(arthur, 'E2')).toBe(12)
	})

	// (An undo and a redo record their steps afresh: the sort's undo takes Basia's formula through it shifted, its redo
	// back, and the redo of Arthur's typing after it puts it in as she typed it.)
	test('a formula that arrived between a sort and its undo comes back as typed when the sort and a later step are both redone', () => {
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		arthur.session.apply(byQty)
		arthur.session.apply((s) => setInput(s, 's1', parseCell('C3')!, 'mine'))
		arthur.session.undo()
		const sorted = arthur.text
		receive(basia, sorted, threeRecords)
		basia.session.apply((s) => setInput(s, 's1', parseCell('D2')!, '=B4*10'))
		const typed = basia.text
		receive(arthur, typed, sorted)
		arthur.session.undo()
		expect(shown(arthur)).toMatchObject({ A4: 'c', D4: '=B6*10' })
		arthur.session.redo()
		arthur.session.redo()
		expect([shown(arthur), arthur.notices]).toEqual([{ A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'c', B2: '2', C2: 'n', D2: '=B4*10', A3: 'b', B3: '5', C3: 'mine', A4: 'a', B4: '7' }, []])
		expect(valueAt(arthur, 'D2')).toBe(70)
	})
})

/*
	Review 1 of 0.6.1, R1's three (2026-12-22), from its runs as found: Basia types a formula before Arthur's sort reaches
	her, he has it, and he undoes the sort. Neither the sort nor its undo moves her record's row, so his undo leaves her
	formula to the letter, and what she does with it at the same moment meets no change of his.
	→ GOTCHA: made to follow the cells it read, as built for 0.6.1 and taken out, his undo rewrote it: it read another record's
	  qty than she meant (1025), and what she had undone was back (1678), or her bold gone (194), on both devices, unsaid.
*/
describe("a formula typed elsewhere before a sort here was known there, the sort then undone: it stands as typed, as in 0.8.0 (R1's seeds 1025, 1678 and 194)", () => {
	/** A sort of rows 2 to 4 by qty, Z to A: the largest first, the empty last. */
	const zToA = (s: Spreadsheet): Spreadsheet => {
		const valueOf = (row: number, col: number): CellValue => {
			const input = s.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input
			return input === undefined ? '' : Number(input)
		}
		return sortRange(s, 's1', parseRange('A2:C4')!, [{ col: 1, descending: true }], false, valueOf)
	}

	/**
	 * @description Arthur sorts; Basia, without his sort, types `formula` at `at`, which he takes in; then at the same
	 * moment he undoes the sort and she does `then`. Each takes in the other's.
	 * @param qtys - the qty of r2, r3 and r4, in rows 2 to 4 ('' for none)
	 * @returns the two devices, and the tags down his column A once sorted
	 */
	function typedBeforeTheSort(qtys: readonly [string, string, string], at: string, formula: string, then: (session: Session) => void = () => {}) {
		const start = sheet([['tag', 'qty', 'f'], ...qtys.map((qty, i) => [`r${i + 2}`, qty])])
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply(zToA)
		const order = ['A2', 'A3', 'A4'].map((tag) => shown(arthur)[tag])
		basia.session.apply((s) => setInput(s, 's1', parseCell(at)!, formula))
		const typed = basia.text
		receive(arthur, typed, start)
		expect(shown(arthur)[at]).toBe(formula)
		arthur.session.undo()
		then(basia.session)
		const [his, hers] = [arthur.text, basia.text]
		receive(arthur, hers, typed)
		receive(basia, his, typed)
		return { arthur, basia, order }
	}

	test("seed 1025: her =B2*1007 in r3's qty, reading r2's, still reads r2's on both devices, nobody told", () => {
		const { arthur, basia, order } = typedBeforeTheSort(['', '1', '3'], 'B3', '=B2*1007')
		expect(order).toEqual(['r4', 'r3', 'r2'])
		for (const made of [arthur, basia]) expect([shown(made), made.notices]).toEqual([{ A1: 'tag', B1: 'qty', C1: 'f', A2: 'r2', A3: 'r3', B3: '=B2*1007', A4: 'r4', B4: '3' }, []])
	})

	test('seed 1678: she undoes her =B3*1008 as he undoes the sort: it stays gone on both devices, nobody told', () => {
		const { arthur, basia, order } = typedBeforeTheSort(['', '3', ''], 'C4', '=B3*1008', (session) => session.undo())
		expect(order).toEqual(['r3', 'r2', 'r4'])
		for (const made of [arthur, basia]) expect([shown(made), made.notices]).toEqual([{ A1: 'tag', B1: 'qty', C1: 'f', A2: 'r2', A3: 'r3', B3: '3', A4: 'r4' }, []])
	})

	test("seed 194: she makes her =B2*1006 bold as he undoes the sort: bold on both devices, still reading r2's qty, nobody told", () => {
		const { arthur, basia, order } = typedBeforeTheSort(['', '3', ''], 'C4', '=B2*1006', (session) => session.apply((s) => setEmphasis(s, 's1', [parseRange('C4')!], 'bold', true)))
		expect(order).toEqual(['r3', 'r2', 'r4'])
		for (const made of [arthur, basia]) expect([shown(made), made.notices]).toEqual([{ A1: 'tag', B1: 'qty', C1: 'f', A2: 'r2', A3: 'r3', B3: '3', A4: 'r4', C4: '**=B2*1006**' }, []])
	})
})

// (Only its style, format or comment arriving, a formula stays what the command made of it, so the undo gives it back as it was.)
describe('a formula there before a command here, changed elsewhere since in its style, format or comment only, goes through the undo as the command rewrote it', () => {
	for (const [how, touch] of inputKept) {
		test(`Remove duplicates undone: the running totals it moved, ${how} elsewhere since, come back as they were on both devices, c's adding the duplicate's qty`, () => {
			const [arthur, basia] = [device(runningTotals), device(runningTotals)]
			removesDuplicates(arthur)
			const removed = arthur.text
			receive(basia, removed, runningTotals)
			// (c's total moved up with c, shifted as when copied: the one above plus its own qty.)
			expect([shown(basia).C3, valueAt(basia, 'C3')]).toEqual(['=C2+B3', 9])
			basia.session.apply((s) => touch(s, 'C2:C3'))
			const touched = basia.text
			receive(arthur, touched, removed)
			arthur.session.undo()
			receive(basia, arthur.text, touched)
			const settled = { A1: 'tag', B1: 'qty', C1: 'total', A2: 'a', B2: '7', C2: '=B2', A3: 'a', B3: '5', C3: '=C2+B3', A4: 'c', B4: '2', C4: '=C3+B4' }
			for (const made of [arthur, basia]) {
				expect([typedShown(made), made.notices]).toEqual([settled, []])
				expect(valueAt(made, 'C4')).toBe(14)
			}
		})

		test(`Remove duplicates undone with a formula beside the table that arrived before it, ${how} elsewhere since: made, the formula as it was`, () => {
			const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
			arthur.session.apply((s) => setInput(s, 's1', parseCell('C2')!, 'mine'))
			basia.session.apply((s) => setInput(s, 's1', parseCell('E2')!, '=SUM(B2:B3)'))
			const typed = basia.text
			receive(arthur, typed, withDuplicate)
			removesDuplicates(arthur)
			const removed = arthur.text
			receive(basia, removed, typed)
			basia.session.apply((s) => touch(s, 'E2'))
			receive(arthur, basia.text, removed)
			arthur.session.undo()
			expect([typedShown(arthur).E2, shown(arthur).C2, shown(arthur).A3, arthur.notices]).toEqual(['=SUM(B2:B3)', 'mine', 'a', []])
			expect(valueAt(arthur, 'E2')).toBe(12)
		})

		// (The redo takes the duplicate's row away with what changed in it, as a command does, and its undo puts it back so.)
		test(`Remove duplicates redone after the duplicate's tag was ${how} elsewhere: made, and undone again, the tag comes back so`, () => {
			const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
			removesDuplicates(arthur)
			arthur.session.undo()
			const undone = arthur.text
			receive(basia, undone, withDuplicate)
			basia.session.apply((s) => touch(s, 'A3'))
			const touched = basia.text
			receive(arthur, touched, undone)
			const marked = arthur.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === 'A3')
			arthur.session.redo()
			expect([shown(arthur).A3, arthur.notices, arthur.session.history.canRedo]).toEqual(['c', [], false])
			arthur.session.undo()
			expect([arthur.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === 'A3'), arthur.notices]).toEqual([marked, []])
		})
	}
})

// (A Remove duplicates leaves its last rows empty, and its undo deletes them to put the duplicates back between; its redo
// takes the duplicates' rows away again. A value typed elsewhere into one since was deleted by it, silently, on every
// device. Format v1 holds nothing aside, so the step isn't made, said; nothing changes.)
describe("a value typed elsewhere that an undo or redo of Remove duplicates here would take away: it isn't made, said", () => {
	/** The notice of an undo or redo not made for values it would take away, written out in full. */
	const takesAway = (step: 'undo' | 'redo', values: readonly string[]) =>
		`your ${step} wasn't made: it would take away ${values.length === 1 ? 'a value that is in this cell now' : `${values.length} values that are in these cells now`}: ${values.join('; ')}.`

	// (The edit kept is graded on the gate's retry: pressed while typing, an undo drops the typing and makes no step,
	// tab-edit call 6.)
	test("Remove duplicates undone, held at the gate: Basia's d in the row it emptied keeps it from being made once agreed, said; the step, the redo side and the edit stay", () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		removesDuplicates(arthur)
		arthur.session.apply((s) => setInput(s, 's1', parseCell('C2')!, 'mine'))
		arthur.session.undo()
		const removed = arthur.text
		const retry = holdsNextTravel(arthur)
		arthur.session.undo()
		receive(basia, removed, withDuplicate)
		basia.session.apply((s) => setInput(s, 's1', parseCell('A4')!, 'd'))
		receive(arthur, basia.text, removed)
		arthur.session.startEdit({ text: 'typed' })
		const editing = arthur.session.editing
		expect(retry()?.()).toBe(false)
		const kept = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '7', A3: 'c', B3: '2', C3: 'n', A4: 'd' }
		expect([shown(arthur), arthur.notices, arthur.session.editing, arthur.session.history.canUndo, arthur.session.history.canRedo]).toEqual([kept, [takesAway('undo', ['d at Sheet 1!A4'])], editing, true, true])
		arthur.session.cancelEdit()
		arthur.session.redo()
		expect([shown(arthur).C2, shown(arthur).A4]).toEqual(['mine', 'd'])
	})

	test("Remove duplicates undone: Basia's d and 9 in the row it emptied, both named in one notice", () => {
		const { arthur, basia } = typedThenUndone(withDuplicate, removesDuplicates, 'A4', 'd')
		expect(arthur.notices).toEqual([takesAway('undo', ['d at Sheet 1!A4'])])
		basia.session.apply((s) => setInput(s, 's1', parseCell('B4')!, '9'))
		receive(arthur, basia.text, arthur.text)
		arthur.session.undo()
		expect([shown(arthur).A4, shown(arthur).B4, arthur.notices.at(-1)]).toEqual(['d', '9', takesAway('undo', ['d at Sheet 1!A4', '9 at Sheet 1!B4'])])
	})

	test("Remove duplicates undone: Basia's formula in the row it emptied is a value it would take away too", () => {
		const { arthur } = typedThenUndone(withDuplicate, removesDuplicates, 'D4', '=B3*10')
		expect([shown(arthur).D4, arthur.notices]).toEqual(['=B3*10', [takesAway('undo', ['=B3*10 at Sheet 1!D4'])]])
	})

	test("Remove duplicates redone: Basia's x in the duplicate's note, typed while it was undone, keeps it from being made, said", () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		removesDuplicates(arthur)
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, withDuplicate)
		basia.session.apply((s) => setInput(setInput(s, 's1', parseCell('C3')!, 'x'), 's1', parseCell('D3')!, 'y'))
		receive(arthur, basia.text, undone)
		arthur.session.redo()
		expect([shown(arthur).A3, shown(arthur).C3, shown(arthur).D3, arthur.notices, arthur.session.history.canRedo]).toEqual(['a', 'x', 'y', [takesAway('redo', ['x at Sheet 1!C3', 'y at Sheet 1!D3'])], true])
	})

	// (A notice is plain text: a formula or value made bold is quoted as typed, never with the `**` Ctrl+B wrote round it.)
	test("Remove duplicates undone: Basia's bold d and bold =B3*10 in the row it emptied: both quoted without their Markdown", () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		removesDuplicates(arthur)
		const removed = arthur.text
		receive(basia, removed, withDuplicate)
		const typed = setInput(setInput(basia.session.spreadsheet, 's1', parseCell('A4')!, 'd'), 's1', parseCell('D4')!, '=B3*10')
		basia.session.apply(() => setEmphasis(typed, 's1', [parseRange('A4')!, parseRange('D4')!], 'bold', true))
		receive(arthur, basia.text, removed)
		expect([shown(arthur).A4, shown(arthur).D4]).toEqual(['**d**', '**=B3*10**'])
		arthur.session.undo()
		expect(arthur.notices).toEqual([takesAway('undo', ['d at Sheet 1!A4', '=B3*10 at Sheet 1!D4'])])
	})

	// (A formula of hers elsewhere reads the value the undo would take away: nothing changes, so it goes on reading it.)
	test("Remove duplicates undone: Basia's 9 in the row it emptied and =B4*10 above it, reading that 9: not made, said of the 9", () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		removesDuplicates(arthur)
		const removed = arthur.text
		receive(basia, removed, withDuplicate)
		basia.session.apply((s) => setInput(setInput(s, 's1', parseCell('B4')!, '9'), 's1', parseCell('D2')!, '=B4*10'))
		receive(arthur, basia.text, removed)
		arthur.session.undo()
		expect([shown(arthur).A3, shown(arthur).B4, valueAt(arthur, 'D2')]).toEqual(['c', '9', 90])
		expect(arthur.notices).toEqual([takesAway('undo', ['9 at Sheet 1!B4'])])
	})

	// (A step not made stays where it was: the next undo tries it again, and goes once nothing is taken away by it, then
	// the one beyond it goes.)
	test('an undo not made stays the next one: made once her value is cleared, then the step beyond it is undone', () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		arthur.session.apply((s) => setInput(s, 's1', parseCell('C2')!, 'mine'))
		removesDuplicates(arthur)
		const removed = arthur.text
		receive(basia, removed, withDuplicate)
		basia.session.apply((s) => setInput(s, 's1', parseCell('A4')!, 'd'))
		const typed = basia.text
		receive(arthur, typed, removed)
		arthur.session.undo()
		arthur.session.undo()
		expect([shown(arthur).A3, shown(arthur).A4, arthur.notices]).toEqual(['c', 'd', [takesAway('undo', ['d at Sheet 1!A4']), takesAway('undo', ['d at Sheet 1!A4'])]])
		basia.session.apply((s) => setInput(s, 's1', parseCell('A4')!, undefined))
		receive(arthur, basia.text, typed)
		arthur.session.undo()
		expect([shown(arthur).A3, shown(arthur).A4, shown(arthur).C2, arthur.notices.length]).toEqual(['a', 'c', 'mine', 2])
		arthur.session.undo()
		expect([shown(arthur).C2, arthur.notices.length, arthur.session.history.canUndo]).toEqual([undefined, 2, false])
	})

	// (Why the notice says what to do nowhere: the one who reads it can't make it go. Their own clear of the value is a
	// step of theirs, which the next undo takes back first, and the one after is refused again. Nothing is lost on the
	// way: the value, the step, and the clear on the redo side.)
	test("Arthur clears Basia's d himself after his undo wasn't made: his next undo puts it back, the one after isn't made again, said so, and nothing is lost", () => {
		const { arthur } = typedThenUndone(withDuplicate, removesDuplicates, 'A4', 'd')
		arthur.session.apply((s) => setInput(s, 's1', parseCell('A4')!, undefined))
		expect(shown(arthur).A4).toBeUndefined()
		arthur.session.undo()
		expect([shown(arthur).A3, shown(arthur).A4]).toEqual(['c', 'd'])
		arthur.session.undo()
		expect([shown(arthur).A3, shown(arthur).A4, arthur.notices]).toEqual(['c', 'd', [takesAway('undo', ['d at Sheet 1!A4']), takesAway('undo', ['d at Sheet 1!A4'])]])
		expect([arthur.session.history.canUndo, arthur.session.history.canRedo]).toEqual([true, true])
		arthur.session.redo()
		expect([shown(arthur).A3, shown(arthur).A4]).toEqual(['c', undefined])
	})

	// (Typed there and cleared again, its bold left behind: no value is taken away, and the undo is made.)
	test('guard: Remove duplicates undone after a value typed elsewhere in the row it emptied was cleared again, its bold kept: made', () => {
		const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
		removesDuplicates(arthur)
		const removed = arthur.text
		receive(basia, removed, withDuplicate)
		basia.session.apply((s) => setStyle(setInput(s, 's1', parseCell('A4')!, 'd'), 's1', [parseRange('A4')!], { bold: true }))
		const typed = basia.text
		receive(arthur, typed, removed)
		basia.session.apply((s) => setInput(s, 's1', parseCell('A4')!, undefined))
		receive(arthur, basia.text, typed)
		expect(arthur.session.spreadsheet.cells.filter((cell) => cell.sheet === 's1' && cell.cell === 'A4').map((cell) => [cell.input, cell.style])).toEqual([[undefined, { bold: true }]])
		arthur.session.undo()
		expect([shown(arthur).A3, shown(arthur).A4, arthur.notices]).toEqual(['a', 'c', []])
	})

	// (Only what was typed: a style, a number format or a comment alone, on a cell of that row with nothing typed in it,
	// goes with the row, as it did before: the undo is made.)
	for (const [how, touch] of inputKept) {
		test(`guard: Remove duplicates undone after an empty cell in the row it emptied was ${how} elsewhere: made`, () => {
			const [arthur, basia] = [device(withDuplicate), device(withDuplicate)]
			removesDuplicates(arthur)
			const removed = arthur.text
			receive(basia, removed, withDuplicate)
			basia.session.apply((s) => touch(s, 'A4'))
			receive(arthur, basia.text, removed)
			// (What makes the case: the change arrived, a cell there that says something.)
			expect(arthur.session.spreadsheet.cells.filter((cell) => cell.sheet === 's1' && cell.cell === 'A4').map((cell) => cell.input)).toEqual([undefined])
			arthur.session.undo()
			expect([shown(arthur).A3, shown(arthur).A4, arthur.notices]).toEqual(['a', 'c', []])
		})
	}
})

// (An undo of an insertion deletes the lines it added, and a redo of a deletion deletes its lines again: a value typed
// elsewhere since into one of those lines was deleted with it on every device, and nobody was told (measured, row and
// column, settled and held). Format v1 holds nothing aside, so the step isn't made, said, as the emptied row's is;
// nothing changes. Only what was typed: with nothing typed there since, or only a look, the step is made as before.)
describe("a value typed elsewhere in lines an undo of an insertion or a redo of a deletion here would take away: it isn't made, said", () => {
	/** The notice of an undo or redo not made for one value it would take away, written out in full. */
	const takesAway = (step: 'undo' | 'redo', value: string) =>
		`your ${step} wasn't made: it would take away a value that is in this cell now: ${value}.`
	/** Labels tag, h1 and h2, and two records, r1 and r2. */
	const lined = sheet([
		['tag', 'h1', 'h2'],
		['r1', '', ''],
		['r2', '', '']
	])

	// (`elsewhere`: a cell the lines' coming and going leaves where it is, above the row or left of the column.)
	for (const [lines, command, at, elsewhere] of [
		['a row', (s: Spreadsheet) => insertLines(s, 's1', 'row', 2, 1), 'A3', 'E2'],
		['a column', (s: Spreadsheet) => insertLines(s, 's1', 'col', 1, 1), 'B2', 'A9']
	] as const) {
		test(`guard: an undo of ${lines} inserted here, nothing typed in it since: made, nobody told`, () => {
			const { arthur, basia } = typedThenUndone(lined, (made) => made.session.apply(command), elsewhere, 'elsewhere')
			const back = { A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', A3: 'r2', [elsewhere]: 'elsewhere' }
			for (const made of [arthur, basia]) expect([shown(made), made.notices]).toEqual([back, []])
		})

		for (const [how, touch] of inputKept)
			test(`guard: an undo of ${lines} inserted here, a cell in it only ${how} elsewhere since: made, nobody told`, () => {
				const [arthur, basia] = [device(lined), device(lined)]
				arthur.session.apply(command)
				const inserted = arthur.text
				receive(basia, inserted, lined)
				basia.session.apply((s) => touch(s, at))
				receive(arthur, basia.text, inserted)
				arthur.session.undo()
				expect([shown(arthur), arthur.notices, arthur.session.history.canRedo]).toEqual([{ A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', A3: 'r2' }, [], true])
			})

		test(`an undo of ${lines} inserted here, x typed in it elsewhere since: not made, said; nothing changes`, () => {
			const { arthur, basia } = typedThenUndone(lined, (made) => made.session.apply(command), at, 'x')
			expect([shown(arthur)[at], arthur.notices, arthur.session.history.canUndo, arthur.session.history.canRedo]).toEqual(['x', [takesAway('undo', `x at Sheet 1!${at}`)], true, false])
			expect([shown(basia)[at], basia.notices]).toEqual(['x', []])
		})
	}

	for (const [lines, command, at, elsewhere] of [
		['a row', (s: Spreadsheet) => deleteLines(s, 's1', 'row', 2, 1), 'B3', 'E2'],
		['a column', (s: Spreadsheet) => deleteLines(s, 's1', 'col', 1, 1), 'B2', 'A9']
	] as const) {
		test(`guard: a redo of ${lines} deleted here and undone, nothing typed in it since: made, nobody told`, () => {
			const [arthur, basia] = [device(lined), device(lined)]
			arthur.session.apply(command)
			arthur.session.undo()
			const undone = arthur.text
			receive(basia, undone, lined)
			basia.session.apply((s) => setInput(s, 's1', parseCell(elsewhere)!, 'elsewhere'))
			receive(arthur, basia.text, undone)
			arthur.session.redo()
			expect([shown(arthur)[elsewhere], arthur.notices, arthur.session.history.canRedo]).toEqual(['elsewhere', [], false])
		})

		test(`a redo of ${lines} deleted here and undone, x typed in it elsewhere since: not made, said; nothing changes`, () => {
			const [arthur, basia] = [device(lined), device(lined)]
			arthur.session.apply(command)
			arthur.session.undo()
			const undone = arthur.text
			receive(basia, undone, lined)
			basia.session.apply((s) => setInput(s, 's1', parseCell(at)!, 'x'))
			const typed = basia.text
			receive(arthur, typed, undone)
			const before = shown(arthur)
			arthur.session.redo()
			expect([shown(arthur), arthur.notices, arthur.session.history.canUndo, arthur.session.history.canRedo]).toEqual([before, [takesAway('redo', `x at Sheet 1!${at}`)], false, true])
		})
	}
})

/**
 * @description Holds `made`'s next undo or redo at the gate, as the view does while the others agree it, every other
 * change let through.
 * @param made - the device whose undo or redo is held
 * @returns what tries it again once agreed (null until one was held)
 */
function holdsNextTravel(made: Device): () => (() => boolean) | null {
	let retry: (() => boolean) | null = null
	made.session.gate = (_before, _next, again, travel) => {
		if (!travel || retry) return true
		retry = again
		return false
	}
	return () => retry
}
describe("a formula a command made #REF!, restyled elsewhere since, through the command's undo", () => {
	/** The input a device shows at an address on Sheet 1. */
	const inputAt = (made: Device, address: string) => made.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === address)?.input

	test('a column deleted here, the #REF! formula typed over elsewhere and that typing undone there: the deletion undone gives the formula back, nobody told', () => {
		// (Basia's undo puts back the input the deletion made, `=#REF!*10`: it arrives typed, but it is still what the command
		// made of the step's own. Read by when it last arrived typed (`asMade`, dropped), the formula kept its #REF!.)
		const start = sheet([
			['tag', 'h1', 'h2'],
			['r1', '7', '=B2*10']
		])
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
		const deleted = arthur.text
		receive(basia, deleted, start)
		basia.session.apply((s) => setInput(s, 's1', parseCell('B2')!, 'hers'))
		const typed = basia.text
		receive(arthur, typed, deleted)
		basia.session.undo()
		const undone = basia.text
		receive(arthur, undone, typed)
		// (The premise: her undo put the #REF! formula back.)
		expect(shown(arthur).B2).toBe('=#REF!*10')
		arthur.session.undo()
		receive(basia, arthur.text, undone)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'C2')).toBe('=B2*10')
			expect(valueAt(side, 'C2')).toBe(70)
		}
		expect(basia.text).toBe(arthur.text)
	})

	test('a column deleted here, a formula reading it made bold elsewhere since: the deletion undone gives the formula back, bold', () => {
		// (Deleting column B makes C2's `=B2*10` `=#REF!*10` in B2: the undo's inverse, an insertion, can't give B2 back.)
		const start = sheet([
			['tag', 'h1', 'h2'],
			['r1', '7', '=B2*10']
		])
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
		const deleted = arthur.text
		receive(basia, deleted, start)
		// (The premise: the deletion made the formula #REF!.)
		expect(shown(basia).B2).toBe('=#REF!*10')
		basia.session.apply((s) => setEmphasis(s, 's1', [parseRange('B2')!], 'bold', true))
		const bold = basia.text
		receive(arthur, bold, deleted)
		arthur.session.undo()
		receive(basia, arthur.text, bold)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'C2')).toBe('**=B2*10**')
			expect(valueAt(side, 'C2')).toBe(70)
		}
		expect(basia.text).toBe(arthur.text)
	})

	test("the guard: Arthur's own value typed over a note after his sort, made bold elsewhere, stays his through both undos, the first told", () => {
		// (The step has an input there, c's note n, but the sort doesn't make 'mine' of it: the value is Arthur's own, typed
		// after the sort, kept whole as any cell that arrived changed is.)
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		arthur.session.apply(byQty)
		// (The premise: sorted, c's note is in C2.)
		expect(shown(arthur).C2).toBe('n')
		arthur.session.apply((s) => setInput(s, 's1', parseCell('C2')!, 'mine'))
		const typed = arthur.text
		receive(basia, typed, threeRecords)
		basia.session.apply((s) => setEmphasis(s, 's1', [parseRange('C2')!], 'bold', true))
		const bold = basia.text
		receive(arthur, bold, typed)
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, bold)
		for (const side of [arthur, basia]) {
			expect(inputAt(side, 'C4')).toBe('**mine**')
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([['Your undo left Sheet 1!C2 as it is: it was also changed elsewhere.'], []])
	})

	test("the guard: Arthur's own formula, typed after his sort and made bold elsewhere, keeps its input through both undos, the first told", () => {
		// (A column apart from the table: beside it the sort's undo is not made, below.)
		// (The sort's step has no input at G2: the formula is Arthur's own, typed after it, and the step's input (none) would
		// erase it. What it reads after the sort's undo is a known limit, apart from this.)
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		arthur.session.apply(byQty)
		arthur.session.apply((s) => setInput(s, 's1', parseCell('G2')!, '=B4*10'))
		const typed = arthur.text
		receive(basia, typed, threeRecords)
		basia.session.apply((s) => setEmphasis(s, 's1', [parseRange('G2')!], 'bold', true))
		const bold = basia.text
		receive(arthur, bold, typed)
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, bold)
		for (const side of [arthur, basia]) {
			expect(inputAt(side, 'G2')).toMatch(/^\*\*=B\d\*10\*\*$/)
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([['Your undo left Sheet 1!G2 as it is: it was also changed elsewhere.'], []])
	})

	test("the same formula beside the table: his typing undone leaves it, told, and the sort's undo, that would put it beside another record, isn't made, told", () => {
		const [arthur, basia] = [device(threeRecords), device(threeRecords)]
		arthur.session.apply(byQty)
		arthur.session.apply((s) => setInput(s, 's1', parseCell('E2')!, '=B4*10'))
		const typed = arthur.text
		receive(basia, typed, threeRecords)
		basia.session.apply((s) => setEmphasis(s, 's1', [parseRange('E2')!], 'bold', true))
		const bold = basia.text
		receive(arthur, bold, typed)
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, bold)
		for (const side of [arthur, basia]) {
			expect([inputAt(side, 'E2'), inputAt(side, 'A2')]).toEqual(['**=B4*10**', 'c'])
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([['Your undo left Sheet 1!E2 as it is: it was also changed elsewhere.', "your undo wasn't made: column E on “Sheet 1” was filled in since, beside the rows it would reorder, so those values could end up beside other rows."], []])
	})
})

describe("the #REF! restore's guard: Basia's typing since the command stays hers through its undo", () => {
	/**
	 * @description Devices on one note, each change sent to every other at once: `who` changes (or undoes) and every other
	 * device takes it in.
	 * @param devices - the devices, all opened on one text
	 * @returns how one of them acts
	 */
	function room(devices: Device[]) {
		let shared = devices[0].text
		return (who: Device, change: ((s: Spreadsheet) => Spreadsheet) | 'undo') => {
			if (change === 'undo') who.session.undo()
			else who.session.apply(change)
			for (const other of devices) if (other !== who) receive(other, who.text, shared)
			shared = who.text
		}
	}
	const qtyTimes = sheet([
		['tag', 'h1', 'h2'],
		['r1', '7', '=B2*10']
	])
	const deleteB = (s: Spreadsheet) => deleteLines(s, 's1', 'col', 1, 1)
	const typeIn = (address: string, input: string) => (s: Spreadsheet) => setInput(s, 's1', parseCell(address)!, input)
	const bold = (address: string) => (s: Spreadsheet) => setEmphasis(s, 's1', [parseRange(address)!], 'bold', true)

	test('sorted here, the note the sort moved retyped elsewhere: the undo takes her note to its record', () => {
		const devices = [device(threeRecords), device(threeRecords)]
		const act = room(devices)
		act(devices[0], byQty)
		act(devices[1], typeIn('C2', 'n2'))
		act(devices[0], 'undo')
		for (const side of devices) expect(shown(side).C4).toBe('n2')
		expect(devices[1].text).toBe(devices[0].text)
	})

	test('three devices: column B deleted, Carl makes the #REF! cell bold, Basia types over it; the undo keeps hers', () => {
		const devices = [device(qtyTimes), device(qtyTimes), device(qtyTimes)]
		const act = room(devices)
		act(devices[0], deleteB)
		act(devices[2], bold('B2'))
		act(devices[1], typeIn('B2', 'hers'))
		act(devices[0], 'undo')
		for (const side of devices) expect(shown(side).C2).toBe('hers')
		expect(new Set(devices.map((side) => side.text)).size).toBe(1)
	})

	test('three devices: column B deleted, Basia types over the #REF! cell, Carl makes it bold; the undo keeps hers, bold', () => {
		const devices = [device(qtyTimes), device(qtyTimes), device(qtyTimes)]
		const act = room(devices)
		act(devices[0], deleteB)
		act(devices[1], typeIn('B2', 'hers'))
		act(devices[2], bold('B2'))
		act(devices[0], 'undo')
		for (const side of devices) expect(shown(side).C2).toBe('**hers**')
		expect(new Set(devices.map((side) => side.text)).size).toBe(1)
	})

	test("three devices: sorted, Basia retypes c's note, Carl makes it bold; the undo takes it to c's record", () => {
		const devices = [device(threeRecords), device(threeRecords), device(threeRecords)]
		const act = room(devices)
		act(devices[0], byQty)
		act(devices[1], typeIn('C2', 'n2'))
		act(devices[2], bold('C2'))
		act(devices[0], 'undo')
		for (const side of devices) expect(shown(side).C4).toBe('**n2**')
		expect(new Set(devices.map((side) => side.text)).size).toBe(1)
	})
})
