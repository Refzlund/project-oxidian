import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseCell, parseRange } from './address'
import { withoutThread, withThreadOn } from './comment-cells'
import { setInput } from './edit'
import { setEmphasis } from './emphasis'
import { unwrapEmphasis } from './engine/input'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { Spreadsheet } from './model'
import { moveCells } from './move'
import { removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'

/*
	──────────────────────────────
	  A formula typed elsewhere, through an undo of a cut here
	──────────────────────────────
	A cut and paste moves cells, and every reference to them follows (`moveCells`). An undo or redo of one takes the
	cells that arrived from elsewhere since through it, or its inverse (`SheetSession.#travel`, `Snapshot.move`), with
	the judgement the live path makes of a cell typed elsewhere (`throughChange`): a reference to the moved cells follows
	them; one that reads past them, or reads where the paste lands, has nowhere to follow to, and format v1 holds
	nothing aside, so the step isn't made, said. A value typed since where the step pastes isn't taken away: the step
	isn't made, said.
	Drawn by hand with two devices, as `arrived-formula-refs.test.ts` draws its own: real sessions whose saves are written
	over their own text, versions meeting as the view takes one in (`mergeSheets`, then loaded).

	→ NOTE: reproduced on 0.6.1 before this (5a403dc1, 8ec2aab8): every follow case below read the empty place the cut's
	  undo or redo left, on both devices, unsaid (`sweep-out/frefs/zz-probe-cut.test.ts`).
	→ NOTE: only a step taken after the formula arrived. One typed at the same moment as the undo or redo goes through the
	  live text merge as typed, the cut carrying no op there (open item O-cut-live, `view.test.ts`).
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
 * @description `to` takes in `text`, a version made from `base`, merged cell by cell with its own and loaded as a view
 * takes in an arrival (`view.ts` `#takeIn`).
 * @param base - the version both `to.text` and `text` were made from
 */
function receive(to: Device, text: string, base: string) {
	const merged = mergeSheets(parseSheet(base), to.session.spreadsheet, parseSheet(text)).spreadsheet
	to.text = serializeSheet(merged)
	to.session.load(merged, false)
}

/** The input a device shows at an address on a sheet (Sheet 1 by default). */
const inputAt = (made: Device, address: string, sheetId = 's1') => made.session.spreadsheet.cells.find((cell) => cell.sheet === sheetId && cell.cell === address)?.input

/** What was typed at an address on Sheet 1: its input inside any emphasis (`**=B2**` as `=B2`). */
const typedAt = (made: Device, address: string) => {
	const input = inputAt(made, address) ?? ''
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/** The value a device calculates at an address on a sheet (Sheet 1 by default). */
const valueAt = (made: Device, address: string, sheetId = 's1') => {
	const at = parseCell(address)!
	return made.session.value(at.row, at.col, sheetId)
}

/**
 * @description A note's block holding `rows` on Sheet 1, format v1: each non-empty input a cell by its address.
 * @param rows - the inputs, row by row ('' for none)
 * @param lines - more of the block's lines, after Sheet 1's (another sheet, a named range)
 */
function sheet(rows: readonly (readonly string[])[], lines: readonly string[] = []): string {
	return [
		'{"type":"oxidian-sheet","version":1}',
		'{"sheet":"s1","name":"Sheet 1","order":0}',
		...lines,
		...rows.flatMap((row, r) => row.flatMap((input, c) => (input ? [JSON.stringify({ sheet: 's1', cell: `${columnName(c)}${r + 1}`, input })] : [])))
	].join('\n')
}

/** Labels tag, qty, note and price; a (qty 7), b (qty 5) and c (qty 2, its note n). Column F is empty. */
const records = sheet([
	['tag', 'qty', 'note', 'price'],
	['a', '7', '', ''],
	['b', '5', '', ''],
	['c', '2', 'n', '']
])

/** Both devices after Arthur's undo or redo of his cut, and Basia's text from before it. */
interface Travelled {
	arthur: Device
	basia: Device
	/** The text Arthur took in from Basia just before his undo or redo. */
	typed: string
}

/**
 * @description Arthur types in F9 (an older step), then cuts `range` and pastes it at `to`; Basia takes the cut in and
 * makes `change`; Arthur takes that in and undoes the cut. With `redo`: Arthur had undone the cut before Basia took it
 * in, and redoes it instead. Basia then takes in what Arthur's step wrote.
 * @param start - the note both open
 * @param change - what Basia does, on what she was shown
 * @param toSheet - the sheet the cut is pasted on, by id (Sheet 1, where it was cut, by default)
 */
function cutThenTravel(start: string, range: string, to: string, change: (spreadsheet: Spreadsheet) => Spreadsheet, redo = false, toSheet = 's1'): Travelled {
	const [arthur, basia] = [device(start), device(start)]
	arthur.session.apply((s) => setInput(s, 's1', parseCell('F9')!, 'older step'))
	const older = arthur.text
	receive(basia, older, start)
	arthur.session.apply((s) => moveCells(s, 's1', parseRange(range)!, toSheet, parseCell(to)!))
	if (redo) arthur.session.undo()
	const cut = arthur.text
	receive(basia, cut, older)
	basia.session.apply(change)
	const typed = basia.text
	receive(arthur, typed, cut)
	if (redo) arthur.session.redo()
	else arthur.session.undo()
	receive(basia, arthur.text, typed)
	return { arthur, basia, typed }
}

/** Basia types `input` at `address` on a sheet (Sheet 1 by default). */
const types = (address: string, input: string, sheetId = 's1') => (s: Spreadsheet) => setInput(s, sheetId, parseCell(address)!, input)

describe('a formula typed elsewhere, through an undo or redo of a cut here', () => {
	/** Each: the cut, Basia's formula reading cells it moved, and what it reads once Arthur's step is taken. */
	const follows = [
		{ label: "an undo puts a's qty back: a formula reading it where the cut put it follows it", range: 'B2:B4', to: 'F2', at: 'D2', formula: '=F2*10', redo: false, followed: '=B2*10', value: 70 },
		{ label: 'an undo puts the qtys back: a range over all of them follows them', range: 'B2:B4', to: 'F2', at: 'D3', formula: '=SUM(F2:F4)', redo: false, followed: '=SUM(B2:B4)', value: 14 },
		{ label: "an undo puts b's whole record back in row 3: a formula reading its qty in row 6 follows it", range: 'A3:D3', to: 'A6', at: 'E2', formula: '=B6*10', redo: false, followed: '=B3*10', value: 50 },
		{ label: "a redo cuts a's qty again: a formula typed while it was undone, reading it, follows it", range: 'B2:B4', to: 'F2', at: 'D2', formula: '=B2*10', redo: true, followed: '=F2*10', value: 70 },
		{ label: 'a redo cuts the qtys again: a range over all of them typed while it was undone follows them', range: 'B2:B4', to: 'F2', at: 'D3', formula: '=SUM(B2:B4)', redo: true, followed: '=SUM(F2:F4)', value: 14 }
	]
	for (const { label, range, to, at, formula, redo, followed, value } of follows) {
		test(label, () => {
			const { arthur, basia } = cutThenTravel(records, range, to, types(at, formula), redo)
			for (const side of [arthur, basia]) {
				expect(inputAt(side, at)).toBe(followed)
				expect(valueAt(side, at)).toBe(value)
				expect(side.notices).toEqual([])
			}
			expect(basia.text).toBe(arthur.text)
		})
	}

	test('an older step undone after the cut’s keeps the formula as it followed', () => {
		const { arthur, basia } = cutThenTravel(records, 'B2:B4', 'F2', types('D2', '=F2*10'))
		const undone = arthur.text
		arthur.session.undo()
		receive(basia, arthur.text, undone)
		for (const side of [arthur, basia]) {
			expect(inputAt(side, 'F9')).toBeUndefined()
			expect(inputAt(side, 'D2')).toBe('=B2*10')
			expect(valueAt(side, 'D2')).toBe(70)
		}
		expect(basia.text).toBe(arthur.text)
	})

	test('a value typed elsewhere while the cut was undone stays through its redo, its undo, and an older step undone', () => {
		// (The redo keeps what had arrived, whole, on the step it leaves, for that step's undo, as a command does
		// (`Snapshot.arrivedOut`): left out, the undo after it took H5 from the step, which never had it.)
		const [arthur, basia] = [device(records), device(records)]
		arthur.session.apply(types('F9', 'older step'))
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, records)
		basia.session.apply(types('H5', 'theirs'))
		const typed = basia.text
		receive(arthur, typed, undone)
		arthur.session.redo()
		// (The premise: the redo was made.)
		expect(inputAt(arthur, 'F2')).toBe('7')
		arthur.session.undo()
		arthur.session.undo()
		receive(basia, arthur.text, typed)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'H5')).toBe('theirs')
			expect(inputAt(side, 'F9')).toBeUndefined()
			expect(inputAt(side, 'B2')).toBe('7')
		}
		expect(basia.text).toBe(arthur.text)
	})

	test('a formula typed after a Remove duplicates, cut elsewhere and made bold, still follows the rows through both undos', () => {
		// (Basia's `=B2*10` is c's price reading a's qty, typed after the Remove duplicates took a's duplicate. When it was
		// typed goes with the cell the cut moves: made bold there, it is still a formula the Remove duplicates never had.)
		const start = sheet([
			['tag', 'qty', 'note', 'price'],
			['a', '7', '', ''],
			['a', '5', '', ''],
			['c', '2', 'n', '']
		])
		const [arthur, basia] = [device(start), device(start)]
		arthur.session.apply((s) => removeDuplicateRows(s, 's1', parseRange('A2:D4')!, { header: false, columns: [0] }, (row, col) => arthur.session.shown(row, col, 's1')).spreadsheet)
		const removed = arthur.text
		receive(basia, removed, start)
		basia.session.apply(types('D3', '=B2*10'))
		const typed = basia.text
		receive(arthur, typed, removed)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('D3')!, 's1', parseCell('H3')!))
		const cut = arthur.text
		receive(basia, cut, typed)
		basia.session.apply((s) => setEmphasis(s, 's1', [parseRange('H3')!], 'bold', true))
		const bold = basia.text
		receive(arthur, bold, cut)
		arthur.session.undo()
		const uncut = arthur.text
		receive(basia, uncut, bold)
		arthur.session.undo()
		receive(basia, arthur.text, uncut)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'A4')).toBe('c')
			expect(inputAt(side, 'D4')).toBe('**=B2*10**')
			expect(valueAt(side, 'D4')).toBe(70)
		}
		expect(basia.text).toBe(arthur.text)
	})

	test('a formula only made bold since the cut went through it as it was made: rewritten as the cut rewrote it, never refused', () => {
		// (E2 reads a's and b's qtys, past the cut cells; E3 reads b's, cut to F3, and the cut rewrote it to read it there.)
		const start = sheet([
			['tag', 'qty', 'note', 'price', ''],
			['a', '7', '', '', '=SUM(B2:B3)'],
			['b', '5', '', '', '=B3*10'],
			['c', '2', 'n', '', '']
		])
		const { arthur, basia } = cutThenTravel(start, 'B3:B4', 'F3', (s) => setEmphasis(s, 's1', [parseRange('E2:E3')!], 'bold', true))
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'E2')).toBe('**=SUM(B2:B3)**')
			expect(valueAt(side, 'E2')).toBe(12)
			expect(inputAt(side, 'E3')).toBe('**=B3*10**')
			expect(valueAt(side, 'E3')).toBe(50)
		}
		expect(basia.text).toBe(arthur.text)
	})
})

