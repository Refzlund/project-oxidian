/*
	──────────────────────────────
	    Spreadsheet file format
	──────────────────────────────
	How spreadsheets are saved in Markdown, exactly as drawings are (`drawings/format.ts`).

	A spreadsheet is a fenced `oxidian-sheet` block of one JSON object per line: a header line, one
	line per sheet (tab), per named range, per chart, and per cell with content or a style. A line's
	kind follows from its keys. One cell per line keeps diffs small and lets two devices' edits to
	different cells merge cleanly (`merge.ts`); a line that doesn't parse is kept as it is. A second line
	for a cell already read is dropped (the first wins), as drawings drop a repeated id.

	A spreadsheet note has `oxidian-sheet: true` in its frontmatter. Its first block is the sheet;
	after it comes a generated section between `<!-- oxidian-sheet-values -->` markers holding each
	sheet's calculated values as a Markdown table, so search, links and backlinks see what the cells
	show, and the note reads well without the plugin.

	→ KEY: the values section is never merged. After any merge it is written again from the merged
	  block (see "Engine and file format for spreadsheets", Rules for the generated section).
	→ KEY: saving an unchanged sheet gives the identical text: lines are ordered (sheets by order,
	  cells by sheet, row, column) and each line's known keys come first in a fixed order.
	→ GOTCHA: sheet names in the values section are bold lines, not headings: a heading would be
	  taken by `![[Note#Name]]`, which must find the sheet (or a named range) first.
*/

import { flatFields, nestedTooDeep } from '@oxidian/metadata'
import { columnName, formatCell, formatRange, parseCell, type CellRange } from './address'
import { noteJson } from '../pdf/core/markdown-escape'
import { escapeTableCell, escapeTextCell } from './clipboard'
import { chartDefinitionOf, emptySpreadsheet, isSheetPdfPart, isSheetPlot, pdfPartDefinition, plotDefinition, withoutEmptyComments, type SheetPdfDefinition, type SheetPlotDefinition, type CellData, type NamedRangeData, type SheetChartData, type SheetData, type Spreadsheet } from './model'
import { firstBreak, withBreaksOf } from '@oxidian/content'
import { frontmatterEnd, type DrawingBlock } from '../drawings/format'
import { linkLabel } from '../drawings/pdf-element'
import { withEscapedQuote } from './quote-words'

export const sheetLanguage = 'oxidian-sheet'
export const sheetProperty = 'oxidian-sheet'
export const valuesSectionStart = '<!-- oxidian-sheet-values -->'
export const valuesSectionEnd = '<!-- /oxidian-sheet-values -->'
export const valuesSectionPattern = /<!-- oxidian-sheet-values -->[\s\S]*?<!-- \/oxidian-sheet-values -->/g

/** The format version new spreadsheets are written with. */
export const sheetFormatVersion = 1

/**
 * Whether a spreadsheet was written in a format version newer than this one knows: it is only read here (the
 * session), since a change written back by this version could lose or misread what that one meant.
 * → KEY: the header's `version` is written on every save (`sheetBlock`), 1 so far, so no note written today
 *   changes; a version that changes what lines mean raises it, and this one then leaves those notes alone.
 */
export function isNewerFormat(spreadsheet: Spreadsheet): boolean {
	return (spreadsheet.header.version ?? sheetFormatVersion) > sheetFormatVersion
}

/** Past this many cells (the used areas of all sheets together), the values section lists only cells with text. */
export const defaultMaxCells = 5000

/** An `oxidian-sheet` block in a note; the same shape as a drawing's block. */
export type SheetBlock = DrawingBlock

// ─── Blocks ───────────────────────────────────────────────────────────────────────────────

/**
 * The `oxidian-sheet` blocks of a note, skipping frontmatter and other code blocks. A block without a
 * closing fence runs to the end of the note.
 */
export function findSheetBlocks(text: string): SheetBlock[] {
	// → NOTE: the same scan as `findDrawingBlocks` with another language; worth one shared
	//   `findFencedBlocks(text, language)` once both features can change together.
	const blocks: SheetBlock[] = []
	let offset = 0
	let index = 0
	let inFrontmatter = false
	let fence: { marker: string; language: string; from: number; contentFrom: number } | null = null

	for (const line of text.split('\n')) {
		const lineStart = offset
		offset += line.length + 1
		const content = line.replace(/\r$/, '')
		if (index++ === 0 && content === '---') {
			inFrontmatter = true
			continue
		}
		if (inFrontmatter) {
			if (content === '---' || content === '...') inFrontmatter = false
			continue
		}
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence.marker[0] === '`' ? '`' : '~'}{${fence.marker.length},}\\s*$`)
			if (!close.test(content)) continue
			if (fence.language === sheetLanguage) {
				blocks.push({
					from: fence.from,
					to: lineStart + content.length,
					source: text.slice(fence.contentFrom, Math.max(fence.contentFrom, lineStart - 1)),
					contentFrom: fence.contentFrom,
					closed: true
				})
			}
			fence = null
			continue
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content)
		if (open) fence = { marker: open[1], language: open[2].toLowerCase(), from: lineStart, contentFrom: Math.min(offset, text.length) }
	}
	if (fence?.language === sheetLanguage) {
		blocks.push({ from: fence.from, to: text.length, source: text.slice(fence.contentFrom), contentFrom: fence.contentFrom, closed: false })
	}
	return blocks
}

/**
 * The whole fenced block for a spreadsheet, its fence longer than any run of backticks inside.
 * @param instead - the block it is written in the place of, whose line breaks it keeps (`withBreaksOf`)
 */
export function sheetBlock(spreadsheet: Spreadsheet, instead = ''): string {
	const source = serializeSheet(spreadsheet)
	const longest = Math.max(0, ...(source.match(/`+/g) ?? []).map((run) => run.length))
	const fence = '`'.repeat(Math.max(3, longest + 1))
	return withBreaksOf(instead, `${fence}${sheetLanguage}\n${source}\n${fence}`)
}

