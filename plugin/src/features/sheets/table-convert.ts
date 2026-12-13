/*
	──────────────────────────────
	   Markdown tables and blocks
	──────────────────────────────
	"Turn into spreadsheet" and "Turn into Markdown table": a Markdown table in a note becomes an
	`oxidian-sheet` block holding its cells, and a block becomes a table of the values it shows. Pure; the
	commands in `sheet-blocks.ts` find the table or block and write the result.

	→ KEY: a table's cells go in as typed (`12` is a number, `**bold**` stays Markdown), the header row
	  bold and each column with its alignment, so the sheet looks like the table did.
	→ KEY: a table cell's look is a mark round its content (`| <o-3>1234.5</o-3> |`) whose rule sits in the
	  note's formatting section (`formatting/cell-look.ts`). It maps onto the sheet cell's style one part
	  for one part, and back: fill, borders (line and colour), alignment, vertical alignment, the number
	  format (an Excel code, the sheet's `custom` format), merges, text colour and underline. Colour names
	  are the same in both (a theme name or `#hex`, maybe `/NN`). The rules are read and written with the
	  formatting module's own reader and writer (`readCell`, `MarkAllocator`, `sectionEdit`), never by hand.
	→ GOTCHA: back to a table, a cell gives what it SHOWS (formulas are lost, which is why the command
	  asks first), escaped so `|` and `$` stay text. A cell with a number format of its own goes back as
	  what was typed (`50%`, `1.50`) with the code in its rule, a formula's date or time as ISO text
	  (`2026-01-05`), which reads back as the same value whatever the locale shows (`numberOf`). Coming
	  in, a code a built-in format writes (`mm-dd-yy`) becomes that format again (`readFormatCode`).
	→ GOTCHA: a merge is taken into the sheet only when it covers empty cells (`mergesKeepingText`).
	→ KEY: comments stay on their cells both ways (whatever the text-styles setting: anchors need no rule). A
	  table cell's comment anchors (`<oc-…>`, around all of it or some of its words) become the sheet cell's
	  `comments` (`[{thread}]`); a sheet cell's comments become anchors around all of the table cell. So a
	  comment on some words comes back on the whole cell.
	→ NOTE: what can't make the trip:
	  - table → sheet: a mark round PART of a cell's text (its colour or underline covers the words, a
	    cell has one style), a font or size, and a double underline (the sheet has one kind).
	  - table → sheet: a merge over text, overlapping another, or spanning the header and the body.
	  - sheet → table: wrap, a formula (its value goes) and a number format a rule can't hold (a code
	    with `-->` or a line break). Bold, italic and strikethrough set as a cell style come back as
	    Markdown in the cell's input, not as its style, and aren't written on the header row (a table
	    shows it bold, and the import makes it bold). A custom code a built-in format also writes comes
	    back as that format. With Oxidian's text styles off, only the values, their Markdown emphasis
	    and each column's alignment (its header cell's) go.
*/

import { formatCell, parseCell, type CellRange } from './address'
import type { MarkdownTable } from './clipboard'
import { cellMap, mergeCells, mergesOf, overlaps } from './edit'
import type { Workbook } from './engine/workbook'
import { displayText } from './note-values'
import { emphasisOf } from './emphasis'
import { splitInput, unwrapEmphasis } from './engine/input'
import { dateParts, timeParts } from './engine/dates'
import type { UsedRange } from './format'
import { formatCodeShows } from './format-code'
import { emptySpreadsheet, type BorderSide, type CellData, type CellStyle, type CellValue, type NumberFormat, type Spreadsheet } from './model'
import { sortedSheets } from './tabs'
import { numberFormatCode, readFormatCode } from './xlsx-styles'
import { borderSides, writableCode, type CellLook } from '../formatting/cell-look'
import type { TextStyle } from '../formatting/extended'
import { isThreadId } from '../formatting/mark-tags'
import { findMarkSpans, findSection, MarkAllocator, rulesText, sectionEdit, stringLines, styleText, usedMarkIds, withoutMarkTags } from '../formatting/marks'
import { checkedStyle, styledTableMarkdown, withColumnAlignment, type StyledTable, type TableCell } from '../formatting/spreadsheet-table'
import { readCell } from '../formatting/table-style'
import { isRich } from '../math/value'

