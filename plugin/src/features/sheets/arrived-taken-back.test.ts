import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { columnName, parseCell, parseRange } from './address'
import { clearRanges, setInput } from './edit'
import { setEmphasis } from './emphasis'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import type { CellValue, Spreadsheet } from './model'
import { removeDuplicateRows } from './remove-duplicates'
import type { SheetSession as Session } from './session.svelte'
import { sortRange } from './sort'
import { moveLines } from './structure'

/*
	──────────────────────────────
	  Changed elsewhere and put back, through the undo of a sort or Remove duplicates
	──────────────────────────────
	Arthur's formula reads another row; he sorts, which shifts it as when copied. Basia clears it and takes that back, so
	the cell holds what his sort left there. His undo gives his formula back as he typed it, as in 0.8.0. In 0.6.1 before
	its release her take-back read as fresh typing: the formula the sort had shifted followed the cells it read by then,
	and he got `=B6*10` for his `=B4*10`, on both devices, unsaid (found by the comparison with 0.8.0, 2026-12-22).
	Drawn on two devices: real sessions, taking turns, each arrival as it comes while both are on the note (`live`) or as
	a changed file is merged in (`file`).

	→ KEY: what decides is what the cell holds now, never how it came to: the same formula typed again by hand counts too.
	  Anything else typed there keeps reading its cells (`arrived-formula-refs.test.ts`).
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

/** A device that opened the note `text` (format v1), its saves written over its own text as a view writes them. */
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

/** What someone does on their device. */
type Does = (session: Session) => void

/** How a change reaches the other device: as it is while both are on the note, or as a changed file, merged in. */
const arrivals = ['live', 'file'] as const

/** Two people on one note, taking turns: each change reaches the other before the next is made. */
class Pair {
	arthur: Device
	basia: Device

	constructor(
		text: string,
		private readonly arrives: (typeof arrivals)[number]
	) {
		this.arthur = device(text)
		this.basia = device(text)
	}

	/** Does each of `does` on `who`'s device; the other takes in what it wrote. */
	private turns(who: Device, other: Device, does: readonly Does[]) {
		for (const one of does) {
			const base = other.text
			one(who.session)
			const theirs = parseSheet(who.text)
			const taken = this.arrives === 'live' ? theirs : mergeSheets(parseSheet(base), other.session.spreadsheet, theirs).spreadsheet
			other.text = serializeSheet(taken)
			other.session.load(taken, false)
		}
	}

	arthurDoes(...does: Does[]) {
		this.turns(this.arthur, this.basia, does)
	}

	basiaDoes(...does: Does[]) {
		this.turns(this.basia, this.arthur, does)
	}
}

const undoes: Does = (session) => session.undo()
const redoes: Does = (session) => session.redo()

/** A change made as a command makes it. */
const applies =
	(change: (spreadsheet: Spreadsheet, session: Session) => Spreadsheet): Does =>
	(session) => {
		session.apply((s) => change(s, session))
	}
const types = (address: string, input: string) => applies((s) => setInput(s, 's1', parseCell(address)!, input))
const clears = (address: string) => applies((s) => clearRanges(s, 's1', [parseRange(address)!], 'contents'))

/** A sort of rows 2 to 4 by qty, ascending: a (7) and c (2) swap rows, b (5) stays in row 3. */
const sorts = applies((s) => {
	const valueOf = (row: number, col: number): CellValue => Number(s.cells.find(({ cell }) => cell === `${columnName(col)}${row + 1}`)?.input ?? 0)
	return sortRange(s, 's1', parseRange('A2:D4')!, [{ col: 1, descending: false }], false, valueOf)
})

/** Remove duplicates of rows 2 to 4 by tag: the second a (row 3) goes, c moves up to row 3. */
const removesDuplicates = applies((s, session) => removeDuplicateRows(s, 's1', parseRange('A2:D4')!, { header: false, columns: [0] }, (row, col) => session.shown(row, col, 's1')).spreadsheet)

/** A note's block holding `rows` on Sheet 1, format v1. */
const sheet = (rows: readonly (readonly string[])[]): string =>
	[
		'{"type":"oxidian-sheet","version":1}',
		'{"sheet":"s1","name":"Sheet 1","order":0}',
		...rows.flatMap((row, r) => row.flatMap((input, c) => (input ? [JSON.stringify({ sheet: 's1', cell: `${columnName(c)}${r + 1}`, input })] : [])))
	].join('\n')

