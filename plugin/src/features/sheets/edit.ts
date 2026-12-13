/*
	──────────────────────────────
	        Editing cells
	──────────────────────────────
	Every change to a spreadsheet's cells as a function that returns a new spreadsheet, leaving the
	old one as it was: the undo history keeps whole snapshots, as drawings' History does.

	Rows and columns (`structure.ts`), the fill handle (`fill.ts`), cut and paste (`move.ts`), tabs
	(`tabs.ts`) and sorting (`sort.ts`) build on the helpers here.

	→ KEY: a cell line that ends up saying nothing (no input, style, format or other field) is
	  dropped, so clearing a cell leaves no empty line behind.
	→ NOTE: styling a whole row or column styles the cells in use only; the format has no per-row
	  or per-column styles. Callers clip such ranges (`clipToUsed`) before passing them here.
*/

import { formatCell, formatRange, inRange, parseCell, parseRange, rangeOf, type CellPosition, type CellRange } from './address'
import { unionComments, withoutEmptyComments, type BorderSide, type CellComment, type CellData, type CellStyle, type NumberFormat, type SheetData, type Spreadsheet } from './model'
import { bareEqualsAsText, keptAsText, unwrapEmphasis } from './engine/input'
import { keepingEmphasis } from './emphasis'

/** The sheet with an id. Throws when there is none: an edit for a missing sheet is a bug in the caller. */
export function sheetById(spreadsheet: Spreadsheet, sheetId: string): SheetData {
	const sheet = spreadsheet.sheets.find((s) => s.sheet === sheetId)
	if (!sheet) throw new Error(`No sheet with id ${sheetId}`)
	return sheet
}

/** The spreadsheet with one sheet's line replaced by what `change` makes of it. */
export function updateSheet(spreadsheet: Spreadsheet, sheetId: string, change: (sheet: SheetData) => SheetData): Spreadsheet {
	return { ...spreadsheet, sheets: spreadsheet.sheets.map((sheet) => (sheet.sheet === sheetId ? change(sheet) : sheet)) }
}

/** Whether a cell line says anything beyond its address. */
export function hasContent(cell: CellData): boolean {
	for (const [key, value] of Object.entries(cell)) {
		if (key === 'sheet' || key === 'cell' || value === undefined) continue
		if (key === 'input' && value === '') continue
		if ((key === 'style' || key === 'format') && typeof value === 'object' && value !== null && !Object.keys(value).length) continue
		if (key === 'comments' && Array.isArray(value) && !value.length) continue
		return true
	}
	return false
}

/** One sheet's cell lines, by A1 address. */
export function cellMap(spreadsheet: Spreadsheet, sheetId: string): Map<string, CellData> {
	const map = new Map<string, CellData>()
	for (const cell of spreadsheet.cells) if (cell.sheet === sheetId) map.set(cell.cell, cell)
	return map
}

/** How far each sheet's cell lines reach, per spreadsheet object (spreadsheets are immutable values). */
const extents = new WeakMap<Spreadsheet, Map<string, Readonly<{ rows: number; cols: number }>>>()

/**
 * How far a sheet's cell lines reach, styled cells without input included (a fill out at Z200 counts):
 * one past the last row and column. Worked out once per spreadsheet object: the grid asks several times
 * per key, and parsing every address of a 100,000-cell sheet takes about 15 ms.
 */
export function linesExtent(spreadsheet: Spreadsheet, sheetId: string): Readonly<{ rows: number; cols: number }> {
	let sheets = extents.get(spreadsheet)
	if (!sheets) extents.set(spreadsheet, (sheets = new Map()))
	const known = sheets.get(sheetId)
	if (known) return known

	let rows = 0
	let cols = 0
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheetId) continue
		const at = parseCell(cell.cell)
		if (!at) continue
		rows = Math.max(rows, at.row + 1)
		cols = Math.max(cols, at.col + 1)
	}
	const extent = Object.freeze({ rows, cols })
	sheets.set(sheetId, extent)
	return extent
}

/** The cell line at a position, if there is one. */
export function cellAt(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition): CellData | undefined {
	const address = formatCell(at)
	return spreadsheet.cells.find((cell) => cell.sheet === sheetId && cell.cell === address)
}

/**
 * Changes cells at some positions of one sheet. `change` gets each position's cell line (or undefined)
 * and returns the new line, undefined to remove it, or the same object to leave it. Each position is
 * changed once, however often it is listed.
 */
