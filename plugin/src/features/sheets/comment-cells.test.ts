/*
	Comments on cells, release 2 (U6b): where pins go as cells are resized, which anchors a tab draws, and
	the copies paste and "Duplicate" make. Each `describe` names the mutant it is there to catch.
*/

import { describe, expect, test } from 'bun:test'
import type { CommentLine } from '@oxidian/comments/lines'
import type { Rect } from '../comments/host'
import { parseCell, parseRange, type CellPosition } from './address'
import { anchorsOn, copiedComments, copyThreadLines, placeIn, pointOf, withoutThread, withThreadOn } from './comment-cells'
import { copyCells, pasteCopied, transposeCopied } from './copy'
import { mergeCells, pasteBlock } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { CellComment, Spreadsheet } from './model'
import { moveCells } from './move'
import { duplicateSheet } from './tabs'

const at = (text: string) => parseCell(text)!
const range = (text: string) => parseRange(text)!

/** A spreadsheet with inputs, and comments on some cells. */
function withComments(inputs: Record<string, string>, comments: Record<string, CellComment[]>): Spreadsheet {
	const s = spreadsheetWith(inputs)
	for (const [cell, list] of Object.entries(comments)) {
		const line = s.cells.find((c) => c.cell === cell)
		if (line) line.comments = list
		else s.cells.push({ sheet: 's1', cell, comments: list })
	}
	return s
}

/** The threads on each commented cell of a tab. */
function threads(s: Spreadsheet, sheetId = 's1'): Record<string, string[]> {
	const out: Record<string, string[]> = {}
	for (const cell of s.cells) if (cell.sheet === sheetId && cell.comments?.length) out[cell.cell] = cell.comments.map((c) => c.thread)
	return out
}

/** A `copyThread` handing out `c1`, `c2`, … and recording what it copied; refuses the threads in `refused`. */
function copier(refused: string[] = []) {
	const made: { from: string; to: string }[] = []
	const copy = (thread: string) => {
		if (refused.includes(thread)) return null
		const to = `c${made.length + 1}`
		made.push({ from: thread, to })
		return to
	}
	return { copy, made }
}

describe('a point comment hugs its nearest edge through resizes (mutant: offsets kept from the left/top edge only, or not clamped)', () => {
	const cell: Rect = { x: 146, y: 48, w: 100, h: 24 }

	test('a point is stored as the nearer edge and the signed offset from it', () => {
		expect(placeIn(cell, { x: 146 + 86, y: 48 + 6 })).toEqual({ x: ['right', -14], y: ['top', 6] })
		expect(placeIn(cell, { x: 146 + 10, y: 48 + 20 })).toEqual({ x: ['left', 10], y: ['bottom', -4] })
		// A tie goes to the left and top.
		expect(placeIn(cell, { x: 146 + 50, y: 48 + 12 })).toEqual({ x: ['left', 50], y: ['top', 12] })
	})

	test('a point picked outside the cell is held to its edge', () => {
		expect(placeIn(cell, { x: 0, y: 500 })).toEqual({ x: ['left', 0], y: ['bottom', 0] })
	})

	test('placed and read back unchanged, the pin is where it was picked', () => {
		const picked = { x: 146 + 73, y: 48 + 5 }
		expect(pointOf(cell, placeIn(cell, picked))).toEqual(picked)
	})

	test('widening the column keeps a right-edge pin that far from the right edge, and a left-edge pin where it was', () => {
		const right = placeIn(cell, { x: 146 + 86, y: 48 + 6 })
		const left = placeIn(cell, { x: 146 + 10, y: 48 + 6 })
		const wider = { ...cell, w: 300 }
		expect(pointOf(wider, right)).toEqual({ x: 146 + 300 - 14, y: 48 + 6 })
		expect(pointOf(wider, left)).toEqual({ x: 146 + 10, y: 48 + 6 })
	})

	test('a row grown taller keeps a bottom-edge pin near the bottom', () => {
		const bottom = placeIn(cell, { x: 146 + 10, y: 48 + 20 })
		expect(pointOf({ ...cell, h: 60 }, bottom)).toEqual({ x: 156, y: 48 + 60 - 4 })
	})

	test('shrunk smaller than the offset, the pin is held inside the cell, and comes back when it grows again', () => {
		const left = placeIn(cell, { x: 146 + 40, y: 48 + 6 })
		const right = placeIn(cell, { x: 146 + 70, y: 48 + 6 })
		const narrow = { ...cell, w: 20 }
		expect(pointOf(narrow, left).x).toBe(146 + 20)
		expect(pointOf(narrow, right).x).toBe(146)
		expect(pointOf(cell, left).x).toBe(146 + 40)
		expect(pointOf(cell, right).x).toBe(146 + 70)
	})

	test('a moved cell (rows inserted above, a column resized to its left) moves its pin with it', () => {
		const pin = placeIn(cell, { x: 146 + 86, y: 48 + 6 })
		expect(pointOf({ x: 246, y: 120, w: 100, h: 24 }, pin)).toEqual({ x: 246 + 86, y: 126 })
	})

	test('a whole-cell comment points at the top-right corner, whatever the size', () => {
		expect(pointOf(cell, {})).toEqual({ x: 246, y: 48 })
		expect(pointOf({ ...cell, w: 40 }, {})).toEqual({ x: 186, y: 48 })
	})
})

