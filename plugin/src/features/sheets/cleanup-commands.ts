/*
	──────────────────────────────
	   Split, paste and clean up
	──────────────────────────────
	The commands of Excel's Data menu and Sheets' data cleanup, as actions of the session: split text
	to columns, paste transposed, remove duplicates, trim whitespace, find and replace, the format
	painter and column stats. Each reads the session, asks through a dialog where it must, and makes
	its change with one `session.apply` (one undo step). The rules live in pure modules
	(`split-text.ts`, `remove-duplicates.ts`, `trim.ts`, `find-replace.ts`, `stats.ts`, `copy.ts`).

	→ KEY: the dialogs need Obsidian's `App`, which the host passes as `host.app`; without it (a test
	  host) the commands that ask do nothing.
*/

import { Notice } from 'obsidian'
import { columnName, formatRange, inRange, type CellRange } from './address'
import { parseHtmlTable, parseMarkdownTable } from './clipboard'
import { blockFromClipboard, copyThreadOf, sameClipboardText } from './commands'
import { askWith } from './component-modal'
import { transposeCopied, transposeRows } from './copy'
import { mergeCells, mergesOf, overlaps, pasteBlock, setInputs, type BlockCell } from './edit'
import { dataRegion, filterRange } from './filter'
import { findAll, findPattern, nextMatch, replaceAll, replacedInput, type FindOptions, type FoundCell } from './find-replace'
import { painterOf } from './format-painter.svelte'
import { looksLikeHeader } from './header-guess'
import type { ClipboardAccess } from './menus'
import { duplicatesNotice, removeDuplicateRows } from './remove-duplicates'
import type { Selection } from './selection'
import type { SheetSession } from './session.svelte'
import { applySplit, guessSeparator, pastedSplitSeparator, planSplit, splitSource } from './split-text'
import { columnStats, type ColumnStats } from './stats'
import { sortedSheets } from './tabs'
import { trimNotice, trimRanges } from './trim'
import ColumnStatsDialog from './ColumnStatsDialog.svelte'
import DuplicatesDialog from './DuplicatesDialog.svelte'
import FindReplaceDialog from './FindReplaceDialog.svelte'
import SplitDialog from './SplitDialog.svelte'

/*
	──────────────────────────────
	      Which cells, and a header
	──────────────────────────────
*/

/**
 * The range a data command acts on: the selected range, or with one cell selected, the filter's range
 * when the cell is in it, else the block of data around the cell (as Sheets widens a single cell).
 */
export function commandRange(session: SheetSession): CellRange {
	const picked = session.targetRanges().at(-1)!
	const single = picked.start.row === picked.end.row && picked.start.col === picked.end.col
	if (!single) return picked
	const filter = filterRange(session.sheet)
	if (filter && inRange(filter, picked.start)) return filter
	const info = session.gridInfo()
	return dataRegion(picked.start, info.isEmpty, info)
}

/**
 * Whether a range's first row is a header: always when it is the filter's first row (which holds the
 * filter buttons), else by `looksLikeHeader`, as "Sort range…" guesses it. "Remove duplicates" and
 * column stats ask this.
 */
export function headerGuess(session: SheetSession, range: CellRange): boolean {
	const filter = filterRange(session.sheet)
	if (filter && range.start.row === filter.start.row && inRange(filter, range.start)) return true
	const first = Array.from({ length: range.end.col - range.start.col + 1 }, (_, i) => session.value(range.start.row, range.start.col + i))
	return looksLikeHeader(first, range.end.row - range.start.row + 1)
}

/** A selection of a range, the active cell at its top left. */
function selectionOf(range: CellRange): Selection {
	return { ranges: [range], active: { ...range.start }, focus: { ...range.end } }
}

/*
	──────────────────────────────
	      Split text to columns
	──────────────────────────────
*/

/**
 * "Split text to columns" on the selected column (with one cell selected, its column within the data
 * around it): asks for the separator, guessed from the texts, with a preview and a warning when cells
 * to the right would be written over. Rows the filter hides, and blank ones, are left alone.
 */
export async function splitTextToColumns(session: SheetSession) {
	const app = session.host.app
	if (!app) return
	const picked = session.targetRanges().at(-1)!
	const single = picked.start.row === picked.end.row && picked.start.col === picked.end.col
	if (!single && picked.start.col !== picked.end.col) {
		session.host.notify('Select one column to split.')
		return
	}
	const range = single ? commandRange(session) : picked
	await splitColumnAsked(session, picked.start.col, range)
}

/**
 * Asks for a separator and splits one column within some rows (see `splitTextToColumns`); the button
 * on the notice after a paste of comma-separated text (`offerSplitAfterPaste`) runs it on what was pasted.
 *
 * @param range - The rows split (only its rows count).
 */