/** A mark number's look, from the note's formatting section. */
export type StyleOf = (id: number) => TextStyle | undefined

/** A mark's opening and closing tags for a look (`MarkAllocator.markersFor`, which also records its rule). */
export type MarkersFor = (style: TextStyle) => [string, string]

/*
	──────────────────────────────
	      Table into spreadsheet
	──────────────────────────────
*/

/**
 * A Markdown table's cells as a one-sheet spreadsheet: the header row bold, each column aligned as the
 * table was, and each cell's look (its mark's rule) as the cell's style, number format and merge.
 *
 * @param styleOf - The note's rules, by mark number; without them marks are only taken off.
 */
export function tableToSpreadsheet(table: MarkdownTable, styleOf: StyleOf = () => undefined): Spreadsheet {
	const spreadsheet = emptySpreadsheet()
	const sheetId = spreadsheet.sheets[0].sheet
	const cells: CellData[] = []
	const merges: CellRange[] = []
	table.rows.forEach((row, r) => {
		row.forEach((text, c) => {
			const mark = readCell(text, styleOf).style
			const threads = cellThreads(text)
			const look = mark.cell ?? {}
			const style = sheetStyleOf(mark)
			if (r === 0) style.bold = true
			const align = look.align ?? table.align[c]
			if (align) style.align = align
			if (look.merge) merges.push({ start: { row: r, col: c }, end: { row: r + look.merge.rows - 1, col: c + look.merge.cols - 1 } })
			const input = withoutMarkTags(text).trim()
			// As the xlsx import reads a file's codes: a code a built-in format writes is that format, any
			// other `custom`, and General none (it shows a number as typed, as no format does).
			const format: NumberFormat | undefined = look.number ? readFormatCode(look.number) : undefined
			if (!input && !Object.keys(style).length && !format && !threads.length) return
			const cell: CellData = { sheet: sheetId, cell: formatCell({ row: r, col: c }) }
			if (input) cell.input = input
			if (Object.keys(style).length) cell.style = style
			if (format) cell.format = format
			if (threads.length) cell.comments = threads.map((thread) => ({ thread }))
			cells.push(cell)
		})
	})
	const filled = { ...spreadsheet, cells }
	const kept = mergesKeepingText(merges, table)
	return kept.length ? mergeCells(filled, sheetId, kept) : filled
}

/**
 * The merges a table can take without losing text, in the order they were written: a merge stays only when
 * every cell it covers is empty, it lies inside the table, it doesn't overlap one kept before it, and it
 * doesn't span the header row and the body (a sheet would merge across them; a table can't draw that).
 * A merge dropped leaves its cells as they are, text and all.
 *
 * → GOTCHA: `mergeCells` clears what covered cells hold, as Sheets does when merging by hand, so a merge
 *   over text in a note's table would silently delete it.
 */
function mergesKeepingText(merges: readonly CellRange[], table: MarkdownTable): CellRange[] {
	const kept: CellRange[] = []
	for (const merge of merges) {
		if (merge.end.row >= table.rows.length || merge.end.col >= (table.rows[0]?.length ?? 0)) continue
		if (merge.start.row === 0 && merge.end.row > 0) continue
		if (kept.some((other) => overlaps(other, merge))) continue
		let empty = true
		for (let row = merge.start.row; row <= merge.end.row; row++) {
			for (let col = merge.start.col; col <= merge.end.col; col++) {
				if ((row !== merge.start.row || col !== merge.start.col) && withoutMarkTags(table.rows[row][col] ?? '').trim()) empty = false
			}
		}
		if (empty) kept.push(merge)
	}
	return kept
}

/**
 * The threads commented on in a table cell's text: its comment anchors, whole-cell or on part of the text (a
 * sheet cell has whole-cell comments only, so a comment on some words lands on the cell). Each once, in order.
 */
