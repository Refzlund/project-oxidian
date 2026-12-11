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
import { tableToSpreadsheet } from './table-convert'
import type { Workbook } from './engine/workbook'
import type { Spreadsheet } from './model'

/** One text edit: replace `[from, to)` with `insert`. */
export interface TextEdit {
	from: number
	to: number
	insert: string
}

/** The edit that replaces a Markdown table of a note with an `oxidian-sheet` block holding its cells; null when the text there isn't a table. */
export function tableToBlockEdit(text: string, table: Pick<NoteTable, 'from' | 'to'>): TextEdit | null {
	const parsed = parseMarkdownTable(text.slice(table.from, table.to))
	if (!parsed) return null
	return { from: table.from, to: table.to, insert: sheetBlock(tableToSpreadsheet(parsed)) }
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

/**
 * "Turn into Markdown table" from the editor: the block under the cursor becomes a table of its values.
 * @param sheetNote - whether the note is a spreadsheet note (its own sheet is left alone)
 * @param calculate - a workbook for the block's spreadsheet (its formulas see the note at the block)
 * @param toMarkdown - the spreadsheet's values as a Markdown table
 */
export function turnBlockIntoTable(editor: Editor, sheetNote: boolean, calculate: (spreadsheet: Spreadsheet, blockFrom: number, noteText: string) => Workbook, toMarkdown: (spreadsheet: Spreadsheet, workbook: Workbook) => string) {
	const text = editor.getValue()
	const block = convertibleBlockAtLine(text, editor.getCursor().line, sheetNote)
	if (!block?.closed) return
	const spreadsheet = parseSheet(block.source)
	const markdown = toMarkdown(spreadsheet, calculate(spreadsheet, block.from, text))
	editor.replaceRange(markdown, editor.offsetToPos(block.from), editor.offsetToPos(block.to))
}
