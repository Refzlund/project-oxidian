/*
	──────────────────────────────
	   Flash Fill, the command
	──────────────────────────────
	Ctrl/Cmd+E, the menus' and the palette's "Flash Fill", and the Flash Fill choice after a drag: the
	active cell's column filled from the examples typed in it (`flash-fill-wiring.ts`), as one undo step,
	with a short notice saying what was learnt.
*/

import type { CellPosition } from './address'
import { flashBlock, flashFillBlock, writeFlashFill, type FlashBlock, type FlashGrid, type FlashWrite } from './flash-fill-wiring'
import { isQuoteCell, quoteInput, quoteWords, shownQuoteWords } from './quote-words'
import { readLiteral } from './engine/input'
import type { SheetSession } from './session.svelte'

/** The shown tab as Flash Fill reads it: the text each cell shows. */
export function sessionGrid(session: SheetSession): FlashGrid {
	const used = session.usedSize()
	// (A quote cell's text is the words it shows, not its stored form: the examples are typed from what it shows.)
	const text = (row: number, col: number) => (isQuoteCell(session.cellAt(row, col)) ? shownQuoteWords(String(session.value(row, col) ?? '')) : session.drawn(row, col))
	return { rows: used.rows, cols: used.cols, text }
}

/**
 * Flash Fill's writes, each text one saved in a quote's stored form (`quoteWords`) when what it was made from
 * holds a PDF's words: a quote cell (`isQuoteCell`) among the examples it learnt from (the target column's
 * filled cells and their rows' sources), or in the written row's sources. Other writes are as they were.
 * → GOTCHA: an example IS what it learns from. A quote in the target column teaches it the quote's words, which
 *   it then writes into rows holding no quote at all; checking only the written row misses that.
 * @param example - a row of the target column being typed as an example (the preview's edited cell), which
 *   counts as an example whether or not its cell is filled yet
 */
export function quoteFlashWrites(
	session: SheetSession,
	block: Pick<FlashBlock, 'col' | 'top' | 'sourceCols' | 'filled'>,
	writes: readonly FlashWrite[],
	example?: number
): FlashWrite[] {
	const rowHolds = (row: number, cols: readonly number[]) => cols.some((col) => isQuoteCell(session.cellAt(row, col)))
	const examples = [...block.filled.keys()].map((offset) => block.top + offset)
	if (example !== undefined) examples.push(example)
	const learntFromQuote = examples.some((row) => rowHolds(row, [block.col, ...block.sourceCols]))
	// (A number, date or truth value carries no Markdown: it is written as one, as any row's is.)
	const text = (value: string) => typeof readLiteral(value).value === 'string'
	return writes.map((write) =>
		(learntFromQuote || rowHolds(write.row, block.sourceCols)) && text(write.value) ? { ...write, input: quoteInput(quoteWords(write.value)) } : write
	)
}

/**
 * Flash Fill on the column of `at` (the active cell by default): its empty cells filled from its examples.
 * @param rows - only these rows are written (the Flash Fill choice after a drag fills what was dragged over)
 * @returns whether anything was written
 */
export function flashFillColumn(session: SheetSession, at: CellPosition = session.selection.active, rows?: { from: number; to: number }): boolean {
	const block = flashBlock(sessionGrid(session), at)
	if (!block) {
		session.host.notify('Flash Fill: put it next to a column of data, with an example or two typed in.')
		return false
	}
	if (!block.filled.size) {
		session.host.notify('Flash Fill: type an example or two in this column first.')
		return false
	}
	const found = flashFillBlock(block)
	// (Rows hidden by hand or by the filter stay as they are, as Excel's fill leaves them; the preview skips the same.)
	const writes = found?.writes.filter((write) => (!rows || (write.row >= rows.from && write.row <= rows.to)) && !session.isRowHidden(write.row)) ?? []
	if (!found || !writes.length) {
		session.host.notify(found ? 'Flash Fill: every cell it could fill holds something already.' : 'Flash Fill found no pattern.')
		return false
	}
	const { sheetId } = session
	const changed = session.apply((s) => writeFlashFill(s, sheetId, block.col, quoteFlashWrites(session, block, writes)))
	if (changed) session.host.notify(`Flash Fill: ${found.describe}`)
	return changed
}

/**
 * Ctrl/Cmd+E on the grid: Flash Fill on the active cell's column, as in Excel. Not while a cell is being
 * edited (the key is the editor's) nor with Shift (another shortcut's).
 * @returns whether the key was taken (Flash Fill ran, whether or not it wrote anything)
 */
export function flashFillShortcut(session: SheetSession, shift: boolean): boolean {
	if (session.editing || shift) return false
	flashFillColumn(session)
	return true
}