/** Labels tag, qty, note and price; a (qty 7), b (qty 5) and c (qty 2). */
const threeRecords = sheet([
	['tag', 'qty', 'note', 'price'],
	['a', '7', '', ''],
	['b', '5', '', ''],
	['c', '2', 'n', '']
])

/** The same with a second a (qty 5) in b's place, a's duplicate by tag. */
const withDuplicate = threeRecords.replace('"input":"b"', '"input":"a"')

/** The inputs a device shows on Sheet 1, by address. */
const shown = (made: Device) => Object.fromEntries(made.session.spreadsheet.cells.filter((cell) => cell.input).map((cell) => [cell.cell, cell.input]))

/** Both devices show `price` (its cell and formula) and nothing else in the price column, the records as `tags` has them down column A, and nobody was told anything. */
function expectBoth(pair: Pair, price: Record<string, string>, tags: string) {
	for (const made of [pair.arthur, pair.basia]) {
		const cells = shown(made)
		const prices = Object.fromEntries(Object.entries(cells).filter(([at]) => at.startsWith('D') && at !== 'D1'))
		expect([prices, [cells.A2, cells.A3, cells.A4].join(' '), made.notices]).toEqual([price, tags, []])
	}
	expect(pair.basia.text).toBe(pair.arthur.text)
}

/** Arthur's commands that shift a formula moving with its row as when copied: his formula, where the command takes it and what it makes of it. */
const commands = [
	{ name: 'a sort', start: threeRecords, does: sorts, typed: { D2: '=B4*10' }, at: 'D4', left: '=B6*10', before: 'a b c' },
	{ name: 'Remove duplicates', start: withDuplicate, does: removesDuplicates, typed: { D4: '=B2*10' }, at: 'D3', left: '=B1*10', before: 'a a c' }
] as const

/** What Basia does to the cell his command left, after which it holds the same again. */
const putBack: readonly { name: string; does: (at: string, left: string) => Does[] }[] = [
	{ name: 'cleared and taken back', does: (at) => [clears(at), undoes] },
	{ name: 'typed over and typed again by hand', does: (at, left) => [types(at, '9'), types(at, left)] }
]

/** Rows moved elsewhere and moved back: the cell holds the same again, but his undo isn't made (`undo-past-moves.ts`). */
const rowsMovedAndBack = [applies((s) => moveLines(s, 's1', 'row', 0, 1, 5)), undoes]
const refused =
	"your undo wasn't made: what one row of this spreadsheet held was in another row after a change made elsewhere, so its values could end up in the wrong rows."

