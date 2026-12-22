import { describe, expect, test } from 'bun:test'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellLine, serializeSheet, sheetBlock } from './format'
import type { CellData, Spreadsheet } from './model'
import { movedCell, replayOp, sheetHash } from './op-replay'
import { OwnChanges, type Fix } from './own-changes'
import { isSheetOp, lineOpBetween, madeBy, type LineOp, type SheetOp } from './sheet-ops'
import { deleteLines, insertLines } from './structure'

/*
	This device's own changes and another device's structural change arriving (`own-changes.ts`), without views or
	documents: the note's text is written by hand, as Yjs would have merged it.
*/

/** A spreadsheet note's text holding `spreadsheet`, with `extra` cell lines added to its block (as a merge leaves them). */
const noteOf = (spreadsheet: Spreadsheet, ...extra: string[]) => `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheet).replace(/\n(`+)$/, `\n${extra.map((line) => `${line}\n`).join('')}$1`)}\n`

/** Names in A1:A6. */
const names = () => spreadsheetWith(Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`A${n}`, `name${n}`])))

/** Arthur's insertion of a row at row 3, as carried. */
const insertion = (id = 'zzzz'): SheetOp => ({ kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: 1, id, before: 'any' })

/** This device's own edit of B5 to `text`, sent: the tracker, and the edit's line. */
function sentEdit(text: string, start = names()) {
	const own = new OwnChanges()
	own.reset(start)
	const edited = setInput(start, 's1', { row: 4, col: 1 }, text)
	own.changed(edited)
	own.sent()
	return { own, start, line: cellLine(edited.cells.find((c) => c.cell === 'B5')!)! }
}

describe('another device’s structural change arriving', () => {
	test('it moves an own edit it raced to its record, taking the own line out of the text first', () => {
		const { own, start, line } = sentEdit('for name5')
		const fix = own.arrived([{ op: insertion(), unseen: 1, gap: false, author: 'arthur' }], noteOf(insertLines(start, 's1', 'row', 2, 1), line))!
		expect(fix.theirs.cells.some((c) => c.cell === 'B5')).toBe(false)
		const placed = own.place(fix, fix.theirs)
		expect(placed.spreadsheet.cells.find((c) => c.cell === 'B6')?.input).toBe('for name5')
	})

	test('one whose author’s earlier changes never arrived moves nothing (guard: what they did is unknown)', () => {
		const { own, start, line } = sentEdit('for name5')
		const text = noteOf(insertLines(start, 's1', 'row', 2, 1), line)
		expect(own.arrived([{ op: insertion(), unseen: 1, gap: true, author: 'arthur' }], text)).toBeNull()
		// And the edit is no longer one to move.
		expect(own.arrived([{ op: insertion('zzzy'), unseen: 1, gap: false, author: 'arthur' }], text)).toBeNull()
	})

	test('an own edit whose line someone rewrote still goes where its record went, and what they wrote stays where they wrote it', () => {
		const { own, start } = sentEdit('for name5')
		// (Carl's B5: typed by the insertion's author in its new layout, over a line that reached it late.)
		const carls = cellLine({ sheet: 's1', cell: 'B5', input: "Carl's" })!
		const fix = own.arrived([{ op: insertion(), unseen: 1, gap: false, author: 'arthur' }], noteOf(insertLines(start, 's1', 'row', 2, 1), carls))!
		const placed = own.place(fix, fix.theirs)
		expect(placed.spreadsheet.cells.filter((c) => c.cell === 'B5' || c.cell === 'B6').map((c) => [c.cell, c.input])).toEqual([['B5', "Carl's"], ['B6', 'for name5']])
		expect(placed.notices).toEqual([])
	})
})

/**
 * A note's text as Yjs merges two devices' rewrites of `start`'s block: the lines neither removed, then each one's
 * new lines (both copies of a line both wrote).
 */
function mergedNote(start: Spreadsheet, ours: Spreadsheet, theirs: Spreadsheet): string {
	const lines = (s: Spreadsheet) => serializeSheet(s).split('\n')
	const [first, mine, other] = [lines(start), lines(ours), lines(theirs)]
	const kept = first.filter((line) => mine.includes(line) && other.includes(line))
	const added = [...mine.filter((line) => !first.includes(line)), ...other.filter((line) => !first.includes(line))]
	return `---\noxidian-sheet: true\n---\n\`\`\`oxidian-sheet\n${[...kept, ...added].join('\n')}\n\`\`\`\n`
}