/**
 * Finds a block in a note by its content, as a code block processor sees it (`source`). With several
 * identical blocks, the one starting nearest `near` (a line's offset, when known) is taken; without
 * `near`, null.
 */
export function locateSheetBlock(text: string, source: string, near?: number): SheetBlock | null {
	const wanted = source.replace(/\r/g, '').trim()
	const matches = findSheetBlocks(text).filter((b) => b.source.replace(/\r/g, '').trim() === wanted)
	if (!matches.length) return null
	if (near === undefined) return matches.length === 1 ? matches[0] : null
	return matches.reduce((best, b) => (Math.abs(b.from - near) < Math.abs(best.from - near) ? b : best))
}

/**
 * Replaces one block (found by its exact old text) in any note with the spreadsheet's block. When the
 * note changed around it, the same old text is looked for elsewhere, if it is there exactly once.
 *
 * @returns The new note text, or null when the block can't be found any more.
 */
export function replaceSheetBlock(text: string, block: Pick<SheetBlock, 'from' | 'to'>, oldBlockText: string, spreadsheet: Spreadsheet): string | null {
	const next = sheetBlock(spreadsheet, oldBlockText)
	if (text.slice(block.from, block.to) === oldBlockText) return text.slice(0, block.from) + next + text.slice(block.to)
	const first = text.indexOf(oldBlockText)
	if (first === -1 || text.indexOf(oldBlockText, first + 1) !== -1) return null
	return text.slice(0, first) + next + text.slice(first + oldBlockText.length)
}

// ─── Reading and writing a block ──────────────────────────────────────────────────────────

/** A parsed JSON object. */
type Json = Record<string, unknown>

/** What a block line holds, decided by its keys. */
type LineKind = 'header' | 'sheet' | 'cell' | 'name' | 'chart' | 'plot' | 'pdfPart'

/** Whether a value is a plain JSON object. */
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Reads a block's content. Never throws: a line that doesn't parse, isn't a known kind, repeats an
 * earlier key, or belongs to a sheet that doesn't exist (cells and charts) is kept in `broken` and
 * written back unchanged.
 *
 * - The first line with `"type":"oxidian-sheet"` is the header (a missing one gets `version: 1`). Of one nested too deep to
 *   be written again, what isn't nested still counts (`flatFields`), as its version says whether the sheet may be changed here;
 *   what one that can be read says goes before it.
 * - A line with `chart` is a chart, with `plot` a function plot (held as a chart, `isSheetPlot`; see `plotLine`), with `pdfPart` a PDF part (held as a chart too, `isSheetPdfPart`; see `pdfPartLine`); with `sheet` + `cell`, a cell; with `sheet` + `name`, a sheet; with
 *   `name` + `range`, a named range.
 * - Duplicates keep the first: sheets by id, cells by sheet + address, named ranges by name
 *   (case-insensitively, as formulas read them), charts by id.
 * - Cell addresses are stored plain and upper-case (`$b$3` reads as `B3`).
 * - There is always at least one sheet (`s1`, "Sheet 1", when none is written); sheets are sorted by
 *   `order`, and a sheet without one is put after the others in file order.
 */