async function splitColumnAsked(session: SheetSession, col: number, range: CellRange) {
	const app = session.host.app
	if (!app) return
	const hidden = session.filterHidden()
	const texts = new Map<number, string>()
	// (A PDF's words split stay its words: `applySplit`.)
	const plainRows = new Set<number>()
	for (let row = range.start.row; row <= range.end.row; row++) {
		if (hidden.has(row)) continue
		const text = splitSource(session.cellAt(row, col)?.input, session.shown(row, col))
		if (text.trim()) texts.set(row, text)
		if (session.workbook.readsPlainText(session.sheetId, row, col)) plainRows.add(row)
	}
	if (!texts.size) {
		session.host.notify(`Column ${columnName(col)} has no text to split here.`)
		return
	}
	const info = session.gridInfo()
	const filledAt = (row: number, c: number) => !info.isEmpty(row, c)
	const separator = await askWith(app, `Split column ${columnName(col)} into columns`, SplitDialog, { texts, col, detected: guessSeparator([...texts.values()]), filledAt })
	if (separator === null) return
	const plan = planSplit(texts, col, separator, filledAt)
	const { sheetId } = session
	const first = plan.rows[0].row
	const last = plan.rows.at(-1)!.row
	session.apply((s) => applySplit(s, sheetId, col, plan, plainRows), { selection: selectionOf({ start: { row: first, col }, end: { row: last, col: col + plan.width - 1 } }) })
}

/**
 * After plain text was pasted as one cell per line: when its lines are comma- or semicolon-separated
 * (`pastedSplitSeparator`), a notice offers to split them, its button opening "Split text to columns"
 * on the pasted cells with that separator guessed. HTML and Markdown tables, and tab-separated text,
 * already paste into columns and are offered nothing.
 *
 * @param data - What was pasted.
 * @param pasted - Where it went (its first column holds the lines).
 */
export function offerSplitAfterPaste(session: SheetSession, data: { text: string; html: string | null }, pasted: CellRange | null, parser?: DOMParser) {
	if (!pasted || pasted.start.col !== pasted.end.col || !session.host.app) return
	if ((data.html && parseHtmlTable(data.html, parser)) || parseMarkdownTable(data.text)) return
	const separator = pastedSplitSeparator(data.text)
	if (!separator) return
	const { sheetId } = session
	const message = createFragment((el) => {
		el.appendText(`Oxidian: the pasted lines are separated by ${separator === ',' ? 'commas' : 'semicolons'}. `)
		const button = el.createEl('button', { text: 'Split into columns', cls: 'mod-cta' })
		button.addEventListener('click', () => {
			notice.hide()
			session.showSheet(sheetId)
			session.selection = selectionOf(pasted)
			void splitColumnAsked(session, pasted.start.col, pasted)
		})
	})
	const notice = new Notice(message, 10_000)
}

/*
	──────────────────────────────
	        Paste transposed
	──────────────────────────────
*/

/**
 * "Paste transposed": clipboard data pasted with its rows as columns. Cells copied here keep their
 * styles, formats and merges (formulas shift by how far each cell moves: `transposeCopied`); cut cells
 * aren't transposed, as Excel refuses it too (a cut moves cells, it doesn't paste copies of them).
 * Text from outside repeats over a selection that is a whole multiple of its size, as a paste does;
 * cells copied here are pasted once, at the selection's top-left cell, since each repeat would need
 * its formulas shifted on its own.
 */
export function pasteTransposed(session: SheetSession, data: { text: string; html: string | null }, parser?: DOMParser) {
	const { sheetId } = session
	const area = session.range
	const at = area.start
	const own = session.copied && sameClipboardText(session.copied.text, data.text) ? session.copied : null
	if (own?.cut) {
		session.host.notify('Cut cells paste only as they are. Copy them to paste transposed.')
		return
	}
	const transposed = own ? transposeCopied(own.cells, at, copyThreadOf(session)) : { block: transposeRows(blockFromClipboard(data, 'all', parser), {} as BlockCell), merges: [] }
	const { block, merges } = transposed
	if (!block.length) return
	const height = block.length
	const width = Math.max(...block.map((row) => row.length))
	const single = !!own || (area.start.row === area.end.row && area.start.col === area.end.col)
	const target = single ? { start: at, end: { row: at.row + height - 1, col: at.col + width - 1 } } : area
	session.apply(
		(s) => {
			const pasted = pasteBlock(s, sheetId, at, block, single ? undefined : area)
			return merges.length ? mergeCells(pasted, sheetId, merges) : pasted
		},
		{ selection: selectionOf(target), keepCopied: !!own }
	)
}