describe('two structural changes to one sheet at the same moment', () => {
	/** Cells by address, with what they hold. */
	const byAddress = (s: Spreadsheet) => Object.fromEntries(s.cells.map((c) => [c.cell, c.input]))

	/** This device's own structural change `ours`, sent, and the tracker. */
	function sentChange(start: Spreadsheet, ours: Spreadsheet) {
		const own = new OwnChanges()
		own.reset(start)
		own.changed(ours)
		own.take()
		own.sent()
		return own
	}

	test("the loser's is done again after the winner's where there is an exact way: both apply, and it goes out anew", () => {
		const start = names()
		const inserted = insertLines(start, 's1', 'row', 2, 1)
		const own = sentChange(start, inserted)
		// Theirs (id '0': lower than any) deleted row 4 from the same start; Yjs merged both rewrites.
		const deleted = deleteLines(start, 's1', 'row', 3, 1)
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 3, count: -1, id: '0', before: sheetHash(start) }
		const fix = own.arrived([{ op: theirs, unseen: 1, gap: false, author: 'arthur' }], mergedNote(start, inserted, deleted))!
		expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual(byAddress(insertLines(deleted, 's1', 'row', 2, 1)))
		expect(fix.notices).toEqual([])
		// Done again as a new change, then the answer that lets the winner show what arrived (it holds it until then).
		expect(own.take()).toMatchObject([{ kind: 'lines', axis: 'row', at: 2, count: 1 }, { kind: 'answer', to: '0' }])
	})

	test("with no exact way (a sort racing a deletion inside it), the loser's is undone, the winner's lines put back where none is left", () => {
		const start = names()
		// Ours: row 4 deleted (rows 4 to 6 rewritten). Theirs: rows 3 to 5 sorted the other way round.
		const deleted = deleteLines(start, 's1', 'row', 3, 1)
		const own = sentChange(start, deleted)
		const sort: SheetOp = { kind: 'rows', sheet: 's1', first: 2, cols: [0, 0], order: [4, 3, 2], id: '0', before: sheetHash(start) }
		const sorted = replayOp(start, sort)
		const fix = own.arrived([{ op: sort, unseen: 1, gap: false, author: 'arthur' }], mergedNote(start, deleted, sorted))!
		// (Row 6 was rewritten by ours alone and the sort leaves it in place: the start's name6 goes back.)
		expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual(byAddress(sorted))
		expect(fix.notices).toEqual(['Someone changed the rows of Sheet 1 at the same moment, so your change to its rows was undone.'])
		expect(own.take()).toMatchObject([{ kind: 'answer', to: '0' }])
	})

	test("undone, a cell the winner moved whose line read the same before and after is put back (only ours had rewritten it)", () => {
		// A1:A6 a, b, c, d, z, z. Ours: rows 1 to 6 sorted, z first. Theirs: row 2 deleted, inside them: A5 gets the
		// z from A6 and its line reads as it did, so theirs left it alone in the text, and ours, taken out, leaves none.
		const start = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', A4: 'd', A5: 'z', A6: 'z' })
		const ours: SheetOp = { kind: 'rows', sheet: 's1', first: 0, cols: [0, 0], order: [5, 4, 3, 2, 1, 0], id: 'zz', before: sheetHash(start) }
		const mine = replayOp(start, ours)
		const own = sentChange(start, mine)
		const deleted = deleteLines(start, 's1', 'row', 1, 1)
		expect(byAddress(deleted)).toMatchObject({ A5: 'z' })
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 1, count: -1, id: '0', before: sheetHash(start) }
		const fix = own.arrived([{ op: theirs, unseen: 1, gap: false, author: 'arthur' }], mergedNote(start, mine, deleted))!
		expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual(byAddress(deleted))
	})

	test("undone, a record the winner deleted isn't put back (guard: only what the winner's changes made)", () => {
		const start = names()
		// Ours: rows 3 to 6 sorted the other way round. Theirs: row 5 deleted, inside them.
		const ours: SheetOp = { kind: 'rows', sheet: 's1', first: 2, cols: [0, 0], order: [5, 4, 3, 2], id: 'zz', before: sheetHash(start) }
		const mine = replayOp(start, ours)
		const own = sentChange(start, mine)
		const deleted = deleteLines(start, 's1', 'row', 4, 1)
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 4, count: -1, id: '0', before: sheetHash(start) }
		const fix = own.arrived([{ op: theirs, unseen: 1, gap: false, author: 'arthur' }], mergedNote(start, mine, deleted))!
		expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual(byAddress(deleted))
	})

	test('undone, what the winner typed with its change in a cell ours rewrote stays: its line is left, and nothing goes back over it', () => {
		const start = names()
		// Ours: rows 3 to 6 sorted the other way round. Theirs: row 5 deleted, inside them, and A3 typed in the same send.
		const ours: SheetOp = { kind: 'rows', sheet: 's1', first: 2, cols: [0, 0], order: [5, 4, 3, 2], id: 'zz', before: sheetHash(start) }
		const mine = replayOp(start, ours)
		const own = sentChange(start, mine)
		const typed = setInput(deleteLines(start, 's1', 'row', 4, 1), 's1', { row: 2, col: 0 }, 'typed by them')
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 4, count: -1, id: '0', before: sheetHash(start) }
		const fix = own.arrived([{ op: theirs, unseen: 1, gap: false, author: 'arthur' }], mergedNote(start, mine, typed))!
		expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual(byAddress(typed))
	})

	test('undone, what was typed in a row the undone change added has nowhere to go: it ends, and the person is told', () => {
		const start = names()
		// Ours: a row inserted at row 3 and typed in. Theirs: rows 1 to 6 sorted, our new row among them.
		const inserted = insertLines(start, 's1', 'row', 2, 1)
		const own = new OwnChanges()
		own.reset(start)
		own.changed(inserted)
		const typed = setInput(inserted, 's1', { row: 2, col: 0 }, 'new record')
		own.changed(typed)
		own.take()
		own.sent()
		const sort: SheetOp = { kind: 'rows', sheet: 's1', first: 0, cols: [0, 0], order: [5, 4, 3, 2, 1, 0], id: '0', before: sheetHash(start) }
		const sorted = replayOp(start, sort)
		const fix = own.arrived([{ op: sort, unseen: 1, gap: false, author: 'arthur' }], mergedNote(start, typed, sorted))!
		const placed = own.place(fix, fix.theirs)
		expect(byAddress(placed.spreadsheet)).toEqual(byAddress(sorted))
		expect(placed.notices).toContainEqual({ message: "A3 was on a row or column your undone change added, so your text wasn't saved: new record", copy: 'new record' })
	})

	test('a further change to the sheet in the batch that settled a race is not worked out, only told of (the documented limit)', () => {
		const start = names()
		const inserted = insertLines(start, 's1', 'row', 2, 1)
		const own = sentChange(start, inserted)
		const deleted = deleteLines(start, 's1', 'row', 3, 1)
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 3, count: -1, id: '0', before: sheetHash(start) }
		const third: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: 1, id: '1', before: sheetHash(start) }
		const fix = own.arrived(
			[
				{ op: theirs, unseen: 1, gap: false, author: 'arthur' },
				{ op: third, unseen: 1, gap: false, author: 'carol' }
			],
			mergedNote(start, inserted, deleted)
		)!
		expect(fix.notices).toEqual(['Someone changed the rows of Sheet 1 at the same moment as you: check that its cells are where they should be.'])
		// (Carol's isn't decided as a race: only Arthur's answer is owed.)
		expect(own.take()).toMatchObject([{ kind: 'lines' }, { kind: 'answer', to: '0' }])
	})

	describe("the loser's answer arriving, with an own edit it hadn't received", () => {
		const start = spreadsheetWith({ A1: 'name1', A2: 'name2', D2: 'd2' })
		const answer = { kind: 'answer', id: 'x', to: 'w' }
		/** Arthur's D2, sent: the tracker, and the text with his line (after `before`, the block's lines). */
		function sentD2() {
			const own = new OwnChanges()
			own.reset(start)
			const edited = setInput(start, 's1', { row: 1, col: 3 }, 'by Arthur')
			own.changed(edited)
			own.sent()
			return { own, edited, line: cellLine(edited.cells.find((c) => c.cell === 'D2')!)! }
		}

		test("one hidden by the line the loser's undo put back before it is written again, over that line", () => {
			const { own, line } = sentD2()
			// (The block's D2 line, d2 as the loser's undo put it back, comes first: the parser reads that one.)
			const fix = own.arrived([{ op: answer, unseen: 1, gap: false, author: 'basia' }], noteOf(start, line))!
			const placed = own.place(fix, fix.theirs)
			expect(byAddress(placed.spreadsheet)).toMatchObject({ D2: 'by Arthur' })
			expect(placed.notices).toEqual([])
		})

		test('one not hidden is left alone (guard: taken out, it would end as "changed elsewhere")', () => {
			const { own, edited } = sentD2()
			expect(own.arrived([{ op: answer, unseen: 1, gap: false, author: 'basia' }], noteOf(edited))).toBeNull()
		})

		test('one the loser had received is left alone, hidden or not (guard: only what it raced)', () => {
			const { own, line } = sentD2()
			expect(own.arrived([{ op: answer, unseen: 0, gap: false, author: 'basia' }], noteOf(start, line))).toBeNull()
		})
	})
})