export function parseSheet(source: string): Spreadsheet {
	let header: Json | null = null
	/** The first header that is nested too deep: what still counts of it. */
	let flatHeader: Json | null = null
	const sheets: SheetData[] = []
	const cells: { line: string; cell: CellData }[] = []
	const charts: { line: string; chart: SheetChartData }[] = []
	const names: NamedRangeData[] = []
	const broken: string[] = []
	const seen = new Set<string>()

	for (const raw of source.split('\n')) {
		const line = raw.replace(/\r$/, '')
		if (!line.trim()) continue
		const value = parseJson(line.trim())
		const kind = lineKind(value)
		if (!kind || !isRecord(value)) {
			broken.push(line)
			if (value === undefined && !flatHeader) {
				const flat = flatFields(line)
				if (lineKind(flat) === 'header') flatHeader = flat
			}
			continue
		}

		if (kind === 'header') {
			if (header) broken.push(line)
			else header = value
			continue
		}
		if (kind === 'cell') {
			const at = parseCell(value.cell as string)!
			// (A quote cell an older build wrote with its words unescaped gets them escaped: `withEscapedQuote`.)
			const cell = withEscapedQuote({ ...value, cell: formatCell({ row: at.row, col: at.col }) } as CellData)
			// A later line for the same cell is dropped, not kept as broken: two people changing one cell at the
			// same moment leave both versions as whole lines (see `LiveText`), and the first is the one every
			// device reads; kept, the other would stay in the note for good. Drawings do the same with ids.
			if (firstOf(seen, recordKey('cell', value)!)) cells.push({ line, cell })
			continue
		}
		if (kind === 'sheet') {
			if (firstOf(seen, recordKey(kind, value)!)) sheets.push(value as SheetData)
			else broken.push(line)
			continue
		}
		if (kind === 'name') {
			if (firstOf(seen, recordKey(kind, value)!)) names.push(value as NamedRangeData)
			else broken.push(line)
			continue
		}
		if (kind === 'plot') {
			// A function plot is held as a chart with a plot definition, so it moves and merges as one. Its
			// sheet is written `on` (see `plotLine`). A line also carrying a key the chart it becomes would
			// overwrite (from a newer version) is kept whole in `broken` rather than losing that key.
			const { plot, source, on, ...rest } = value
			const clashes = 'chart' in rest || 'sheet' in rest || 'definition' in rest
			if (!clashes && firstOf(seen, recordKey(kind, value)!)) charts.push({ line, chart: { ...rest, chart: plot as string, sheet: on as string, definition: plotDefinition(source as string) } as SheetChartData })
			else broken.push(line)
			continue
		}
		if (kind === 'pdfPart') {
			// A PDF part is held as a chart too, read and kept whole on a clash as a plot is.
			const { pdfPart, link, on, ...rest } = value
			const clashes = 'chart' in rest || 'sheet' in rest || 'definition' in rest
			if (!clashes && firstOf(seen, recordKey(kind, value)!)) charts.push({ line, chart: { ...rest, chart: pdfPart as string, sheet: on as string, definition: pdfPartDefinition(link as string) } as SheetChartData })
			else broken.push(line)
			continue
		}
		if (firstOf(seen, recordKey(kind, value)!)) charts.push({ line, chart: value as SheetChartData })
		else broken.push(line)
	}

	const spreadsheet = emptySpreadsheet()
	const own: Json = { ...flatHeader, ...header }
	spreadsheet.header = { ...own, type: 'oxidian-sheet', version: typeof own.version === 'number' ? own.version : sheetFormatVersion }
	if (sheets.length) spreadsheet.sheets = sortSheets(withOrder(sheets))
	const sheetIds = new Set(spreadsheet.sheets.map((s) => s.sheet))
	for (const { line, chart } of charts) {
		if (sheetIds.has(chart.sheet)) spreadsheet.charts.push(chart)
		else broken.push(line)
	}
	for (const { line, cell } of cells) {
		if (sheetIds.has(cell.sheet)) spreadsheet.cells.push(cell)
		else broken.push(line)
	}
	spreadsheet.names = names
	spreadsheet.broken = broken
	return spreadsheet
}

/**
 * The block's content, deterministic for a given spreadsheet: the header, the sheets by `order`, the
 * named ranges by name, the charts by sheet then id, the cells by sheet, row and column, and the broken
 * lines last as they were. Cells with nothing but an address (no input, style, format or other field)
 * are left out, and so is an empty `comments` list.
 */
export function serializeSheet(spreadsheet: Spreadsheet): string {
	const sheets = sortSheets(spreadsheet.sheets)
	const sheetIndex = new Map(sheets.map((sheet, i) => [sheet.sheet, i]))
	const sheetRank = (id: string) => sheetIndex.get(id) ?? sheets.length

	const header = { ...spreadsheet.header, type: 'oxidian-sheet', version: spreadsheet.header.version ?? sheetFormatVersion }
	const lines = [line(header, headerKeys)]
	for (const sheet of sheets) lines.push(line(sheet, sheetKeys))

	const names = [...spreadsheet.names].sort((a, b) => compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.name, b.name))
	for (const name of names) lines.push(line(name, nameKeys))

	const charts = [...spreadsheet.charts].sort((a, b) => sheetRank(a.sheet) - sheetRank(b.sheet) || compareText(a.sheet, b.sheet) || compareText(a.chart, b.chart))
	for (const chart of charts) lines.push(isSheetPlot(chart) ? plotLine(chart) : isSheetPdfPart(chart) ? pdfPartLine(chart) : line(chart, chartKeys))

	const cells = spreadsheet.cells
		.map(withoutEmptyComments)
		.filter(hasContent)
		.map((cell) => ({ cell, at: parseCell(cell.cell) }))
		.sort(
			(a, b) =>
				sheetRank(a.cell.sheet) - sheetRank(b.cell.sheet) ||
				compareText(a.cell.sheet, b.cell.sheet) ||
				(a.at?.row ?? Infinity) - (b.at?.row ?? Infinity) ||
				(a.at?.col ?? Infinity) - (b.at?.col ?? Infinity) ||
				compareText(a.cell.cell, b.cell.cell)
		)
	for (const { cell } of cells) lines.push(cellLine(cell)!)

	// (Kept as they were but for a `<%`, as `noteJson` writes it: a newer version's line could hold one, and a
	// note made from this sheet would hand it to Templater.)
	lines.push(...spreadsheet.broken.map((broken) => broken.replace(/<%/g, '\\u003c%')))
	return lines.join('\n')
}

/** Known keys of each line kind, in the order they are written; other keys follow in their own order. */
const headerKeys = ['type', 'version']
const sheetKeys = ['sheet', 'name', 'order', 'color', 'cols', 'rows', 'frozenRows', 'frozenCols', 'hiddenRows', 'hiddenCols', 'merges', 'filter', 'gridlines', 'headings']
const nameKeys = ['name', 'range']
const chartKeys = ['chart', 'name', 'sheet', 'anchor', 'definition']
const plotKeys = ['plot', 'name', 'on', 'anchor', 'source']

