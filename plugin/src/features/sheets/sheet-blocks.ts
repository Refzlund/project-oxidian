/*
	──────────────────────────────
	  Spreadsheet blocks in notes
	──────────────────────────────
	The note editor's side of `oxidian-sheet` blocks: "Insert spreadsheet", "Turn into spreadsheet" on a
	Markdown table, and "Turn into Markdown table" with the cursor in a block (the block's own menu does
	the same when it's drawn; see `inline-sheet.ts`). Each is one edit, so one undo takes it back.

	→ GOTCHA: a spreadsheet note's own sheet (its first block) is the note itself: neither the block's
	  menu nor these commands turn it into a table (`isNotesOwnSheet`).

	→ NOTE: the text work is pure (`tableToBlockEdit`, `sheetBlockAtLine`) and tested; the commands only
	  read the editor and apply the edit.
*/

import type { Editor } from 'obsidian'
import { findTables, tableAtLine, type MarkdownTable as NoteTable } from '../charts/markdown-table'
import { parseMarkdownTable } from './clipboard'
import { findSheetBlocks, parseSheet, sheetBlock, type SheetBlock } from './format'
import { emptySpreadsheet } from './model'
import { noteStyles, styledTableEdits, tableToSpreadsheet, type MarkersFor } from './table-convert'
import type { Workbook } from './engine/workbook'
import type { Spreadsheet } from './model'

/** One text edit: replace `[from, to)` with `insert`. */
export interface TextEdit {
	from: number
	to: number
	insert: string
}

/**
 * The edit that replaces a Markdown table of a note with an `oxidian-sheet` block holding its cells, each
 * cell's look read from its mark's rule in the note's formatting section; null when the text there isn't a
 * table. The rules stay in the section: undoing the edit brings the marks back, and they need them.
 */
export function tableToBlockEdit(text: string, table: Pick<NoteTable, 'from' | 'to'>): TextEdit | null {
	const parsed = parseMarkdownTable(text.slice(table.from, table.to))
	if (!parsed) return null
	return { from: table.from, to: table.to, insert: sheetBlock(tableToSpreadsheet(parsed, noteStyles(text))) }
}

/** The `oxidian-sheet` block a line (0-based) is in, fences included, or null. */
export function sheetBlockAtLine(text: string, line: number): SheetBlock | null {
	let offset = 0
	for (let i = 0; i < line; i++) {
		const next = text.indexOf('\n', offset)
		if (next === -1) return null
		offset = next + 1
	}
	return findSheetBlocks(text).find((block) => offset >= block.from && offset <= block.to) ?? null
}

/**
 * Whether a block is a spreadsheet note's own sheet: its first block, in a note whose properties make it
 * a spreadsheet note. That block is the note itself, shown as its sheet.
 * @param blockFrom - where the block's opening fence starts in `text`
 * @param sheetNote - whether the note is a spreadsheet note
 */
export function isNotesOwnSheet(text: string, blockFrom: number, sheetNote: boolean): boolean {
	return sheetNote && findSheetBlocks(text)[0]?.from === blockFrom
}

/** The block a line (0-based) is in that "Turn into Markdown table" may turn: any but a spreadsheet note's own sheet. */
export function convertibleBlockAtLine(text: string, line: number, sheetNote: boolean): SheetBlock | null {
	const block = sheetBlockAtLine(text, line)
	return block && !isNotesOwnSheet(text, block.from, sheetNote) ? block : null
}

/** The Markdown table the editor's cursor is in, or null. */
export function tableUnderCursor(editor: Editor): NoteTable | null {
	return tableAtLine(findTables(editor.getValue()), editor.getCursor().line)
}

/**
 * The spreadsheet block the editor's cursor is in (in source mode, where the block is text) that "Turn
 * into Markdown table" may turn, or null.
 * @param sheetNote - whether the note is a spreadsheet note (its own sheet isn't offered)
 */
export function blockUnderCursor(editor: Editor, sheetNote: boolean): SheetBlock | null {
	return convertibleBlockAtLine(editor.getValue(), editor.getCursor().line, sheetNote)
}

/** Puts a new, empty spreadsheet block at the cursor: on the cursor's line when it's empty, else after it, set apart by a blank line. */
export function insertSpreadsheet(editor: Editor) {
	const cursor = editor.getCursor()
	const line = editor.getLine(cursor.line)
	const before = line.trim() ? '\n\n' : ''
	editor.replaceRange(`${before}${sheetBlock(emptySpreadsheet())}\n`, line.trim() ? { line: cursor.line, ch: line.length } : { line: cursor.line, ch: 0 })
}

/** "Turn into spreadsheet": the table under the cursor becomes a spreadsheet block. */
export function turnTableIntoSpreadsheet(editor: Editor) {
	const table = tableUnderCursor(editor)
	if (!table) return
	const edit = tableToBlockEdit(editor.getValue(), table)
	if (edit) editor.replaceRange(edit.insert, editor.offsetToPos(edit.from), editor.offsetToPos(edit.to))
}

/** What "Turn into Markdown table" says while a cell's answer is still being worked out. */
export const answersStillWorking = 'Oxidian: some answers are still being worked out. Turn it into a table once they show.'

/**
 * "Turn into Markdown table" from the editor: the block under the cursor becomes a table of its values,
 * cell looks as marks with their rules in the note's formatting section, as one edit (one undo).
 * @param sheetNote - whether the note is a spreadsheet note (its own sheet is left alone)
 * @param calculate - a workbook for the block's spreadsheet (its formulas see the note at the block)
 * @param toMarkdown - the spreadsheet's values as a Markdown table, handing out marks for looks through `markersFor` (none: a plain table)
 * @param marks - whether Oxidian's text styles are on; off, the table is plain, with no marks and no section
 * @returns `waiting`, with nothing written, while a cell waits for a maths answer (`Workbook.waiting`): the
 *   table would keep `#N/A` for good in its place, and the block, its formula, would be gone
 */
export function turnBlockIntoTable(editor: Editor, sheetNote: boolean, calculate: (spreadsheet: Spreadsheet, blockFrom: number, noteText: string) => Workbook, toMarkdown: (spreadsheet: Spreadsheet, workbook: Workbook, markersFor: MarkersFor | undefined) => string, marks = true): 'waiting' | undefined {
	const text = editor.getValue()
	const block = convertibleBlockAtLine(text, editor.getCursor().line, sheetNote)
	if (!block?.closed) return
	const spreadsheet = parseSheet(block.source)
	const workbook = calculate(spreadsheet, block.from, text)
	if (workbook.waiting) return 'waiting'
	const edits = styledTableEdits(text, block.from, block.to, (markersFor) => toMarkdown(spreadsheet, workbook, markersFor), marks)
	editor.transaction({ changes: edits.map((edit) => ({ from: editor.offsetToPos(edit.from), to: editor.offsetToPos(edit.to), text: edit.insert })) })
}
