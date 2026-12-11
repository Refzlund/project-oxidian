/*
	──────────────────────────────
	   Files ↔ spreadsheets
	──────────────────────────────
	The pure half of importing and exporting (no Obsidian): CSV, TSV and `.xlsx` files in, a
	spreadsheet note's text out; a spreadsheet out as CSV or `.xlsx`. `import-export.ts` is the
	Obsidian half (menus, commands, files, notices).

	→ KEY: a CSV cell is stored as the text it holds, read the way typing is (`parseLiteral`):
	  `12` is a number, `2026-12-10` a date, `12%` a percent. Text that would start a formula
	  (`=…`, `$name =…`) or begins with `'` gets a leading `'`, so a file can't plant a formula.
	→ KEY: CSV export writes values as the cells show them, in the device's language (dates as
	  dates, `12%` as `12%`), with `;` between fields where the language writes decimals with a
	  comma, as spreadsheet apps in that language expect. Raw export writes the plain values:
	  `.` decimals, no grouping, dates as their serial numbers, always `,`.
	→ KEY: an exported CSV starts with a UTF-8 byte-order mark (Excel on Windows needs it to read
	  æ, ø, å), and shown text starting with `= + - @` gets a leading `'` against CSV injection.
*/

import { formatCell } from './address'
import { detectDelimiter, parseCsv, toCsv } from './csv'
import { effectiveFormat } from './display'
import { splitInput, unwrapEmphasis } from './engine/input'
import { parseLiteral } from './engine/literal'
import { withDecimalPoint } from './decimal-comma'
import { Workbook } from './engine/workbook'
import { newSheetNote, valuesSection, writeSheetNote } from './format'
import { emptySpreadsheet, isBusy, type CellData, type CellError, type CellValue, type Spreadsheet } from './model'
import { csvRaw } from '../math/export-form'
import { isRich } from '../math/value'
import { shownInCell } from '../math/value-text'
import { deviceLocale, formatCellValue, writesDecimalComma } from './number-format'
import { nameProblem } from './tabs'
import { textInput } from './xlsx-input'
import { importLimits, readXlsx, tooManyCells, type ImportResult } from './xlsx-read'
import type { CalculatedValues } from './xlsx-write'

/** The file extensions that import as spreadsheets. */
export const importableExtensions = ['csv', 'tsv', 'xlsx'] as const

/** Whether a file extension imports as a spreadsheet. */
export function isImportable(extension: string): boolean {
	return (importableExtensions as readonly string[]).includes(extension.toLowerCase())
}

/** What the import picker needs to know of a vault file. */
export interface VaultFileInfo {
	path: string
	extension: string
	stat: { mtime: number }
}

/** The vault's files that import as spreadsheets, newest first: the import picker's list. */
export function importCandidates<T extends VaultFileInfo>(files: readonly T[]): T[] {
	return files.filter((file) => isImportable(file.extension)).sort((a, b) => b.stat.mtime - a.stat.mtime || (a.path < b.path ? -1 : 1))
}

/**
 * Reads a file as a spreadsheet.
 *
 * @param extension - The file's extension (`csv`, `tsv` or `xlsx`, any case).
 * @param baseName - The file's name without its extension, for a CSV's one sheet.
 * @param locale - The device's language, which decides whether a tab-separated file's numbers use a decimal comma.
 * @throws Error for another extension, an `.xlsx` that isn't one, or a file past `importLimits`.
 */
export function importFile(extension: string, baseName: string, bytes: Uint8Array, locale: string = deviceLocale()): ImportResult {
	const kind = extension.toLowerCase()
	if (kind === 'xlsx') return readXlsx(bytes)
	if (kind !== 'csv' && kind !== 'tsv') throw new Error(`.${extension} files can’t be imported as spreadsheets; use .csv, .tsv or .xlsx.`)
	const { text, legacy } = decodeText(bytes)
	const result = readCsv(text, baseName, kind === 'tsv' ? '\t' : undefined, locale)
	if (legacy) result.report.unshift('The file isn’t UTF-8 text, so it was read as Windows-1252 (Western European), the encoding Excel uses on Windows. Check letters like æ, ø and å.')
	return result
}