function cellThreads(text: string): string[] {
	const threads = findMarkSpans(text, () => undefined, undefined, 'all').flatMap((span) => (span.thread === null ? [] : [span.thread]))
	return [...new Set(threads)]
}

/**
 * The threads a sheet cell's comments name (`CellData.comments`, `[{thread}]`), as a table cell's anchors.
 * Read defensively: the field is a newer device's and may hold anything.
 */
function commentThreads(data: CellData | undefined): string[] {
	const comments = data?.comments
	if (!Array.isArray(comments)) return []
	const threads = comments.flatMap((comment: unknown) => {
		const thread = (comment as { thread?: unknown } | null)?.thread
		return typeof thread === 'string' && isThreadId(thread) ? [thread] : []
	})
	return [...new Set(threads)]
}

/** The sheet style a mark's look gives (alignment apart: the column's counts too): text colour, underline, fill, borders, vertical alignment. */
function sheetStyleOf(mark: TextStyle): CellStyle {
	const style: CellStyle = {}
	if (mark.color) style.color = mark.color
	if (mark.underline) style.underline = true
	const look = mark.cell
	if (look?.fill) style.fill = look.fill
	if (look?.valign) style.valign = look.valign
	const border: NonNullable<CellStyle['border']> = {}
	for (const side of borderSides) {
		const b = look?.border?.[side]
		if (b) border[side] = b.color ? { style: b.line, color: b.color } : { style: b.line }
	}
	if (Object.keys(border).length) style.border = border
	return style
}

/*
	──────────────────────────────
	      Spreadsheet into table
	──────────────────────────────
*/

/** What writing a spreadsheet as tables reads of it. */
export interface SheetReading {
	/** Each sheet's area to write: its values, and cells holding only a look or a merge. */
	usedRange: UsedRange
	/** A cell's line, for its input, style and format. */
	cellOf(sheetId: string, row: number, col: number): CellData | undefined
	/** The text a cell shows (its value in its number format), without Markdown emphasis. */
	shown(sheetId: string, row: number, col: number): string
	/** A cell's calculated value. */
	value(sheetId: string, row: number, col: number): CellValue
	/** Its value is risky text read from another note, or passed on by a formula (`Workbook.readsOutsideText`). */
	outsideText(sheetId: string, row: number, col: number): boolean
}

/**
 * A spreadsheet's values as Markdown: each sheet's used area as a table, its first row the header, a
 * cell's Markdown emphasis round its value. With several sheets, each table follows a bold line with its
 * name; empty sheets are left out. A spreadsheet with nothing in it gives a one-cell table.
 *
 * @param markersFor - Hands out a mark for a cell's look (see the section note), the columns aligned as the
 *   formatting writer aligns them (`withColumnAlignment`). Absent (Oxidian's text styles off), no looks are
 *   written, a number goes as shown and each column is aligned as its header cell is.
 */