export function updateCells(
	spreadsheet: Spreadsheet,
	sheetId: string,
	positions: Iterable<CellPosition>,
	change: (cell: CellData | undefined, at: CellPosition) => CellData | undefined
): Spreadsheet {
	const map = cellMap(spreadsheet, sheetId)
	const done = new Set<string>()
	let changed = false
	for (const at of positions) {
		const address = formatCell(at)
		if (done.has(address)) continue
		done.add(address)
		const before = map.get(address)
		const after = change(before, at)
		if (after === before) continue
		changed = true
		const kept = after && withoutEmptyComments(after)
		if (kept && hasContent(kept)) map.set(address, { ...kept, sheet: sheetId, cell: address })
		else map.delete(address)
	}
	if (!changed) return spreadsheet
	return replaceSheetCells(spreadsheet, sheetId, map.values())
}

/** The spreadsheet with all of one sheet's cell lines replaced. */
export function replaceSheetCells(spreadsheet: Spreadsheet, sheetId: string, cells: Iterable<CellData>): Spreadsheet {
	return { ...spreadsheet, cells: [...spreadsheet.cells.filter((cell) => cell.sheet !== sheetId), ...cells] }
}

/** Every position in some ranges, row by row. */
export function* positionsIn(ranges: readonly CellRange[]): Generator<CellPosition> {
	for (const range of ranges) {
		for (let row = range.start.row; row <= range.end.row; row++) {
			for (let col = range.start.col; col <= range.end.col; col++) yield { row, col }
		}
	}
}

/**
 * Ranges reaching past the area in use (whole rows and columns, or a drag past the data) cut down to
 * it, so styling column C doesn't write a million lines. A range inside the area stays as it is.
 *
 * @param used - The sheet's area in use; null when it is empty (ranges then keep their first cell).
 * @param limit - The grid's own size; ranges never reach past it.
 */
export function clipToUsed(ranges: readonly CellRange[], used: CellRange | null, limit: { rows: number; cols: number }): CellRange[] {
	return ranges.map((range) => {
		const wholeRows = range.start.col === 0 && range.end.col >= limit.cols - 1
		const wholeCols = range.start.row === 0 && range.end.row >= limit.rows - 1
		const lastRow = wholeCols ? Math.max(range.start.row, used?.end.row ?? range.start.row) : Math.min(range.end.row, limit.rows - 1)
		const lastCol = wholeRows ? Math.max(range.start.col, used?.end.col ?? range.start.col) : Math.min(range.end.col, limit.cols - 1)
		return { start: range.start, end: { row: lastRow, col: lastCol } }
	})
}

/**
 * Typed inputs for some cells; an undefined or empty input clears what was typed and keeps the cell's style.
 * An entry's `plain` says whether its input is a PDF's words (`CellData.plain`); absent, the cell keeps its
 * own mark while its input stays kept as text (`withInput`).
 */
export function setInputs(
	spreadsheet: Spreadsheet,
	sheetId: string,
	entries: readonly { row: number; col: number; input: string | undefined; plain?: boolean }[]
): Spreadsheet {
	const byCell = new Map(entries.map((e) => [formatCell(e), e]))
	return updateCells(spreadsheet, sheetId, entries, (cell, at) => {
		const { input, plain } = byCell.get(formatCell(at))!
		if ((cell?.input ?? '') === (input ?? '') && (plain === undefined || plain === (cell?.plain === true))) return cell
		return withInput(cell ?? { sheet: sheetId, cell: formatCell(at) }, input, plain)
	})
}

/**
 * A cell with a new input (none when undefined or empty), its other fields kept. A quote cell's `source`
 * (`pdf-parts.ts`) is where its words came from, so other words drop it, as clearing the contents does; the
 * same words keep it. Every write of a new input goes through here, typed or pasted, so no path leaves an old
 * quote's source on new words.
 *
 * → KEY: the PDF mark (`CellData.plain`) is what `plain` says when it is given (a paste knows whether its
 *   words are a PDF's). Absent, the cell keeps its mark while its input stays kept as text by `'`: words
 *   edited in place (a typo put right) are still mostly the PDF's, and a `<img>` among them stays text. Input
 *   that isn't kept as text drops it, and so does clearing the cell.
 * @param plain - whether the new input is a PDF's words; absent, as the cell was while it stays kept as text
 */
function withInput(cell: CellData, input: string | undefined, plain?: boolean): CellData {
	const next: CellData = { ...cell }
	if ((cell.input ?? '') !== (input ?? '')) delete next.source
	if (input === undefined || input === '') delete next.input
	else next.input = input
	if (next.input !== undefined && (plain ?? (cell.plain === true && keptAsText(next.input)))) next.plain = true
	else delete next.plain
	return next
}