/**
 * A function plot's line: its own kind, `{"plot": id, "name", "on": sheet, "anchor", "source": lines}`, so a
 * version without plots keeps it in `broken` and writes it back as it was.
 * → GOTCHA: its sheet is `on`, never `sheet`. A version before plots reads ANY line with string `sheet` and
 *   `name` as a tab: a plot line written with `sheet` became a ghost tab there (`sheet-plots.test.ts` runs
 *   a frozen copy of that `lineKind` over a real plot line). Never give it `range` either (`name` +
 *   `range` is a named range), `chart`, or `sheet` + `cell`.
 */
function plotLine(chart: SheetChartData & { definition: SheetPlotDefinition }): string {
	const { chart: id, sheet, definition, ...rest } = chart
	return line({ plot: id, on: sheet, ...rest, source: definition.plot }, plotKeys)
}
const pdfPartKeys = ['pdfPart', 'on', 'anchor', 'link']

/** A PDF part's line: its own kind, `{"pdfPart": id, "on": sheet, "anchor", "link"}`, for the reasons `plotLine` gives. */
function pdfPartLine(chart: SheetChartData & { definition: SheetPdfDefinition }): string {
	const { chart: id, sheet, definition, ...rest } = chart
	return line({ pdfPart: id, on: sheet, ...rest, link: definition.link }, pdfPartKeys)
}
const cellKeys = ['sheet', 'cell', 'input', 'format', 'style', 'comments']

/**
 * One block line: the object as JSON with its known keys first, in `keys` order, written as JSON in a note is
 * (`noteJson`: no `<!--` or Templater `<%`, which a quote from a PDF can hold; it reads back the same).
 */
function line(value: object, keys: readonly string[]): string {
	const record = value as Json
	const ordered: Json = {}
	for (const key of keys) if (key in record) ordered[key] = record[key]
	for (const key of Object.keys(record)) if (!(key in ordered)) ordered[key] = record[key]
	return noteJson(ordered)
}

/** JSON of one line, or undefined when it isn't JSON or is nested too deep to be written again (the line is then kept as broken). */
function parseJson(text: string): unknown {
	if (nestedTooDeep(text)) return undefined
	try {
		return JSON.parse(text)
	} catch (error) {
		if (error instanceof SyntaxError) return undefined
		throw error
	}
}

/** The kind of a parsed line, or null when it is none of them. */
function lineKind(value: unknown): LineKind | null {
	if (!isRecord(value)) return null
	if (value.type === 'oxidian-sheet') return 'header'
	if (typeof value.chart === 'string') return typeof value.sheet === 'string' && isRecord(value.anchor) && isRecord(value.definition) ? 'chart' : null
	if (typeof value.plot === 'string') return typeof value.on === 'string' && isRecord(value.anchor) && typeof value.source === 'string' ? 'plot' : null
	if (typeof value.pdfPart === 'string') return typeof value.on === 'string' && isRecord(value.anchor) && typeof value.link === 'string' ? 'pdfPart' : null
	if (typeof value.sheet === 'string' && typeof value.cell === 'string') return parseCell(value.cell) ? 'cell' : null
	if (typeof value.sheet === 'string' && typeof value.name === 'string') return 'sheet'
	if (typeof value.name === 'string' && typeof value.range === 'string') return 'name'
	return null
}

/**
 * The record a line of a known kind holds, as duplicates are told apart (`cell:s1!B5`, `sheet:s1`,
 * `name:total`, `chart:c1`; a plot or a PDF part is a chart), or null for the header.
 */
function recordKey(kind: LineKind, value: Json): string | null {
	if (kind === 'header') return null
	if (kind === 'cell') return cellRecordKey(value.sheet as string, formatCell(parseCell(value.cell as string)!))
	if (kind === 'sheet') return `sheet:${value.sheet}`
	if (kind === 'name') return `name:${(value.name as string).toLowerCase()}`
	return `chart:${kind === 'plot' ? value.plot : kind === 'pdfPart' ? value.pdfPart : value.chart}`
}

/** A cell's record key (see `recordKey`). */
export const cellRecordKey = (sheet: string, address: string): string => `cell:${sheet}!${address}`

/** The record a block line holds (see `recordKey`), or null: the header, or a line that holds none (kept as broken). */
export function lineKey(line: string): string | null {
	const value = parseJson(line.trim())
	const kind = lineKind(value)
	return kind && isRecord(value) ? recordKey(kind, value) : null
}

/**
 * Whether this version knows the kind of a line it keeps apart (`Spreadsheet.broken`): one more for a tab, a named range, a
 * chart or the header that has a line already, or one for a tab that isn't there. Else it can't read it.
 */
export const knowsLine = (line: string): boolean => lineKind(parseJson(line.trim())) !== null

/**
 * `lineKey` for ordering lines, without parsing JSON for a cell line as `serializeSheet` writes it
 * (`{"sheet":…,"cell":…`): on every edit of a sheet of thousands of cells, parsing each line twice was most of the
 * cost. (A line that only looks like one, broken further on, is ranked as that cell: it is moved, never changed.)
 */
