/*
	──────────────────────────────
	       Comments on cells
	──────────────────────────────
	Where a cell's comment threads are drawn and how a picked spot is stored (Docs/Comments (design).md →
	In spreadsheets), and the changes comments make to cell lines and to the comments section. Pure: the
	host (`comment-host.ts`) feeds it the grid's rectangles and applies what it returns.

	→ KEY: a point comment stores, per axis, the cell edge it was nearest when placed and the signed offset
	  from that edge (`["right", -14]`: 14 px left of the right edge). Resizing the cell keeps it that far
	  from that edge, "hugging" it; when the cell gets smaller than the offset, the pin is held inside it.
	→ KEY: a merged cell's comments anchor to the merge's top-left cell; a comment left on a covered cell
	  (from an older device) is drawn on the merge too, never lost.
	→ NOTE: copies of comments (paste, duplicating a tab) get NEW threads: `copyThreadLines` writes a
	  thread's lines again under the id the copy carries.
*/

import { duplicateThreads } from '@oxidian/comments/duplicate'
import type { CommentLine } from '@oxidian/comments/lines'
import type { AnchorView, Point, Rect } from '../comments/host'
import { parseCell, type CellPosition } from './address'
import { unionComments, type CellComment, type CellData, type Spreadsheet } from './model'

/** Where a new comment is to be placed: the cell, and for a point comment its edges and offsets. Nothing is written yet. */
export interface CellSpot {
	sheet: string
	cell: string
	/** Absent for a comment on the whole cell. */
	x?: CellComment['x']
	y?: CellComment['y']
}

/**
 * @description A point inside a cell as a comment's edges and offsets: per axis, the nearer edge (left or
 *   top on a tie) and the signed whole-pixel offset from it.
 * @param rect - the cell (or its merge) in content coordinates
 * @param at - the picked point, in the same coordinates; held inside the cell first
 * @example placeIn({ x: 0, y: 0, w: 100, h: 24 }, { x: 86, y: 6 }) // { x: ['right', -14], y: ['top', 6] }
 */
export function placeIn(rect: Rect, at: Point): Pick<CellComment, 'x' | 'y'> {
	/** Near: the offset from the near edge; far: the signed offset from the far edge (0 or less). */
	const along = (start: number, size: number, value: number) => {
		const from = Math.round(Math.min(Math.max(value - start, 0), size))
		return from <= size - from ? { near: true, offset: from } : { near: false, offset: from - Math.round(size) }
	}
	const x = along(rect.x, rect.w, at.x)
	const y = along(rect.y, rect.h, at.y)
	return { x: [x.near ? 'left' : 'right', x.offset], y: [y.near ? 'top' : 'bottom', y.offset] }
}

/**
 * @description Where a point comment's pin points now: its offset from its edge, held inside the cell.
 *   A comment on the whole cell points at the cell's top-right corner (its triangle).
 * @param rect - the cell (or its merge) now
 */
export function pointOf(rect: Rect, comment: Pick<CellComment, 'x' | 'y'>): Point {
	const along = (start: number, size: number, edge: string | undefined, offset: unknown, far: string) => {
		const by = typeof offset === 'number' && Number.isFinite(offset) ? offset : 0
		const at = edge === far ? start + size + by : start + by
		return Math.min(Math.max(at, start), start + size)
	}
	if (!Array.isArray(comment.x) && !Array.isArray(comment.y)) return { x: rect.x + rect.w, y: rect.y }
	return { x: along(rect.x, rect.w, comment.x?.[0], comment.x?.[1], 'right'), y: along(rect.y, rect.h, comment.y?.[0], comment.y?.[1], 'bottom') }
}

/** Whether a comment is on the whole cell (no point). */
export const onWholeCell = (comment: CellComment) => !Array.isArray(comment.x) && !Array.isArray(comment.y)

/**
 * @description The anchors of one tab's comments, in reading order (row by row, left to right).
 * @param cells - every cell line of the spreadsheet (other tabs are skipped)
 * @param rectOf - the cell's rectangle (its merge's when merged) in content coordinates; a size of 0 on
 *   either axis means a hidden row or column, which makes the anchor `offscreen`
 */