/** One cell's typed input. */
export function setInput(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, input: string | undefined): Spreadsheet {
	return setInputs(spreadsheet, sheetId, [{ row: at.row, col: at.col, input }])
}

/**
 * Style fields set on every cell of some ranges. A field given as undefined is removed (back to the
 * default); fields not named stay as they are.
 */
export function setStyle(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[], patch: Partial<CellStyle>): Spreadsheet {
	return updateCells(spreadsheet, sheetId, positionsIn(ranges), (cell, at) => {
		const style: CellStyle = { ...(cell?.style ?? {}) }
		for (const [key, value] of Object.entries(patch)) {
			if (value === undefined || value === false) delete style[key]
			else style[key] = value
		}
		return withStyle(cell ?? { sheet: sheetId, cell: formatCell(at) }, style)
	})
}

/** Where the border picker puts borders on a range (`none` takes them all away). */
export type BorderChoice = 'all' | 'outer' | 'inner' | 'top' | 'right' | 'bottom' | 'left' | 'none'

/**
 * Borders on some ranges, as Sheets' border menu sets them: `all` (every cell side), `outer` (round each
 * range), `inner`, a single side (`top`…) of each range, or `none` (removes every border in the ranges).
 * Each border is drawn with `side`'s line and colour (a thin line in the text colour when not given).
 */
export function setBorders(
	spreadsheet: Spreadsheet,
	sheetId: string,
	ranges: readonly CellRange[],
	which: BorderChoice,
	side: BorderSide = { style: 'thin' }
): Spreadsheet {
	let out = spreadsheet
	for (const range of ranges) {
		out = updateCells(out, sheetId, positionsIn([range]), (cell, at) => {
			const border = { ...(cell?.style?.border ?? {}) }
			const edge = { top: at.row === range.start.row, bottom: at.row === range.end.row, left: at.col === range.start.col, right: at.col === range.end.col }
			const sides = ['top', 'right', 'bottom', 'left'] as const
			for (const name of sides) {
				const on =
					which === 'all' ||
					(which === 'outer' && edge[name]) ||
					(which === 'inner' && !edge[name]) ||
					(which === name && edge[name])
				if (which === 'none') delete border[name]
				else if (on) border[name] = { ...side }
			}
			const style: CellStyle = { ...(cell?.style ?? {}), border }
			if (!Object.keys(border).length) delete style.border
			return withStyle(cell ?? { sheet: sheetId, cell: formatCell(at) }, style)
		})
	}
	return out
}

/**
 * The borders already on some ranges' cells drawn with another line and colour (`side`), keeping which
 * sides have one: what picking a line, colour or opacity in the border picker does to the selection.
 * Cells without borders are left as they are (the spreadsheet itself when nothing changes, so there's
 * no empty undo step).
 */
export function restyleBorders(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[], side: BorderSide): Spreadsheet {
	return updateCells(spreadsheet, sheetId, positionsIn(ranges), (cell) => {
		const border = cell?.style?.border
		if (!cell || !border) return cell
		const names = (['top', 'right', 'bottom', 'left'] as const).filter((name) => border[name])
		const same = names.every((name) => border[name]!.style === side.style && border[name]!.color === side.color)
		if (same) return cell
		return withStyle(cell, { ...cell.style, border: Object.fromEntries(names.map((name) => [name, { ...side }])) })
	})
}

/** A number format on every cell of some ranges: a format, undefined (back to automatic), or a change of each cell's own. */
export function setFormat(
	spreadsheet: Spreadsheet,
	sheetId: string,
	ranges: readonly CellRange[],
	format: NumberFormat | undefined | ((current: NumberFormat | undefined, at: CellPosition) => NumberFormat | undefined)
): Spreadsheet {
	return updateCells(spreadsheet, sheetId, positionsIn(ranges), (cell, at) => {
		const next = typeof format === 'function' ? format(cell?.format, at) : format
		const base: CellData = { ...(cell ?? { sheet: sheetId, cell: formatCell(at) }) }
		if (next) base.format = next
		else delete base.format
		return base
	})
}

/** What `clearRanges` removes. */
export type ClearWhat = 'contents' | 'formats' | 'all'

/**
 * Clears the stored cells in some ranges: what was typed (Delete), the styles and formats, or both.
 * Comments stay through clearing contents or formats; clearing all removes them too, which leaves
 * their threads detached, unless `keepComments` (the fill handle dragged back, which clears cells it
 * never filled).
 */