describe('the anchors a tab draws (mutant: other tabs drawn, hidden lines drawn, merges ignored, order lost)', () => {
	/** Rectangles on a 100×24 grid starting at (46, 24); `hidden` columns have width 0, `merged` covers A1:B2. */
	const rectOf = (hidden: number[] = [], merged = false) => (p: CellPosition): Rect => {
		if (merged && p.row <= 1 && p.col <= 1) return { x: 46, y: 24, w: 200, h: 48 }
		return { x: 46 + p.col * 100, y: 24 + p.row * 24, w: hidden.includes(p.col) ? 0 : 100, h: 24 }
	}

	test('in reading order, pins and corner triangles, only the tab shown', () => {
		const s = withComments({}, { C2: [{ thread: 'c2', x: ['left', 5], y: ['top', 4] }], A3: [{ thread: 'a3' }], B1: [{ thread: 'b1' }] })
		s.cells.push({ sheet: 's2', cell: 'A1', comments: [{ thread: 'other' }] })
		const anchors = anchorsOn(s.cells, 's1', rectOf())
		expect(anchors.map((a) => a.thread)).toEqual(['b1', 'c2', 'a3'])
		expect(anchors[0]).toMatchObject({ look: 'cell', at: { x: 246, y: 24 } })
		expect(anchors[1]).toMatchObject({ look: 'pin', at: { x: 251, y: 52 }, box: { x: 246, y: 48, w: 100, h: 24 } })
		expect(anchors.every((a) => !a.offscreen)).toBe(true)
	})

	test('a comment in a hidden column is offscreen', () => {
		const s = withComments({}, { B1: [{ thread: 'b1' }], C1: [{ thread: 'c1' }] })
		const anchors = anchorsOn(s.cells, 's1', rectOf([1]))
		expect(anchors.find((a) => a.thread === 'b1')?.offscreen).toBe(true)
		expect(anchors.find((a) => a.thread === 'c1')?.offscreen).toBeUndefined()
	})

	test('a merged cell anchors to the whole merge', () => {
		const s = withComments({}, { A1: [{ thread: 'm', x: ['right', -10], y: ['bottom', -5] }] })
		expect(anchorsOn(s.cells, 's1', rectOf([], true))[0].at).toEqual({ x: 46 + 200 - 10, y: 24 + 48 - 5 })
	})
})

