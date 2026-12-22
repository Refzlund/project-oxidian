import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseCell, parseRange } from './address'
import { setInput } from './edit'
import { setEmphasis } from './emphasis'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { CellValue, Spreadsheet } from './model'
import { moveCells } from './move'
import { removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'

/*
	──────────────────────────────
	  A command's change to a cell, undone or redone after that cell was changed elsewhere
	──────────────────────────────
	A structural change rewrites the formulas it moves or reads past (a reference shifted, one made #REF!).
	When another device changed such a cell since, its undo can't give back what the cell held before the command, nor its
	redo make the command's change to it: the other device's content stays, moved as the step moves any cell, a formula's
	references with it (shifted as when copied, by a sort or Remove duplicates). The
	rest is made, and the person is told which cells (`changesNotMade`, `changesNotMadeNotice`). A cell the command only
	moved, or one only restyled elsewhere, comes out as the undo or redo would leave it, and nothing is said.
	A cut rewrites formulas too, but its undo or redo is a step of cells: such a cell is left as it is, told (at the end).
	Drawn by hand with two devices, as `arrived-parts.test.ts` draws its own.

	→ NOTE: before 0.6.1 nothing was said: the formula wasn't given back, on both devices (5a403dc1 and cdaa4eb6 alike,
	  `sweep-out/frefs/zz-probe-struct-left.test.ts`; O-arrived-undo-noop, Q3).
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
	/** The note's block as this device has it. */
	text: string
	/** The notices it showed, in order. */
	notices: string[]
}

/**
 * @description A device that opened the note `text`, its saves written over its own text as a view writes them.
 * @param text - the note's block, format v1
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

/** A change to the spreadsheet, as a command makes it. */
type Change = (spreadsheet: Spreadsheet) => Spreadsheet

/** Arthur and Basia on one note, each change sent at once (merged as the view takes one in, `mergeSheets`). */
class Pair {
	readonly arthur: Device
	readonly basia: Device
	/** The text both last agreed on. */
	#shared: string

	/** @param start - the note's block both open */
	constructor(start: string) {
		this.arthur = device(start)
		this.basia = device(start)
		this.#shared = start
	}

	/** `who` makes a change, undoes or redoes, and the other takes it in. */
	act(who: Device, change: Change | 'undo' | 'redo') {
		const other = who === this.arthur ? this.basia : this.arthur
		if (change === 'undo') who.session.undo()
		else if (change === 'redo') who.session.redo()
		else expect(who.session.apply(change)).toBe(true)
		const merged = mergeSheets(parseSheet(this.#shared), other.session.spreadsheet, parseSheet(who.text)).spreadsheet
		other.text = serializeSheet(merged)
		other.session.load(merged, false)
		this.#shared = who.text
	}

	/** Both devices show the same note; Basia was told nothing; Arthur was told exactly `told`. */
	told(...told: string[]) {
		expect(this.basia.text).toBe(this.arthur.text)
		expect(this.basia.notices).toEqual([])
		expect(this.arthur.notices).toEqual(told)
	}
}

/**
 * @description The note's block with these rows from A1 on Sheet 1.
 * @param rows - each row's inputs from column A ('' for none)
 */
function sheet(rows: readonly (readonly string[])[]): string {
	return [
		'{"type":"oxidian-sheet","version":1}',
		'{"sheet":"s1","name":"Sheet 1","order":0}',
		...rows.flatMap((row, r) => row.flatMap((input, c) => (input ? [JSON.stringify({ sheet: 's1', cell: `${columnName(c)}${r + 1}`, input })] : [])))
	].join('\n')
}

/** The input a device shows at an address on Sheet 1 ('' for none). */
const inputAt = (made: Device, address: string) => made.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === address)?.input ?? ''
/** Types `input` into a cell. */
const typeIn = (address: string, input: string): Change => (s) => setInput(s, 's1', parseCell(address)!, input)
/** Sorts A2:D4 by B, ascending. */
const byQty: Change = (s) => {
	const valueOf = (row: number, col: number): CellValue => {
		const input = s.cells.find((cell) => cell.sheet === 's1' && cell.cell === `${columnName(col)}${row + 1}`)?.input
		return input === undefined ? '' : Number(input)
	}
	return sortRange(s, 's1', parseRange('A2:D4')!, [{ col: 1, descending: false }], false, valueOf)
}

/** What Arthur's undo is told of the cells it didn't give back. */
const undoTold = (cells: string) => `Your undo didn't give back what ${cells} held before the change: it was also changed elsewhere.`
/** What his redo is told of a cell it didn't make its change to. */
const redoTold = (cells: string) => `Your redo didn't make its change to ${cells}: it was also changed elsewhere.`

/** A qty in B2, C2 reading it times ten. */
const qtyTimes = sheet([
	['tag', 'qty', 'total'],
	['a', '7', '=B2*10']
])
/** Three records, each next reading the record below's qty. */
const records = sheet([
	['tag', 'qty', 'next'],
	['a', '7', '=B3'],
	['b', '5', '=B4'],
	['c', '2', '']
])
/** C2 reading row 3's qty. */
const readsRow3 = sheet([
	['tag', 'qty', 'f'],
	['a', '7', '=B3'],
	['b', '5', ''],
	['c', '2', '']
])
/** a, a again (a's duplicate by tag) and c, each f its own qty times ten. */
const withDuplicate = sheet([
	['tag', 'qty', 'f'],
	['a', '7', '=B2*10'],
	['a', '5', '=B3*10'],
	['c', '2', '=B4*10']
])
/** A qty in B2, D2 reading it times ten. */
const cutFrom = sheet([
	['tag', 'qty', '', 'total'],
	['a', '7', '', '=B2*10']
])
/** Removes duplicates by tag from A2:C4. */
const dedupe: Change = (s) => removeDuplicateRows(s, 's1', parseRange('A2:C4')!, { header: false, columns: [0] }, (row, col) => s.cells.find((c) => c.cell === `${columnName(col)}${row + 1}`)?.input ?? '').spreadsheet

describe("an undo of a command that changed a cell another device changed since: the rest made, the cell named where it is now", () => {
	test('a column deleted (C2 made #REF!), the cell typed over elsewhere: her value goes back with its column, told', () => {
		const pair = new Pair(qtyTimes)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'col', 1, 1))
		// (The premise: the deletion made C2's formula #REF!, now in B2.)
		expect(inputAt(pair.arthur, 'B2')).toBe('=#REF!*10')
		pair.act(pair.basia, typeIn('B2', 'hers'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'B2')).toBe('7')
		expect(inputAt(pair.arthur, 'C2')).toBe('hers')
		pair.told(undoTold('Sheet 1!C2'))
	})

