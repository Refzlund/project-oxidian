/*
	──────────────────────────────
	        Cell addresses
	──────────────────────────────
	A1-style addresses, shared by the formula engine, the file format, the grid, charts and
	`{{Note:A1}}` references. Rows and columns are 0-based inside the code; A1 text is 1-based.

	→ KEY: every place that reads or writes "B3", "$A$1", "A:A", "2:2" or "'Sheet 2'!A1" goes
	  through this module, so the rules for what counts as a cell exist once.
	→ GOTCHA: a `$name` shaped like a cell (1–3 letters, then a row number) is the cell in a spreadsheet
	  and the variable in a note, which has no cells (rule 14 of "One maths language"). A named cell
	  still can't take such a name.
*/

/** The largest row and column the grid allows, as in Google Sheets' limits for one sheet. */
export const maxRows = 1_048_576
export const maxCols = 18_278

/** One cell's position, 0-based. */
export interface CellPosition {
	/** Row index, 0 = row 1. */
	row: number
	/** Column index, 0 = column A. */
	col: number
}

/** A cell reference as written in a formula: a position plus which parts are fixed with `$`. */
export interface CellReference extends CellPosition {
	/** `$A1`: the column doesn't shift when the formula is copied. */
	absCol: boolean
	/** `A$1`: the row doesn't shift when the formula is copied. */
	absRow: boolean
}

/**
 * A rectangle of cells, inclusive at both ends and always normalised (start ≤ end).
 * A whole column (`A:A`) runs to `maxRows - 1`; a whole row (`2:2`) runs to `maxCols - 1`.
 */
export interface CellRange {
	start: CellPosition
	end: CellPosition
}

/** Column index → letters: 0 → "A", 25 → "Z", 26 → "AA". */
export function columnName(col: number): string {
	let name = ''
	let n = col + 1
	while (n > 0) {
		const rem = (n - 1) % 26
		name = String.fromCharCode(65 + rem) + name
		n = Math.floor((n - 1) / 26)
	}
	return name
}

/** Letters → column index ("a" and "A" both give 0). Null for anything that isn't 1–3 letters in range. */
export function columnIndex(letters: string): number | null {
	if (!/^[A-Za-z]{1,3}$/.test(letters)) return null
	let n = 0
	for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
	return n - 1 < maxCols ? n - 1 : null
}

const cellPattern = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]{0,6})$/

/** `B3`, `$B$3`, `b3` → a reference. Null when the text isn't one cell in range. */
export function parseCell(text: string): CellReference | null {
	const m = cellPattern.exec(text.trim())
	if (!m) return null
	const col = columnIndex(m[2])
	const row = Number(m[4]) - 1
	if (col === null || row >= maxRows) return null
	return { row, col, absCol: m[1] === '$', absRow: m[3] === '$' }
}

/** A position (or reference) → `B3` (or `$B$3`). */
export function formatCell(cell: CellPosition | CellReference): string {
	const ref = cell as Partial<CellReference>
	return `${ref.absCol ? '$' : ''}${columnName(cell.col)}${ref.absRow ? '$' : ''}${cell.row + 1}`
}

/** Normalises two corners into a range. */
export function rangeOf(a: CellPosition, b: CellPosition): CellRange {
	return {
		start: { row: Math.min(a.row, b.row), col: Math.min(a.col, b.col) },
		end: { row: Math.max(a.row, b.row), col: Math.max(a.col, b.col) }
	}
}

/**
 * `A1:C4`, `A1`, `A:C` (whole columns), `2:5` (whole rows) → a range. `$` signs are allowed and
 * ignored here (use the formula parser to keep them). Null for anything else.
 */
export function parseRange(text: string): CellRange | null {
	const parts = text.trim().split(':')
	if (parts.length === 1) {
		const cell = parseCell(parts[0])
		return cell ? rangeOf(cell, cell) : null
	}
	if (parts.length !== 2) return null
	const [a, b] = parts.map((p) => p.trim().replace(/\$/g, ''))
	const cellA = parseCell(a)
	const cellB = parseCell(b)
	if (cellA && cellB) return rangeOf(cellA, cellB)
	const colA = columnIndex(a)
	const colB = columnIndex(b)
	if (colA !== null && colB !== null) return rangeOf({ row: 0, col: colA }, { row: maxRows - 1, col: colB })
	if (/^[1-9][0-9]{0,6}$/.test(a) && /^[1-9][0-9]{0,6}$/.test(b)) {
		const rowA = Number(a) - 1
		const rowB = Number(b) - 1
		if (rowA >= maxRows || rowB >= maxRows) return null
		return rangeOf({ row: rowA, col: 0 }, { row: rowB, col: maxCols - 1 })
	}
	return null
}

/** A range → `A1:C4`, or `A1` for one cell. Whole rows and columns are written `A:C` / `2:5`. */
export function formatRange(range: CellRange): string {
	const wholeCols = range.start.row === 0 && range.end.row === maxRows - 1
	const wholeRows = range.start.col === 0 && range.end.col === maxCols - 1
	if (wholeCols && !wholeRows) return `${columnName(range.start.col)}:${columnName(range.end.col)}`
	if (wholeRows && !wholeCols) return `${range.start.row + 1}:${range.end.row + 1}`
	const start = formatCell(range.start)
	const end = formatCell(range.end)
	return start === end ? start : `${start}:${end}`
}

/** Whether a position is inside a range. */
export function inRange(range: CellRange, cell: CellPosition): boolean {
	return cell.row >= range.start.row && cell.row <= range.end.row && cell.col >= range.start.col && cell.col <= range.end.col
}

/** A sheet name as written before `!`: plain when it is letters, digits and `_` only, otherwise quoted (`'Sheet 2'`, with `'` doubled). */
export function quoteSheetName(name: string): string {
	return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && !parseCell(name) ? name : `'${name.replace(/'/g, "''")}'`
}

/** A reference into a spreadsheet, as written after `Note:` in `{{Note:…}}`: an optional sheet name and a range. */
export interface SheetRangeReference {
	/** The sheet's name, or undefined for the first sheet. */
	sheet?: string
	range: CellRange
	/** The text as written, for messages. */
	text: string
}

/**
 * `A6`, `A1:C4`, `$A$1`, `'Sheet 2'!A1`, `Data!B2:B9` → a reference. Null when the text isn't shaped
 * like cells (so `{{Note:Property}}` keeps meaning a property).
 */
export function parseSheetRangeReference(text: string): SheetRangeReference | null {
	const trimmed = text.trim()
	let sheet: string | undefined
	let rest = trimmed
	const quoted = /^'((?:[^']|'')+)'!(.+)$/.exec(trimmed)
	const plain = /^([\p{L}_][\p{L}\p{N}_ ]*)!(.+)$/u.exec(trimmed)
	if (quoted) {
		sheet = quoted[1].replace(/''/g, "'")
		rest = quoted[2]
	} else if (plain) {
		sheet = plain[1].trim()
		rest = plain[2]
	}
	const range = parseRange(rest)
	if (!range) return null
	return sheet === undefined ? { range, text: trimmed } : { sheet, range, text: trimmed }
}

/** Whether a name (without any `$`) reads as a cell (`Q1`), so a spreadsheet's named cell can't take it. */
export const isCellShaped = (name: string) => parseCell(name) !== null