export function anchorsOn(cells: readonly CellData[], sheetId: string, rectOf: (at: CellPosition) => Rect): AnchorView[] {
	const found: { at: CellPosition; comment: CellComment }[] = []
	for (const cell of cells) {
		if (cell.sheet !== sheetId || !Array.isArray(cell.comments) || !cell.comments.length) continue
		const at = parseCell(cell.cell)
		if (!at) continue
		for (const comment of cell.comments) if (typeof comment?.thread === 'string' && comment.thread) found.push({ at, comment })
	}
	found.sort((a, b) => a.at.row - b.at.row || a.at.col - b.at.col)

	return found.map(({ at, comment }) => {
		const box = rectOf(at)
		const whole = onWholeCell(comment)
		const anchor: AnchorView = { thread: comment.thread, at: pointOf(box, comment), box, look: whole ? 'cell' : 'pin' }
		if (box.w <= 0 || box.h <= 0) anchor.offscreen = true
		return anchor
	})
}

/**
 * @description The threads whose anchors a change (an undo or redo) took off every cell, and those it put back.
 * @param before - the spreadsheet before the change
 * @param after - the spreadsheet after it
 */
export function cellThreadsMoved(before: Spreadsheet, after: Spreadsheet): { gone: string[]; back: string[] } {
	const threadsOf = (spreadsheet: Spreadsheet) => new Set(spreadsheet.cells.flatMap((cell) => cell.comments?.map((comment) => comment.thread) ?? []))
	const was = threadsOf(before)
	const now = threadsOf(after)
	return { gone: [...was].filter((thread) => !now.has(thread)), back: [...now].filter((thread) => !was.has(thread)) }
}

/** The cell holding a thread's anchor, on any tab, or null. */
export function cellOfThread(spreadsheet: Spreadsheet, thread: string): { sheet: string; at: CellPosition } | null {
	for (const cell of spreadsheet.cells) {
		if (!cell.comments?.some((comment) => comment.thread === thread)) continue
		const at = parseCell(cell.cell)
		if (at) return { sheet: cell.sheet, at: { row: at.row, col: at.col } }
	}
	return null
}

/**
 * @description The spreadsheet with a thread placed on a cell (the cell's line made when it has none). A
 *   thread already on that cell keeps its old place.
 */
export function withThreadOn(spreadsheet: Spreadsheet, spot: CellSpot, thread: string): Spreadsheet {
	const comment: CellComment = { thread }
	if (spot.x) comment.x = spot.x
	if (spot.y) comment.y = spot.y
	let found = false
	const cells = spreadsheet.cells.map((cell) => {
		if (cell.sheet !== spot.sheet || cell.cell !== spot.cell) return cell
		found = true
		return { ...cell, comments: unionComments(cell.comments, [comment]) }
	})
	if (!found) cells.push({ sheet: spot.sheet, cell: spot.cell, comments: [comment] })
	return { ...spreadsheet, cells }
}

/**
 * @description The spreadsheet with a thread's anchors taken off every cell; a line left with nothing but
 *   its address is dropped. The same spreadsheet when nothing anchors it.
 */
export function withoutThread(spreadsheet: Spreadsheet, thread: string): Spreadsheet {
	let changed = false
	const cells: CellData[] = []
	for (const cell of spreadsheet.cells) {
		if (!cell.comments?.some((comment) => comment.thread === thread)) {
			cells.push(cell)
			continue
		}
		changed = true
		const comments = cell.comments.filter((comment) => comment.thread !== thread)
		const { comments: _old, ...rest } = cell
		const next: CellData = comments.length ? { ...rest, comments } : (rest as CellData)
		if (Object.keys(next).some((key) => key !== 'sheet' && key !== 'cell')) cells.push(next)
	}
	return changed ? { ...spreadsheet, cells } : spreadsheet
}

/**
 * What makes a copy of a thread for a copied comment: the new thread's id, or null when it can't be
 * copied (its lines aren't in the file, or comments can't be written now), and the copy goes without it.
 */
export type CopyThread = (thread: string) => string | null

/**
 * @description Copies of a cell's comments for a pasted or duplicated cell: each on a new thread, at the
 *   same place in the cell. Undefined when none could be copied.
 */
export function copiedComments(comments: readonly CellComment[] | undefined, copyThread: CopyThread): CellComment[] | undefined {
	if (!comments?.length) return undefined
	const copies: CellComment[] = []
	for (const comment of comments) {
		const thread = copyThread(comment.thread)
		if (thread) copies.push({ ...structuredClone(comment), thread })
	}
	return copies.length ? copies : undefined
}

/**
 * @description Every line of the thread `from`, copied with new line ids under the thread id `to`, ready to
 *   append to the comments section. Empty when the text holds no lines of `from`.
 * @param makeId - ids for the copied messages, resolves and reopens
 */
export function copyThreadLines(lines: readonly CommentLine[], from: string, to: string, makeId?: () => string): CommentLine[] {
	const copy = duplicateThreads(lines, [from], makeId)
	return copy.lines.map((line) => (line.type === 'thread' ? { ...line, id: to } : { ...line, thread: to }))
}