	test("sorted (a's formula rewritten as copied), retyped elsewhere: her formula goes back with a's record, reading a's qty there as well, told", () => {
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		expect(inputAt(pair.arthur, 'C4')).toBe('=B5')
		pair.act(pair.basia, typeIn('C4', '=B4+1'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B2+1')
		pair.told(undoTold('Sheet 1!C2'))
	})

	test('a row inserted (a reference below it shifted), retyped elsewhere: hers follows back, told', () => {
		const pair = new Pair(readsRow3)
		pair.act(pair.arthur, (s) => insertLines(s, 's1', 'row', 2, 1))
		expect(inputAt(pair.arthur, 'C2')).toBe('=B4')
		pair.act(pair.basia, typeIn('C2', '=B4+1'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B3+1')
		pair.told(undoTold('Sheet 1!C2'))
	})

	test('a row deleted (a reference to it made #REF!), retyped elsewhere: hers follows back, told', () => {
		const pair = new Pair(readsRow3)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'row', 2, 1))
		expect(inputAt(pair.arthur, 'C2')).toBe('=#REF!')
		pair.act(pair.basia, typeIn('C2', '=B3+1'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B4+1')
		pair.told(undoTold('Sheet 1!C2'))
	})

	test('a row moved (a reference to it rewritten), retyped elsewhere: hers follows back, told', () => {
		const pair = new Pair(readsRow3)
		pair.act(pair.arthur, (s) => moveLines(s, 's1', 'row', 2, 1, 4))
		expect(inputAt(pair.arthur, 'C2')).toBe('=B5')
		pair.act(pair.basia, typeIn('C2', '=B4*2'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B5*2')
		pair.told(undoTold('Sheet 1!C2'))
	})

	test("Remove duplicates (c's formula moved up, as copied), typed over elsewhere: hers goes back with c's record, told", () => {
		const pair = new Pair(withDuplicate)
		pair.act(pair.arthur, dedupe)
		expect(inputAt(pair.arthur, 'C3')).toBe('=B3*10')
		pair.act(pair.basia, typeIn('C3', 'hers'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C4')).toBe('hers')
		expect(inputAt(pair.arthur, 'C3')).toBe('=B3*10')
		pair.told(undoTold('Sheet 1!C4'))
	})

	test('two such cells in one step: one notice naming both', () => {
		const pair = new Pair(
			sheet([
				['tag', 'qty', 'total'],
				['a', '7', '=B2*10'],
				['b', '5', '=B3*10']
			])
		)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'col', 1, 1))
		pair.act(pair.basia, (s) => typeIn('B3', 'hers3')(typeIn('B2', 'hers2')(s)))
		pair.act(pair.arthur, 'undo')
		expect([inputAt(pair.arthur, 'C2'), inputAt(pair.arthur, 'C3')]).toEqual(['hers2', 'hers3'])
		pair.told("Your undo didn't give back what 2 cells held before the change: they were also changed elsewhere: Sheet 1!C2; Sheet 1!C3.")
	})
})

describe("a redo of a command after a cell it changes was changed elsewhere while it was undone: the rest made, the cell named", () => {
	test("a sort (a structural change) redone after a's formula was typed over: hers goes with a's record, told", () => {
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, typeIn('C2', 'hers'))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'C4')).toBe('hers')
		pair.told(redoTold('Sheet 1!C4'))
	})

	test('a row insertion redone after another step of his was undone and redone around her retyping: named as the undo gave it', () => {
		// (The command's undo keeps what it gave for the redo, `Snapshot.undoneTo`. His own typing undone and redone in
		// between changes nothing of it: a step of his made meanwhile would have cleared the redo. Hers reads above the
		// inserted row, so the redo leaves it as it was: was `=B3+1`, which the redo rewrote to `=B4+1`, now untold below.)
		const pair = new Pair(readsRow3)
		pair.act(pair.arthur, typeIn('E9', 'older'))
		pair.act(pair.arthur, (s) => insertLines(s, 's1', 'row', 2, 1))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, typeIn('C2', '=B2+1'))
		pair.act(pair.arthur, 'redo')
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'E10')).toBe('older')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B2+1')
		pair.told(redoTold('Sheet 1!C2'))
	})
})