function quickLineKey(line: string): string | null {
	const cell = /^\s*\{"sheet":("(?:[^"\\]|\\.)*"),"cell":"([A-Z]+[1-9]\d*)"/.exec(line)
	return cell ? cellRecordKey(JSON.parse(cell[1]) as string, cell[2]) : lineKey(line)
}

/** A sheet block written into a text bound live (`writtenLive`). */
export interface WrittenLive {
	text: string
	/**
	 * An own value was put in a record's place (see `withOwnPassedOver`): the sheet read from `text` differs from the
	 * one it was written from, and the view shows what was read.
	 */
	reread: boolean
	/**
	 * Others' lines that lost and `text` no longer has, their authors to be told (`LostLine`): passed over in
	 * `previous` (a second line for a record, written at the same moment as the one read), or read there and
	 * replaced by an own line a structural change of ours carried (see `withOwnPassedOver`).
	 */
	dropped: string[]
}

/**
 * `next` (a note's text, its sheet written from what the view read of `previous`), its sheet block as it is written
 * into a text bound live: this device's own lines the parser passed over kept (`withOwnPassedOver`), and every line
 * in the order `previous` has them (`inOrderOf`).
 * @param ownNow - where this device's own edit whose line `previous` has is now, or null (`OwnChanges.ownLineNow`)
 */
export function writtenLive(previous: string, next: string, ownNow: (line: string) => string | null): WrittenLive {
	const before = findSheetBlocks(previous)[0]
	const block = findSheetBlocks(next)[0]
	if (!before || !block) return { text: next, reread: false, dropped: [] }
	// (Compared without their line breaks: a line is the same one whichever it has.)
	const [had, has] = [before.source, block.source].map((source) => source.replace(/\r(?=\n|$)/g, ''))
	const ending = has.endsWith('\n') ? '\n' : ''
	const was = had.replace(/\n$/, '').split('\n')
	const lines = has.slice(0, has.length - ending.length).split('\n')
	const kept = withOwnPassedOver(was, lines, ownNow)
	const ordered = inOrderOf(was, kept.lines)
	// (A passed-over line the write happens to have again, typed the same, didn't lose.)
	const written = kept.passed.length ? new Set(ordered) : null
	const dropped = kept.passed.filter((line) => !written!.has(line))
	// (A source stops before its last line's `\n`, so that is put there to give the line its break, and taken off again.)
	const source = withBreaksOf(previous.slice(before.from, before.to), `${ordered.join('\n')}${ending}\n`).slice(0, -1)
	return { text: next.slice(0, block.contentFrom) + source + next.slice(block.contentFrom + block.source.length), reread: kept.reread, dropped }
}

/**
 * `lines` (a sheet block's) in the order `was` has them: a line already there, or a changed line for a record there,
 * stays where it was, and a new one goes right after the line before it in `lines`. Two lines for one record each
 * keep their own place.
 * → KEY: the line diff (`setSegmentsText`) takes a line that changed places as a deletion and an insertion, and the
 *   inserted copy is a new line in the document: another device's later change of the old one (moving its own edit
 *   to where its record went, or taking out its line) never reaches it, and the value shows twice. Written in the
 *   text's own order, a line changes only when its record does.
 */
function inOrderOf(was: readonly string[], lines: readonly string[]): string[] {
	// Lines in the same order at the start and the end are where they were (an edit mostly changes lines in place,
	// so only what lies between is keyed and ranked: a sheet of thousands of cells is written on every edit).
	const sameRecord = (a: string, b: string) => a === b || quickLineKey(a) === quickLineKey(b)
	let start = 0
	while (start < was.length && start < lines.length && sameRecord(was[start], lines[start])) start++
	let end = 0
	while (end < was.length - start && end < lines.length - start && sameRecord(was[was.length - 1 - end], lines[lines.length - 1 - end])) end++
	const ranks = new Map<string, number>()
	const exact = new Map<string, number>()
	was.slice(start, was.length - end).forEach((line, i) => {
		const key = quickLineKey(line)
		if (key && !ranks.has(key)) ranks.set(key, i)
		if (!exact.has(line)) exact.set(line, i)
	})
	let rank = -1
	const middle = lines.slice(start, lines.length - end).map((line, i) => {
		const key = quickLineKey(line)
		// (The header, and a record not there before, keep their place after the line written before them.)
		rank = exact.get(line) ?? (key !== null ? ranks.get(key) : undefined) ?? rank + 1e-6
		return { line, rank, i }
	})
	middle.sort((a, b) => a.rank - b.rank || a.i - b.i)
	return [...lines.slice(0, start), ...middle.map(({ line }) => line), ...lines.slice(lines.length - end)]
}

/**
 * `lines` (a sheet block's, written from what was read of `was`) with this device's own lines that the parser passed
 * over in `was` kept: each a second line for a record, put back right after the line read for it wherever `lines`
 * still has that line; or, carried by a structural change of ours since, in the place of the line for its record now.
 * Where `lines` changed or dropped the record otherwise, they go with it.
 * → KEY: a second line for a record is two devices writing it at the same moment, and the first is read. That first
 *   may be another device's edit made before a structural change reached it, about to move to where its record
 *   went, and the second ours, a value whose record is right there. Written from what is shown, the sheet holds only
 *   the first: a write in between (anything typed anywhere) would take ours out unsaid. Kept, it is read once the
 *   other moves; or, where the other was simply written at the same moment, the device whose line is read takes
 *   ours out at its next write.
 * → KEY: a structural change of ours moves the line read along with every other, and its author can no longer move
 *   it (a moved copy is a new line, ours), so ours could only stay hidden behind it, or be taken out by whoever
 *   writes next. Ours takes its place instead, and is shown. The other's author, if it was about to move it, still
 *   writes its edit where its record went (`op-rebase.ts`); if not (the two were written at the same moment), ours
 *   is the one kept, as the line read would have been.
 * → GOTCHA: only this device's own are kept. Any other line passed over goes, as the parser left it: the rewrites a
 *   race leaves behind are cleaned up so. So a third device writing in that moment takes ours out too.
 */