/** "Paste transposed" from the system clipboard (a menu item or the command palette). */
export async function pasteTransposedFromClipboard(session: SheetSession, clipboard: ClipboardAccess) {
	let data: { text: string; html: string | null }
	try {
		data = await clipboard.read()
	} catch (error) {
		console.error('[Oxidian] Spreadsheet: could not read the clipboard', error)
		session.host.notify('The clipboard couldn’t be read here.')
		return
	}
	pasteTransposed(session, data)
}

/*
	──────────────────────────────
	    Remove duplicates and trim
	──────────────────────────────
*/

/**
 * "Remove duplicates" on the selected range (with one cell selected, the data around it): asks whether
 * the first row is a header (pre-ticked by `headerGuess`) and which columns to compare, removes the
 * later rows that match, and says how many went.
 */
export async function removeDuplicates(session: SheetSession) {
	const app = session.host.app
	if (!app) return
	const range = commandRange(session)
	// Rows can't close up past a merge, so Excel refuses merged cells here too.
	if (mergesOf(session.sheet).some((merge) => overlaps(merge, range))) {
		session.host.notify(`Unmerge the cells in ${formatRange(range)} to remove duplicates there.`)
		return
	}
	const header = headerGuess(session, range)
	const columns = Array.from({ length: range.end.col - range.start.col + 1 }, (_, i) => range.start.col + i)
	const names = (col: number) => session.shown(range.start.row, col)
	const choice = await askWith(app, `Remove duplicates in ${formatRange(range)}`, DuplicatesDialog, { columns, header, names })
	if (!choice) return
	const { sheetId } = session
	let outcome = { removed: 0, remaining: 0 }
	const remainingEnd = (removed: number) => ({ start: range.start, end: { row: Math.max(range.start.row, range.end.row - removed), col: range.end.col } })
	session.apply((s) => {
		const done = removeDuplicateRows(s, sheetId, range, choice, (row, col) => session.shown(row, col, sheetId))
		outcome = done
		return done.spreadsheet
	})
	if (outcome.removed) session.selection = selectionOf(remainingEnd(outcome.removed))
	session.host.notify(duplicatesNotice(outcome))
}

/** "Trim whitespace" on the selection (see `trim.ts`); rows the filter hides are left alone. Says how many cells changed. */
export function trimSelection(session: SheetSession) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	const hidden = session.filterHidden()
	let changed = 0
	session.apply((s) => {
		const done = trimRanges(s, sheetId, ranges, hidden)
		changed = done.changed
		return done.spreadsheet
	})
	session.host.notify(trimNotice(changed))
}

/*
	──────────────────────────────
	        Find and replace
	──────────────────────────────
*/

/** What the find-and-replace dialog searches with: its options and whether every sheet is searched. */
export interface FindRequest extends FindOptions {
	allSheets: boolean
}

/** The sheets a search covers, in the tabs' order: the one shown, or all. */
function searchedSheets(session: SheetSession, allSheets: boolean): string[] {
	return allSheets ? sortedSheets(session.spreadsheet).map((s) => s.sheet) : [session.sheetId]
}

/** The matches of a search, in search order, or why there are none to look for (an empty or unreadable pattern). */
export function findMatches(session: SheetSession, request: FindRequest): { found: FoundCell[]; sheetIds: string[]; pattern: RegExp } | { error: string } {
	const pattern = findPattern(request)
	if (!(pattern instanceof RegExp)) return pattern
	const sheetIds = searchedSheets(session, request.allSheets)
	return { found: findAll(session.spreadsheet, sheetIds, pattern, request.inFormulas, (id, row, col) => session.shown(row, col, id)), sheetIds, pattern }
}

/** Selects a found cell, showing its tab. */
function selectFound(session: SheetSession, cell: FoundCell) {
	session.commitEdit(null)
	session.showSheet(cell.sheetId)
	session.select({ row: cell.row, col: cell.col })
	session.pendingReveal = { row: cell.row, col: cell.col }
}

/** The active cell as a place in a search. */
function here(session: SheetSession): FoundCell {
	return { sheetId: session.sheetId, ...session.selection.active }
}

/**
 * "Find next": selects the next match after the active cell (wrapping round).
 * @returns The match selected, or null when there is none.
 */
export function findNext(session: SheetSession, request: FindRequest): FoundCell | null {
	const result = findMatches(session, request)
	if ('error' in result) return null
	const next = nextMatch(result.found, result.sheetIds, here(session))
	if (next) selectFound(session, next)
	return next
}

/**
 * "Replace": replaces in the active cell when it is a match that can be replaced, then selects the
 * next match. A first press on a cell that isn't a match only finds, as Sheets does.
 * @returns Whether a cell changed.
 */