describe('an own edit that ends', () => {
	test('one that only set a format says so, in those words', () => {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const styled = { ...start, cells: [...start.cells, { sheet: 's1', cell: 'B5', style: { bold: true } }] } as Spreadsheet
		own.changed(styled)
		own.sent()
		const deleted = deleteLines(start, 's1', 'row', 4, 1)
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 4, count: -1, id: 'a', before: 'b' }
		const fix = own.arrived([{ op: theirs, unseen: 1, gap: false, author: 'arthur' }], noteOf(deleted, cellLine(styled.cells.at(-1)!)!))!
		expect(own.place(fix, fix.theirs).notices.map(({ message, copy }) => [message, copy])).toEqual([["The row or column of B5 was deleted elsewhere at the same moment, so the formatting you set on B5 wasn't kept", undefined]])
	})
})

/*
	An own formula taken a second time through a change it had followed already ends beside another record, though it stands
	where it was (`view.test.ts`, seed 31): its author is asked to check it there. Told so where the formula is gone, beside a
	look-alike, a true loss would be hidden.
*/
describe('a formula whose edit ended, still where it was: asked to check it there, only where that is certain', () => {
	const formula = '=$A$1&"!"'
	const lost = (text: string) => [`B6 was changed elsewhere at the same moment, so your text wasn't saved: ${text}`, text]

	/**
	 * What the author of `typed` in B5 is told, the edit taken on to B6, where someone else wrote.
	 * @param shows - what the note holds then, by address, besides: undefined takes a cell out
	 * @param redone - whether a change was one done again (`Fix.redone`)
	 * @param before - what the note held already, by address, besides the names
	 */
	function told(typed: string, redone: boolean, shows: Record<string, string | undefined> = {}, before: Record<string, string> = {}) {
		const { own, start } = sentEdit(typed, spreadsheetWith({ ...Object.fromEntries(names().cells.map((cell) => [cell.cell, cell.input!])), ...before }))
		const cells = { ...Object.fromEntries(start.cells.map((cell) => [cell.cell, cell.input])), B5: typed, B6: "Carl's", ...shows }
		const next = spreadsheetWith(Object.fromEntries(Object.entries(cells).filter((entry): entry is [string, string] => entry[1] !== undefined)))
		const move = { sheet: 's1', from: 'B5', line: null, to: 'B6', value: { sheet: 's1', cell: 'B6', input: typed }, expected: null }
		return own.place({ theirs: next, moves: [move], notices: [], redone }, next).notices.map(({ message, copy }) => [message, copy])
	}

	test('its row as it was, a change done again: asked to check it, the cell it stands in named', () => {
		expect(told(formula, true)).toEqual([[`Sheet 1!B5 was changed elsewhere at the same moment. Check the formula there; you typed: ${formula}`, formula]])
	})

	// (Asked once already, or reading just what it did: seed 31, `view.test.ts`. This is the second, without the race.)
	test('nothing at all changed: nothing said, of one typed or one only made bold', () => {
		expect(told(formula, true, {}, { B6: "Carl's" })).toEqual([])
		expect(told(`**${formula}**`, true, {}, { B5: formula, B6: "Carl's" })).toEqual([])
	})

	test("one only made bold, another row changed: 0.8.0's sentence, as nothing was typed to quote", () => {
		expect(told(`**${formula}**`, true, { A1: 'changed' }, { B5: formula, B6: "Carl's" })).toEqual([lost(`**${formula}**`)])
	})

	test("another record in its row now, whose formula says the same: told it wasn't saved", () => {
		expect(told(formula, true, { A5: 'name6', A6: 'name5' })).toEqual([lost(formula)])
	})

	// (Which of the two stands there isn't known: the other gone, hers may be the one that is.)
	test("another row that said the same as hers, its formula too, gone: told it wasn't saved", () => {
		const twin = { A8: 'name5', B8: formula }
		expect(told(formula, true, { A8: undefined, B8: undefined }, twin)).toEqual([lost(formula)])
	})

	test("typed over by someone before, and shown so: told it wasn't saved, whatever else stayed the same", () => {
		const { own, start } = sentEdit(formula, names())
		const shown = spreadsheetWith({ ...Object.fromEntries(start.cells.map((cell) => [cell.cell, cell.input!])), B5: 'theirs', B6: "Carl's" })
		own.seen(shown)
		const move = { sheet: 's1', from: 'B5', line: null, to: 'B6', value: { sheet: 's1', cell: 'B6', input: formula }, expected: null }
		expect(own.place({ theirs: shown, moves: [move], notices: [], redone: true }, shown).notices.map(({ message, copy }) => [message, copy])).toEqual([lost(formula)])
	})

	// (Taken on once before through a change done again, it may read other cells already: unchanged isn't settled then.)
	test('nothing at all changed, though it went through a change done again before: asked to check it', () => {
		const { own, start } = sentEdit(formula, names())
		const cells = Object.fromEntries(start.cells.map((cell) => [cell.cell, cell.input!]))
		const moved = spreadsheetWith({ ...cells, A5: 'name6', A6: 'name5', B6: formula, B7: "Carl's" })
		const carry = { sheet: 's1', from: 'B5', line: null, to: 'B6', value: { sheet: 's1', cell: 'B6', input: formula }, expected: null }
		expect(own.place({ theirs: moved, moves: [carry], notices: [], redone: true }, moved).notices).toEqual([])
		own.seen(moved)
		const away = { sheet: 's1', from: 'B6', line: null, to: 'B7', value: { sheet: 's1', cell: 'B7', input: formula }, expected: null }
		expect(own.place({ theirs: moved, moves: [away], notices: [], redone: true }, spreadsheetWith({ ...cells, A5: 'name6', A6: 'name5', B6: formula, B7: "Carl's" })).notices.map((n) => n.message)).toEqual([`Sheet 1!B6 was changed elsewhere at the same moment. Check the formula there; you typed: ${formula}`])
	})

	test("no change done again: told it wasn't saved", () => {
		expect(told(formula, false)).toEqual([lost(formula)])
	})

	test("its cell empty, or typed over: told it wasn't saved", () => {
		expect(told(formula, true, { B5: undefined })).toEqual([lost(formula)])
		expect(told(formula, true, { B5: 'theirs' })).toEqual([lost(formula)])
	})

	test("ordinary text still where it was: 0.8.0's sentence, as ruled", () => {
		expect(told('for name5', true)).toEqual([lost('for name5')])
	})
})