/**
 * A text file's bytes as text: UTF-16 when it starts with that byte-order mark, UTF-8 when the bytes
 * are valid UTF-8, else Windows-1252, which is what Excel
 * writes CSV files in on a Western European Windows PC.
 *
 * → NOTE: Windows-1252 decodes any bytes at all, so it is only ever a guess; the import report says so.
 */
export function decodeText(bytes: Uint8Array): { text: string; legacy: boolean } {
	// A UTF-16 byte-order mark (Excel's "Unicode text"); the decoder drops the mark itself.
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), legacy: false }
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), legacy: false }
	try {
		return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), legacy: false }
	} catch (error) {
		// Invalid UTF-8 is a TypeError; anything else is a real problem.
		if (!(error instanceof TypeError)) throw error
		return { text: new TextDecoder('windows-1252').decode(bytes), legacy: true }
	}
}

/**
 * Reads delimited text as a one-sheet spreadsheet named after the file.
 *
 * Decimal commas: a file separated by `;` writes decimals with a comma (`1.234,5`, `1 234,5`; it's how
 * spreadsheet apps in such languages write CSV), so its numbers, percents and times are read that way.
 * A tab-separated file follows the device's language. A comma-separated file can't hold an unquoted
 * decimal comma and is read with `.` decimals.
 *
 * A first line `sep=X` (Excel's way of naming the separator, which one-column exports from here carry)
 * decides the separator and is not a row.
 *
 * @param delimiter - The field separator; absent: the `sep=` line's, else detected (`detectDelimiter`).
 * @param locale - The device's language, for tab-separated text.
 * @param maxCells - The most cells the file may bring in.
 * @throws Error when the file has more than `maxCells` cells.
 */
export function readCsv(text: string, baseName: string, delimiter?: string, locale: string = deviceLocale(), maxCells = importLimits.maxCells): ImportResult {
	const spreadsheet = emptySpreadsheet()
	const sheet = spreadsheet.sheets[0]
	const name = baseName.trim().slice(0, 100)
	if (name && !nameProblem(spreadsheet, sheet.sheet, name)) sheet.name = name

	let body = text.startsWith('\uFEFF') ? text.slice(1) : text
	const sepLine = sepLinePattern.exec(body)
	if (sepLine) body = body.slice(sepLine[0].length)
	const used = delimiter ?? sepLine?.[1] ?? detectDelimiter(body)
	const comma = used === ';' || (used === '\t' && writesDecimalComma(locale))
	let cells = 0
	parseCsv(body, used).forEach((row, r) => {
		row.forEach((field, c) => {
			const input = csvInput(comma ? withDecimalPoint(field) : field)
			if (!input) return
			if (++cells > maxCells) throw tooManyCells(maxCells)
			spreadsheet.cells.push({ sheet: sheet.sheet, cell: formatCell({ row: r, col: c }), input })
		})
	})
	return { spreadsheet, report: [] }
}

/** Excel's separator line: `sep=;` (any one character) alone on the first line. */
const sepLinePattern = /^sep=([^\r\n])(?:\r\n|\n|\r|$)/i

/**
 * A CSV field as a cell input: typed as written, except that it can't be a formula (`=…` and named
 * cells get a leading `'`, and so does text with a `{{=…}}` in it), and text that would read as Markdown emphasis round a value (`_id_`,
 * `__init__`, `*note*`) stays that text, as the Excel import keeps it (a CSV holds no looks). A `'` this plugin's export put before text starting with `= + - @` (against
 * CSV injection) is taken off again, and the rest kept as that text.
 */
