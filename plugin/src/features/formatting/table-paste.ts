/*
	──────────────────────────────
	   Pasting spreadsheet cells into a note
	──────────────────────────────
	Cells copied from a spreadsheet paste as a Markdown table that looks as they did (`spreadsheet-table.ts`
	reads them; their looks become marks and rules). Anything else pasted, and a paste where marks can't be
	written (a table cell's own editor, text styles turned off, inside code), is left to Obsidian.

	→ KEY: except an Oxidian sheet's copy (`data-oxidian-sheet`) whose cells hold a backslash: a PDF quote's
	  words are stored escaped (`\<img`, `sheets/quote-words.ts`), and Obsidian's own conversion doubles every
	  backslash and leaves `<` raw, so `\<img` would come out `\\<img`, live HTML. Such a paste is always
	  taken, wherever it lands, each cell's Markdown kept as it is: a table without marks where a table can go,
	  else the cells as tab-separated text (`plainCellsText`).

	→ The table is one edit with its rules (`defineRules`, written into the section by `syncSection`), so
	  one undo takes it all back.
	→ It goes on lines of its own: a Markdown table must start a block, and a line right under it would be
	  read as one more row, so blank lines are added around it where the text next to it needs them.
*/
import type { EditorView } from '@codemirror/view'
import { EditorSelection, type StateEffect } from '@codemirror/state'
import type { Editor } from 'obsidian'
import type OxidianPlugin from '../../main'
import { StyleWriter } from './format-section'
import { lineKinds } from './marks'
import { docLines } from './section-state'
import { escapeTableCell, type HtmlParser } from '../sheets/clipboard'
import { isSpreadsheetHtml, readSpreadsheetTable, styledTableMarkdown, type StyledTable, type TableCell } from './spreadsheet-table'

/**
 * Turns pasted spreadsheet cells into a styled table, while `enabled()` (Oxidian's text styles on); an
 * Oxidian sheet's copy holding escapes is taken whatever `enabled()` says (`pasteTable`).
 */
export function registerTablePaste(plugin: OxidianPlugin, enabled: () => boolean) {
	plugin.registerEvent(
		plugin.app.workspace.on('editor-paste', (event: ClipboardEvent, editor: Editor) => {
			if (event.defaultPrevented) return
			const view = (editor as unknown as { cm?: EditorView }).cm
			const html = event.clipboardData?.getData('text/html')
			if (!view || !html || !isSpreadsheetHtml(html)) return
			if (pasteTable(view, html, undefined, enabled())) event.preventDefault()
		})
	)
}

/**
 * Replaces the selection with the spreadsheet table in `html`, its looks as marks with rules. Where marks
 * can't be written (a table cell's own editor, text styles off, a line inside code, maths or the frontmatter)
 * it stands aside, unless the copy is an Oxidian sheet's holding escapes: then it goes in anyway (`plainPaste`).
 * @param parser - What parses the HTML; the global `DOMParser` by default.
 * @param marksAllowed - Oxidian's text styles are on (false: no marks are written).
 * @returns Whether it did (false: the paste is left to Obsidian).
 */
export function pasteTable(view: EditorView, html: string, parser?: HtmlParser, marksAllowed = true): boolean {
	const table = readSpreadsheetTable(html, parser)
	if (!table?.rows.length) return false
	const writer = new StyleWriter(view, marksAllowed)
	const line = view.state.doc.lineAt(view.state.selection.main.from)
	const textLine = lineKinds(docLines(view.state.doc))[line.number - 1] === 'text'
	// (Only a whole note can hold the rules; a Live Preview table cell's editor can't.)
	if (!writer.marks || writer.host !== view || !textLine) return /data-oxidian-sheet/i.test(html) && plainPaste(view, table, textLine)

	insertTable(
		view,
		styledTableMarkdown(table, (style) => writer.markersFor(style)),
		writer.effects()
	)
	writer.finish()
	return true
}

/**
 * Where marks can't be written, an Oxidian sheet's copy whose cells hold a backslash (escaped words) goes in
 * anyway, each cell's Markdown as it is: a table without marks where one can go, else as text
 * (`plainCellsText`). Any other copy is left to Obsidian, whose conversion only doubles backslashes it has none of.
 * @param textLine - the paste lands on a line of Markdown text (not code, maths or the frontmatter)
 * @returns Whether it did.
 */
function plainPaste(view: EditorView, table: StyledTable, textLine: boolean): boolean {
	if (!table.rows.some((row) => row.some((cell) => cell.text.includes('\\')))) return false
	const inTableCell = !!(view.dom as HTMLElement | undefined)?.closest?.('.table-cell-wrapper')
	if (textLine && !inTableCell) {
		insertTable(view, styledTableMarkdown(table, () => ['', '']), [])
		return true
	}
	const range = view.state.selection.main
	const insert = plainCellsText(table, inTableCell)
	view.dispatch({
		changes: { from: range.from, to: range.to, insert },
		selection: EditorSelection.cursor(range.from + insert.length),
		userEvent: 'input.paste',
		scrollIntoView: true
	})
	return true
}

/**
 * The cells as tab-separated text, each cell's Markdown as it is. In a table cell's editor a line break would
 * end the cell and a `|` split it, so there every cell is escaped for a table cell (`escapeTableCell`, which
 * keeps a cell's escapes) and rows are joined with `<br>`.
 * @param inTableCell - the text goes into a Markdown table cell's own editor
 */
export function plainCellsText(table: StyledTable, inTableCell: boolean): string {
	const text = (cell: TableCell) => (inTableCell ? escapeTableCell(cell.text) : cell.text)
	return table.rows.map((row) => row.map(text).join('\t')).join(inTableCell ? '<br>' : '\n')
}

/**
 * Replaces the selection with a Markdown table on lines of its own, blank lines added round it where the text
 * next to it needs them, the cursor below it: one edit, with `effects` (the rules of the marks it holds).
 */
function insertTable(view: EditorView, markdown: string, effects: StateEffect<unknown>[]): void {
	const { state } = view
	const range = state.selection.main
	const line = state.doc.lineAt(range.from)
	const endLine = state.doc.lineAt(range.to)
	const before = state.sliceDoc(line.from, range.from)
	const after = state.sliceDoc(range.to, endLine.to)
	const above = line.number > 1 ? state.doc.line(line.number - 1).text : ''
	const below = endLine.number < state.doc.lines ? state.doc.line(endLine.number + 1).text : ''
	const lead = before.trim() ? '\n\n' : line.number > 1 && above.trim() ? '\n' : ''
	// The cursor ends on a blank line below the table (or at the text after it): typing on the table's last
	// line would add a column, and on the line right under it a row.
	const hasBelow = endLine.number < state.doc.lines
	const trail = after.trim() ? '\n\n' : below.trim() ? '\n' : hasBelow ? '' : '\n\n'
	const insert = `${lead}${markdown}${trail}`
	const cursor = range.from + insert.length + (!after.trim() && !below.trim() && hasBelow ? after.length + 1 : 0)
	view.dispatch({
		changes: { from: range.from, to: range.to, insert },
		selection: EditorSelection.cursor(cursor),
		effects,
		userEvent: 'input.paste',
		scrollIntoView: true
	})
}