function withOwnPassedOver(was: readonly string[], lines: readonly string[], ownNow: (line: string) => string | null): { lines: readonly string[]; reread: boolean; passed: string[] } {
	const seen = new Set<string>()
	const doubled = new Set<string>()
	for (const line of was) {
		const key = quickLineKey(line)
		if (key !== null && !firstOf(seen, key)) doubled.add(key)
	}
	if (!doubled.size) return { lines, reread: false, passed: [] }

	// (Keyed exactly here: a broken line only looks like a record's, is kept as it is, and is no second line for it.)
	const records = new Map<string, string[]>()
	for (const line of was) {
		const key = doubled.has(quickLineKey(line) ?? '') ? lineKey(line) : null
		if (key !== null) records.set(key, [...(records.get(key) ?? []), line])
	}
	const after = new Map<string, string[]>()
	/** Own lines carried by a structural change of ours, by the record each is for now. */
	const instead = new Map<string, string>()
	/**
	 * Others' lines that go (see `WrittenLive.dropped`): passed over, each saying something other than the line read;
	 * or read, where an own line carried takes its place.
	 */
	const others: string[] = []
	for (const [first, ...passed] of records.values()) {
		for (const line of passed) {
			const now = line === first ? null : ownNow(line)
			const key = now !== null && now !== line ? lineKey(now) : null
			if (now === line) after.set(first, [...(after.get(first) ?? []), line])
			else if (key !== null) instead.set(key, now!)
			else if (now === null && line !== first) others.push(line)
		}
	}
	if (!after.size && !instead.size) return { lines, reread: false, passed: others }
	const placed = new Set<string>()
	const out = lines.flatMap((line) => {
		const key = instead.size ? quickLineKey(line) : null
		const own = key !== null ? instead.get(key) : undefined
		if (own === undefined) return [line, ...(after.get(line) ?? [])]
		placed.add(key!)
		// (The line read loses its place to ours: its author is told, unless it moves on and writes it again.)
		if (line !== own) others.push(line)
		return [own]
	})
	for (const [key, own] of instead) if (!placed.has(key)) out.push(own)
	return { lines: out, reread: instead.size > 0, passed: others }
}

/** A cell's line in the block, exactly as `serializeSheet` writes it, or null when it isn't written (nothing beyond its address). */
export function cellLine(cell: CellData): string | null {
	const written = withoutEmptyComments(cell)
	return hasContent(written) ? line(written, cellKeys) : null
}

/** Records `key` in `seen`; true when it wasn't there yet. */
function firstOf(seen: Set<string>, key: string): boolean {
	if (seen.has(key)) return false
	seen.add(key)
	return true
}

/** Gives sheets without a numeric `order` one after all the others, in file order. */
function withOrder(sheets: SheetData[]): SheetData[] {
	let next = Math.max(-1, ...sheets.filter((s) => typeof s.order === 'number' && Number.isFinite(s.order)).map((s) => s.order)) + 1
	return sheets.map((sheet) => (typeof sheet.order === 'number' && Number.isFinite(sheet.order) ? sheet : { ...sheet, order: next++ }))
}

/** Sheets by `order`; equal orders keep their order in the array. */
function sortSheets(sheets: readonly SheetData[]): SheetData[] {
	return [...sheets].sort((a, b) => a.order - b.order)
}

/** Whether a cell line says anything beyond its address. */
function hasContent(cell: CellData): boolean {
	return Object.entries(cell).some(([key, value]) => key !== 'sheet' && key !== 'cell' && value !== undefined && !(key === 'input' && value === ''))
}

/** Plain code-unit comparison, so the order doesn't depend on the device's language. */
function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0
}

// ─── The generated values section ─────────────────────────────────────────────────────────

/** The text a cell shows (its calculated value, formatted), as the engine works it out. */
export type DisplayText = (sheetId: string, row: number, col: number) => string

/** The area of a sheet holding values (spilled results included), or null when it is empty. */
export type UsedRange = (sheetId: string) => CellRange | null

/** Options for `valuesSection`. */
export interface ValuesSectionOptions {
	/** Past this many cells in all used areas together, only cells with text are listed. Default 5000. */
	maxCells?: number
	/**
	 * Whether a cell's text was read from another note and could fetch or run as Markdown
	 * (`Workbook.readsOutsideText`): written escaped as words (`escapeTextCell`), not as the Markdown a cell's
	 * text otherwise is. None, by default.
	 */
	outsideText?(sheetId: string, row: number, col: number): boolean
}

/**
 * Every kind of line the values section has: how one is written, and how one is known by itself, out of the section
 * (`isValuesLine`).
 * → KEY: the section is made of lines written here and of empty ones (`ValuesLine`), so one of a new kind doesn't compile
 *   until it is here, and `format.test.ts` fails until it is in the section written there, each of its lines known.
 */