/*
	The two sentences that ask a formula's author to check it where it stands as copied (`standsAsCopied`): "it should be"
	only with a formula known to read just the cells meant, else "you typed", with what was typed, to the letter. What the
	text holds then is made by hand, as this device's undone change leaves it after a race (`view.test.ts`, seeds 4 and 89).
*/
describe('a formula standing as copied: the one that reads the cells meant is given only where that is certain, else what was typed', () => {
	/** Rows 2 to 4 turned round, columns A to C, as a sort does. */
	const turned: LineOp = { kind: 'rows', sheet: 's1', first: 1, cols: [0, 2], order: [3, 2, 1] }
	/** Rows 2 and 3 swapped, columns A to C. */
	const swapped: LineOp = { kind: 'rows', sheet: 's1', first: 1, cols: [0, 2], order: [2, 1, 3] }
	/** Row 3 taken out by Remove duplicates, row 4 moving up. */
	const deduped: LineOp = { kind: 'rows', sheet: 's1', first: 1, cols: [0, 2], order: [1, -1, 2] }
	const insertedOnTop: LineOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: 1 }
	const row7Deleted: LineOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 6, count: -1 }

	/** `ops` as they arrive from another device, none having seen this device's edits, each winning any race. */
	const arriving = (ops: readonly LineOp[], redo = false) => ops.map((op, index) => ({ op: { ...op, id: `0${index}`, before: 'any', ...(redo ? { redo: true as const } : {}) }, unseen: 9, gap: false, author: 'basia' }))

	/** Quantities in C1:C8, names in A1:A8. */
	const quantities = () => spreadsheetWith(Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [[`A${n}`, `n${n}`], [`C${n}`, String(n)]])))

	/**
	 * What the author of `typed` in B${row} is told.
	 * @param ops - the changes that arrive at once, the formula then standing as they copied it
	 * @param first - changes that arrived before those, and were followed
	 * @param own - this device's own change to the rows, made after typing
	 * @param redo - whether `ops` were done again by the loser of a race
	 * @param standing - what its cell holds instead
	 */
	function told(row: number, typed: string, ops: readonly LineOp[], { first = [], own, redo = false, standing }: { first?: readonly LineOp[]; own?: (s: Spreadsheet) => Spreadsheet; redo?: boolean; standing?: string } = {}) {
		const tracker = new OwnChanges()
		tracker.reset(quantities())
		let shown = setInput(quantities(), 's1', { row: row - 1, col: 1 }, typed)
		tracker.changed(shown)
		if (own) {
			shown = own(shown)
			tracker.changed(shown)
		}
		let theirs = quantities()
		for (const [changes, last] of [[first, false], [ops, true]] as const) {
			if (!changes.length) continue
			tracker.sent()
			theirs = changes.reduce((state, op) => replayOp(state, op), theirs)
			const line = cellLine(shown.cells.find((cell) => cell.sheet === 's1' && cell.cell.startsWith('B'))!)!
			const fix = tracker.arrived(arriving(changes, last && redo), noteOf(theirs, line))!
			const { to, copied } = fix.moves[0]
			const input = standing ?? copied?.input
			const next = last ? { ...fix.theirs, cells: [...fix.theirs.cells.filter((cell) => cell.cell !== to), { sheet: 's1', cell: to!, input }] } : fix.theirs
			const placed = tracker.place(last ? { ...fix, theirs: next } : fix, next)
			shown = placed.spreadsheet
			tracker.seen(shown)
			if (last) return { stands: [to, input], told: placed.notices.map(({ message, copy }) => [message, copy]) }
			// (The premise: followed, and nothing said yet.)
			expect(placed.notices).toEqual([])
		}
	}
	const check = (at: string) => `Sheet 1!${at} was changed elsewhere at the same moment. Check the formula there`
	const shouldBe = (at: string, formula: string) => [`${check(at)}: to read the cells you meant, it should be ${formula}`, formula]
	const youTyped = (at: string, formula: string) => [`${check(at)}; you typed: ${formula}`, formula]

	test('one sort: the formula that reads the cell meant', () => {
		expect(told(2, '=C4*10', [turned])).toEqual({ stands: ['B4', '=C6*10'], told: [shouldBe('B4', '=C2*10')] })
	})

	test('a second sort before it is seen: the formula that reads the cell meant after both', () => {
		expect(told(2, '=C4*10', [turned, swapped])).toEqual({ stands: ['B4', '=C6*10'], told: [shouldBe('B4', '=C3*10')] })
	})

	const uncertain: [how: string, row: number, typed: string, ops: LineOp[], at: string, stands: string][] = [
		['a cell it reads gone', 4, '=C3*10', [deduped], 'B3', '=C2*10'],
		['a range that lost a row, reordered with it', 4, '=SUM(C2:C4)', [deduped], 'B3', '=SUM(C1:C3)'],
		['a range that lost a row, after a sort beside it', 2, '=SUM(C6:C8)', [turned, row7Deleted], 'B4', '=SUM(C7:C9)'],
		['a range whose rows the sort scattered', 2, '=SUM(C3:C5)', [turned], 'B4', '=SUM(C5:C7)'],
		['a row inserted on top after the sort', 2, '=C4*10', [turned, insertedOnTop], 'B5', '=C7*10']
	]
	for (const [how, row, typed, ops, at, stands] of uncertain) {
		test(`${how}: ${typed} quoted as typed`, () => {
			expect(told(row, typed, ops)).toEqual({ stands: [at, stands], told: [youTyped(at, typed)] })
		})
	}

	test('cells it works out itself, which following the ones it names does not follow: quoted as typed', () => {
		for (const typed of ['=OFFSET(C4,1,0)', '=C4*indirect("C2")', '=C4+INDEX(C6:C8,ROW()-1)', '=INDEX(C6:C9,ROW(C4))']) expect(told(2, typed, [turned])!.told).toEqual([youTyped('B4', typed)])
		// (A range followed keeps its size.)
		expect(told(2, '=C4*ROWS(C6:C8)', [turned])!.told).toEqual([shouldBe('B4', '=C2*ROWS(C6:C8)')])
	})

	test('a sort done again, which it may have been through already: quoted as typed', () => {
		expect(told(2, '=C4*10', [turned], { redo: true })!.told).toEqual([youTyped('B4', '=C4*10')])
	})

	test('rewritten by a sort before: quoted as typed where the next leaves it uncertain, the one that reads the cell meant where not', () => {
		expect(told(2, '=C4*10', [swapped, { ...insertedOnTop, count: 2 }], { first: [turned] })!.told).toEqual([youTyped('B6', '=C4*10')])
		expect(told(2, '=C4*10', [swapped], { first: [turned] })!.told).toEqual([shouldBe('B4', '=C3*10')])
	})

	test('rewritten by a row inserted before: the next sort alone is not all it went through, so quoted as typed', () => {
		expect(told(2, '=C4*10', [{ ...turned, first: 2, order: [4, 3, 2] }], { first: [insertedOnTop] })!.told).toEqual([youTyped('B5', '=C4*10')])
	})

	test('rewritten by their own row on top: quoted as typed, not as rewritten', () => {
		expect(told(2, '=SUM(C3:C5)', [turned], { own: (s) => insertLines(s, 's1', 'row', 0, 1) })!.told).toEqual([youTyped('B5', '=SUM(C3:C5)')])
	})

	test('their own sort shifted it before, or their own deletion took a cell it reads: quoted as typed', () => {
		const lastTwo: LineOp = { kind: 'rows', sheet: 's1', first: 6, cols: [0, 2], order: [7, 6] }
		expect(told(8, '=C4*10', [swapped], { own: (s) => madeBy(replayOp(s, lastTwo), s, lastTwo) })).toEqual({ stands: ['B7', '=C3*10'], told: [youTyped('B7', '=C4*10')] })
		expect(told(2, '=C4*10+C8', [turned], { own: (s) => deleteLines(s, 's1', 'row', 7, 1) })).toEqual({ stands: ['B4', '=C6*10+#REF!'], told: [youTyped('B4', '=C4*10+C8')] })
	})

	// (Only where following changed the formula: otherwise what stands there may be somebody else's, restyled or retyped the same.)
	test("following left it as copied, and somebody made it bold there: 0.8.0's sentence", () => {
		expect(told(2, '=$C$8*10', [turned], { standing: '**=$C$8*10**' })!.told).toEqual([["B4 was changed elsewhere at the same moment, so your text wasn't saved: =$C$8*10", '=$C$8*10']])
	})
})