describe('placing and removing a thread on a cell (mutant: the cell’s own comments lost, or an emptied line kept)', () => {
	test('a thread is added beside the cell’s own, and makes a line where there was none', () => {
		const s = withComments({ A1: 'x' }, { A1: [{ thread: 'own' }] })
		const placed = withThreadOn(withThreadOn(s, { sheet: 's1', cell: 'A1', x: ['left', 3], y: ['top', 4] }, 'new'), { sheet: 's1', cell: 'B2' }, 'b')
		expect(threads(placed)).toEqual({ A1: ['own', 'new'], B2: ['b'] })
		expect(placed.cells.find((c) => c.cell === 'A1')?.comments?.[1]).toEqual({ thread: 'new', x: ['left', 3], y: ['top', 4] })
	})

	test('removing a thread drops a line left with nothing, and keeps a line that still says something', () => {
		const s = withComments({ A1: 'x' }, { A1: [{ thread: 't' }], B1: [{ thread: 't' }] })
		const removed = withoutThread(s, 't')
		expect(threads(removed)).toEqual({})
		expect(removed.cells.map((c) => c.cell)).toEqual(['A1'])
		expect(removed.cells[0]).toEqual({ sheet: 's1', cell: 'A1', input: 'x' })
		expect(withoutThread(removed, 't')).toBe(removed)
	})
})

describe('copy and paste copies threads with new ids (mutant: the source’s ids pasted, one copy shared by a range, or comments pasted with values only)', () => {
	const source = () => withComments({ A1: '1', A2: '2' }, { A1: [{ thread: 'src', x: ['right', -4], y: ['top', 3] }], B1: [{ thread: 'only' }] })

	test('each pasted cell gets its own new thread, at the same place in the cell; the source keeps its own', () => {
		const s0 = source()
		const copied = copyCells(s0, 's1', range('A1:B1'), [], () => '')
		const { copy, made } = copier()
		const s = pasteCopied(s0, copied, 's1', at('D1'), 'all', undefined, copy)
		expect(made).toEqual([
			{ from: 'src', to: 'c1' },
			{ from: 'only', to: 'c2' }
		])
		expect(threads(s)).toEqual({ A1: ['src'], B1: ['only'], D1: ['c1'], E1: ['c2'] })
		expect(s.cells.find((c) => c.cell === 'D1')?.comments).toEqual([{ thread: 'c1', x: ['right', -4], y: ['top', 3] }])
	})

	test('one cell pasted over a range gives every target its own copy', () => {
		const s0 = source()
		const copied = copyCells(s0, 's1', range('A1'), [], () => '')
		const { copy } = copier()
		const s = pasteCopied(s0, copied, 's1', at('C1'), 'all', range('C1:D2'), copy)
		const pasted = ['C1', 'D1', 'C2', 'D2'].map((cell) => threads(s)[cell])
		expect(pasted.every((list) => list?.length === 1)).toBe(true)
		expect(new Set(pasted.flat()).size).toBe(4)
		expect(pasted.flat()).not.toContain('src')
	})

	test('a target keeps its own comments beside the copy', () => {
		const s0 = withComments({ A1: '1' }, { A1: [{ thread: 'src' }], C1: [{ thread: 'mine' }] })
		const copied = copyCells(s0, 's1', range('A1'), [], () => '')
		const s = pasteCopied(s0, copied, 's1', at('C1'), 'all', undefined, copier().copy)
		expect(threads(s).C1).toEqual(['mine', 'c1'])
	})

	test('a thread that can’t be copied leaves the pasted cell without it', () => {
		const s0 = source()
		const copied = copyCells(s0, 's1', range('A1:B1'), [], () => '')
		const s = pasteCopied(s0, copied, 's1', at('D1'), 'all', undefined, copier(['only']).copy)
		expect(threads(s)).toEqual({ A1: ['src'], B1: ['only'], D1: ['c1'] })
		// B1 held nothing but its comment: E1 gets no line.
		expect(s.cells.some((c) => c.cell === 'E1')).toBe(false)
	})

	test('values only, formatting only, and a paste with no way to copy threads, paste no comments', () => {
		const s0 = source()
		const copied = copyCells(s0, 's1', range('A1:B1'), [], () => '')
		for (const mode of ['values', 'formats'] as const) {
			const { copy, made } = copier()
			expect(threads(pasteCopied(s0, copied, 's1', at('D1'), mode, undefined, copy))).toEqual({ A1: ['src'], B1: ['only'] })
			expect(made).toEqual([])
		}
		expect(threads(pasteCopied(s0, copied, 's1', at('D1')))).toEqual({ A1: ['src'], B1: ['only'] })
	})

	test('pasting transposed copies them too', () => {
		const s0 = source()
		const copied = copyCells(s0, 's1', range('A1:B1'), [], () => '')
		const { block } = transposeCopied(copied, at('D1'), copier().copy)
		expect(threads(pasteBlock(s0, 's1', at('D1'), block))).toMatchObject({ D1: ['c1'], D2: ['c2'] })
	})

	test('a block repeated over an area places its comments in the first repeat only', () => {
		const s = pasteBlock(spreadsheetWith({}), 's1', at('A1'), [[{ input: 'x', comments: [{ thread: 'one' }] }]], range('A1:B2'))
		expect(threads(s)).toEqual({ A1: ['one'] })
	})

	test('a cut keeps the ids: the moved cell carries its own thread, and the target’s are kept', () => {
		const s0 = withComments({ A1: '1' }, { A1: [{ thread: 'src' }], C1: [{ thread: 'mine' }] })
		const s = moveCells(s0, 's1', range('A1'), 's1', at('C1'))
		expect(threads(s)).toEqual({ C1: ['mine', 'src'] })
	})
})