const valuesLines = {
	/** Where it begins and ends. */
	edge: { write: (end: 'start' | 'end') => (end === 'start' ? valuesSectionStart : valuesSectionEnd), known: /^<!-- \/?oxidian-sheet-values -->$/ },
	/** That it lists some cells only. */
	partial: { write: () => '*Only cells with text are listed here; the rest is in the sheet.*', known: /^\*Only cells with text are listed here;/ },
	/** A tab's name. */
	tab: { write: (name: string) => `**${escapeName(name)}**`, known: /^\*\*.*\*\*$/ },
	/** A row of a tab's table: its cells', its column letters' or the rule under those. */
	row: { write: (head: string, cells: readonly string[]) => `|${head && ` ${head}`} | ${cells.join(' | ')} |`, known: /^\| / },
	/** A cell listed by itself. */
	cell: { write: (at: string, text: string) => `${at}: ${text}`, known: /^[A-Z]+[1-9]\d*: / },
	/** A chart, a plot or a PDF part, with the name a chart has besides its title. */
	drawn: { write: (kind: 'Chart' | 'Plot' | 'PDF part', name: string, title: string) => `${kind}${name && ` ${name}`}: ${title}`, known: /^(?:Chart(?: .+)?|Plot|PDF part): / }
}

/** The kinds of line of the values section, by name. */
export const valuesLineKinds = Object.keys(valuesLines) as (keyof typeof valuesLines)[]

/** A line of the values section, written by `valuesLine`. */
type ValuesLine = string & { readonly kind: keyof typeof valuesLines }

/** The line of `kind` that says `parts`. */
function valuesLine<Kind extends keyof typeof valuesLines>(kind: Kind, ...parts: Parameters<(typeof valuesLines)[Kind]['write']>): ValuesLine {
	return (valuesLines[kind].write as (...parts: unknown[]) => string)(...parts) as ValuesLine
}

/** Whether `line` by itself is one Oxidian writes in the values section, of any kind or of `kind`. */
export const isValuesLine = (line: string, kind?: keyof typeof valuesLines): boolean => (kind ? [kind] : valuesLineKinds).some((one) => valuesLines[one].known.test(line))

/** A cell's text worth listing for search and backlinks once the section is too big for tables: it has letters, a link or a tag. */
const worthListing = (text: string) => /\p{L}/u.test(text) || text.includes('[[') || /(^|\s)#[^\s#]/.test(text)

/**
 * The generated values section: per sheet, a bold line with its name and a Markdown table of its used
 * area (column letters across the top, row numbers down the side), then its charts as
 * `Chart: <title> (<range>)`. Cell text is escaped with `escapeTableCell`, so `$5 … $10` isn't maths and
 * `|` doesn't split a column.
 *
 * Past `maxCells` cells, the tables give way to `B3: text` lines for the stored cells whose text has
 * letters, a link or a tag, after one line saying the rest is in the sheet. Values spilled into cells
 * with no input aren't listed then; they are numbers far more often than text.
 *
 * @param display - The shown text of a cell; the only way values reach this module.
 * @param usedRange - The area of each sheet to show.
 */
export function valuesSection(spreadsheet: Spreadsheet, display: DisplayText, usedRange: UsedRange, options: ValuesSectionOptions = {}): string {
	const sheets = sortSheets(spreadsheet.sheets)
	const ranges = new Map(sheets.map((sheet) => [sheet.sheet, usedRange(sheet.sheet)]))
	const total = [...ranges.values()].reduce((sum, range) => sum + (range ? areaOf(range) : 0), 0)
	const tables = total <= (options.maxCells ?? defaultMaxCells)

	const blocks: ValuesLine[][] = []
	if (!tables) blocks.push([valuesLine('partial')])
	for (const sheet of sheets) {
		blocks.push([valuesLine('tab', sheet.name)])
		const range = ranges.get(sheet.sheet) ?? null
		const cellText = (row: number, col: number) => {
			const text = display(sheet.sheet, row, col)
			return options.outsideText?.(sheet.sheet, row, col) ? escapeTextCell(text) : escapeTableCell(text)
		}
		const body = tables ? (range ? sheetTable(range, cellText) : []) : cellList(spreadsheet, sheet.sheet, display, cellText)
		if (body.length) blocks.push(body)
		const charts = spreadsheet.charts.filter((chart) => chart.sheet === sheet.sheet).sort((a, b) => compareText(a.chart, b.chart))
		if (charts.length) blocks.push(charts.map(chartLine))
	}
	const lines: (ValuesLine | '')[] = [valuesLine('edge', 'start'), '', ...blocks.flatMap((block) => [...block, '' as const]), valuesLine('edge', 'end')]
	return lines.join('\n')
}

/** How many cells a range covers. */
function areaOf(range: CellRange): number {
	return (range.end.row - range.start.row + 1) * (range.end.col - range.start.col + 1)
}

/**
 * A sheet's used area as a Markdown table, with column letters as the header and row numbers as the first column.
 * @param cellText - a cell's text as a table cell, escaped
 */
