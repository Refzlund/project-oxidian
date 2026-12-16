import { describe, expect, test } from 'bun:test'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellLine, serializeSheet, sheetBlock } from './format'
import type { Spreadsheet } from './model'
import { movedCell, sheetHash } from './op-replay'
import { OwnChanges } from './own-changes'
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
		const fix = own.arrived([{ op: insertion(), unseen: 1, gap: false }], noteOf(insertLines(start, 's1', 'row', 2, 1), line))!
		expect(fix.theirs.cells.some((c) => c.cell === 'B5')).toBe(false)
		const placed = own.place(fix, fix.theirs)
		expect(placed.spreadsheet.cells.find((c) => c.cell === 'B6')?.input).toBe('for name5')
	})

	test('one whose author’s earlier changes never arrived moves nothing (guard: what they did is unknown)', () => {
		const { own, start, line } = sentEdit('for name5')
		const text = noteOf(insertLines(start, 's1', 'row', 2, 1), line)
		expect(own.arrived([{ op: insertion(), unseen: 1, gap: true }], text)).toBeNull()
		// And the edit is no longer one to move.
		expect(own.arrived([{ op: insertion('zzzy'), unseen: 1, gap: false }], text)).toBeNull()
	})

	test('an own edit whose line is no longer where it was put isn’t moved (guard: someone who had it rewrote it)', () => {
		const { own, start } = sentEdit('for name5')
		const carls = cellLine({ sheet: 's1', cell: 'B5', input: "Carl's" })!
		expect(own.arrived([{ op: insertion(), unseen: 1, gap: false }], noteOf(insertLines(start, 's1', 'row', 2, 1), carls))).toBeNull()
	})

	test('an own change raced by one made from another spreadsheet isn’t undone: the person is told to check (guard: same start)', () => {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const mine = insertLines(start, 's1', 'row', 4, 1)
		own.changed(mine)
		expect(own.take()).toHaveLength(1)
		own.sent()
		// Theirs has the lower id, so ours loses; but it was made from something else.
		const fix = own.arrived([{ op: { ...insertion('0'), before: 'elsewhere' }, unseen: 1, gap: false }], noteOf(mine))!
		expect(fix.notices).toEqual(['Someone changed the rows of Sheet 1 at the same moment as you: check that its cells are where they should be.'])
		expect(own.place(fix, fix.theirs).spreadsheet.cells.map((c) => [c.cell, c.input])).toEqual(mine.cells.map((c) => [c.cell, c.input]))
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
	test("the loser's is undone where only its own lines were, the winner's lines put back where none is left", () => {
		const own = new OwnChanges()
		const start = names()
		own.reset(start)
		const inserted = insertLines(start, 's1', 'row', 2, 1)
		own.changed(inserted)
		own.take()
		own.sent()
		// Theirs (id '0': lower than any) deleted row 4 from the same start; Yjs merged both rewrites.
		const deleted = deleteLines(start, 's1', 'row', 3, 1)
		const theirs: SheetOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 3, count: -1, id: '0', before: sheetHash(start) }
		const fix = own.arrived([{ op: theirs, unseen: 1, gap: false }], mergedNote(start, inserted, deleted))!
		const byAddress = (s: Spreadsheet) => Object.fromEntries(s.cells.map((c) => [c.cell, c.input]))
		// (Row 3 was rewritten by ours alone: nothing of theirs is left there, so the start's name3 goes back.)
		expect(byAddress(own.place(fix, fix.theirs).spreadsheet)).toEqual(byAddress(deleted))
		expect(fix.notices).toEqual(['Someone changed the rows of Sheet 1 at the same moment, so your change to its rows was undone.'])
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