describe('an undo or redo of a cut that would leave a formula or a value typed elsewhere untrue: not made, said', () => {
	/**
	 * @description The step wasn't made: Arthur's spreadsheet is as it was before it, Basia's as she wrote it, and Arthur
	 * was told `notice` (Basia nothing).
	 */
	function refused({ arthur, basia, typed }: Travelled, notice: string) {
		expect(arthur.notices).toEqual([notice])
		expect(basia.notices).toEqual([])
		expect(arthur.text).toBe(typed)
		expect(basia.text).toBe(typed)
	}

	test('an undo with a range over some of the cells the cut moved', () => {
		const travelled = cutThenTravel(records, 'B2:B4', 'F2', types('D3', '=SUM(F1:F3)'))
		refused(travelled, "your undo wasn't made: it would move or take away cells a formula reads, and the formula can't be rewritten to keep reading them as it does now: =SUM(F1:F3) at Sheet 1!D3.")
		expect(valueAt(travelled.arthur, 'D3')).toBe(12)
	})

	test('a redo with a range over some of the cells its paste lands on', () => {
		const travelled = cutThenTravel(records, 'B2:B4', 'F2', types('D3', '=SUM(F1:F2)'), true)
		refused(travelled, "your redo wasn't made: it would move or take away cells a formula reads, and the formula can't be rewritten to keep reading them as it does now: =SUM(F1:F2) at Sheet 1!D3.")
		expect(inputAt(travelled.arthur, 'B2')).toBe('7')
	})

	test('an undo with a formula reading a cell the cut emptied, which the undo pastes over', () => {
		const travelled = cutThenTravel(records, 'B2:B4', 'F2', types('D3', '=B3*10'))
		refused(travelled, "your undo wasn't made: it would move or take away cells a formula reads, and the formula can't be rewritten to keep reading them as it does now: =B3*10 at Sheet 1!D3.")
		expect(valueAt(travelled.arthur, 'D3')).toBe(0)
	})

	test('an undo with a value typed where it pastes the cut cells back', () => {
		const travelled = cutThenTravel(records, 'B2:B4', 'F2', types('B3', '9'))
		refused(travelled, "your undo wasn't made: it would take away a value typed after the change was made: 9 at Sheet 1!B3.")
		expect(inputAt(travelled.arthur, 'F3')).toBe('5')
	})

	test('a redo with a value typed where its paste lands', () => {
		const travelled = cutThenTravel(records, 'B2:B4', 'F2', types('F3', 'x'), true)
		refused(travelled, "your redo wasn't made: it would take away a value typed after the change was undone: x at Sheet 1!F3.")
		expect(inputAt(travelled.arthur, 'B3')).toBe('5')
	})
})

