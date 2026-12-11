/*
	──────────────────────────────
	   Markdown tables and blocks
	──────────────────────────────
	"Turn into spreadsheet" and "Turn into Markdown table": a Markdown table in a note becomes an
	`oxidian-sheet` block holding its cells, and a block becomes a plain table of the values it shows.
	Pure; the commands in `sheet-blocks.ts` find the table or block and write the result.

	→ KEY: a table's cells go in as typed (`12` is a number, `**bold**` stays Markdown), the header row
	  bold and each column with its alignment, so the sheet looks like the table did.
	→ GOTCHA: back to a table, a cell gives what it SHOWS (formulas are lost, which is why the command
	  asks first), escaped so `|` and `$` stay text.
*/

import { formatCell } from './address'
import { toMarkdownTable, type ColumnAlignment, type MarkdownTable } from './clipboard'
import type { DisplayText, UsedRange } from './format'
import { emptySpreadsheet, type CellData, type CellStyle, type Spreadsheet } from './model'
import { sortedSheets } from './tabs'

/** A Markdown table's cells as a one-sheet spreadsheet: the header row bold, each column aligned as the table was. */
export function tableToSpreadsheet(table: MarkdownTable): Spreadsheet {
	const spreadsheet = emptySpreadsheet()
	const sheetId = spreadsheet.sheets[0].sheet
	const cells: CellData[] = []
	table.rows.forEach((row, r) => {
		row.forEach((text, c) => {
			const style: CellStyle = {}
			if (r === 0) style.bold = true
			const align = table.align[c]
			if (align) style.align = align
			const input = text.trim()
			if (!input && !Object.keys(style).length) return
			const cell: CellData = { sheet: sheetId, cell: formatCell({ row: r, col: c }) }
			if (input) cell.input = input
			if (Object.keys(style).length) cell.style = style
			cells.push(cell)
		})
	})
	return { ...spreadsheet, cells }
}

/**
 * A spreadsheet's values as Markdown: each sheet's used area as a table, its first row the header, each
 * column aligned as its header cell is. With several sheets, each table follows a bold line with its
 * name; empty sheets are left out. A spreadsheet with nothing in it gives a one-cell table.
 * @param display - the text a cell shows
 * @param usedRange - each sheet's area holding values
 * @param alignOf - a cell's alignment, when it has one of its own
 */
export function spreadsheetToMarkdown(spreadsheet: Spreadsheet, display: DisplayText, usedRange: UsedRange, alignOf: (sheetId: string, row: number, col: number) => ColumnAlignment = () => undefined): string {
	const sheets = sortedSheets(spreadsheet)
	const tables: { name: string; table: string }[] = []
	for (const sheet of sheets) {
		const range = usedRange(sheet.sheet)
		if (!range) continue
		const rows: string[][] = []
		for (let row = range.start.row; row <= range.end.row; row++) {
			const line: string[] = []
			for (let col = range.start.col; col <= range.end.col; col++) line.push(display(sheet.sheet, row, col))
			rows.push(line)
		}
		const align: ColumnAlignment[] = []
		for (let col = range.start.col; col <= range.end.col; col++) align.push(alignOf(sheet.sheet, range.start.row, col))
		tables.push({ name: sheet.name, table: toMarkdownTable(rows, align) })
	}
	if (!tables.length) return toMarkdownTable([['']])
	if (tables.length === 1) return tables[0].table
	return tables.map(({ name, table }) => `**${name.replace(/[\\`*_[\]#<>|]/g, (ch) => `\\${ch}`)}**\n\n${table}`).join('\n\n')
}
