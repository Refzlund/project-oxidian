import { describe, expect, test } from 'bun:test'
import { parseCell } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellLine, serializeSheet, sheetBlock } from './format'
import type { CellData, Spreadsheet } from './model'
import { movedCell, replayOp, sheetHash } from './op-replay'
import { OwnChanges, type Fix } from './own-changes'
import { isSheetOp, lineOpBetween, type SheetOp } from './sheet-ops'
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
	/**
	 * @description An own edit of B5 ending as `how` says, made in a tracker of names: placed, what the person is told.
	 * @param there - what someone else wrote in B6, where the record went
	 */
	function ended(how: Partial<Fix['moves'][number]>, value: Partial<CellData>, there = "Carl's") {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		// (Someone else's in B6, where the record went: an edit headed there is written over by nobody.)
		const theirs = setInput(start, 's1', { row: 5, col: 1 }, there)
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
	}

	/*
		The coordinator's `place()` lost-look wording (a): an edit that only made a cell with text bold lost its bold alone,
		and is told so in each way an edit ends, never "your text wasn't saved", nor offered the text to paste back. Each
		arm on its own, so that one drifting back can't hide behind the others.
	*/
	const lookAlone: [string, Partial<Fix['moves'][number]>, string][] = [
		['its record went where someone else wrote', { to: 'B6' }, "Sheet 1!B6 was also changed elsewhere, so the formatting you set on it wasn't kept."],
		['someone cleared its line', { cleared: true }, "B5 was cleared elsewhere at the same moment, so the formatting you set on B5 wasn't kept"],
		['on a row an undone change added', { undone: true }, "B5 was on a row or column your undone change added, so the formatting you set on B5 wasn't kept"],
		['a change to the rows took its row, nowhere below', { unplaced: true }, "A change to the rows made at the same moment took the place of the formatting you set on B5, so it wasn't kept."],
		['its row deleted', {}, "The row or column of B5 was deleted elsewhere at the same moment, so the formatting you set on B5 wasn't kept"]
	]
	for (const [how, move, said] of lookAlone) {
		test(`${how}, only made bold where there was text: told its formatting wasn't kept, nothing to copy`, () => {
			// (Someone else's italic in B6: no look alone there for hers to be combined with, `lookAndTextMerged`.)
			expect(ended({ ...move, expected: { sheet: 's1', cell: 'B5', input: '=A5*2' } }, { input: '**=A5*2**' }, "*Carl's*")).toEqual([[said, undefined]])
		})
	}

	test('its record went where someone else wrote, text lost with a number format (no Copy carries it): told both, the text to copy (approved L3)', () => {
		expect(ended({ to: 'B6', expected: { sheet: 's1', cell: 'B5', input: '=A5*2' } }, { input: '=A5*3', format: { kind: 'percent' } })).toEqual([
			["Sheet 1!B6 was also changed elsewhere, so neither your text nor the formatting you set on it was kept: =A5*3", '=A5*3']
		])
	})

	test('its record went where someone else wrote, text lost made bold (Copy carries the bold): told its text, as before', () => {
		expect(ended({ to: 'B6', expected: { sheet: 's1', cell: 'B5', input: '=A5*2' } }, { input: '**=A5*3**' })).toEqual([["B6 was changed elsewhere at the same moment, so your text wasn't saved: **=A5*3**", '**=A5*3**']])
	})

	/**
	 * @description `count` own edits, each only making B<n> bold where it read `y`, whose records went to C<n> where
	 * someone else wrote an italic `x`, from row 6 on: placed together, what the person is told.
	 */
	function looksLost(count: number) {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const rows = Array.from({ length: count }, (_, i) => i + 6)
		const theirs = rows.reduce((sheet, row) => setInput(sheet, 's1', { row: row - 1, col: 2 }, `*x${row}*`), start)
		const moves = rows.map((row) => ({ sheet: 's1', from: `B${row}`, line: null, to: `C${row}`, value: { sheet: 's1', cell: `B${row}`, input: '**y**' }, expected: { sheet: 's1', cell: `B${row}`, input: 'y' } }))
		return own.place({ theirs, moves, notices: [] }, theirs).notices
	}

	test('several lost a look alone in one go: one notice naming them (approved L2)', () => {
		expect(looksLost(3)).toEqual([{ message: "Sheet 1!C6, Sheet 1!C7 and Sheet 1!C8 were also changed elsewhere, so the formatting you set on them wasn't kept." }])
	})

	test('six lost a look alone in one go: five named, the other counted', () => {
		expect(looksLost(6)).toEqual([{ message: "Sheet 1!C6, Sheet 1!C7, Sheet 1!C8, Sheet 1!C9, Sheet 1!C10 and 1 other cell were also changed elsewhere, so the formatting you set on them wasn't kept." }])
	})

	test('eight lost a look alone in one go: five named, three counted', () => {
		expect(looksLost(8)).toEqual([{ message: "Sheet 1!C6, Sheet 1!C7, Sheet 1!C8, Sheet 1!C9, Sheet 1!C10 and 3 other cells were also changed elsewhere, so the formatting you set on them wasn't kept." }])
	})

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

	// (Review 2's optional: put below, an edit is remembered as made in the cell it is in now, a look alone too.
	// Remembered only with text, it was passed over there unsaid.)
	test('a look alone put below, then passed over there: told its formatting was not kept', () => {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const filled = { sheet: 's1', cell: 'B7', style: { fill: '#ffff00' } }
		own.place({ theirs: start, moves: [{ sheet: 's1', from: 'B5', line: null, to: 'B7', value: filled, expected: null, movedOff: 'B5' }], notices: [] }, start)
		const told = own.lostOwn([cellLine(filled)!], noteOf(setInput(start, 's1', parseCell('B7')!, 'x')))
		expect(told).toEqual([{ message: "Sheet 1!B7 was also changed elsewhere, so the formatting you set on it wasn't kept." }])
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
		const told = own.lostOwn([line], noteOf(setInput(start, 's1', { row: 4, col: 1 }, "Carl's")))
		expect(told.map(({ message, copy }) => [message, copy])).toEqual([[`Sheet 1!B5 was also changed elsewhere, so your text wasn't saved: ${long}`, long]])
	})

	/**
	 * @description This device edits D1 from `was` to `now`, sends it, and another device's value for D1 comes in
	 * instead: `then`. What `lostOwn` tells of the line passed over.
	 */
	function passedOver(was: string, now: string, then: string) {
		const own = new OwnChanges()
		const start = setInput(names(), 's1', { row: 0, col: 3 }, was)
		own.reset(start)
		const edited = setInput(start, 's1', { row: 0, col: 3 }, now)
		own.changed(edited)
		own.sent()
		const line = cellLine(edited.cells.find((c) => c.cell === 'D1')!)!
		return own.lostOwn([line], noteOf(setInput(start, 's1', { row: 0, col: 3 }, then)))
	}

	test('a restyle passed over (`lostOwn`), its look on the text written instead: nothing of hers lost, nothing said', () => {
		// (As an undo done again after losing a race writes back the formula it brought back, in her bold.)
		expect(passedOver('=#REF!*2', '**=#REF!*2**', '**=B3*2**')).toEqual([])
	})

	test('a restyle passed over, its look not on the text written instead: told its formatting was not kept, nothing to copy (approved L1)', () => {
		expect(passedOver('=#REF!*2', '**=#REF!*2**', '=B3*2')).toEqual([{ message: "Sheet 1!D1 was also changed elsewhere, so the formatting you set on it wasn't kept." }])
	})

	test('text retyped alone passed over, the same text in another look written instead: nothing of it lost, nothing said', () => {
		// (As a look and a text given one cell at the same moment are written together: `lookAndTextMerged`.)
		expect(passedOver('=B3*2', '=B3*5', '**=B3*5**')).toEqual([])
	})

	test('text retyped and made bold passed over, the same text written in another look: told its formatting was not kept (its text is there)', () => {
		expect(passedOver('=B3*2', '**=B3*5**', '=B3*5')).toEqual([{ message: "Sheet 1!D1 was also changed elsewhere, so the formatting you set on it wasn't kept." }])
	})

	test('text retyped alone passed over, other text written instead: told', () => {
		expect(passedOver('=B3*2', '=B3*5', '**=B3*7**')).toEqual([{ message: "Sheet 1!D1 was also changed elsewhere, so your text wasn't saved: =B3*5", copy: '=B3*5' }])
	})

	/**
	 * @description This device makes each edit `edits` names (one `changed` each, in order), sending each, and the other
	 * device's values come in instead (`then`): what `lostOwn` tells of the last lines of those cells, passed over at once.
	 * @param start - the cells before (else a tracker of names)
	 */
	function allPassedOver(edits: [string, Partial<CellData>][], then: Record<string, string>, start = names()) {
		const own = new OwnChanges()
		own.reset(start)
		let edited = start
		for (const [cell, data] of edits) {
			edited = { ...edited, cells: [...edited.cells.filter((c) => c.cell !== cell), { sheet: 's1', cell, ...data }] }
			own.changed(edited)
			own.sent()
		}
		const lines = [...new Set(edits.map(([cell]) => cell))].map((cell) => cellLine(edited.cells.find((c) => c.cell === cell)!)!)
		const theirs = Object.entries(then).reduce((sheet, [cell, input]) => setInput(sheet, 's1', parseCell(cell)!, input), start)
		return own.lostOwn(lines, noteOf(theirs))
	}

	test('several passed over in one go, each its look alone lost: one notice naming them (approved L2)', () => {
		const start = spreadsheetWith({ D1: 'a', D2: 'b', D3: 'c' })
		const told = allPassedOver([['D1', { input: '**a**' }], ['D2', { input: '**b**' }], ['D3', { input: '**c**' }]], { D1: '*a2*', D2: '*b2*', D3: '*c2*' }, start)
		expect(told).toEqual([{ message: "Sheet 1!D1, Sheet 1!D2 and Sheet 1!D3 were also changed elsewhere, so the formatting you set on them wasn't kept." }])
	})

	test('a fill set on an empty cell, passed over: told its formatting was not kept (it was told nothing before)', () => {
		expect(allPassedOver([['E1', { style: { fill: '#ffff00' } }]], { E1: 'x' })).toEqual([{ message: "Sheet 1!E1 was also changed elsewhere, so the formatting you set on it wasn't kept." }])
	})

	test('a number format set on an empty cell, passed over: told its formatting was not kept', () => {
		expect(allPassedOver([['E2', { format: { kind: 'percent' } }]], { E2: '7' })).toEqual([{ message: "Sheet 1!E2 was also changed elsewhere, so the formatting you set on it wasn't kept." }])
	})

	test('text retyped with a number format (which no Copy carries), passed over: told both, the text to copy (approved L3)', () => {
		const start = spreadsheetWith({ D1: '=B3*2' })
		expect(allPassedOver([['D1', { input: '=B3*5', format: { kind: 'percent' } }]], { D1: '=B3*7' }, start)).toEqual([
			{ message: 'Sheet 1!D1 was also changed elsewhere, so neither your text nor the formatting you set on it was kept: =B3*5', copy: '=B3*5' }
		])
	})

	test('text typed into an empty cell, then made bold, both passed over: told its text, not only its bold', () => {
		// (Its last edit alone only made the cell bold: what it replaced, its own text, is this device's too.)
		expect(allPassedOver([['E3', { input: 'x' }], ['E3', { input: '**x**' }]], { E3: 'y' })).toEqual([{ message: "Sheet 1!E3 was also changed elsewhere, so your text wasn't saved: **x**", copy: '**x**' }])
	})

	// (Review 2's R-4: an earlier edit of the cell counts only where the next was made over it. Chained through any, his
	// bold was taken for text he typed, and Basia's `y` offered to him to paste, as his.)
	test('text typed, retyped by someone else and taken in, then made bold, passed over: told only its formatting', () => {
		const own = new OwnChanges()
		const start = names()
		const at = parseCell('E3')!
		own.reset(start)
		const typed = setInput(start, 's1', at, 'x')
		own.changed(typed)
		own.sent()
		const retyped = setInput(typed, 's1', at, 'y')
		own.seen(retyped)
		const bolded = setInput(retyped, 's1', at, '**y**')
		own.changed(bolded)
		own.sent()
		const line = cellLine(bolded.cells.find((c) => c.cell === 'E3')!)!
		expect(own.lostOwn([line], noteOf(setInput(start, 's1', at, 'z')))).toEqual([{ message: "Sheet 1!E3 was also changed elsewhere, so the formatting you set on it wasn't kept." }])
	})

	test('text typed, not a restyle, passed over, in the same look as the text written instead: told', () => {
		expect(passedOver('=B3*2', '**=B3*5**', '**=B3*7**')).toEqual([{ message: "Sheet 1!D1 was also changed elsewhere, so your text wasn't saved: **=B3*5**", copy: '**=B3*5**' }])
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