describe('a redo that rewrites a cell changed elsewhere while it was undone made its change there: not named', () => {
	// ("Didn't make its change" would be false: her formula is rewritten as the command rewrites any formula reading what
	// it moves or takes away. Review 1-noop, R1; coordinator.)
	test("a column deleted, undone; she retypes the formula reading the column; redone: hers is made #REF!, nothing said", () => {
		const pair = new Pair(qtyTimes)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'col', 1, 1))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, typeIn('C2', '=B2*20'))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'B2')).toBe('=#REF!*20')
		pair.told()
	})

	test('the same with a second cell typed over with a value: only that one is named', () => {
		const pair = new Pair(
			sheet([
				['tag', 'qty', 'total'],
				['a', '7', '=B2*10'],
				['b', '5', '=B3*10']
			])
		)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'col', 1, 1))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, (s) => typeIn('C3', 'hers3')(typeIn('C2', '=B2*20')(s)))
		pair.act(pair.arthur, 'redo')
		expect([inputAt(pair.arthur, 'B2'), inputAt(pair.arthur, 'B3')]).toEqual(['=#REF!*20', 'hers3'])
		pair.told(redoTold('Sheet 1!B3'))
	})

	test("a sort, undone; she retypes a's formula; redone: hers goes with a's record, shifted as the sort shifts any, nothing said", () => {
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, typeIn('C2', '=B2+1'))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'C4')).toBe('=B4+1')
		pair.told()
	})

	test('a row inserted, undone; she retypes the formula reading below it; redone: hers follows, nothing said', () => {
		const pair = new Pair(readsRow3)
		pair.act(pair.arthur, (s) => insertLines(s, 's1', 'row', 2, 1))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, typeIn('C2', '=B3+1'))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B4+1')
		pair.told()
	})
})

describe("what the command's undo gave, kept for its redo, can't go stale as a record of what arrived could", () => {
	// (`Snapshot.undoneTo` is only read, to name cells; nothing is written from it. Review 1-noop asked whether it goes
	// stale as the records did (🔴1): his own typing of the very cell, undone and redone around her typing over it, then
	// the command redone.)
	test('his formula typed, a row inserted, both undone; she types over the cell; both redone: hers stays, each redo told once', () => {
		const pair = new Pair(sheet([['tag', 'qty', 'f'], ['a', '7'], ['b', '5'], ['c', '2']]))
		pair.act(pair.arthur, typeIn('C2', '=B3'))
		pair.act(pair.arthur, (s) => insertLines(s, 's1', 'row', 2, 1))
		expect(inputAt(pair.arthur, 'C2')).toBe('=B4')
		pair.act(pair.arthur, 'undo')
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, typeIn('C2', 'hers'))
		pair.act(pair.arthur, 'redo')
		pair.act(pair.arthur, 'redo')
		expect([inputAt(pair.arthur, 'C2'), inputAt(pair.arthur, 'A4')]).toEqual(['hers', 'b'])
		pair.told('Your redo left Sheet 1!C2 as it is: it was also changed elsewhere.', redoTold('Sheet 1!C2'))
	})
})

