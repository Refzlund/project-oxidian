import type { Editor, Menu } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { ChartBlock } from './chart-block'
import { chartBlock, chartLanguage } from './block-source'
import { defaultChart } from './definition'
import { chartFromTableEdit, findTables, tableAtLine } from './markdown-table'

/**
 * Charts in notes (part of the Spreadsheet feature, so on only while spreadsheets are): `oxidian-chart`
 * blocks drawn as interactive charts, **Insert chart**, and **Chart from this table** on a Markdown table.
 * @param service - the Variables feature's service: values for expressions in a chart, and sheets' cells
 */
export function registerCharts(plugin: OxidianPlugin, service: VariablesService) {
	const enabled = () => plugin.settings.data.spreadsheets.enabled

	plugin.registerMarkdownCodeBlockProcessor(chartLanguage, (source, el, ctx) => {
		if (!enabled()) {
			el.createEl('pre').createEl('code', { text: source })
			return
		}
		ctx.addChild(new ChartBlock(plugin, service, el, source, ctx))
	})

	plugin.addCommand({
		id: 'insert-chart',
		name: 'Insert chart',
		icon: 'lucide-chart-column',
		editorCheckCallback: (checking, editor) => {
			if (!enabled()) return false
			if (!checking) insertChart(editor)
			return true
		}
	})
	plugin.addCommand({
		id: 'chart-from-table',
		name: 'Chart from this table',
		icon: 'lucide-chart-column',
		editorCheckCallback: (checking, editor) => {
			if (!enabled() || !tableUnderCursor(editor)) return false
			if (!checking) chartFromTable(editor)
			return true
		}
	})

	plugin.registerEvent(
		plugin.app.workspace.on('editor-menu', (menu: Menu, editor: Editor) => {
			if (!enabled()) return
			if (tableUnderCursor(editor)) {
				menu.addItem((item) => item.setTitle('Chart from this table').setIcon('lucide-chart-column').onClick(() => chartFromTable(editor)))
			}
			menu.addItem((item) => item.setTitle('Insert chart').setIcon('lucide-chart-column').onClick(() => insertChart(editor)))
		})
	)
}

/** Puts a new chart block at the cursor: on the cursor's line when it's empty, else after it, set apart by a blank line. */
function insertChart(editor: Editor) {
	const cursor = editor.getCursor()
	const line = editor.getLine(cursor.line)
	const before = line.trim() ? '\n\n' : ''
	editor.replaceRange(`${before}${chartBlock(defaultChart())}\n`, line.trim() ? { line: cursor.line, ch: line.length } : { line: cursor.line, ch: 0 })
}

/** The Markdown table the cursor is in, or `null`. */
function tableUnderCursor(editor: Editor) {
	return tableAtLine(findTables(editor.getValue()), editor.getCursor().line)
}

/** Gives the table under the cursor a block id if it has none, and puts a chart of it under it, in one edit (one undo). */
function chartFromTable(editor: Editor) {
	const text = editor.getValue()
	const table = tableAtLine(findTables(text), editor.getCursor().line)
	if (!table) return
	const { at, insert } = chartFromTableEdit(text, table)
	const position = editor.offsetToPos(at)
	editor.replaceRange(insert, position, position)
}