export function spreadsheetToMarkdown(spreadsheet: Spreadsheet, read: SheetReading, markersFor?: MarkersFor): string {
	const tables: { name: string; table: string }[] = []
	for (const sheet of sortedSheets(spreadsheet)) {
		const range = read.usedRange(sheet.sheet)
		if (!range) continue
		const styled = sheetAsTable(sheet.sheet, range, mergesOf(sheet), read, !!markersFor)
		tables.push({ name: sheet.name, table: styledTableMarkdown(styled, markersFor ?? (() => ['', ''])) })
	}
	if (!tables.length) return '|  |\n| --- |'
	if (tables.length === 1) return tables[0].table
	return tables.map(({ name, table }) => `**${name.replace(/[\\`*_[\]#<>|]/g, (ch) => `\\${ch}`)}**\n\n${table}`).join('\n\n')
}

/**
 * One sheet's used area as a styled table (see the section note).
 * @param looks - Whether looks are written (else every cell is plain, and numbers go as shown).
 */
function sheetAsTable(sheetId: string, range: CellRange, merges: readonly CellRange[], read: SheetReading, looks: boolean): StyledTable {
	const covered = new Set<string>()
	const spans = new Map<string, { cols: number; rows: number }>()
	for (const m of merges) {
		spans.set(formatCell(m.start), { cols: m.end.col - m.start.col + 1, rows: m.end.row - m.start.row + 1 })
		for (let row = m.start.row; row <= m.end.row; row++) for (let col = m.start.col; col <= m.end.col; col++) if (row !== m.start.row || col !== m.start.col) covered.add(formatCell({ row, col }))
	}
	const rows: TableCell[][] = []
	for (let row = range.start.row; row <= range.end.row; row++) {
		const line: TableCell[] = []
		for (let col = range.start.col; col <= range.end.col; col++) {
			const address = formatCell({ row, col })
			line.push(covered.has(address) ? { text: '' } : tableCellOf(sheetId, row, col, row === range.start.row, looks ? spans.get(address) : undefined, read, looks))
		}
		rows.push(line)
	}
	if (looks) {
		// The formatting writer's own rule for the alignment row and the cells' own alignment (it changes the cells).
		const table = withColumnAlignment(rows)
		for (const line of table.rows) for (const cell of line) if (cell.style) cell.style = checkedStyle(cell.style)
		return table
	}
	const align: StyledTable['align'] = []
	for (let col = range.start.col; col <= range.end.col; col++) align.push(read.cellOf(sheetId, range.start.row, col)?.style?.align)
	return { rows, align }
}

/**
 * One sheet cell as a table cell: its text, its emphasis, and (with `looks`) the look its mark carries,
 * alignment included (`withColumnAlignment` then keeps only what differs from its column).
 * @param header - The cell is in the table's header row (its cell-style bold isn't written).
 */
function tableCellOf(sheetId: string, row: number, col: number, header: boolean, merge: CellLook['merge'], read: SheetReading, looks: boolean): TableCell {
	const data = read.cellOf(sheetId, row, col)
	const style = data?.style ?? {}
	const emphasis = emphasisOf(data?.input)
	const shownText = read.shown(sheetId, row, col)
	const number = looks ? numberOf(data, read.value(sheetId, row, col), shownText) : null
	const shown = number?.text ?? shownText
	const cell: TableCell = { text: shown && emphasis.highlight ? `==${shown}==` : shown }
	if (read.outsideText(sheetId, row, col)) cell.asText = true
	const fromStyle = (key: 'bold' | 'italic' | 'strike') => !header && !!style[key]
	if (emphasis.bold || fromStyle('bold')) cell.bold = true
	if (emphasis.italic || fromStyle('italic')) cell.italic = true
	if (emphasis.strike || fromStyle('strike')) cell.strike = true
	// Comments need no rule, so they come along with text styles off too.
	const threads = commentThreads(data)
	if (threads.length) cell.anchors = threads
	if (!looks) return cell

	const look: CellLook = {}
	if (style.fill) look.fill = style.fill
	const border: NonNullable<CellLook['border']> = {}
	for (const side of borderSides) {
		const b: BorderSide | undefined = style.border?.[side]
		if (b) border[side] = b.color ? { line: b.style, color: b.color } : { line: b.style }
	}
	if (Object.keys(border).length) look.border = border
	if (style.align) look.align = style.align
	if (style.valign) look.valign = style.valign
	if (number?.code) look.number = number.code
	if (merge) look.merge = merge
	const mark: TextStyle = {}
	if (style.color) mark.color = style.color
	if (style.underline) mark.underline = 'underline'
	if (Object.keys(look).length) mark.cell = look
	if (Object.keys(mark).length) cell.style = mark
	return cell
}

/**
 * The text and code a cell with a number format of its own goes back with: the format's Excel code, and as
 * text what was typed (inside its emphasis: `50%`, `1.50`, `2026-01-05` stay as written). A formula's
 * number goes as its value (float noise rounded off), a date or time as ISO text, and a duration as shown
 * (`1:00`), each of which reads back as the same value; the note's reading view shows a plain number
 * through its code. A text cell keeps its code too, so its look survives. Null without a format of its
 * own, or with a code a rule can't hold.
 *
 * → GOTCHA: a date never goes as SHOWN: `1/5/2026` (an en-US locale's 5 January) reads back day first,
 *   as 1 May.
 *
 * @param shown - What the cell shows.
 */
function numberOf(data: CellData | undefined, cellValue: CellValue, shown: string): { text: string; code: string } | null {
	const code = numberFormatCode(data?.format)
	if (!code || !writableCode(code)) return null
	// A date a function answers (`=DATE(2026,1,5)`) is a date value, which goes as its serial does (rule 20).
	const value = isRich(cellValue) && cellValue.kind === 'date' ? cellValue.serial : cellValue
	if (typeof value !== 'number' || !Number.isFinite(value)) return { text: shown, code }
	// A typed number's value is what the workbook read from this same text (`readLiteral`), so it reads back the same.
	const typed = data?.input && splitInput(data.input).kind === 'literal' ? typedContent(data.input) : ''
	if (typed) return { text: typed, code }
	const shows = formatCodeShows(code)
	if (shows === 'date' || shows === 'time') return { text: isoDateTime(value, shows === 'time'), code }
	if (shows === 'elapsed') return { text: shown, code }
	// (`toPrecision(15)` drops float noise a spreadsheet never shows: 0.1 + 0.2 is 0.3.)
	return { text: String(Number(value.toPrecision(15))), code }
}

/**
 * A date serial number as ISO text `parseLiteral` reads back exactly, to the second: `2026-01-05`, with
 * ` 09:30:00` when it has a time of day, or `09:30:00` alone for a time on no day.
 * @param time - The code shows only a time (`h:mm:ss`), so a serial under one day goes as the time alone.
 */
function isoDateTime(serial: number, time: boolean): string {
	// Rounded to the second first, so 23:59:59.7 moves to the next day rather than to 00:00:00 of the same one.
	const rounded = Math.round(serial * 86_400) / 86_400
	const pad = (n: number, width = 2) => String(n).padStart(width, '0')
	const { hour, minute, second } = timeParts(rounded)
	const clock = `${pad(hour)}:${pad(minute)}:${pad(second)}`
	if (time && Math.floor(rounded) === 0) return clock
	const { year, month, day } = dateParts(rounded)
	const date = `${pad(year, 4)}-${pad(month)}-${pad(day)}`
	return rounded === Math.floor(rounded) ? date : `${date} ${clock}`
}

/** A typed input inside its Markdown emphasis (`**50%**` → `50%`). */
function typedContent(input: string): string {
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end).trim()
}