describe.each(arrivals)('a cell changed elsewhere that holds what a command here left there again, arriving %s', (arrives) => {
	/** Arthur types his formula and runs `command`. */
	const commanded = ({ start, does, typed }: (typeof commands)[number]) => {
		const pair = new Pair(start, arrives)
		const [[at, formula]] = Object.entries(typed)
		pair.arthurDoes(types(at, formula), does)
		return pair
	}

	for (const command of commands) {
		for (const { name, does } of putBack) {
			test(`${command.name} undone, the formula ${name}: it comes back as he typed it, nobody told`, () => {
				const pair = commanded(command)
				expect(shown(pair.arthur)[command.at]).toBe(command.left)
				pair.basiaDoes(...does(command.at, command.left))
				expect(shown(pair.arthur)[command.at]).toBe(command.left)
				pair.arthurDoes(undoes)
				expectBoth(pair, command.typed, command.before)
			})
		}

		// (Ruled 2026-12-22: the refusal of an undo from before rows moved elsewhere comes first, also where they were moved
		// back. 0.8.0 makes the undo and gives his formula back as typed.)
		test(`${command.name} undone, the formula moved with its rows and that taken back: the undo isn't made, told, and nothing changes`, () => {
			const pair = commanded(command)
			const before = shown(pair.arthur)
			pair.basiaDoes(...rowsMovedAndBack)
			pair.arthurDoes(undoes)
			expect([shown(pair.arthur), shown(pair.basia)]).toEqual([before, before])
			expect([pair.arthur.notices, pair.basia.notices]).toEqual([[refused], []])
			expect(pair.basia.text).toBe(pair.arthur.text)
		})

		test(`${command.name} undone and redone, the formula cleared and taken back then: the second undo gives it back as he typed it too`, () => {
			const pair = commanded(command)
			pair.arthurDoes(undoes, redoes)
			pair.basiaDoes(clears(command.at), undoes)
			pair.arthurDoes(undoes)
			expectBoth(pair, command.typed, command.before)
		})

		test(`${command.name} undone, the formula cleared and taken back then: the redo makes of it what the command did, and its undo gives it back`, () => {
			const pair = commanded(command)
			pair.arthurDoes(undoes)
			const [at] = Object.keys(command.typed)
			pair.basiaDoes(clears(at), undoes)
			pair.arthurDoes(redoes)
			expect([shown(pair.arthur)[command.at], shown(pair.basia)[command.at]]).toEqual([command.left, command.left])
			pair.arthurDoes(undoes)
			expectBoth(pair, command.typed, command.before)
		})
	}

	test('a sort undone, the formula cleared, taken back and made bold: it comes back as he typed it, bold', () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(types('D2', '=B4*10'), sorts)
		pair.basiaDoes(clears('D4'), undoes, applies((s) => setEmphasis(s, 's1', [parseRange('D4')!], 'bold', true)))
		pair.arthurDoes(undoes)
		expectBoth(pair, { D2: '**=B4*10**' }, 'a b c')
	})

	test('a sort undone, his total over the rows it scattered cleared and taken back: made, not refused, the total as he typed it', () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(types('D2', '=SUM(B2:B3)'), sorts)
		pair.basiaDoes(clears('D4'), undoes)
		pair.arthurDoes(undoes)
		expectBoth(pair, { D2: '=SUM(B2:B3)' }, 'a b c')
	})

	test("Remove duplicates redone, the duplicate's qty cleared and taken back while it was undone: made, not refused", () => {
		const pair = new Pair(withDuplicate, arrives)
		pair.arthurDoes(removesDuplicates, undoes)
		pair.basiaDoes(clears('B3'), undoes)
		pair.arthurDoes(redoes)
		expectBoth(pair, {}, 'a c ')
	})

	// (A move of lines rewrites a reference to follow its cell both ways, so it came back right already.)
	test('guard: his row moved down and that undone, the formula cleared and taken back: it comes back as he typed it', () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(
			types('D2', '=B4*10'),
			applies((s) => moveLines(s, 's1', 'row', 1, 1, 3))
		)
		expect(shown(pair.arthur).D4).toBe('=B3*10')
		pair.basiaDoes(clears('D4'), undoes)
		pair.arthurDoes(undoes)
		expectBoth(pair, { D2: '=B4*10' }, 'a b c')
	})

	// (What the sort left is known from the undo history, which the note never keeps: gone, there is nothing to undo.)
	test('guard: the note opened again here before the undo: nothing to undo, the formula as the sort left it', () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(types('D2', '=B4*10'), sorts)
		pair.basiaDoes(clears('D4'), undoes)
		pair.arthur = device(pair.arthur.text)
		pair.arthurDoes(undoes)
		expectBoth(pair, { D4: '=B6*10' }, 'c b a')
	})

	test('guard: a sort undone after another formula was typed over his: it keeps reading its cell, c’s qty', () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(types('D2', '=B4*10'), sorts)
		pair.basiaDoes(types('D4', '=B2*10'))
		pair.arthurDoes(undoes)
		expect(shown(pair.arthur).D2).toBe('=B4*10')
		expect(shown(pair.basia).D2).toBe('=B4*10')
	})

	// (What the redo left there is her formula, which it had made follow its cell: it never went through the sort as copied.)
	test("guard: her formula typed after a sort, undone and redone, then cleared and taken back: the undo keeps it reading a's qty", () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(sorts)
		pair.basiaDoes(types('D2', '=B4*10'))
		pair.arthurDoes(undoes, redoes)
		expect(shown(pair.arthur).D2).toBe('=B4*10')
		pair.basiaDoes(clears('D2'), undoes)
		pair.arthurDoes(undoes)
		expectBoth(pair, { D4: '=B2*10' }, 'a b c')
	})

	test("guard: her formula typed after a sort and undone with it, then cleared and taken back: the redo keeps it reading a's qty", () => {
		const pair = new Pair(threeRecords, arrives)
		pair.arthurDoes(sorts)
		pair.basiaDoes(types('D2', '=B4*10'))
		pair.arthurDoes(undoes)
		pair.basiaDoes(clears('D4'), undoes)
		pair.arthurDoes(redoes)
		expectBoth(pair, { D2: '=B4*10' }, 'c b a')
	})
})