describe('a cut across sheets, over a named range, or overlapping its own paste', () => {
	/** `records` with a second sheet, empty. */
	const twoSheets = sheet(
		[
			['tag', 'qty', 'note', 'price'],
			['a', '7', '', ''],
			['b', '5', '', ''],
			['c', '2', 'n', '']
		],
		['{"sheet":"s2","name":"Sheet 2","order":1}']
	)
	/** `records` with the named range q over `range` on Sheet 1. */
	const named = (range: string) =>
		sheet(
			[
				['tag', 'qty', 'note', 'price'],
				['a', '7', '', ''],
				['b', '5', '', ''],
				['c', '2', 'n', '']
			],
			[`{"name":"q","range":"${range}"}`]
		)

	test("a cut to another sheet undone: a formula there reading a's qty where the cut put it follows it back, naming its sheet", () => {
		const { arthur, basia } = cutThenTravel(twoSheets, 'B2:B4', 'F2', types('D2', '=F2*10', 's2'), false, 's2')
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'D2', 's2')).toBe("='Sheet 1'!B2*10")
			expect(valueAt(side, 'D2', 's2')).toBe(70)
		}
		expect(basia.text).toBe(arthur.text)
	})

	test("a cut to another sheet undone, with a range there over some of the cut cells: not made, said", () => {
		const travelled = cutThenTravel(twoSheets, 'B2:B4', 'F2', types('D3', '=SUM(F1:F3)', 's2'), false, 's2')
		expect(travelled.arthur.notices).toEqual(["your undo wasn't made: it would move or take away cells a formula reads, and the formula can't be rewritten to keep reading them as it does now: =SUM(F1:F3) at Sheet 2!D3."])
		expect(travelled.arthur.text).toBe(travelled.typed)
		expect(travelled.basia.text).toBe(travelled.typed)
	})

	test('a cut to another sheet redone, with a range on the first sheet over some of the cells its paste lands on: not made, said', () => {
		const travelled = cutThenTravel(twoSheets, 'B2:B4', 'F2', types('D3', "=SUM('Sheet 2'!F1:F2)"), true, 's2')
		expect(travelled.arthur.notices).toEqual(["your redo wasn't made: it would move or take away cells a formula reads, and the formula can't be rewritten to keep reading them as it does now: =SUM('Sheet 2'!F1:F2) at Sheet 1!D3."])
		expect(travelled.arthur.text).toBe(travelled.typed)
		expect(travelled.basia.text).toBe(travelled.typed)
	})

	test('an undo with a named range over some of the cut cells, read by a formula since: not made, said', () => {
		const travelled = cutThenTravel(named('B1:B3'), 'B2:B4', 'F2', types('D6', '=SUM(q)'))
		expect(travelled.arthur.notices).toEqual(["your undo wasn't made: it would move or take away cells a formula reads, and the formula can't be rewritten to keep reading them as it does now: =SUM(q) at Sheet 1!D6."])
		expect(travelled.arthur.text).toBe(travelled.typed)
		expect(travelled.basia.text).toBe(travelled.typed)
	})

	test('an undo with a named range over all the cut cells: made, the name back over them, the formula reading them', () => {
		const { arthur, basia } = cutThenTravel(named('B2:B4'), 'B2:B4', 'F2', types('D6', '=SUM(q)'))
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(side.session.spreadsheet.names).toEqual([{ name: 'q', range: 'B2:B4' }])
			expect(inputAt(side, 'D6')).toBe('=SUM(q)')
			expect(valueAt(side, 'D6')).toBe(14)
		}
		expect(basia.text).toBe(arthur.text)
	})

	test("a cut overlapping its own paste (B2:B4 to B3) undone: a value typed since over b's moved qty goes back with it", () => {
		// (B4 is both among the moved cells and where the paste lands: moved wins, as `moveCells` has it.)
		const { arthur, basia } = cutThenTravel(records, 'B2:B4', 'B3', types('B4', '9'))
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect([inputAt(side, 'B2'), inputAt(side, 'B3'), inputAt(side, 'B4'), inputAt(side, 'B5')]).toEqual(['7', '9', '2', undefined])
		}
		expect(basia.text).toBe(arthur.text)
	})
})