describe('duplicating a tab copies its threads (mutant: the copy shares the original’s ids, or drops them)', () => {
	test('every commented cell of the copy has a new thread; the original keeps its own', () => {
		const s0 = withComments({ A1: '1' }, { A1: [{ thread: 'a', x: ['left', 2], y: ['top', 2] }], B2: [{ thread: 'b' }] })
		const { copy, made } = copier()
		const { spreadsheet, sheetId } = duplicateSheet(s0, 's1', () => 0.5, copy)
		expect(threads(spreadsheet)).toEqual({ A1: ['a'], B2: ['b'] })
		expect(threads(spreadsheet, sheetId)).toEqual({ A1: ['c1'], B2: ['c2'] })
		expect(made.map((m) => m.from)).toEqual(['a', 'b'])
		expect(spreadsheet.cells.find((c) => c.sheet === sheetId && c.cell === 'A1')?.comments?.[0]).toEqual({ thread: 'c1', x: ['left', 2], y: ['top', 2] })
	})

	test('a merged cell’s comment stays on the copy’s merge', () => {
		const s0 = mergeCells(withComments({ A1: '1' }, { A1: [{ thread: 'm' }] }), 's1', [range('A1:B2')])
		const { spreadsheet, sheetId } = duplicateSheet(s0, 's1', () => 0.5, copier().copy)
		expect(threads(spreadsheet, sheetId)).toEqual({ A1: ['c1'] })
	})
})

describe('a copied thread’s lines (mutant: the copy keeps the old thread id or message ids)', () => {
	const lines: CommentLine[] = [
		{ type: 'thread', id: 'aaaaaaaa', by: 'p', name: 'Ann', at: '2026-12-01T10:00:00Z' } as CommentLine,
		{ type: 'message', id: 'm1m1m1m1', thread: 'aaaaaaaa', by: 'p', name: 'Ann', at: '2026-12-01T10:00:00Z', text: 'Hi' } as CommentLine,
		{ type: 'message', id: 'm2m2m2m2', thread: 'bbbbbbbb', by: 'p', name: 'Ann', at: '2026-12-01T10:00:00Z', text: 'Other' } as CommentLine
	]

	test('are the thread’s lines only, under the new thread id, with new message ids', () => {
		let n = 0
		const copy = copyThreadLines(lines, 'aaaaaaaa', 'cccccccc', () => `new0000${++n}`)
		expect(copy).toHaveLength(2)
		expect(copy[0]).toMatchObject({ type: 'thread', id: 'cccccccc' })
		expect(copy[1]).toMatchObject({ type: 'message', thread: 'cccccccc', text: 'Hi' })
		expect(copy[1].id).not.toBe('m1m1m1m1')
	})

	test('are none for a thread the text doesn’t hold', () => {
		expect(copyThreadLines(lines, 'zzzzzzzz', 'cccccccc')).toEqual([])
	})
})

describe('copiedComments', () => {
	test('is undefined when nothing could be copied, so the field is left out', () => {
		expect(copiedComments([{ thread: 'a' }], () => null)).toBeUndefined()
		expect(copiedComments(undefined, () => 'x')).toBeUndefined()
	})
})