export function replaceNext(session: SheetSession, request: FindRequest, replacement: string): boolean {
	const result = findMatches(session, request)
	if ('error' in result) return false
	const at = here(session)
	const current = result.found.find((cell) => cell.sheetId === at.sheetId && cell.row === at.row && cell.col === at.col)
	let changed = false
	if (current) {
		const input = session.cellAt(at.row, at.col)?.input
		const next = replacedInput(input, result.pattern, replacement, request, () => session.shown(at.row, at.col))
		if (next !== null && next !== input) {
			const { sheetId } = session
			changed = session.apply((s) => setInputs(s, sheetId, [{ ...at, input: next || undefined }]))
		}
	}
	const after = findMatches(session, request)
	if (!('error' in after)) {
		const next = nextMatch(after.found, after.sheetIds, at, !current)
		if (next) selectFound(session, next)
	}
	return changed
}

/**
 * "Replace all", as one change (one undo step).
 * @returns How many cells changed.
 */
export function replaceEverywhere(session: SheetSession, request: FindRequest, replacement: string): number {
	const pattern = findPattern(request)
	if (!(pattern instanceof RegExp)) return 0
	const sheetIds = searchedSheets(session, request.allSheets)
	let changed = 0
	session.apply((s) => {
		const done = replaceAll(s, sheetIds, pattern, replacement, request, (id, row, col) => session.shown(row, col, id))
		changed = done.changed
		return done.spreadsheet
	})
	return changed
}

/** Find and replace (Ctrl/Cmd+H, the menu, the palette): the dialog, searching from the active cell. */
export function openFindReplace(session: SheetSession) {
	const app = session.host.app
	if (!app) return
	session.commitEdit(null)
	void askWith(app, 'Find and replace', FindReplaceDialog, { session }, 'oxidian-sheet-find-modal')
}

/*
	──────────────────────────────
	         Format painter
	──────────────────────────────
*/

/**
 * Turns the format painter on with the selection's look (see `format-painter.svelte.ts`), or off when
 * it is on and `keep` isn't asked for (the button pressed again).
 *
 * @param keep - Keep painting every selection until Escape (a double-click).
 * @param announce - Say how to use it (from a menu or the palette, where no button shows it is on).
 */
export function toggleFormatPainter(session: SheetSession, keep: boolean, announce = false) {
	const painter = painterOf(session)
	if (painter.mode !== 'off' && !keep) {
		painter.stop()
		return
	}
	painter.pickUp(session, keep)
	if (announce) session.host.notify(keep ? 'Select cells to paint this format onto. Escape stops.' : 'Select cells to paint this format onto.')
}

/**
 * A selection was just made with the mouse or a finger: the format painter paints it when on. A click
 * that picked a cell into a formula being typed is no selection, and paints nothing.
 */
export function paintSelection(session: SheetSession) {
	if (session.editing) return
	painterOf(session).paint(session)
}

/**
 * Escape: turns the format painter off.
 * @returns Whether it was on (the key was used).
 */
export function stopFormatPainter(session: SheetSession): boolean {
	return painterOf(session).stop()
}

/*
	──────────────────────────────
	          Column stats
	──────────────────────────────
*/

/**
 * The figures for the active column, without its header row: within the selected rows, or with one cell
 * selected, the whole column down to its last cell holding something (as Sheets' column stats takes the
 * column, blanks between its values included).
 */
export function activeColumnStats(session: SheetSession): { stats: ColumnStats; col: number; name: string; rows: CellRange } {
	const picked = session.targetRanges().at(-1)!
	const single = picked.start.row === picked.end.row && picked.start.col === picked.end.col
	const col = session.selection.active.col
	const info = session.gridInfo()
	let last = single ? session.usedSize().rows - 1 : picked.end.row
	if (single) while (last > 0 && info.isEmpty(last, col)) last--
	const range: CellRange = { start: { row: single ? 0 : picked.start.row, col }, end: { row: Math.max(0, last), col } }
	const header = headerGuess(session, range)
	const first = range.start.row + (header ? 1 : 0)
	const cells = function* () {
		for (let row = first; row <= range.end.row; row++) yield { value: session.value(row, col), shown: session.shown(row, col) }
	}
	const name = header ? session.shown(range.start.row, col) : ''
	return { stats: columnStats(cells()), col, name, rows: { start: { row: first, col }, end: { row: range.end.row, col } } }
}

/** "Column stats" for the active column (see `activeColumnStats`). */
export function showColumnStats(session: SheetSession) {
	const app = session.host.app
	if (!app) return
	session.commitEdit(null)
	const { stats, col, name, rows } = activeColumnStats(session)
	void askWith(app, `Column ${columnName(col)}${name ? `: ${name}` : ''}`, ColumnStatsDialog, { stats, rows: formatRange(rows) })
}