/*
	A notice saying text typed here wasn't saved carries that text apart, whole and as typed (`OwnNotice.copy`), for the
	notice to offer it to copy (`sheet-notice.ts`); one that loses no text carries none.
*/
describe('the text an own edit lost, carried apart to copy', () => {
	/** About 500 characters over two lines, as a long note typed into a cell. */
	const long = `${'a long first line, '.repeat(13)}\n${'and a second one after the break, '.repeat(8)}`
	/** An own edit of B5 ending as `how` says, made in a tracker of names: placed, what the person is told. */
	function ended(how: Partial<Fix['moves'][number]>, value: Partial<CellData>) {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		// (Someone else's in B6, where the record went: an edit headed there is written over by nobody.)
		const theirs = setInput(start, 's1', { row: 5, col: 1 }, "Carl's")
		const move = { sheet: 's1', from: 'B5', line: null, to: null, value: { sheet: 's1', cell: 'B5', ...value }, expected: null, ...how }
		return own.place({ theirs, moves: [move], notices: [] }, theirs).notices.map(({ message, copy }) => [message, copy])
	}
	/** Each way an own edit ends, and what the person is told of it before the text: the move as `place` gets it. */
	const endings: [string, Partial<Fix['moves'][number]>, string][] = [
		['its record went where someone else wrote', { to: 'B6' }, "B6 was changed elsewhere at the same moment, so your text wasn't saved"],
		['someone cleared its line', { cleared: true }, "B5 was cleared elsewhere at the same moment, so your text wasn't saved"],
		['on a row an undone change added', { undone: true }, "B5 was on a row or column your undone change added, so your text wasn't saved"],
		['a change to the rows took its row, nowhere below', { unplaced: true }, "A change to the rows made at the same moment took the place of what you typed in B5, so it wasn't saved"],
		['its row deleted', {}, "The row or column of B5 was deleted elsewhere at the same moment, so your text wasn't saved"]
	]

	for (const [how, move, said] of endings) {
		test(`${how}: told, the text carried apart, whole (about 500 characters, a line break in it)`, () => {
			// (The premise: long, and over a line break.)
			expect([long.length > 490, long.includes('\n')]).toEqual([true, true])
			expect(ended(move, { input: long })).toEqual([[`${said}: ${long}`, long]])
		})

		test(`${how}, only formatting set: no text to carry`, () => {
			expect(ended(move, { style: { bold: true } }).map(([, copy]) => copy)).toEqual([undefined])
		})

		// (As in 0.8.0. Said as her formatting alone, a cell that ended empty had its text gone unsaid.)
		test(`${how}, only made bold where there was text: told of the text, to copy`, () => {
			expect(ended({ ...move, expected: { sheet: 's1', cell: 'B5', input: 'w' } }, { input: '**w**' }).map(([message, copy]) => [message!.startsWith(said), copy])).toEqual([[true, '**w**']])
		})
	}

	test('the text carried as typed, its emphasis and all, though the sentence quotes it without (pasted into a cell, it is that cell again)', () => {
		expect(ended({ unplaced: true }, { input: '**d**' })).toEqual([["A change to the rows made at the same moment took the place of what you typed in B5, so it wasn't saved: d", '**d**']])
	})

	test('put below, or kept as typed to check, an edit loses nothing: neither carries text', () => {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const value = (input: string) => ({ sheet: 's1', cell: 'B5', input })
		const moves = [
			{ sheet: 's1', from: 'B5', line: null, to: 'B7', value: value(long), expected: null, movedOff: 'B5' },
			{ sheet: 's1', from: 'C5', line: null, to: 'C6', value: { ...value('=B2*10'), cell: 'C5' }, expected: null, apart: true as const }
		]
		const told = own.place({ theirs: start, moves, notices: [] }, start).notices
		// (Both told of, so both could have carried something.)
		expect(told.map(({ message, copy }) => [message, copy])).toEqual([
			[`A change to the rows made at the same moment left no place for what you typed in B5, so it was put in B7: ${long}`, undefined],
			["The formula you typed at Sheet 1!C6 (=B2*10) can't be rewritten to keep reading the cells you meant: a change to the rows made at the same moment moved or took away cells it reads. Check it.", undefined]
		])
	})

	test('one another device passed over (`lostOwn`): told, the text carried apart, whole', () => {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const edited = setInput(start, 's1', { row: 4, col: 1 }, long)
		own.changed(edited)
		own.sent()
		const line = cellLine(edited.cells.find((c) => c.cell === 'B5')!)!
		// (What this device has once the other's value for B5 came in: Carl's, not ours.)
		const told = own.lostOwn(line, noteOf(setInput(start, 's1', { row: 4, col: 1 }, "Carl's")))
		expect(told && [told.message, told.copy]).toEqual([`B5 was changed elsewhere at the same moment, so your text wasn't saved: ${long}`, long])
	})
})

