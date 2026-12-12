/*
	──────────────────────────────
	   Pasting spreadsheet cells into a note
	──────────────────────────────
	Cells copied from a spreadsheet paste as a Markdown table that looks as they did (`spreadsheet-table.ts`
	reads them; their looks become marks and rules). Anything else pasted, and a paste where marks can't be
	written (a table cell's own editor, text styles turned off, inside code), is left to Obsidian.

	→ The table is one edit with its rules (`defineRules`, written into the section by `syncSection`), so
	  one undo takes it all back.
	→ It goes on lines of its own: a Markdown table must start a block, and a line right under it would be
	  read as one more row, so blank lines are added around it where the text next to it needs them.
*/
import type { EditorView } from '@codemirror/view'
import { EditorSelection } from '@codemirror/state'
import type { Editor } from 'obsidian'
import type OxidianPlugin from '../../main'
import { StyleWriter } from './format-section'
import { lineKinds } from './marks'
import { docLines } from './section-state'
import type { HtmlParser } from '../sheets/clipboard'
import { isSpreadsheetHtml, readSpreadsheetTable, styledTableMarkdown } from './spreadsheet-table'

/** Turns pasted spreadsheet cells into a styled table, while `enabled()` (Oxidian's text styles on). */
export function registerTablePaste(plugin: OxidianPlugin, enabled: () => boolean) {
	plugin.registerEvent(
		plugin.app.workspace.on('editor-paste', (event: ClipboardEvent, editor: Editor) => {
			if (event.defaultPrevented || !enabled()) return
			const view = (editor as unknown as { cm?: EditorView }).cm
			const html = event.clipboardData?.getData('text/html')
			if (!view || !html || !isSpreadsheetHtml(html)) return
			if (pasteTable(view, html)) event.preventDefault()
		})
	)
}

/**
 * Replaces the selection with the spreadsheet table in `html`, its looks as marks with rules.
 * @param parser - What parses the HTML; the global `DOMParser` by default.
 * @returns Whether it did (false: the paste is left to Obsidian).
 */
export function pasteTable(view: EditorView, html: string, parser?: HtmlParser): boolean {
	const writer = new StyleWriter(view)
	// (Only a whole note can hold the rules; a Live Preview table cell's editor is left to Obsidian.)
	if (!writer.marks || writer.host !== view) return false
	const { state } = view
	const range = state.selection.main
	const line = state.doc.lineAt(range.from)
	if (lineKinds(docLines(state.doc))[line.number - 1] !== 'text') return false
	const table = readSpreadsheetTable(html, parser)
	if (!table?.rows.length) return false

	const markdown = styledTableMarkdown(table, (style) => writer.markersFor(style))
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
		effects: writer.effects(),
		userEvent: 'input.paste',
		scrollIntoView: true
	})
	writer.finish()
	return true
}
