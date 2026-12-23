import { describe, expect, test } from 'bun:test'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellLine, serializeSheet, sheetBlock } from './format'
import type { CellData, Spreadsheet } from './model'
import { movedCell, replayOp, sheetHash } from './op-replay'
import { OwnChanges, type Fix } from './own-changes'
import { isSheetOp, lineOpBetween, type SheetOp } from './sheet-ops'
import { deleteLines, insertLines } from './structure'
import { deleteSheet } from './tabs'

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
function sentEdit(text: string) {
	const own = new OwnChanges()
	const start = names()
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

	describe('a tab deleted elsewhere meanwhile', () => {
		/** Two tabs: names in both, and a formula on each that reads the other. */
		const twoTabs = (): Spreadsheet => {
			const [first, second] = [names(), names()]
			const on = (cells: readonly CellData[]) => cells.map((cell) => ({ ...cell, sheet: 's2' }))
			return { ...first, sheets: [...first.sheets, { sheet: 's2', name: 'Two', order: 1 }], cells: [...first.cells, { sheet: 's1', cell: 'C1', input: '=Two!A3' }, ...on(second.cells), { sheet: 's2', cell: 'C1', input: "='Sheet 1'!A3" }] }
		}
		const theirs = (op: Partial<SheetOp>, before: Spreadsheet): SheetOp => ({ kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: 1, id: '0', before: sheetHash(before), ...op }) as SheetOp
		const arrival = (op: SheetOp) => ({ op, unseen: 1, gap: false, author: 'arthur' })
		/** What `fix` shows, as its block. */
		const shown = (own: OwnChanges, fix: Fix) => serializeSheet(own.place(fix, fix.theirs).spreadsheet)

		test.each([true, false])('the loser’s change on it isn’t done again, nothing of the tab comes back, and what she typed there is told (its line left in the text: %p)', (left) => {
			const start = twoTabs()
			const inserted = insertLines(start, 's2', 'row', 2, 1)
			const typed = setInput(inserted, 's2', { row: 4, col: 1 }, 'on the tab')
			const own = new OwnChanges()
			own.reset(start)
			own.changed(inserted)
			own.changed(typed)
			own.take()
			own.sent()
			const without = insertLines(deleteSheet(start, 's2'), 's1', 'row', 0, 1)
			const fix = own.arrived([arrival(theirs({}, start))], mergedNote(start, left ? typed : inserted, without))!
			const placed = own.place(fix, fix.theirs)
			expect(serializeSheet(placed.spreadsheet).split('\n').sort()).toEqual(serializeSheet(without).split('\n').sort())
			expect(placed.notices).toEqual([{ message: "The tab “Two” was deleted elsewhere, so your text in it wasn't saved: on the tab", copy: 'on the tab' }])
			expect(own.take()).toMatchObject([{ kind: 'answer', to: '0' }])
		})

		test('what she typed on a tab of her own, not sent yet, is left as it is', () => {
			const start = names()
			const inserted = insertLines(start, 's1', 'row', 2, 1)
			const own = sentChange(start, inserted)
			const added: Spreadsheet = { ...inserted, sheets: [...inserted.sheets, { sheet: 's9', name: 'New', order: 1 }], cells: [...inserted.cells, { sheet: 's9', cell: 'A2', input: 'new' }] }
			own.changed(added)
			const deleted = deleteLines(start, 's1', 'row', 3, 1)
			const fix = own.arrived([arrival(theirs({ at: 3, count: -1 }, start))], mergedNote(start, inserted, deleted))!
			const placed = own.place(fix, { ...fix.theirs, sheets: added.sheets, cells: [...fix.theirs.cells, added.cells.at(-1)!] })
			expect(placed.spreadsheet.cells.filter(({ sheet }) => sheet === 's9')).toEqual([added.cells.at(-1)!])
			expect(placed.notices).toEqual([])
		})

		test('with no exact way for her changes, her edits go back through those on the other tab alone', () => {
			const start = twoTabs()
			const onTwo = insertLines(start, 's2', 'row', 2, 1)
			const both = insertLines(onTwo, 's1', 'row', 2, 1)
			const typed = setInput(both, 's1', { row: 5, col: 1 }, 'for name5')
			const own = new OwnChanges()
			own.reset(start)
			for (const next of [onTwo, both, typed]) own.changed(next)
			own.take()
			own.sent()
			const sort = theirs({ kind: 'rows', first: 0, cols: [0, 0], order: [5, 4, 3, 2, 1, 0] } as Partial<SheetOp>, start)
			const sorted = replayOp(deleteSheet(start, 's2'), sort)
			const fix = own.arrived([arrival(sort)], mergedNote(start, typed, sorted))!
			// (The row of name5 was sorted within column A only: B5 is where her change of rows is undone to.)
			expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual({ ...byAddress(sorted), B5: 'for name5' })
			expect(own.take()).toMatchObject([{ kind: 'answer', to: '0' }])
		})

		test('the winner’s change on a tab hers was made without: hers is done again, and its lines are as they were', () => {
			const start = names()
			const inserted = insertLines(start, 's1', 'row', 2, 1)
			const own = sentChange(start, inserted)
			const added: Spreadsheet = { ...start, sheets: [...start.sheets, { sheet: 's9', name: 'New', order: 1 }], cells: [...start.cells, { sheet: 's9', cell: 'A2', input: 'new' }] }
			const fix = own.arrived([arrival(theirs({ sheet: 's9' }, added))], mergedNote(start, inserted, added))!
			expect(shown(own, fix)).toBe(serializeSheet(insertLines(added, 's1', 'row', 2, 1)))
		})

		test('no race: a formula of hers on it that a change on the other tab rewrites isn’t put on a tab that is gone, though its line is still in the text', () => {
			const start = twoTabs()
			const typed = setInput(start, 's2', { row: 0, col: 5 }, "='Sheet 1'!A5")
			const own = new OwnChanges()
			own.reset(start)
			own.changed(typed)
			own.sent()
			const without = insertLines(deleteSheet(start, 's2'), 's1', 'row', 0, 1)
			const fix = own.arrived([arrival(theirs({}, start))], mergedNote(start, typed, without))!
			const placed = own.place(fix, fix.theirs)
			// (A cell on no tab isn't in the block, and stops the workbook.)
			expect(placed.spreadsheet.cells.filter((cell) => cell.sheet === 's2')).toEqual([])
			expect(placed.notices).toEqual([{ message: "The tab “Two” was deleted elsewhere, so your text in it wasn't saved: ='Sheet 1'!A6", copy: "='Sheet 1'!A6" }])
		})

		test('deleted by her, not sent yet, when a race is answered: none of its cells is put back, and nothing is told', () => {
			const start = twoTabs()
			const without = deleteSheet(start, 's2')
			const own = new OwnChanges()
			own.reset(start)
			own.changed(without)
			const fix = own.arrived([{ op: { kind: 'answer', id: 'x', to: 'w' }, unseen: 1, gap: false, author: 'arthur' }], noteOf(start))!
			const placed = own.place(fix, without)
			expect(placed.spreadsheet.sheets.map(({ sheet }) => sheet)).toEqual(['s1'])
			expect(placed.spreadsheet.cells.filter((cell) => cell.sheet === 's2')).toEqual([])
			expect(placed.notices).toEqual([])
		})

		test('a race answered: an edit of hers on it isn’t written again, and is told', () => {
			const start = twoTabs()
			const typed = setInput(start, 's2', { row: 0, col: 3 }, 'on the tab')
			const own = new OwnChanges()
			own.reset(start)
			own.changed(typed)
			own.sent()
			const fix = own.arrived([{ op: { kind: 'answer', id: 'x', to: 'w' }, unseen: 1, gap: false, author: 'arthur' }], noteOf(deleteSheet(start, 's2')))!
			const placed = own.place(fix, fix.theirs)
			expect(serializeSheet(placed.spreadsheet)).toBe(serializeSheet(deleteSheet(start, 's2')))
			expect(placed.notices).toEqual([{ message: "The tab “Two” was deleted elsewhere, so your text in it wasn't saved: on the tab", copy: 'on the tab' }])
		})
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