describe('structural changes, named', () => {
	test('undoing an insertion is not taken for the insertion before it (guard: made from)', () => {
		const start = spreadsheetWith({ A1: '1', A5: '5' })
		const once = insertLines(start, 's1', 'row', 2, 1)
		const twice = insertLines(once, 's1', 'row', 2, 1)
		expect(lineOpBetween(start, once)).toEqual({ kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: 1 })
		// (Undo hands back `once` after `twice`.)
		expect(lineOpBetween(twice, once)).toBeNull()
	})

	test('a change from another device is done again only when this version can', () => {
		const good: SheetOp = { kind: 'rows', sheet: 's1', first: 0, cols: [0, 2], order: [1, 0, -1], id: 'a', before: 'b' }
		expect(isSheetOp(good)).toBe(true)
		expect(isSheetOp({ ...good, id: 1 })).toBe(false)
		expect(isSheetOp({ ...good, kind: 'shuffle' })).toBe(false)
		expect(isSheetOp({ ...good, cols: [2, 0] })).toBe(false)
		expect(isSheetOp({ ...good, order: [0, -2] })).toBe(false)
		expect(isSheetOp({ kind: 'lines', sheet: 's1', axis: 'row', at: -1, count: 1, id: 'a', before: 'b' })).toBe(false)
		expect(isSheetOp({ kind: 'lines', sheet: 's1', axis: 'row', at: 1, count: 0, id: 'a', before: 'b' })).toBe(false)
		expect(isSheetOp({ kind: 'move', sheet: 's1', axis: 'diagonal', at: 1, count: 1, to: 3, id: 'a', before: 'b' })).toBe(false)
	})

	test('one cell done again alone moves, and its formula is rewritten, as it would be among the others', () => {
		const sheets = spreadsheetWith({})
		expect(movedCell(sheets, { sheet: 's1', cell: 'B5', input: '=A5*2' }, { kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: 1 })).toEqual({ sheet: 's1', cell: 'B6', input: '=A6*2' })
		expect(movedCell(sheets, { sheet: 's1', cell: 'B5', input: '=A5' }, { kind: 'lines', sheet: 's1', axis: 'row', at: 4, count: -1 })).toBeNull()
	})
})