export function clearRanges(
	spreadsheet: Spreadsheet,
	sheetId: string,
	ranges: readonly CellRange[],
	what: ClearWhat,
	options: { keepComments?: boolean } = {}
): Spreadsheet {
	let changed = false
	const cells: CellData[] = []
	for (const cell of spreadsheet.cells) {
		const at = cell.sheet === sheetId ? parseRange(cell.cell)?.start : undefined
		if (!at || !ranges.some((range) => inRange(range, at))) {
			cells.push(cell)
			continue
		}
		changed = true
		if (what === 'all') {
			if (options.keepComments && cell.comments?.length) cells.push({ sheet: cell.sheet, cell: cell.cell, comments: cell.comments })
			continue
		}
		const next: CellData = { ...cell }
		if (what === 'contents') {
			delete next.input
			// A quote cell's source goes with its words (`pdf-parts.ts`).
			delete next.source
			delete next.plain
		}
		else {
			delete next.style
			delete next.format
			// The look written as Markdown round the whole input (`**5**`) is formatting too: what's inside stays.
			if (next.input) {
				const unwrapped = unwrapEmphasis(next.input)
				if (unwrapped.layers.length) next.input = bareEqualsAsText(next.input.slice(unwrapped.start, unwrapped.end))
			}
		}
		if (hasContent(next)) cells.push(next)
	}
	return changed ? { ...spreadsheet, cells } : spreadsheet
}

/** The merged ranges of a sheet. Ones that don't parse are left out. */
export function mergesOf(sheet: SheetData): CellRange[] {
	return (sheet.merges ?? []).map((text) => parseRange(text)).filter((range): range is CellRange => range !== null)
}

/** Whether two ranges share a cell. */
export function overlaps(a: CellRange, b: CellRange): boolean {
	return a.start.row <= b.end.row && b.start.row <= a.end.row && a.start.col <= b.end.col && b.start.col <= a.end.col
}

/**
 * Merges each range of two or more cells into one. Merges the new ones overlap are undone, and, as in
 * Sheets, only the top-left cell keeps what was typed: the other cells' inputs are cleared. Their
 * comments move onto the top-left cell, which a merge's comments anchor to, as its style does.
 */
export function mergeCells(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[]): Spreadsheet {
	const wanted = ranges.filter((r) => r.start.row !== r.end.row || r.start.col !== r.end.col)
	if (!wanted.length) return spreadsheet
	const isTopLeft = (at: CellPosition) => wanted.some((r) => r.start.row === at.row && r.start.col === at.col)
	const lines = cellMap(spreadsheet, sheetId)
	const arriving = new Map<string, CellComment[]>()
	for (const range of wanted) {
		const moved = [...positionsIn([range])].filter((at) => !isTopLeft(at)).flatMap((at) => lines.get(formatCell(at))?.comments ?? [])
		if (moved.length) arriving.set(formatCell(range.start), [...(arriving.get(formatCell(range.start)) ?? []), ...moved])
	}

	const cleared = updateCells(spreadsheet, sheetId, positionsIn(wanted), (cell, at) => {
		if (isTopLeft(at)) {
			const comments = arriving.get(formatCell(at))
			return comments ? { ...(cell ?? { sheet: sheetId, cell: formatCell(at) }), comments: unionComments(cell?.comments, comments) } : cell
		}
		if (!cell?.input && !cell?.comments) return cell
		const next = { ...cell }
		delete next.input
		delete next.comments
		return next
	})
	return updateSheet(cleared, sheetId, (sheet) => {
		const kept = mergesOf(sheet).filter((m) => !wanted.some((r) => overlaps(m, r)))
		return withMerges(sheet, [...kept, ...wanted])
	})
}

/** Undoes every merge that overlaps the ranges. */
export function unmergeCells(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[]): Spreadsheet {
	return updateSheet(spreadsheet, sheetId, (sheet) => withMerges(sheet, mergesOf(sheet).filter((m) => !ranges.some((r) => overlaps(m, r)))))
}

/** A sheet line with its merges replaced (the key dropped when there are none). */
export function withMerges(sheet: SheetData, merges: readonly CellRange[]): SheetData {
	const next = { ...sheet }
	if (merges.length) next.merges = merges.map(formatRange)
	else delete next.merges
	return next
}

/** How many top rows and left columns stay in view. Zero removes the setting. */
export function setFrozen(spreadsheet: Spreadsheet, sheetId: string, frozen: { rows?: number; cols?: number }): Spreadsheet {
	return updateSheet(spreadsheet, sheetId, (sheet) => {
		const next = { ...sheet }
		for (const [key, value] of [['frozenRows', frozen.rows], ['frozenCols', frozen.cols]] as const) {
			if (value === undefined) continue
			if (value > 0) next[key] = value
			else delete next[key]
		}
		return next
	})
}