describe('a redo of a sort, her formula typed after the command and touched only after its undo: the redo makes its change there, nothing said', () => {
	// (Review 1-noop delta, R1 🔴1: B1 and B3.)
	/** The sort, then her `=B4*2` typed into a's record (D4, empty in every record), reading a's own qty, then his undo. */
	const sortedTypedUndone = () => {
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		expect([inputAt(pair.arthur, 'A4'), inputAt(pair.arthur, 'D4')]).toEqual(['a', ''])
		pair.act(pair.basia, typeIn('D4', '=B4*2'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'D2')).toBe('=B2*2')
		return pair
	}

	test('she makes it bold after the undo (B1): redone, it goes back with her bold, nothing said', () => {
		const pair = sortedTypedUndone()
		pair.act(pair.basia, (s) => setEmphasis(s, 's1', [parseRange('D2')!], 'bold', true))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'D4')).toBe('**=B4*2**')
		pair.told()
	})

	test("she retypes it after the undo (B3): redone, hers goes with a's record, nothing said", () => {
		const pair = sortedTypedUndone()
		pair.act(pair.basia, typeIn('D2', '=B2*3'))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'D4')).toBe('=B4*3')
		pair.told()
	})
})

describe("an undo after the command's redo, her formula typed over since the redo: hers stays, told of a formula the redo rewrote, whoever typed it", () => {
	// (The undo reads what the command made of a cell from what its last doing made (`Snapshot.madeTo`): her formula typed
	// after the command went through the undo and the redo, shifted by each as his own are, so before the redone command
	// the cell held it as the undo had left it, and the undo doesn't give that back. The checked fuzz, fr seeds 174 (a
	// sort) and 183 (Remove duplicates).)
	test("a sort (fr 174): her `=B4*2` typed into a's record after the sort, undone, redone, typed over: undone, hers goes back with a's record, told", () => {
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		pair.act(pair.basia, typeIn('D4', '=B4*2'))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.arthur, 'redo')
		expect([inputAt(pair.arthur, 'A4'), inputAt(pair.arthur, 'D4')]).toEqual(['a', '=B4*2'])
		pair.act(pair.basia, typeIn('D4', 'hers'))
		pair.act(pair.arthur, 'undo')
		expect([inputAt(pair.arthur, 'A2'), inputAt(pair.arthur, 'D2')]).toEqual(['a', 'hers'])
		pair.told(undoTold('Sheet 1!D2'))
	})

	test("Remove duplicates (fr 183): her `=C3&\"!\"` typed over c's qty after the command, undone, redone, typed over: undone, hers goes back with c's record, told", () => {
		// (Over c's qty, a value the command only moved: typed over c's formula, which the command rewrote as copied, the
		// first undo would say it didn't give that back.)
		const pair = new Pair(withDuplicate)
		pair.act(pair.arthur, dedupe)
		expect(inputAt(pair.arthur, 'A3')).toBe('c')
		pair.act(pair.basia, typeIn('B3', '=C3&"!"'))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.arthur, 'redo')
		expect([inputAt(pair.arthur, 'A3'), inputAt(pair.arthur, 'B3')]).toEqual(['c', '=C3&"!"'])
		pair.act(pair.basia, typeIn('B3', 'hers'))
		pair.act(pair.arthur, 'undo')
		expect([inputAt(pair.arthur, 'A4'), inputAt(pair.arthur, 'B4')]).toEqual(['c', 'hers'])
		pair.told(undoTold('Sheet 1!B4'))
	})

	test("a value of hers typed after a sort, undone, redone, typed over: undone, the new one goes back with a's record, nothing said", () => {
		// (A value, which neither the undo nor the redo rewrote: the command made no change to that cell.)
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		pair.act(pair.basia, typeIn('D4', 'first'))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.arthur, 'redo')
		pair.act(pair.basia, typeIn('D4', 'hers'))
		pair.act(pair.arthur, 'undo')
		expect([inputAt(pair.arthur, 'A2'), inputAt(pair.arthur, 'D2')]).toEqual(['a', 'hers'])
		pair.told()
	})

	test("a's formula there before the sort, rewritten as copied again by the redo, retyped since: the undo still says it didn't give it back", () => {
		const pair = new Pair(records)
		pair.act(pair.arthur, byQty)
		pair.act(pair.arthur, 'undo')
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'C4')).toBe('=B5')
		pair.act(pair.basia, typeIn('C4', '=B4+1'))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C2')).toBe('=B2+1')
		pair.told(undoTold('Sheet 1!C2'))
	})
})