describe('an own edit put below a long table', () => {
	test('the first empty row below 20,000 filled ones is found at once (a timing guard: searched row by row over every cell, it took 6.7 s at 5,000)', () => {
		const rows = 20_000
		// (The table runs on below the change's rows, from row 5: A to C filled in each.)
		const below: CellData[] = Array.from({ length: rows }, (_, index) => ['A', 'B', 'C'].map((col) => ({ sheet: 's1', cell: `${col}${index + 5}`, input: `${col.toLowerCase()}${index}` }))).flat()
		const withTable = (cells: Record<string, string>) => {
			const top = spreadsheetWith(cells)
			return { ...top, cells: [...top.cells, ...below] }
		}
		// (Her view after Remove duplicates: a/5 at row 2, c/3 at row 3, row 4 empty; she types d there.)
		const start = withTable({ A1: 'tag', B1: 'qty', A2: 'a', B2: '5', A3: 'c', B3: '3' })
		const own = new OwnChanges()
		own.reset(start)
		const typed = setInput(start, 's1', { row: 3, col: 0 }, 'd')
		own.changed(typed)
		own.sent()
		// (His undo of it, as it arrives: c back down to row 4, and row 4, which held nothing at his device, discarded.)
		const undo: SheetOp = { kind: 'rows', sheet: 's1', first: 1, cols: [0, 2], order: [1, 3, -1], id: 'a', before: 'b' }
		const undone = withTable({ A1: 'tag', B1: 'qty', A2: 'a', B2: '5', A3: 'a', B3: '7', A4: 'c', B4: '3' })
		const began = performance.now()
		const fix = own.arrived([{ op: undo, unseen: 1, gap: false, author: 'arthur' }], noteOf(undone, cellLine(typed.cells.find((c) => c.cell === 'A4')!)!))!
		const placed = own.place(fix, fix.theirs)
		const took = performance.now() - began
		// (Premise: it was put below the table, past every filled row, so the search walked all of them.)
		expect(placed.spreadsheet.cells.filter((c) => c.input === 'd').map((c) => c.cell)).toEqual([`A${rows + 5}`])
		// (Generous, for a loaded machine: about 0.9 s here whole, against 120 s searched row by row.)
		expect(took).toBeLessThan(10_000)
	}, 300_000)
})
