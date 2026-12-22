import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseCell, parseRange } from './address'
import { withoutThread, withThreadOn } from './comment-cells'
import { setInput } from './edit'
import { setEmphasis } from './emphasis'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { Spreadsheet } from './model'
import { moveCells } from './move'
import type { SheetSession as Session } from './session.svelte'

/*
	──────────────────────────────
	  An undo of a cut here, past changes elsewhere
	──────────────────────────────
	A cut and paste moves cells, and every reference to them follows (`moveCells`). Its undo or redo is a step of cells, as
	in 0.8.0: the cells the cut took and those it pasted over go back, but for one changed elsewhere since, which stays as it
	is, where it is, said (`leftAsTheyAre`). So a formula typed elsewhere that reads the moved cells keeps reading the place
	they left, and a value typed elsewhere where a cell goes back keeps that cell out. Known limits, pinned here as they are.
	Drawn by hand with two devices, as `arrived-formula-refs.test.ts` draws its own: real sessions whose saves are written
	over their own text, versions meeting as the view takes one in (`mergeSheets`, then loaded).

	→ NOTE: a way of taking those cells through the cut, its formulas rewritten or the step refused, was built for 0.6.1 and
	  taken out before release (coordinator, 2026-12-22): it lost more than it kept.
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

describe('a value or formula typed elsewhere, through an undo or redo of a cut here', () => {
	/**
	 * Each: the cut, what Basia types once she has it (or, for a redo, its undo), and what stands once Arthur's step is
	 * taken: a formula as she typed it with the value it then shows, and cells of the cut. The cells are 0.8.0's; only the
	 * notice is new.
	 */
	const limits: { label: string; at: string; types: string; redo?: true; value?: number; cells: Record<string, string | undefined>; told?: string }[] = [
		{ label: "an undo puts a's qty back: her formula reading it where the cut put it reads the place it left", at: 'D2', types: '=F2*10', value: 0, cells: { B2: '7', F2: undefined } },
		{ label: 'an undo puts the qtys back: her sum over some of the cells they left loses those', at: 'D3', types: '=SUM(F1:F3)', value: 0, cells: { B2: '7', F2: undefined } },
		{ label: 'an undo puts a qty back where her formula reads an empty cell: it reads the qty', at: 'D3', types: '=B3*10', value: 50, cells: { B3: '5', F3: undefined } },
		{ label: "a redo cuts a's qty again: her formula typed while it was undone reads the place it left", at: 'D2', types: '=B2*10', redo: true, value: 0, cells: { B2: undefined, F2: '7' } },
		{ label: 'a redo pastes the qtys again: her sum over some of the cells they land on takes those in', at: 'D3', types: '=SUM(F1:F2)', redo: true, value: 7, cells: { B2: undefined, F2: '7' } },
		{ label: "a value typed where an undo puts a cell back stays, told, and b's own qty is on no cell", at: 'B3', types: '9', cells: { B2: '7', B4: '2', F3: undefined }, told: 'Your undo left Sheet 1!B3 as it is: it was changed elsewhere after the change was made.' },
		{ label: "a value typed where a redo pastes stays, told, and b's own qty is on no cell", at: 'F3', types: 'x', redo: true, cells: { F2: '7', F4: '2', B3: undefined }, told: 'Your redo left Sheet 1!F3 as it is: it was changed elsewhere after the change was undone.' }
	]
	for (const { label, at, types: typed, redo, value, cells, told } of limits) {
		test(label, () => {
			const { arthur, basia } = cutThenTravel(records, 'B2:B4', 'F2', types(at, typed), redo)
			for (const side of [arthur, basia]) {
				expect(inputAt(side, at)).toBe(typed)
				if (value !== undefined) expect(valueAt(side, at)).toBe(value)
				expect(Object.fromEntries(Object.keys(cells).map((address) => [address, inputAt(side, address)]))).toEqual(cells)
			}
			expect(basia.text).toBe(arthur.text)
			expect([arthur.notices, basia.notices]).toEqual([told ? [told] : [], []])
		})
	}

	test('a qty her value kept out comes back with the other step: the redo after that undo, the undo after that redo', () => {
		const undone = cutThenTravel(records, 'B2:B4', 'F2', types('B3', '9')).arthur
		undone.session.redo()
		expect([inputAt(undone, 'B3'), inputAt(undone, 'F3')]).toEqual(['9', '5'])
		const redone = cutThenTravel(records, 'B2:B4', 'F2', types('F3', 'x'), true).arthur
		redone.session.undo()
		expect([inputAt(redone, 'F3'), inputAt(redone, 'B3')]).toEqual(['x', '5'])
	})

	test('a value typed over the pasted one: the undo leaves it, told; the redo cuts his own value again, with nowhere to paste it, unsaid; undone, it is back', () => {
		// (A known limit, in 0.8.0 too: the redo goes back to what stood before the undo, hers over his. Left for round 3c.)
		const { arthur } = cutThenTravel(records, 'B3', 'F3', types('F3', '8'))
		const stands = () => [inputAt(arthur, 'B3'), inputAt(arthur, 'F3')]
		expect(stands()).toEqual(['5', '8'])
		arthur.session.redo()
		expect(stands()).toEqual([undefined, '8'])
		expect(arthur.notices).toEqual(['Your undo left Sheet 1!F3 as it is: it was changed elsewhere after the change was made.'])
		arthur.session.undo()
		expect(stands()).toEqual(['5', '8'])
	})

	test('a value typed elsewhere while the cut was undone stays through its redo, its undo, and an older step undone', () => {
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
})

describe('a cut over a named range', () => {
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
})

describe('comments that arrived, through an undo or redo of a cut', () => {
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
})