function sheetTable(range: CellRange, cellText: (row: number, col: number) => string): ValuesLine[] {
	const cols: number[] = []
	for (let col = range.start.col; col <= range.end.col; col++) cols.push(col)
	const lines = [valuesLine('row', '', cols.map(columnName)), valuesLine('row', '---', cols.map(() => '---'))]
	for (let row = range.start.row; row <= range.end.row; row++) {
		lines.push(valuesLine('row', String(row + 1), cols.map((col) => cellText(row, col))))
	}
	return lines
}

/**
 * A sheet's stored cells worth listing, as `B3: text` lines in row then column order.
 * @param cellText - a cell's text as a table cell, escaped
 */
function cellList(spreadsheet: Spreadsheet, sheetId: string, display: DisplayText, cellText: (row: number, col: number) => string): ValuesLine[] {
	return spreadsheet.cells
		.filter((cell) => cell.sheet === sheetId)
		.map((cell) => parseCell(cell.cell))
		.filter((at) => at !== null)
		.sort((a, b) => a.row - b.row || a.col - b.col)
		.map((at) => ({ at, text: display(sheetId, at.row, at.col) }))
		.filter(({ text }) => worthListing(text))
		.map(({ at }) => valuesLine('cell', formatCell(at), cellText(at.row, at.col)))
}

/**
 * A chart's line: `Chart: Sales (A1:C12)`, with the range only when its data is a range. A chart whose name
 * differs from its title says both, `Chart Spending: Money out (A1:C12)`, so search finds either.
 */
function chartLine(chart: SheetChartData): ValuesLine {
	// (A link's alias is a PDF title as the PDF has it, raw: written as words, as text read from outside is.)
	if (isSheetPdfPart(chart)) return valuesLine('drawn', 'PDF part', '', escapeTextCell(linkLabel(chart.definition.link)))
	if (isSheetPlot(chart)) return valuesLine('drawn', 'Plot', '', escapeTableCell(chart.name?.trim() || 'Untitled'))
	const titleText = chart.definition.title?.trim() ?? ''
	const title = escapeTableCell(titleText || 'Untitled')
	const name = chart.name?.trim() ?? ''
	const besides = name.toLowerCase() === titleText.toLowerCase() ? '' : escapeTableCell(name)
	const data = chartDefinitionOf(chart)?.data as { range?: unknown } | undefined
	const range = typeof data?.range === 'string' ? ` (${escapeTableCell(data.range)})` : ''
	return valuesLine('drawn', 'Chart', besides, `${title}${range}`)
}

/** A sheet name for its bold line: Markdown punctuation escaped, so `*Q1*` doesn't end the bold early. */
function escapeName(name: string): string {
	return name.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]#<>$|~=%!]/g, (ch) => `\\${ch}`)
}

// ─── Spreadsheet notes ────────────────────────────────────────────────────────────────────

/** Whether a note's frontmatter marks it as a spreadsheet note (`oxidian-sheet` set to anything but false or empty). */
export function hasSheetFlag(frontmatter: Record<string, unknown> | null | undefined): boolean {
	if (!frontmatter) return false
	const key = Object.keys(frontmatter).find((k) => k.toLowerCase() === sheetProperty)
	if (!key) return false
	const value = frontmatter[key]
	return value !== false && value !== 'false' && value !== null && value !== undefined && value !== ''
}

/** The text of a new spreadsheet note: the flag, an empty sheet's block, and its (empty) values section. */
export function newSheetNote(): string {
	const spreadsheet = emptySpreadsheet()
	return `---\n${sheetProperty}: true\n---\n${sheetBlock(spreadsheet)}\n\n${valuesSection(spreadsheet, () => '', () => null)}\n`
}

/** The spreadsheet of a spreadsheet note: its first block, or an empty spreadsheet when it has none. */
export function readSheetNote(text: string): { spreadsheet: Spreadsheet; block: SheetBlock | null } {
	const block = findSheetBlocks(text)[0] ?? null
	return { spreadsheet: block ? parseSheet(block.source) : emptySpreadsheet(), block }
}

/**
 * Writes a spreadsheet into a spreadsheet note: replaces its first block and its first values section,
 * and leaves everything else (frontmatter, anything written around them) as it is. A note without a
 * block gets one after its frontmatter; one without a section gets it right after the block. Both keep
 * the line breaks the note has there (`withBreaksOf`).
 *
 * @param section - The values section, from `valuesSection`.
 */
export function writeSheetNote(text: string, spreadsheet: Spreadsheet, section: string): string {
	const block = findSheetBlocks(text)[0]
	const there = block ? text.slice(block.from, block.to) : text
	const blockText = sheetBlock(spreadsheet, there)
	const end = firstBreak(there)
	const hasSection = new RegExp(valuesSectionPattern.source).test(text)

	let out: string
	if (block) {
		const before = text.slice(0, block.from)
		const after = block.closed ? text.slice(block.to) : ''
		out = before + blockText + after
	} else {
		const front = frontmatterEnd(text)
		const rest = text.slice(front)
		out = text.slice(0, front) + blockText + end + (/^\r?\n/.test(rest) || rest === '' ? '' : end) + rest
	}
	// Only the first section is this sheet's (a note could quote another's).
	if (hasSection) return out.replace(new RegExp(valuesSectionPattern.source), (old) => withBreaksOf(old, section))
	const at = findSheetBlocks(out)[0]
	const after = out.slice(at.to)
	return out.slice(0, at.to) + end + end + withBreaksOf(blockText, section) + (/^\r?\n/.test(after) ? after : after ? end + after : end)
}