function csvInput(field: string): string {
	if (/^'[=+\-@\t\r]/.test(field)) return textInput(field.slice(1))
	if (field.startsWith("'") || splitInput(field).kind !== 'literal' || unwrapEmphasis(field).layers.length) return textInput(field)
	return field
}

/** How a CSV export writes values. */
export interface CsvOptions {
	/** Plain values (`.` decimals, no grouping, dates as serials, `,` between fields) instead of values as shown. */
	raw?: boolean
	/** The language values are shown in; default the device's. */
	locale?: string
}

/** What a CSV export writes for an answer still being worked out (as the xlsx export does). */
const notAvailable: CellError = { error: '#N/A' }

/**
 * One sheet as CSV: its used area from A1, one record per row, after a UTF-8 byte-order mark. Shown
 * values that start with `= + - @`, a tab or a carriage return get a leading `'`, so a spreadsheet app
 * opening the file can't run them as formulas; raw values are written exactly. A one-column sheet
 * written with `;` starts with a `sep=;` line.
 *
 * @param values - The spreadsheet's calculated values.
 */
export function sheetToCsv(spreadsheet: Spreadsheet, sheetId: string, values: CalculatedValues & Pick<Workbook, 'usedRange'>, options: CsvOptions = {}): string {
	const range = values.usedRange(sheetId)
	if (!range) return ''
	const locale = options.locale ?? deviceLocale()
	const comma = writesDecimalComma(locale)
	const cells = new Map(spreadsheet.cells.filter((cell) => cell.sheet === sheetId).map((cell) => [cell.cell, cell]))
	const cellOf = (row: number, col: number): CellData | undefined => cells.get(formatCell({ row, col }))
	const shown = (row: number, col: number) => {
		// An answer still being worked out has no value yet: `#N/A`, as the xlsx export writes it.
		const value = isBusy(values.value(sheetId, row, col)) ? notAvailable : values.value(sheetId, row, col)
		if (options.raw) return isRich(value) ? csvRaw(value) : formatCellValue(value, undefined, 'en-US')
		const text = shownInCell(value, effectiveFormat(cellOf(row, col), cellOf), locale).text
		// Text a spreadsheet app would run as a formula on opening gets a leading ' (OWASP's advice on CSV injection).
		return runsAsFormula(text, value, comma) ? `'${text}` : text
	}

	const rows: string[][] = []
	for (let row = range.start.row; row <= range.end.row; row++) {
		const record: string[] = []
		for (let col = range.start.col; col <= range.end.col; col++) record.push(shown(row, col))
		rows.push(record)
	}
	const delimiter = !options.raw && comma ? ';' : ','
	// One column holds no separator to detect, and its values hold commas (`1,5`, `Hej, verden`), so it
	// says which one it is with Excel's `sep=` line. Only then: Excel may show that line as a row when
	// the file also has a byte-order mark, and wider sheets are detected from their own `;`s.
	const sep = delimiter === ';' && range.start.col === range.end.col ? 'sep=;\r\n' : ''
	// A byte-order mark, so Excel on Windows reads the file as UTF-8 rather than its legacy encoding.
	return `\uFEFF${sep}${toCsv(rows, delimiter)}`
}

/**
 * Whether a cell's shown text would run as a formula in a spreadsheet app opening the CSV: it starts
 * with `= + - @`, a tab or a carriage return. Text always counts (a text `-5` must come back as text). A
 * number, date or other value counts too (a custom format can show 5 as `=1+1`), unless what it shows
 * reads back as a number (`-5`, `-1.234,50`, `-12%`), whose sign is its own.
 *
 * @param comma - Whether the file writes decimals with a comma (it is then read back that way).
 */
function runsAsFormula(text: string, value: CellValue, comma: boolean): boolean {
	if (!/^[=+\-@\t\r]/.test(text)) return false
	if (typeof value === 'string') return true
	return typeof parseLiteral(comma ? withDecimalPoint(text) : text).value !== 'number'
}

/**
 * The text of a new spreadsheet note holding a spreadsheet: the flag, its block, and its values
 * section, calculated here (with no outside notes or variables to read).
 */
export function sheetNoteText(spreadsheet: Spreadsheet): string {
	const workbook = new Workbook(spreadsheet)
	const byAddress = new Map(spreadsheet.cells.map((cell) => [`${cell.sheet}!${cell.cell}`, cell]))
	const cellOf = (sheetId: string) => (row: number, col: number) => byAddress.get(`${sheetId}!${formatCell({ row, col })}`)
	const section = valuesSection(
		spreadsheet,
		(sheetId, row, col) => shownInCell(workbook.value(sheetId, row, col), effectiveFormat(cellOf(sheetId)(row, col), cellOf(sheetId))).text,
		(sheetId) => workbook.usedRange(sheetId)
	)
	return writeSheetNote(newSheetNote(), spreadsheet, section)
}