describe('nothing said where the command changed nothing there, or the cell comes out as it would', () => {
	test('a column deleted, the #REF! cell only made bold elsewhere: the formula comes back bold, nothing said', () => {
		const pair = new Pair(qtyTimes)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'col', 1, 1))
		pair.act(pair.basia, (s) => setEmphasis(s, 's1', [parseRange('B2')!], 'bold', true))
		pair.act(pair.arthur, 'undo')
		expect(inputAt(pair.arthur, 'C2')).toBe('**=B2*10**')
		pair.told()
	})

	test('the same on the redo: a column deleted, undone, his formula only made bold elsewhere: redone, it is made #REF! inside her bold, nothing said', () => {
		const pair = new Pair(qtyTimes)
		pair.act(pair.arthur, (s) => deleteLines(s, 's1', 'col', 1, 1))
		pair.act(pair.arthur, 'undo')
		pair.act(pair.basia, (s) => setEmphasis(s, 's1', [parseRange('C2')!], 'bold', true))
		pair.act(pair.arthur, 'redo')
		expect(inputAt(pair.arthur, 'B2')).toBe('**=#REF!*10**')
		pair.told()
	})
})

// (While an undo or redo of a cut took cells through the cut, 1 followed back to `=B2*20`, 2 was told as a redo that
// "didn't make its change", 3 followed to `=F2*20`, 4 went back to D2 and 5 was refused. Taken out for 0.6.1, as in 0.8.0:
// coordinator, 2026-12-22.)
describe('a cut rewrote or moved the cell, a step of cells: undone or redone, what another device typed there since stays as it is, named', () => {
	const cutQty: Change = (s) => moveCells(s, 's1', parseRange('B2:B2')!, 's1', parseCell('F2')!)
	const cutFormula: Change = (s) => moveCells(s, 's1', parseRange('D2:D2')!, 's1', parseCell('F5')!)
	const undoLeft = (at: string) => `Your undo left Sheet 1!${at} as it is: it was also changed elsewhere.`
	const redoLeft = (at: string) => `Your redo left Sheet 1!${at} as it is: it was also changed elsewhere.`
	const cases: { label: string; cut: Change; types: [at: string, input: string]; redo?: true; stands: Record<string, string | undefined>; told: string }[] = [
		{ label: 'undone, the formula reading the cut cell retyped: hers as typed, reading the place the qty left', cut: cutQty, types: ['D2', '=F2*20'], stands: { B2: '7', F2: undefined, D2: '=F2*20' }, told: undoLeft('D2') },
		{ label: 'redone, that formula typed over with a value: hers stays', cut: cutQty, types: ['D2', 'hers'], redo: true, stands: { B2: undefined, F2: '7', D2: 'hers' }, told: redoLeft('D2') },
		{ label: 'redone, that formula retyped: hers as typed, reading the place the qty left', cut: cutQty, types: ['D2', '=B2*20'], redo: true, stands: { B2: undefined, F2: '7', D2: '=B2*20' }, told: redoLeft('D2') },
		{ label: 'the formula itself cut, typed over where it landed, undone: hers stays there, his formula back', cut: cutFormula, types: ['F5', 'hers'], stands: { D2: '=B2*10', F5: 'hers' }, told: undoLeft('F5') },
		{ label: 'undone, a value typed where the cut cell goes back: hers stays, his on no cell', cut: cutQty, types: ['B2', 'hers'], stands: { B2: 'hers', F2: undefined, D2: '=B2*10' }, told: undoLeft('B2') },
		{ label: 'undone, a value typed over the pasted one: hers stays there, his back where it was cut', cut: cutQty, types: ['F2', '8'], stands: { B2: '7', F2: '8', D2: '=B2*10' }, told: undoLeft('F2') },
		{ label: 'redone, a value typed over his where it was cut: hers stays there, his where it was pasted', cut: cutQty, types: ['B2', '8'], redo: true, stands: { B2: '8', F2: '7', D2: '=F2*10' }, told: redoLeft('B2') }
	]
	for (const { label, cut, types, redo, stands, told } of cases) {
		test(label, () => {
			const pair = new Pair(cutFrom)
			pair.act(pair.arthur, cut)
			if (redo) pair.act(pair.arthur, 'undo')
			pair.act(pair.basia, typeIn(...types))
			pair.act(pair.arthur, redo ? 'redo' : 'undo')
			expect(Object.fromEntries(Object.keys(stands).map((at) => [at, pair.arthur.session.spreadsheet.cells.find((cell) => cell.cell === at)?.input]))).toEqual(stands)
			pair.told(told)
		})
	}
})