/*
	──────────────────────────────
	   Writing a table into a note
	──────────────────────────────
*/

/** An edit to a note's text. */
export interface NoteEdit {
	from: number
	to: number
	insert: string
}

/**
 * The edits that replace `[from, to)` of a note with a table, its marks' rules added to the note's formatting
 * section (made at the note's end when there is none) by the formatting module's writer. A look the note
 * already has a rule for reuses that mark. The table is written plain (no marks, no section) when marks are
 * off, and when a new section couldn't be found where it is written (the note ends inside an unclosed code
 * block). A note written with CRLF line ends gets them in what is inserted too.
 *
 * @param write - Writes the table, handing out marks through the `markersFor` it is given (none: plain).
 * @param marks - Whether Oxidian's text styles are on (`formatting/commands.ts` `marksOn`).
 * @returns The edits, in the note's own positions, in order.
 */
export function styledTableEdits(noteText: string, from: number, to: number, write: (markersFor: MarkersFor | undefined) => string, marks = true): NoteEdit[] {
	const crlf = noteText.includes('\r\n')
	const ends = (edits: NoteEdit[]) => (crlf ? edits.map((edit) => ({ ...edit, insert: edit.insert.replace(/\r?\n/g, '\r\n') })) : edits)
	const plain = () => ends([{ from, to, insert: write(undefined) }])
	if (!marks) return plain()

	const section = findSection(stringLines(noteText))
	const known = new Map([...(section?.rules ?? [])].map(([id, rule]) => [id, rule.style]))
	const allocator = new MarkAllocator(known, usedMarkIds(noteText))
	const table: NoteEdit = { from, to, insert: write((style) => allocator.markersFor(style)) }
	if (!allocator.created.size) return ends([table])

	const rules = rulesText(section)
	for (const [id, style] of allocator.created) rules.set(id, styleText(style))
	const rulesEdit = sectionEdit(section, noteText.length, noteText.slice(-2), rules)
	const edits = ends(rulesEdit ? [table, rulesEdit].sort((a, b) => a.from - b.from) : [table])
	const written = findSection(stringLines(applyEdits(noteText, edits)))
	return [...allocator.created.keys()].every((id) => written?.rules.has(id)) ? edits : plain()
}