/** Column widths or row heights in pixels; undefined goes back to the default width (or to fitting the content, for rows). */
export function setSizes(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', indexes: readonly number[], size: number | undefined): Spreadsheet {
	const key = axis === 'row' ? 'rows' : 'cols'
	return updateSheet(spreadsheet, sheetId, (sheet) => {
		const sizes = { ...(sheet[key] ?? {}) }
		for (const index of indexes) {
			if (size === undefined) delete sizes[String(index)]
			else sizes[String(index)] = Math.max(2, Math.round(size))
		}
		const next = { ...sheet }
		if (Object.keys(sizes).length) next[key] = sizes
		else delete next[key]
		return next
	})
}

/** Hides or shows rows or columns. */
export function setHidden(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', indexes: readonly number[], hidden: boolean): Spreadsheet {
	const key = axis === 'row' ? 'hiddenRows' : 'hiddenCols'
	return updateSheet(spreadsheet, sheetId, (sheet) => {
		const set = new Set(sheet[key] ?? [])
		for (const index of indexes) {
			if (hidden) set.add(index)
			else set.delete(index)
		}
		const next = { ...sheet }
		if (set.size) next[key] = [...set].sort((a, b) => a - b)
		else delete next[key]
		return next
	})
}

/** A cell for pasting: what to type into it, and how it looks when that is known. */
export interface BlockCell {
	input?: string
	/** Replaces the target's style; absent keeps it, and the Markdown emphasis round the target's input (`keepingEmphasis`). An empty object clears it. */
	style?: CellStyle
	/** Replaces the target's number format; absent keeps it. */
	format?: NumberFormat | null
	/**
	 * Comments the pasted cell brings, ON THEIR OWN NEW THREADS (`comment-cells.ts` → `copiedComments`): added
	 * to the target's own. A block repeated to fill an area places them in its first repeat only, since one
	 * thread placed twice would be one conversation on two cells.
	 */
	comments?: CellComment[]
	/**
	 * Whether the pasted input is a PDF's words (`CellData.plain`), so the target is marked or unmarked with
	 * it; absent, the target keeps its own mark while its input stays kept as text (`withInput`).
	 */
	plain?: boolean
}

/**
 * Pastes a block of cells with its top-left cell at `at`. When `area` is given and is a whole multiple of
 * the block's size (or the block is one cell), the block is repeated to fill it, as Sheets does.
 */
export function pasteBlock(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, block: readonly (readonly BlockCell[])[], area?: CellRange): Spreadsheet {
	const height = block.length
	const width = Math.max(0, ...block.map((row) => row.length))
	if (!height || !width) return spreadsheet
	const span = area ? { rows: area.end.row - area.start.row + 1, cols: area.end.col - area.start.col + 1 } : null
	const tiles = span && span.rows % height === 0 && span.cols % width === 0 ? span : { rows: height, cols: width }
	const origin = span && tiles === span ? area!.start : at

	const target = rangeOf(origin, { row: origin.row + tiles.rows - 1, col: origin.col + tiles.cols - 1 })
	return updateCells(spreadsheet, sheetId, positionsIn([target]), (cell, p) => {
		const source = block[(p.row - origin.row) % height]?.[(p.col - origin.col) % width] ?? {}
		const pasted = source.input === '' ? undefined : source.input
		// (A PDF's words go in as they are: no emphasis round them, which would end their `'`.)
		const input = pasted !== undefined && source.style === undefined && !source.plain ? keepingEmphasis(cell?.input, pasted) : pasted
		const next = withInput(cell ?? { sheet: sheetId, cell: formatCell(p) }, input, source.plain)
		if (source.style !== undefined) {
			if (Object.keys(source.style).length) next.style = { ...source.style }
			else delete next.style
		}
		if (source.format !== undefined) {
			if (source.format) next.format = { ...source.format }
			else delete next.format
		}
		const firstRepeat = p.row - origin.row < height && p.col - origin.col < width
		if (source.comments?.length && firstRepeat) next.comments = unionComments(cell?.comments, source.comments)
		return next
	})
}

/** A cell line with its style replaced; an empty style removes the key. */
function withStyle(cell: CellData, style: CellStyle): CellData {
	const next: CellData = { ...cell }
	if (Object.keys(style).length) next.style = style
	else delete next.style
	return next
}