/*
	Where only a cell's look, or its comment, changed elsewhere since, the undo or redo of a cut leaves it whole too, as any
	step of cells does (`arrived-parts.test.ts`), told: the cells are as in 0.8.0, which said nothing.
*/
describe('a cell of the cut only styled or commented elsewhere since: left whole, as it is, told', () => {
	/** What Arthur is told when his step leaves a cell as it is. */
	const left = (step: 'undo' | 'redo', at: string) => `Your ${step} left Sheet 1!${at} as it is: it was changed elsewhere after the change was ${step === 'undo' ? 'made' : 'undone'}.`

	/**
	 * Each: Arthur cuts b's qty (B3) onto F3 (`withOld`), Basia changes a cell's look or comments, Arthur undoes the cut
	 * (or, for a redo, had undone it and does it again), and what stands in B3 and F3.
	 */
	const parts: { label: string; change: (spreadsheet: Spreadsheet) => Spreadsheet; redo?: true; stands: [b3: string | undefined, f3: string | undefined]; told: string }[] = [
		{ label: 'the pasted value made bold, undone: his value on both cells', change: (s) => setEmphasis(s, 's1', [parseRange('F3')!], 'bold', true), stands: ['5', '**5**'], told: left('undo', 'F3') },
		{ label: 'the pasted value commented, undone: his value on both cells', change: comments('F3'), stands: ['5', '5'], told: left('undo', 'F3') },
		{ label: 'the cell it was cut from commented, undone: his value on no cell', change: comments('B3'), stands: [undefined, 'old'], told: left('undo', 'B3') },
		{ label: 'the value commented where it was, redone: his value on both cells', change: comments('B3'), redo: true, stands: ['5', '5'], told: left('redo', 'B3') },
		{ label: 'the value his redo pastes over commented, redone: his value on no cell', change: comments('F3'), redo: true, stands: [undefined, 'old'], told: left('redo', 'F3') }
	]
	for (const { label, change, redo, stands, told } of parts) {
		test(label, () => {
			const { arthur, basia } = cutThenTravel(withOld, 'B3', 'F3', change, redo)
			for (const side of [arthur, basia]) expect([inputAt(side, 'B3'), inputAt(side, 'F3')]).toEqual(stands)
			expect(basia.text).toBe(arthur.text)
			expect([arthur.notices, basia.notices]).toEqual([[told], []])
		})
	}

	test('his value kept off its cell by her comment there comes back with the other step', () => {
		const { arthur } = cutThenTravel(withOld, 'B3', 'F3', comments('B3'))
		arthur.session.redo()
		expect([inputAt(arthur, 'B3'), inputAt(arthur, 'F3')]).toEqual([undefined, '5'])
	})

	test('a formula the cut rewrote, made bold since: it reads the place the qty left', () => {
		// (E2 reads a's and b's qtys, past the cut cells; E3 reads b's, cut to F3, and the cut rewrote it to read it there.)
		const start = sheet([
			['tag', 'qty', 'note', 'price', ''],
			['a', '7', '', '', '=SUM(B2:B3)'],
			['b', '5', '', '', '=B3*10'],
			['c', '2', 'n', '', '']
		])
		const { arthur, basia } = cutThenTravel(start, 'B3:B4', 'F3', (s) => setEmphasis(s, 's1', [parseRange('E2:E3')!], 'bold', true))
		for (const side of [arthur, basia]) {
			expect(inputAt(side, 'E2')).toBe('**=SUM(B2:B3)**')
			expect(valueAt(side, 'E2')).toBe(12)
			expect(inputAt(side, 'E3')).toBe('**=F3*10**')
			expect(valueAt(side, 'E3')).toBe(0)
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([[left('undo', 'E3')], []])
	})

	test('a cut pasted onto the cell a formula reads, the formula commented since: it stays #REF!', () => {
		// (The paste onto F2 makes D2's `=F2*10` `=#REF!*10`. A structural change's undo gives such a formula back,
		// `stepInputsBack`; a cut's leaves the cell.)
		const start = sheet([
			['tag', 'qty', '', '', '', ''],
			['a', '7', '', '=F2*10', '', 'old']
		])
		const { arthur, basia } = cutThenTravel(start, 'B2', 'F2', (s) => withThreadOn(s, { sheet: 's1', cell: 'D2' }, 't1'))
		for (const side of [arthur, basia]) {
			expect(inputAt(side, 'D2')).toBe('=#REF!*10')
			expect(side.session.spreadsheet.cells.find((cell) => cell.cell === 'D2')?.comments?.map((comment) => comment.thread)).toEqual(['t1'])
			expect([inputAt(side, 'B2'), inputAt(side, 'F2')]).toEqual(['7', 'old'])
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([[left('undo', 'D2')], []])
	})

	test("a redo pasting over a cell whose comment was taken off while the cut was undone: that cell stays, the comment off, b's qty on no cell", () => {
		// (The cut put t0 on b's qty landing on F3; the redo's step still has it there.)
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
			expect([inputAt(side, 'B3'), inputAt(side, 'F3'), threadsAt(side, 'F3')]).toEqual([undefined, 'old', undefined])
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([[left('redo', 'F3')], []])
	})

	test("an undo of a cut whose pasted-over cell's comment, carried onto the cell landing there, was taken off since: that cell stays, the comment off, b's qty on both cells", () => {
		// (The undo's step has t0 on F3's old value, where it was before the cut.)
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
			expect([inputAt(side, 'F3'), threadsAt(side, 'F3')]).toEqual(['5', undefined])
			expect([inputAt(side, 'B3'), threadsAt(side, 'B3')]).toEqual(['5', undefined])
		}
		expect(basia.text).toBe(arthur.text)
		expect([arthur.notices, basia.notices]).toEqual([[left('undo', 'F3')], []])
	})
})