/** A text with non-overlapping edits (in its own positions) made. */
export function applyEdits(text: string, edits: readonly NoteEdit[]): string {
	let out = text
	for (const edit of [...edits].sort((a, b) => b.from - a.from)) out = out.slice(0, edit.from) + edit.insert + out.slice(edit.to)
	return out
}

/** The rules of a note's formatting section, as `tableToSpreadsheet` reads a table's marks with. */
export function noteStyles(noteText: string): StyleOf {
	const rules = findSection(stringLines(noteText))?.rules
	return (id) => rules?.get(id)?.style
}

/**
 * What `spreadsheetToMarkdown` reads of a spreadsheet, from its cells and a workbook calculating them. A
 * sheet's area runs from A1 (as the workbook's does) over its values and on over cells that hold only a
 * look, a format, a comment or a merge, so a filled row under the data comes along.
 */
export function sheetReading(spreadsheet: Spreadsheet, workbook: Workbook): SheetReading {
	const maps = new Map(spreadsheet.sheets.map((s) => [s.sheet, cellMap(spreadsheet, s.sheet)]))
	const usedRange = (sheetId: string): CellRange | null => {
		let range = workbook.usedRange(sheetId)
		const grow = (row: number, col: number) => {
			const end = range ? { row: Math.max(range.end.row, row), col: Math.max(range.end.col, col) } : { row, col }
			range = { start: { row: 0, col: 0 }, end }
		}
		for (const cell of maps.get(sheetId)?.values() ?? []) {
			const at = parseCell(cell.cell)
			const commented = Array.isArray(cell.comments) && cell.comments.length > 0
			if (at && ((cell.style && Object.keys(cell.style).length) || cell.format || commented)) grow(at.row, at.col)
		}
		const sheet = spreadsheet.sheets.find((s) => s.sheet === sheetId)
		for (const merge of sheet ? mergesOf(sheet) : []) {
			grow(merge.start.row, merge.start.col)
			grow(merge.end.row, merge.end.col)
		}
		return range
	}
	return {
		usedRange,
		cellOf: (sheetId, row, col) => maps.get(sheetId)?.get(formatCell({ row, col })),
		shown: displayText(spreadsheet, workbook),
		value: (sheetId, row, col) => workbook.value(sheetId, row, col),
		outsideText: (sheetId, row, col) => workbook.readsOutsideText(sheetId, row, col)
	}
}

/**
 * "Turn into Markdown table"'s question, asked first since what the table can't hold is lost.
 * @param marks - Whether Oxidian's text styles are on (`formatting/commands.ts` `marksOn`): off, the cells'
 *   looks aren't written, so the question doesn't promise them.
 */
export function turnIntoTableQuestion(marks: boolean): { title: string; message: string; confirm: string } {
	const kept = marks
		? 'The table keeps the values the cells show now, and their fills, borders, alignment, number formats, merges, text colour and underline. Formulas, other sheets’ names and charts are lost'
		: 'The table keeps the values the cells show now, their bold, italic and strikethrough, and each column’s alignment. With Oxidian’s text styles off, fills, borders, number formats, merges, text colour and underline are lost, as are formulas, other sheets’ names and charts'
	return { title: 'Turn into Markdown table', message: `${kept} (undo brings the spreadsheet back).`, confirm: 'Turn into table' }
}