describe('a comment that arrived on a cell an undo or redo of a cut pastes over', () => {
	/** `records` with `old` in F3, where the cut's paste lands. */
	const withOld = sheet([
		['tag', 'qty', 'note', 'price', '', ''],
		['a', '7', '', '', '', ''],
		['b', '5', '', '', '', 'old'],
		['c', '2', 'n', '', '', '']
	])
	/** Basia anchors the thread `thread` on `address`, as `withThreadOn` places a comment. */
	const comments = (address: string, thread = 't1') => (s: Spreadsheet) => withThreadOn(s, { sheet: 's1', cell: address }, thread)
	/** The threads anchored on a cell of Sheet 1. */
	const threadsAt = (made: Device, address: string) => made.session.spreadsheet.cells.find((cell) => cell.sheet === 's1' && cell.cell === address)?.comments?.map((comment) => comment.thread)

	/**
	 * @description The step wasn't made, said: Arthur's spreadsheet is as it was before it (the comment still on its
	 * cell), Basia's as she wrote it, Arthur told `notice` and Basia nothing.
	 */
	function refused({ arthur, basia, typed }: Travelled, notice: string, address: string) {
		expect(arthur.notices).toEqual([notice])
		expect(basia.notices).toEqual([])
		expect(arthur.text).toBe(typed)
		expect(basia.text).toBe(typed)
		expect(threadsAt(arthur, address)).toEqual(['t1'])
	}

	test('an undo pasting back over a cell the cut emptied, commented since: not made, said', () => {
		const travelled = cutThenTravel(withOld, 'B2:B4', 'F2', comments('B3'))
		refused(travelled, "your undo wasn't made: it would paste over a cell commented after the change was made: Sheet 1!B3.", 'B3')
	})

	test('a redo pasting over a cell holding a value, commented while the cut was undone: not made, said', () => {
		const travelled = cutThenTravel(withOld, 'B2:B4', 'F2', comments('F3'), true)
		refused(travelled, "your redo wasn't made: it would paste over a cell commented after the change was undone: Sheet 1!F3.", 'F3')
		expect(inputAt(travelled.arthur, 'F3')).toBe('old')
	})

	test('a redo pasting over an empty cell, commented while the cut was undone: not made, said', () => {
		const travelled = cutThenTravel(withOld, 'B2:B4', 'F2', comments('F4'), true)
		refused(travelled, "your redo wasn't made: it would paste over a cell commented after the change was undone: Sheet 1!F4.", 'F4')
	})

	test('a redo pasting over a cell that had a comment from before the cut, and gained a second while the cut was undone: not made, said', () => {
		// (The first comment is where the cut put it; the second, on no cell after the redo.)
		const [arthur, basia] = [device(withOld), device(withOld)]
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('F3', 't0'))
		const first = basia.text
		receive(arthur, first, older)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, first)
		basia.session.apply(comments('F3', 't1'))
		const second = basia.text
		receive(arthur, second, undone)
		arthur.session.redo()
		expect(arthur.notices).toEqual(["your redo wasn't made: it would paste over a cell commented after the change was undone: Sheet 1!F3."])
		expect(arthur.text).toBe(second)
		expect(threadsAt(arthur, 'F3')).toEqual(['t0', 't1'])
	})

	test('a comment that arrived before the cut where it pastes: its undo and redo are made, the comment where the cut put it', () => {
		const [arthur, basia] = [device(withOld), device(withOld)]
		// (Something to undo first, so the comment arrives into a kept history, noted as arrived before the cut.)
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('F4'))
		receive(arthur, basia.text, older)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		// (The premise: the cut put the comment on c's qty, landing there.)
		expect([inputAt(arthur, 'F4'), threadsAt(arthur, 'F4')]).toEqual(['2', ['t1']])
		arthur.session.undo()
		expect([arthur.notices, inputAt(arthur, 'B4'), inputAt(arthur, 'F4'), threadsAt(arthur, 'F4')]).toEqual([[], '2', undefined, ['t1']])
		arthur.session.redo()
		expect([arthur.notices, inputAt(arthur, 'F4'), threadsAt(arthur, 'F4')]).toEqual([[], '2', ['t1']])
	})

	test('a comment that arrived before the cut on a value where it pastes, that value made bold since its undo: the redo is made, the comment where the cut put it', () => {
		// (What arrived since is the bold alone: the comment was already where the cut put it, so the redo refuses nothing.)
		const [arthur, basia] = [device(withOld), device(withOld)]
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('F3'))
		const commented = basia.text
		receive(arthur, commented, older)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, commented)
		basia.session.apply((s) => setEmphasis(s, 's1', [parseRange('F3')!], 'bold', true))
		receive(arthur, basia.text, undone)
		// (The premise: the bold arrived on the commented value.)
		expect([inputAt(arthur, 'F3'), threadsAt(arthur, 'F3')]).toEqual(['**old**', ['t1']])
		arthur.session.redo()
		expect([arthur.notices, inputAt(arthur, 'F3'), threadsAt(arthur, 'F3')]).toEqual([[], '5', ['t1']])
	})

	test('a redo pasting over a cell whose comment from before the cut was taken off while the cut was undone: made, the comment staying off', () => {
		// (Review 1's C1. The cut put t0 on b's qty landing on F3; the redo's step still has it there.)
		const [arthur, basia] = [device(withOld), device(withOld)]
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('F3', 't0'))
		const commented = basia.text
		receive(arthur, commented, older)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, commented)
		basia.session.apply((s) => withoutThread(s, 't0'))
		const removed = basia.text
		receive(arthur, removed, undone)
		arthur.session.redo()
		receive(basia, arthur.text, removed)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect([inputAt(side, 'F3'), threadsAt(side, 'F3')]).toEqual(['5', undefined])
		}
		expect(basia.text).toBe(arthur.text)
	})

	test("an undo of a cut whose pasted-over cell's comment, carried onto the cell landing there, was taken off since: made, the comment staying off", () => {
		// (Review 1's C2. The undo's step has t0 on F3's old value, where it was before the cut.)
		const [arthur, basia] = [device(withOld), device(withOld)]
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('F3', 't0'))
		const commented = basia.text
		receive(arthur, commented, older)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		const cut = arthur.text
		receive(basia, cut, commented)
		// (The premise: the cut carried t0 onto b's qty.)
		expect([inputAt(basia, 'F3'), threadsAt(basia, 'F3')]).toEqual(['5', ['t0']])
		basia.session.apply((s) => withoutThread(s, 't0'))
		const removed = basia.text
		receive(arthur, removed, cut)
		arthur.session.undo()
		receive(basia, arthur.text, removed)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect([inputAt(side, 'F3'), threadsAt(side, 'F3')]).toEqual(['old', undefined])
			expect([inputAt(side, 'B3'), threadsAt(side, 'B3')]).toEqual(['5', undefined])
		}
		expect(basia.text).toBe(arthur.text)
	})

	test('a comment taken off and put back while the cut was undone, on a cell it leaves alone: the redo keeps it', () => {
		const [arthur, basia] = [device(withOld), device(withOld)]
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('H2', 't0'))
		const commented = basia.text
		receive(arthur, commented, older)
		arthur.session.apply((s) => moveCells(s, 's1', parseRange('B2:B4')!, 's1', parseCell('F2')!))
		arthur.session.undo()
		const undone = arthur.text
		receive(basia, undone, commented)
		basia.session.apply((s) => withoutThread(s, 't0'))
		const removed = basia.text
		receive(arthur, removed, undone)
		basia.session.apply(comments('H2', 't0'))
		const back = basia.text
		receive(arthur, back, removed)
		arthur.session.redo()
		receive(basia, arthur.text, back)
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(threadsAt(side, 'H2')).toEqual(['t0'])
			expect(inputAt(side, 'F3')).toBe('5')
		}
		expect(basia.text).toBe(arthur.text)
	})

	test('a comment taken off elsewhere, then anchored again by Arthur himself: a later step undone keeps it', () => {
		// (Only a step from before it was taken off leaves it off: Arthur's own anchoring after that is his, as a comment
		// moved in his comments pane is.)
		const [arthur, basia] = [device(withOld), device(withOld)]
		arthur.session.apply(types('F9', 'older step'))
		const older = arthur.text
		receive(basia, older, withOld)
		basia.session.apply(comments('H2', 't0'))
		const commented = basia.text
		receive(arthur, commented, older)
		basia.session.apply((s) => withoutThread(s, 't0'))
		receive(arthur, basia.text, commented)
		arthur.session.apply(comments('H3', 't0'))
		arthur.session.apply(types('G9', 'later step'))
		arthur.session.undo()
		expect(arthur.notices).toEqual([])
		expect([inputAt(arthur, 'G9'), threadsAt(arthur, 'H3')]).toEqual([undefined, ['t0']])
	})

	test("an undo with a comment on a cell the cut moved: made, the comment going back with its cell", () => {
		const { arthur, basia } = cutThenTravel(withOld, 'B2:B4', 'F2', comments('F3'))
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect([inputAt(side, 'B3'), threadsAt(side, 'B3')]).toEqual(['5', ['t1']])
			expect([inputAt(side, 'F3'), threadsAt(side, 'F3')]).toEqual(['old', undefined])
		}
		expect(basia.text).toBe(arthur.text)
	})
})

describe('a formula a cut made #REF!, commented elsewhere since, through the cut\'s undo', () => {
	test('a cut pasted onto the cell a formula reads, the formula commented since: the cut undone gives the formula back', () => {
		// (The paste onto F2 makes D2's `=F2*10` `=#REF!*10`: the undo's inverse, a cut back, can't give F2 back.)
		const start = sheet([
			['tag', 'qty', '', '', '', ''],
			['a', '7', '', '=F2*10', '', 'old']
		])
		const { arthur, basia } = cutThenTravel(start, 'B2', 'F2', (s) => withThreadOn(s, { sheet: 's1', cell: 'D2' }, 't1'))
		for (const side of [arthur, basia]) {
			expect(side.notices).toEqual([])
			expect(inputAt(side, 'D2')).toBe('=F2*10')
			expect(side.session.spreadsheet.cells.find((cell) => cell.cell === 'D2')?.comments?.map((comment) => comment.thread)).toEqual(['t1'])
			expect([inputAt(side, 'B2'), inputAt(side, 'F2')]).toEqual(['7', 'old'])
		}
		expect(basia.text).toBe(arthur.text)
	})
})
