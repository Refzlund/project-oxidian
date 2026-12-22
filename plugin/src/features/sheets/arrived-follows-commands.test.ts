import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseRange } from './address'
import { setInput } from './edit'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { CellValue, Spreadsheet } from './model'
import { removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'
import { sortRange } from './sort'
import { deleteLines, insertLines } from './structure'

/*
	──────────────────────────────
	  Cells that arrived, through this person's own commands
	──────────────────────────────
	A cell another device changed is noted by its address as it arrives (`SheetSession.#arrived`), to be put into any
	older step an undo goes back to (`#travel`). An undo or redo of a command that moves lines takes those addresses
	through its op, from the spreadsheet shown to the step's; so the command itself must have taken them through it
	when it was made, or they are one command out of date. Drawn by hand with two devices: real sessions
	(`SheetSession`, compiled for bun) whose saves are written over their own text, versions meeting as the view takes
	one in (`view.ts` `#takeIn`: merged cell by cell, `mergeSheets`, then loaded).

	→ NOTE: format v1's port of the v2 branch's test of the same name (arm F seed 718, `records-arms.test.ts`, QUIET=1):
	  a value typed elsewhere into a record a Remove duplicates had moved, a column inserted at its column and undone,
	  was lost when the Remove duplicates was undone. v1 keys cells by address and holds nothing aside, so a device's
	  held values aren't read here; the shape and the expected grids are the v2 test's.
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

/** A device's Sheet 1 as rows of `|`-joined inputs, for the log. */
const grid = (made: Device, rows = 4, cols = 5) => Array.from({ length: rows }, (_, row) => `${row + 1}: ${Array.from({ length: cols }, (_, col) => made.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input ?? '').join('|')}`)

/**
 * The records of 718's shape: labels tag, qty, note and price; a (qty 1), b (qty 1, a's duplicate by qty) and c
 * (qty 2, its note n).
 */
const base = [
	'{"type":"oxidian-sheet","version":1}',
	'{"sheet":"s1","name":"Sheet 1","order":0}',
	...[
		['A1', 'tag'],
		['B1', 'qty'],
		['C1', 'note'],
		['D1', 'price'],
		['A2', 'a'],
		['B2', '1'],
		['A3', 'b'],
		['B3', '1'],
		['A4', 'c'],
		['B4', '2'],
		['C4', 'n']
	].map(([cell, input]) => JSON.stringify({ sheet: 's1', cell, input }))
].join('\n')

/**
 * @description Arm F seed 718's shape: Arthur removes duplicates by qty (b goes; c moves up to row 3), and Basia,
 * having taken that in, changes c's record (`basiaTypes`); Arthur takes her change in, moves lines (`column`: in 718,
 * a column), undoes that (`redone`: then redoes it and undoes it again), then undoes the Remove duplicates; Basia takes
 * that in.
 * @param label - the case's name in the log
 * @param basiaTypes - Basia's change of c's record, made in row 3
 * @param column - Arthur's command that moves lines: a column or row inserted or deleted, or a sort
 * @param redone - whether Arthur redoes that command and undoes it again before the Remove duplicates
 * @returns both devices, each after the last take-in
 */
function undoneAfterOwnColumn(label: string, basiaTypes: (s: Spreadsheet) => Spreadsheet, column: (s: Spreadsheet) => Spreadsheet, redone = false) {
	const [arthur, basia] = [device(base), device(base)]
	arthur.session.apply((s) => removeDuplicateRows(s, 's1', parseRange('A2:D4')!, { header: false, columns: [1] }, (row, col) => arthur.session.shown(row, col, 's1')).spreadsheet)
	const removed = arthur.text
	receive(basia, removed, base)
	basia.session.apply(basiaTypes)
	const typed = basia.text
	receive(arthur, typed, removed)
	console.log(`${label} | arthur took Basia's change in:`, grid(arthur))
	arthur.session.apply(column)
	console.log(`${label} | arthur moved lines:`, grid(arthur))
	arthur.session.undo()
	if (redone) {
		arthur.session.redo()
		arthur.session.undo()
	}
	console.log(`${label} | arthur undid that:`, grid(arthur))
	arthur.session.undo()
	console.log(`${label} | arthur undid the Remove duplicates:`, grid(arthur), arthur.notices)
	receive(basia, arthur.text, typed)
	console.log(`${label} | basia took it in:`, grid(basia), basia.notices)
	return { arthur, basia }
}

describe("cells that arrived from elsewhere are taken through this person's own commands that move lines", () => {
	test("arm F seed 718: a value typed elsewhere where a column is then inserted here and undone comes back with its record when an older step is undone", () => {
		// (v3, c's price, at D3 as it arrived; the column inserted at D takes it to E3, and its undo brings it back to D3.
		// Noted still at D3 as the column went in, its undo read it as in the column it takes away, and left it out of
		// what had arrived: the Remove duplicates undone then put c's record back without it, on every device.)
		const { arthur, basia } = undoneAfterOwnColumn('718', (s) => setInput(s, 's1', parseRange('D3')!.start, 'v3'), (s) => insertLines(s, 's1', 'col', 3, 1))
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: 'v3' }
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	test('a formula typed elsewhere right of a column inserted here and undone comes back with its record as it reads, never rewritten for a column it was not in', () => {
		// (=C3&"!" at D3, reading c's note; the column inserted at C takes it to E3, reading D3. Noted still at D3 as the
		// column went in, its undo took it through the deletion of C as if it stood one column left, in C3: its reference
		// read as into the column taken away, #REF!, and the Remove duplicates undone then put it back so, on every device.)
		const { arthur, basia } = undoneAfterOwnColumn('formula', (s) => setInput(s, 's1', parseRange('D3')!.start, '=C3&"!"'), (s) => insertLines(s, 's1', 'col', 2, 1))
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: '=C4&"!"' }
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	// (A command that deletes the line an arrived cell is in takes it out of what arrived, as an undo of an insertion
	// takes out what is in the line it inserted. The deletion's undo shows it again, as its step has it: noted again, it
	// is in what a step further back puts in. Taken out and never noted again, the Remove duplicates undone put c's record
	// back without it, on every device.)
	test('a value typed elsewhere in a column then deleted here comes back with the deletion undone, and with its record when an older step is undone', () => {
		const { arthur, basia } = undoneAfterOwnColumn('deleted', (s) => setInput(s, 's1', parseRange('D3')!.start, 'v3'), (s) => deleteLines(s, 's1', 'col', 3, 1))
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: 'v3' }
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	// (The ordinary path, nothing arriving from elsewhere: a person's own typing, a column of their own inserted and
	// undone, then the typing undone, gives back the note as it was, with nothing told.)
	test("with nothing from elsewhere, an undo of this person's own typing past a column they inserted and undid gives the note back as it was", () => {
		const alone = device(base)
		alone.session.apply((s) => setInput(s, 's1', parseRange('D4')!.start, 'mine'))
		alone.session.apply((s) => insertLines(s, 's1', 'col', 3, 1))
		expect(shown(alone)).toMatchObject({ E4: 'mine' })
		alone.session.undo()
		expect(shown(alone)).toMatchObject({ D4: 'mine' })
		alone.session.undo()
		expect([shown(alone), alone.notices, alone.text]).toEqual([shown(device(base)), [], serializeSheet(parseSheet(base))])
	})

	test('a value typed elsewhere in a column deleted here, undone, redone and undone again, comes back with its record when an older step is undone', () => {
		const { arthur, basia } = undoneAfterOwnColumn('deleted-redone', (s) => setInput(s, 's1', parseRange('D3')!.start, 'v3'), (s) => deleteLines(s, 's1', 'col', 3, 1), true)
		const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: 'v3' }
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	// (The same through other commands that move lines. On 0.6.0 a row inserted above the record lost the value as the
	// column did; a sort swapping the record with the one above, noted still at D3, was undone as if it had stood in the
	// other record, and the Remove duplicates undone then showed it beside a's record. Each also undone, redone and
	// undone again, where the redo takes the cells through the command as `#travel` always did.)
	test('a value typed elsewhere where a row is then inserted above its record here and undone comes back with its record when an older step is undone', () => {
		const { arthur, basia } = undoneAfterOwnColumn('row-above', typesV3, (s) => insertLines(s, 's1', 'row', 2, 1))
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	test('a value typed elsewhere where a row is inserted above its record here, undone, redone and undone again, comes back with its record when an older step is undone', () => {
		const { arthur, basia } = undoneAfterOwnColumn('row-above-redone', typesV3, (s) => insertLines(s, 's1', 'row', 2, 1), true)
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	test("a value typed elsewhere in a record a sort here then swaps with the one above, undone, comes back with its own record when an older step is undone, never beside the other's", () => {
		const { arthur, basia } = undoneAfterOwnColumn('sort', typesV3, swapsAandC)
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	test("a value typed elsewhere in a record a sort here swaps with the one above, undone, redone and undone again, comes back with its own record when an older step is undone, never beside the other's", () => {
		const { arthur, basia } = undoneAfterOwnColumn('sort-redone', typesV3, swapsAandC, true)
		expect([shown(arthur), arthur.notices]).toEqual([settled, []])
		expect([shown(basia), basia.notices]).toEqual([settled, []])
	})

	// (A value that arrives between an undo and its redo: the redo would delete it with the column. It deleted it, noted on
	// the step it left for that step's undo; left out, the redo's undo showed it again from the step while it was no
	// longer among what had arrived, and the undo of the older step wrote over it, on every device. Now the redo isn't
	// made, said, nothing taken away (expected outcome changed by the coordinator's ruling of 2026-12-20,
	// O-insert-delete-typed widened); the value still stays when an older step is undone.)
	test('a value typed elsewhere in a column whose deletion here was undone: the deletion\'s redo isn\'t made, said, and the value stays when an older step is undone', () => {
		const start = sheet({ A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1' })
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => setInput(s, 's1', parseRange('D1')!.start, 'older step'))
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, start)
		basia.session.apply((s) => setInput(s, 's1', parseRange('B2')!.start, 'theirs'))
		const typed = basia.text
		receive(arthur, typed, undone)
		arthur.session.redo()
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, typed)
		console.log('between undo and redo | arthur:', grid(arthur, 2), arthur.notices, '| basia:', grid(basia, 2), basia.notices)
		const kept = { A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', B2: 'theirs' }
		expect([shown(arthur), arthur.notices]).toEqual([kept, ["your redo wasn't made: it would take away a value put in this cell after the change was undone: theirs at Sheet 1!B2."]])
		expect([shown(basia), basia.notices]).toEqual([kept, []])
	})

	// (A cell cleared elsewhere is noted as arrived with nothing in it, by its address alone: a command's undo takes that
	// address through its op as it does a cell's, so the clear stays where it was made.)
	test('a cell cleared elsewhere stays cleared through an undo of a column inserted here before it', () => {
		const start = sheet({ A1: 'tag', B1: 'note', A2: 'r1', B2: 'n1' })
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => insertLines(s, 's1', 'col', 0, 1))
		const inserted = arthur.text
		receive(basia, inserted, start)
		basia.session.apply((s) => setInput(s, 's1', parseRange('C2')!.start, undefined))
		const cleared = basia.text
		receive(arthur, cleared, inserted)
		arthur.session.undo()
		receive(basia, arthur.text, cleared)
		const kept = { A1: 'tag', B1: 'note', A2: 'r1' }
		expect([shown(arthur), arthur.notices]).toEqual([kept, []])
		expect([shown(basia), basia.notices]).toEqual([kept, []])
	})
})

describe("a formula that arrived from elsewhere reading a line this person's own command moves comes back as it read when an older step is undone", () => {
	// (The step's undo shows the formula as its step has it; what arrived was taken through the command's op, which
	// rewrites a reference into a line it deletes to #REF!, and an undo's inverse op can't turn #REF! back into a
	// reference. Noted so, the older undo then wrote =#REF!&"!" into c's record, on every device: 0.6.0 hotfix review,
	// 🟡1. Each command's step keeps what had arrived as it was before its op (`Snapshot.arrivedOut`).)
	test("a formula typed elsewhere reading a column then deleted here, the deletion undone, reads that column again when an older step is undone", () => {
		const { arthur, basia } = undoneAfterOwnColumn('ref-col', readsNote, (s) => deleteLines(s, 's1', 'col', 2, 1))
		expect([shown(arthur), arthur.notices]).toEqual([readingNote, []])
		expect([shown(basia), basia.notices]).toEqual([readingNote, []])
	})

	test("a formula typed elsewhere reading a column deleted here, undone, redone and undone again, reads that column again when an older step is undone", () => {
		const { arthur, basia } = undoneAfterOwnColumn('ref-col-redone', readsNote, (s) => deleteLines(s, 's1', 'col', 2, 1), true)
		expect([shown(arthur), arthur.notices]).toEqual([readingNote, []])
		expect([shown(basia), basia.notices]).toEqual([readingNote, []])
	})

	// (What the step kept is from before it; a value that arrived since in the same cell is newer, and stays.)
	test("a value typed elsewhere, since a column the formula there read was deleted here, stays in its cell when the deletion and an older step are undone, never the older formula", () => {
		const [arthur, basia] = [device(base), device(base)]
		arthur.session.apply((s) => setInput(s, 's1', parseRange('C3')!.start, 'mine'))
		const typedHere = arthur.text
		receive(basia, typedHere, base)
		basia.session.apply((s) => setInput(s, 's1', parseRange('D4')!.start, '=C4&"!"'))
		const formula = basia.text
		receive(arthur, formula, typedHere)
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 2, 1))
		const deleted = arthur.text
		receive(basia, deleted, formula)
		// (c's price, in column C with the note column gone.)
		basia.session.apply((s) => setInput(s, 's1', parseRange('C4')!.start, 'v9'))
		const retyped = basia.text
		receive(arthur, retyped, deleted)
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, retyped)
		const settledV9 = { ...readingNote, D4: 'v9' }
		// (Told, the rest made: the deletion made her formula there #REF!, and v9 since stands where the undo would give it
		// back. Coordinator, O-arrived-undo-noop Q3: before it, nothing was said.)
		expect([shown(arthur), arthur.notices]).toEqual([settledV9, ["Your undo didn't give back what Sheet 1!D4 held before the change: it was changed elsewhere after the change was made."]])
		expect([shown(basia), basia.notices]).toEqual([settledV9, []])
	})

	// (A row the formula reads, its older step Arthur's own typing (the review's probe 2), not the Remove duplicates.)
	test("a formula typed elsewhere reading another record's row then deleted here, the deletion undone, reads that row again when an older step is undone", () => {
		const { arthur, basia } = undoneAfterOwnTyping('ref-row', readsQtyOfA, (s) => deleteLines(s, 's1', 'row', 1, 1))
		expect([shown(arthur), arthur.notices]).toEqual([readingQtyOfA, []])
		expect([shown(basia), basia.notices]).toEqual([readingQtyOfA, []])
	})

	// (These two held before the step kept what had arrived: an inverse op gives a shifted or sorted reference back. They
	// grade that the undo still finds such a formula in what its step kept.)
	test("a formula typed elsewhere reading another record's row, a row then inserted above it here and undone, reads that row again when an older step is undone", () => {
		const { arthur, basia } = undoneAfterOwnTyping('ref-row-above', readsQtyOfA, (s) => insertLines(s, 's1', 'row', 1, 1))
		expect([shown(arthur), arthur.notices]).toEqual([readingQtyOfA, []])
		expect([shown(basia), basia.notices]).toEqual([readingQtyOfA, []])
	})

	test("a formula typed elsewhere reading another record's row, that record then swapped with the next by a sort here and undone, reads that row again when an older step is undone", () => {
		// (Rows 2 and 3 sorted by tag, descending: a's record and b's swap.)
		const { arthur, basia } = undoneAfterOwnTyping('ref-row-sort', readsQtyOfA, swapsAandC)
		expect([shown(arthur), arthur.notices]).toEqual([readingQtyOfA, []])
		expect([shown(basia), basia.notices]).toEqual([readingQtyOfA, []])
	})
})

describe('a structural undo or redo held for the others to agree, made later', () => {
	// (The gate holds it (`SheetSession.gate`, the barrier) and makes it later, from what is there then: the same step,
	// so it keeps and takes what had arrived as one made at once does (`Snapshot.arrivedOut`). The review's gate probes.)
	// (Once agreed it would delete the value with the column: it isn't made, said, as one made at once isn't (expected
	// outcome changed by the coordinator's ruling of 2026-12-20, O-insert-delete-typed widened); the value stays when an
	// older step is undone.)
	test('a redo held while a value arrives in the column it deletes: once agreed it isn\'t made, said, and the value stays when an older step is undone', () => {
		const start = sheet({ A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1' })
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => setInput(s, 's1', parseRange('D1')!.start, 'older step'))
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, start)
		const retry = holdsNextTravel(arthur)
		arthur.session.redo()
		// (The premise: held, nothing changed yet.)
		expect(shown(arthur)).toMatchObject({ B1: 'h1' })
		basia.session.apply((s) => setInput(s, 's1', parseRange('B2')!.start, 'theirs'))
		const typed = basia.text
		receive(arthur, typed, undone)
		expect(retry()?.()).toBe(false)
		arthur.session.gate = null
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, typed)
		const kept = { A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', B2: 'theirs' }
		expect([shown(arthur), arthur.notices]).toEqual([kept, ["your redo wasn't made: it would take away a value put in this cell after the change was undone: theirs at Sheet 1!B2."]])
		expect([shown(basia), basia.notices]).toEqual([kept, []])
	})

	// (The test above no longer makes its redo, so a redo made once agreed keeping what had arrived, whole, on the step it
	// leaves (`Snapshot.arrivedOut`) is graded here: by a value beside the column the redo deletes, which it moves.)
	test('a redo held while a value arrives beside the column it deletes: made once agreed, then undone, then an older step undone, the value stays', () => {
		const start = sheet({ A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1' })
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => setInput(s, 's1', parseRange('D1')!.start, 'older step'))
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, start)
		const retry = holdsNextTravel(arthur)
		arthur.session.redo()
		basia.session.apply((s) => setInput(s, 's1', parseRange('C2')!.start, 'theirs'))
		const typed = basia.text
		receive(arthur, typed, undone)
		expect(retry()?.()).toBe(true)
		// (The premise: the redo was made, and moved the value with its column.)
		expect(shown(arthur)).toMatchObject({ B2: 'theirs' })
		arthur.session.gate = null
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, typed)
		const kept = { A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', C2: 'theirs' }
		expect([shown(arthur), arthur.notices]).toEqual([kept, []])
		expect([shown(basia), basia.notices]).toEqual([kept, []])
	})

	test('an undo held while a formula that arrived is changed again: made later, then an older step undone, the newer value stays', () => {
		const start = sheet({ A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', B2: 'x' })
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => setInput(s, 's1', parseRange('D1')!.start, 'older step'))
		const older = arthur.text
		receive(basia, older, start)
		basia.session.apply((s) => setInput(s, 's1', parseRange('C2')!.start, '=B2&"!"'))
		const formula = basia.text
		receive(arthur, formula, older)
		arthur.session.apply((s) => deleteLines(s, 's1', 'col', 1, 1))
		const deleted = arthur.text
		receive(basia, deleted, formula)
		const retry = holdsNextTravel(arthur)
		arthur.session.undo()
		// (Held: Basia changes the formula's cell, B2 with column B gone, to a value.)
		basia.session.apply((s) => setInput(s, 's1', parseRange('B2')!.start, 'v9'))
		const retyped = basia.text
		receive(arthur, retyped, deleted)
		expect(retry()?.()).toBe(true)
		arthur.session.gate = null
		arthur.session.undo()
		receive(basia, arthur.text, retyped)
		const newer = { A1: 'tag', B1: 'h1', C1: 'h2', A2: 'r1', B2: 'x', C2: 'v9' }
		// (Told once made, as in the test before: O-arrived-undo-noop Q3.)
		expect([shown(arthur), arthur.notices]).toEqual([newer, ["Your undo didn't give back what Sheet 1!C2 held before the change: it was changed elsewhere after the change was made."]])
		expect([shown(basia), basia.notices]).toEqual([newer, []])
	})
})

/**
 * @description Sets a gate on `made` that holds its next undo or redo, as the barrier does while the others answer,
 * and lets everything after it through.
 * @param made - the device
 * @returns a reader of the held travel's retry (null until one is held): calling the retry makes it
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

/**
 * @description The hotfix review's probe 2 shape: Arthur types into b's note (C3: the older step), and Basia, having
 * taken that in, changes c's record (`basiaTypes`); Arthur takes her change in, makes `command`, undoes it (`redone`:
 * then redoes it and undoes it again), then undoes his typing; Basia takes that in.
 * @param label - the case's name in the log
 * @param basiaTypes - Basia's change of c's record, made in row 4
 * @param command - Arthur's command that moves lines
 * @param redone - whether Arthur redoes that command and undoes it again before his typing
 * @returns both devices, each after the last take-in
 */
function undoneAfterOwnTyping(label: string, basiaTypes: (s: Spreadsheet) => Spreadsheet, command: (s: Spreadsheet) => Spreadsheet, redone = false) {
	const [arthur, basia] = [device(base), device(base)]
	arthur.session.apply((s) => setInput(s, 's1', parseRange('C3')!.start, 'mine'))
	const typedHere = arthur.text
	receive(basia, typedHere, base)
	basia.session.apply(basiaTypes)
	const typed = basia.text
	receive(arthur, typed, typedHere)
	arthur.session.apply(command)
	arthur.session.undo()
	if (redone) {
		arthur.session.redo()
		arthur.session.undo()
	}
	console.log(`${label} | arthur undid his command:`, grid(arthur))
	arthur.session.undo()
	console.log(`${label} | arthur undid his typing:`, grid(arthur), arthur.notices)
	receive(basia, arthur.text, typed)
	console.log(`${label} | basia took it in:`, grid(basia), basia.notices)
	return { arthur, basia }
}

/** Basia's formula at D3, c's price, reading c's note (C3), after the Remove duplicates moved c's record up. */
const readsNote = (s: Spreadsheet) => setInput(s, 's1', parseRange('D3')!.start, '=C3&"!"')

/** Where `readsNote` ends when nothing is lost: c's record back in row 4, its price reading its note. */
const readingNote = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: '=C4&"!"' }

/** Basia's formula at D4, c's price, reading a's qty (B2). */
const readsQtyOfA = (s: Spreadsheet) => setInput(s, 's1', parseRange('D4')!.start, '=B2&"!"')

/** Where `readsQtyOfA` ends when nothing is lost: c's record in row 4, its price reading a's qty. */
const readingQtyOfA = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: '=B2&"!"' }

/**
 * @description A note's block holding `cells` on Sheet 1, format v1.
 * @param cells - each input by its address
 * @returns the block
 */
const sheet = (cells: Record<string, string>) => ['{"type":"oxidian-sheet","version":1}', '{"sheet":"s1","name":"Sheet 1","order":0}', ...Object.entries(cells).map(([cell, input]) => JSON.stringify({ sheet: 's1', cell, input }))].join('\n')

/** Where 718's shape ends when nothing is lost: c's record back in row 4, v3 its price. */
const settled = { A1: 'tag', B1: 'qty', C1: 'note', D1: 'price', A2: 'a', B2: '1', A3: 'b', B3: '1', A4: 'c', B4: '2', C4: 'n', D4: 'v3' }

/** Basia's v3 at D3, c's price, after the Remove duplicates moved c's record up. */
const typesV3 = (s: Spreadsheet) => setInput(s, 's1', parseRange('D3')!.start, 'v3')

/**
 * @description Arthur's sort of rows 2 and 3 by tag, descending: a's record and c's (moved up by the Remove duplicates)
 * swap rows.
 * @param s - the spreadsheet sorted
 * @returns it sorted
 */
function swapsAandC(s: Spreadsheet): Spreadsheet {
	const valueAt = (row: number, col: number): CellValue => s.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input ?? ''
	return sortRange(s, 's1', parseRange('A2:D3')!, [{ col: 0, descending: true }], false, valueAt)
}
