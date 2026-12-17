/*
	──────────────────────────────
	     Writing Excel workbooks
	──────────────────────────────
	A spreadsheet → an `.xlsx` file (ECMA-376's minimal package: content types, relationships, the
	workbook, one worksheet per tab, styles and shared strings), zipped with fflate.

	Each cell is written with its calculated value, so the file opens showing what the sheet shows,
	and with its formula where Excel can calculate it too. A formula whose result spills is written
	as an array formula over the cells it fills, which every Excel version reads.

	→ KEY: a formula Excel can't calculate (it reads `$variables` or `{{…}}` from other notes, uses
	  a Google Sheets function Excel lacks, or an open-ended range like `A2:B`) is written as its
	  value, and the report names the cells.
	→ KEY: number formats are written as the cell shows its value (`effectiveFormat`), so a typed
	  `12%` or a `TODAY()` keeps its look in Excel; reading the file back drops what the input
	  implies again (`xlsx-read.ts`).
	→ NOTE: functions newer than Excel 2007 get the `_xlfn.` prefix Excel stores them with;
	  without it Excel shows `#NAME?`.
*/

import { strToU8, zipSync } from 'fflate'
import { withInfinityAsText, xlsxForm } from '../math/export-form'
import { linearFunctions } from '../math/functions/linear'
import { optimisationFunctions } from '../math/functions/optimise'
import { differentialFunctions } from '../math/functions/differential'
import { sampleFunctions } from '../math/functions/samples'
import { isRich } from '../math/value'
import { formatCell, formatRange, parseCell, parseSheetRangeReference, type CellPosition, type CellRange } from './address'
import { effectiveFormat } from './display'
import { shownStyle } from './emphasis'
import { comparesAtTop, expressionText, splitInput } from './engine/input'
import { parseExpression } from './engine/parse'
import { tokenize } from './engine/tokens'
import { isCellError, showsFramePart, type CellData, type CellError, type CellStyle, type CellValue, type NumberFormat, type SheetData, type Spreadsheet } from './model'
import { renameSheets, rewriteFunctions } from './xlsx-input'
import { colorToHex, columnPadding, firstCustomFormatId, pixelsPerChar, pixelsPerPoint, writeNumberFormat } from './xlsx-styles'
import { escapeXml, xmlDeclaration, xmlElement } from './xlsx-xml'
import { excelExpression } from './excel-formula'

/** Where the writer reads calculated values: the engine's `Workbook` fits. */
export interface CalculatedValues {
	/** The value a cell shows. */
	value(sheetId: string, row: number, col: number): CellValue
	/** For a cell filled by a spill, the formula cell it came from. */
	spillSource(sheetId: string, row: number, col: number): CellPosition | null
}

/** A written file, and what didn't go into it as it is, in words. */
export interface ExportResult {
	bytes: Uint8Array
	/** One sentence per thing left out or changed; empty when everything went in. */
	report: string[]
}

/** Functions Excel stores with `_xlfn.` (added after Excel 2007), by our name. */
const prefixedFunctions = new Set([
	'IFS',
	'SWITCH',
	'CONCAT',
	'TEXTJOIN',
	'MINIFS',
	'MAXIFS',
	'XLOOKUP',
	'XMATCH',
	'UNIQUE',
	'SEQUENCE',
	'CHOOSECOLS',
	'CHOOSEROWS',
	'HSTACK',
	'VSTACK',
	'RANK.EQ',
	'RANK.AVG',
	'PERCENTILE.INC',
	'PERCENTILE.EXC',
	'FORECAST.LINEAR',
	'DAYS',
	'IFNA',
	'XOR',
	'ISFORMULA',
	// Excel 2013's complex-number functions.
	'IMCOSH',
	'IMCOT',
	'IMCSC',
	'IMCSCH',
	'IMSEC',
	'IMSECH',
	'IMSINH',
	'IMTAN',
	// Excel 2013's identity matrix.
	'MUNIT'
])

/** Functions Excel stores with `_xlfn._xlws.`. */
const worksheetFunctions = new Set(['SORT', 'FILTER'])

/**
 * Google Sheets' and Oxidian's functions Excel doesn't have: formulas using them go out as values. The linear
 * algebra, optimisation and sampled-data functions (MATMUL, MINIMIZE, FFT…) are all Oxidian's, so their lists
 * are read from their definitions.
 */
const notInExcel = new Set([
	'COUNTUNIQUE',
	'SPLIT',
	'JOIN',
	'REGEXMATCH',
	'REGEXEXTRACT',
	'REGEXREPLACE',
	'ARRAYFORMULA',
	'FLATTEN',
	'IMLOG',
	'IMTANH',
	'IMCOTH',
	'EXACTLY',
	...[...linearFunctions, ...optimisationFunctions, ...sampleFunctions, ...differentialFunctions].map(({ name }) => name)
])
// The symbolic functions (`math/functions/symbolic.ts`, which can't be imported here: see its header;
// a test there checks every one is listed). Excel's EXPAND is another function: it pads an array.
for (const name of ['SIMPLIFY', 'EXPAND', 'FACTOR', 'COLLECT', 'CANCEL', 'SUBS']) notInExcel.add(name)
// SOLVE and INTERVAL (`math/functions/solve.ts`, likewise not importable here).
for (const name of ['SOLVE', 'INTERVAL']) notInExcel.add(name)
// The calculus functions (`math/functions/calculus.ts`, the same import cycle; a test there checks the list).
for (const name of ['D', 'INTEGRAL', 'LIMIT', 'TAYLOR', 'SUMOF', 'PRODUCTOF', 'GRADIENT', 'JACOBIAN', 'HESSIAN']) notInExcel.add(name)

/**
 * Our error codes Excel doesn't know, and the one written instead. An answer still being worked out
 * (`#BUSY!`) has no value yet: `#N/A`, "value not available", until Excel calculates the formula itself.
 */
const excelErrors: Partial<Record<CellError['error'], string>> = { '#ERROR!': '#VALUE!', '#CYCLE!': '#REF!', '#SPILL!': '#REF!', '#BUSY!': '#N/A' }

/** How many cell addresses a report sentence lists before "and N more". */
const listedCells = 8

const mainNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRelNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships'
const contentTypes = {
	workbook: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
	worksheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
	styles: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml',
	sharedStrings: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml'
}

/**
 * Writes a spreadsheet as an `.xlsx` file.
 *
 * @param values - The spreadsheet's calculated values (a `Workbook` loaded with it).
 */
export function writeXlsx(spreadsheet: Spreadsheet, values: CalculatedValues): ExportResult {
	const report: string[] = []
	const sheets = [...spreadsheet.sheets].sort((a, b) => a.order - b.order)
	const names = excelSheetNames(sheets, report)
	const styles = new StyleTable()
	const strings = new SharedStrings()

	const rangeNames = new Set(spreadsheet.names.map((named) => named.name.toLowerCase()))
	const worksheets = sheets.map((sheet) =>
		worksheetXml(sheet, {
			cells: spreadsheet.cells.filter((cell) => cell.sheet === sheet.sheet),
			values,
			styles,
			strings,
			renames: names.changes,
			hasNamedRange: (name) => rangeNames.has(name.toLowerCase()),
			selected: sheet === sheets[0],
			report
		})
	)
	if (spreadsheet.charts.length) report.push('Charts aren’t written to Excel files; their data is.')

	const files: Record<string, Uint8Array> = {
		'[Content_Types].xml': strToU8(contentTypesXml(sheets.length)),
		'_rels/.rels': strToU8(relationshipsXml([{ type: `${relNamespace}/officeDocument`, target: 'xl/workbook.xml' }])),
		'xl/workbook.xml': strToU8(workbookXml(names.excel, definedNamesXml(spreadsheet, sheets, names))),
		'xl/_rels/workbook.xml.rels': strToU8(
			relationshipsXml([
				...sheets.map((_, i) => ({ type: `${relNamespace}/worksheet`, target: `worksheets/sheet${i + 1}.xml` })),
				{ type: `${relNamespace}/styles`, target: 'styles.xml' },
				{ type: `${relNamespace}/sharedStrings`, target: 'sharedStrings.xml' }
			])
		),
		'xl/styles.xml': strToU8(styles.xml()),
		'xl/sharedStrings.xml': strToU8(strings.xml())
	}
	worksheets.forEach((xml, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(xml)))
	return { bytes: zipSync(files, { level: 6 }), report }
}

// ─── Package parts ────────────────────────────────────────────────────────────────────────

/** `[Content_Types].xml` for a workbook of `count` sheets. */
function contentTypesXml(count: number): string {
	const overrides = [
		{ part: '/xl/workbook.xml', type: contentTypes.workbook },
		...Array.from({ length: count }, (_, i) => ({ part: `/xl/worksheets/sheet${i + 1}.xml`, type: contentTypes.worksheet })),
		{ part: '/xl/styles.xml', type: contentTypes.styles },
		{ part: '/xl/sharedStrings.xml', type: contentTypes.sharedStrings }
	]
	const body =
		xmlElement('Default', { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' }) +
		xmlElement('Default', { Extension: 'xml', ContentType: 'application/xml' }) +
		overrides.map((o) => xmlElement('Override', { PartName: o.part, ContentType: o.type })).join('')
	return xmlDeclaration + xmlElement('Types', { xmlns: 'http://schemas.openxmlformats.org/package/2006/content-types' }, body)
}

/** A relationships part, its targets numbered `rId1`, `rId2`, … in order. */
function relationshipsXml(rels: { type: string; target: string }[]): string {
	const body = rels.map((rel, i) => xmlElement('Relationship', { Id: `rId${i + 1}`, Type: rel.type, Target: rel.target })).join('')
	return xmlDeclaration + xmlElement('Relationships', { xmlns: packageRelNamespace }, body)
}

/** The workbook part: the sheets in tab order, the names, and "calculate on open". */
function workbookXml(sheetNames: string[], definedNames: string): string {
	const sheets = sheetNames.map((name, i) => xmlElement('sheet', { name, sheetId: i + 1, 'r:id': `rId${i + 1}` })).join('')
	const body =
		xmlElement('bookViews', {}, xmlElement('workbookView', { activeTab: 0 })) +
		xmlElement('sheets', {}, sheets) +
		definedNames +
		// Excel recalculates on open, so its results agree with its own functions where ours differ.
		xmlElement('calcPr', { calcId: 191029, fullCalcOnLoad: true })
	return xmlDeclaration + xmlElement('workbook', { xmlns: mainNamespace, 'xmlns:r': relNamespace }, body)
}

/** Each sheet's name in Excel, and the renames Excel's rules forced. */
interface ExcelNames {
	/** Excel names in tab order. */
	excel: string[]
	/** Our name → Excel name, for the ones that changed. */
	changes: Map<string, string>
}

/** Sheet names Excel accepts: none of `[ ] : * ? / \`, no `'` at either end, at most 31 characters, unique, and not `History` (Excel keeps that name for itself). */
function excelSheetNames(sheets: SheetData[], report: string[]): ExcelNames {
	const taken = new Set<string>(['history'])
	const suffixes = new Map<string, number>()
	const changes = new Map<string, string>()
	const excel = sheets.map((sheet, i) => {
		// Cut to length before stripping quotes and spaces, so the cut can't leave a `'` at the end.
		const base = sheet.name.replace(/[[\]:*?/\\]/g, '-').slice(0, 31).trim().replace(/^'+|'+$/g, '').trim() || `Sheet${i + 1}`
		let name = base
		// The next suffix to try is kept per base name, so many sheets cut to one name don't each count up from 2.
		let n = suffixes.get(base.toLowerCase()) ?? 2
		for (; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1).replace(/'+$/, '')} ${n}`
		suffixes.set(base.toLowerCase(), n)
		taken.add(name.toLowerCase())
		if (name !== sheet.name) {
			changes.set(sheet.name, name)
			report.push(`The sheet “${sheet.name}” is called “${name}” in Excel (Excel allows 31 characters, no [ ] : * ? / \\ and not “History”); formulas naming it follow, text inside INDIRECT doesn’t.`)
		}
		return name
	})
	return { excel, changes }
}

/** The workbook's `<definedNames>` for our named ranges, with absolute references as Excel writes them. */
function definedNamesXml(spreadsheet: Spreadsheet, sheets: SheetData[], names: ExcelNames): string {
	const lines: string[] = []
	for (const named of spreadsheet.names) {
		const ref = parseSheetRangeReference(named.range)
		if (!ref) continue
		const wanted = (ref.sheet ?? sheets[0].name).toLowerCase()
		const ours = sheets.find((s) => s.name.toLowerCase() === wanted)
		if (!ours) continue
		const sheet = names.changes.get(ours.name) ?? ours.name
		const range = formatRange(ref.range).split(':').map(absolute).join(':')
		lines.push(xmlElement('definedName', { name: named.name }, escapeXml(`'${sheet.replace(/'/g, "''")}'!${range}`)))
	}
	return lines.length ? xmlElement('definedNames', {}, lines.join('')) : ''
}

/** One end of a written range made absolute, as Excel writes names: `A1` → `$A$1`, `A` → `$A`, `2` → `$2`. */
function absolute(part: string): string {
	const match = /^([A-Z]*)(\d*)$/.exec(part)
	if (!match) return part
	return (match[1] ? `$${match[1]}` : '') + (match[2] ? `$${match[2]}` : '')
}

// ─── Worksheets ───────────────────────────────────────────────────────────────────────────

/** What writing one worksheet needs. */
interface WorksheetContext {
	/** The sheet's cell lines. */
	cells: CellData[]
	values: CalculatedValues
	styles: StyleTable
	strings: SharedStrings
	/** Our sheet name → Excel's, for references in formulas. */
	renames: ReadonlyMap<string, string>
	/** Whether the workbook has a named range of this name, any case. */
	hasNamedRange: (name: string) => boolean
	/** The sheet is the first tab (selected when the file opens). */
	selected: boolean
	report: string[]
}

/** One cell to write: where, its line (if it has one), and the spill it anchors (if any). */
interface CellToWrite {
	at: CellPosition
	cell?: CellData
	/** The cells a spilling formula here fills, this one included. */
	spill?: CellRange
}

/** A worksheet part. */
function worksheetXml(sheet: SheetData, context: WorksheetContext): string {
	const positions = cellsToWrite(sheet.sheet, context)
	const byAddress = new Map(context.cells.map((cell) => [cell.cell, cell]))
	const cellOf = (row: number, col: number) => byAddress.get(formatCell({ row, col }))
	const asValues: string[] = []
	let namedCells = 0

	const rows = new Map<number, string[]>()
	for (const target of positions) {
		const written = cellXml(sheet.sheet, target, cellOf, context)
		if (written.asValue) asValues.push(formatCell(target.at))
		if (written.named) namedCells++
		const row = rows.get(target.at.row) ?? []
		row.push(written.xml)
		rows.set(target.at.row, row)
	}

	const heights = sheet.rows ?? {}
	const hiddenRows = new Set(sheet.hiddenRows ?? [])
	const rowIndexes = new Set([...rows.keys(), ...Object.keys(heights).map(Number), ...hiddenRows])
	const sheetData = [...rowIndexes]
		.filter((row) => Number.isInteger(row) && row >= 0)
		.sort((a, b) => a - b)
		.map((row) => {
			const height = heights[row]
			return xmlElement(
				'row',
				{ r: row + 1, ht: height ? round2(height / pixelsPerPoint) : undefined, customHeight: Boolean(height), hidden: hiddenRows.has(row) },
				(rows.get(row) ?? []).join('')
			)
		})
		.join('')

	const filter = sheet.filter
	if (filter && Object.values(filter.columns ?? {}).some((column) => column.hidden?.length || column.condition)) {
		context.report.push(`“${sheet.name}”: the filter’s conditions aren’t written; its range is.`)
	}
	if (asValues.length) {
		const shown = asValues.slice(0, listedCells).join(', ')
		const more = asValues.length > listedCells ? ` and ${asValues.length - listedCells} more` : ''
		context.report.push(`“${sheet.name}”: ${asValues.length === 1 ? 'a formula' : `${asValues.length} formulas`} Excel can’t calculate went in as ${asValues.length === 1 ? 'its value' : 'their values'} (${shown}${more}).`)
	}
	if (namedCells) context.report.push(`“${sheet.name}”: named cells ($name =…) are plain formulas in Excel.`)

	const extent = positions.reduce((end, t) => ({ row: Math.max(end.row, t.at.row), col: Math.max(end.col, t.at.col) }), { row: 0, col: 0 })
	const tab = colorToHex(sheet.color, 'text')
	const merges = (sheet.merges ?? []).filter((merge) => parseCell(merge.split(':')[0]))
	const body =
		(tab ? xmlElement('sheetPr', {}, xmlElement('tabColor', { rgb: argb(tab) })) : '') +
		xmlElement('dimension', { ref: formatRange({ start: { row: 0, col: 0 }, end: extent }) }) +
		xmlElement('sheetViews', {}, xmlElement('sheetView', sheetViewAttributes(sheet, context.selected), paneXml(sheet))) +
		xmlElement('sheetFormatPr', { defaultRowHeight: 15 }) +
		colsXml(sheet) +
		(sheetData ? xmlElement('sheetData', {}, sheetData) : xmlElement('sheetData', {})) +
		(filter?.range ? xmlElement('autoFilter', { ref: filter.range }) : '') +
		(merges.length ? xmlElement('mergeCells', { count: merges.length }, merges.map((ref) => xmlElement('mergeCell', { ref })).join('')) : '')
	return xmlDeclaration + xmlElement('worksheet', { xmlns: mainNamespace, 'xmlns:r': relNamespace }, body)
}

/** Every cell to write, in row then column order: the cell lines, and the cells spills fill. */
function cellsToWrite(sheetId: string, context: WorksheetContext): CellToWrite[] {
	const targets = new Map<string, CellToWrite>()
	for (const cell of context.cells) {
		const at = parseCell(cell.cell)
		if (at) targets.set(cell.cell, { at: { row: at.row, col: at.col }, cell })
	}
	for (const target of [...targets.values()]) {
		// (By what the workbook spilled, not by the input's look: a typed formula, `$\operatorname{SOLVE}(…)$`, spills too.)
		if (!target.cell?.input) continue
		const spill = spillOf(sheetId, target.at, context.values)
		if (!spill) continue
		target.spill = spill
		for (let row = spill.start.row; row <= spill.end.row; row++) {
			for (let col = spill.start.col; col <= spill.end.col; col++) {
				const address = formatCell({ row, col })
				if (!targets.has(address)) targets.set(address, { at: { row, col } })
			}
		}
	}
	return [...targets.values()].sort((a, b) => a.at.row - b.at.row || a.at.col - b.at.col)
}

/** The area a formula's result spills over (anchor included), or undefined when it doesn't spill. */
function spillOf(sheetId: string, anchor: CellPosition, values: CalculatedValues): CellRange | undefined {
	const fromAnchor = (row: number, col: number) => {
		const source = values.spillSource(sheetId, row, col)
		return source?.row === anchor.row && source.col === anchor.col
	}
	let endCol = anchor.col
	while (fromAnchor(anchor.row, endCol + 1)) endCol++
	let endRow = anchor.row
	while (fromAnchor(endRow + 1, anchor.col)) endRow++
	if (endRow === anchor.row && endCol === anchor.col) return undefined
	return { start: anchor, end: { row: endRow, col: endCol } }
}

/** One `<c>`, and whether its formula went in as a value or was a named cell. */
function cellXml(
	sheetId: string,
	target: CellToWrite,
	cellOf: (row: number, col: number) => CellData | undefined,
	context: WorksheetContext
): { xml: string; asValue: boolean; named: boolean } {
	const { at, cell } = target
	const calculated = context.values.value(sheetId, at.row, at.col)
	// A rich value goes out as a number with a format to show it in, or as text (`math/export-form.ts`).
	const rich = isRich(calculated) ? xlsxForm(calculated, effectiveFormat(cell, cellOf)) : null
	const finite = withInfinityAsText(calculated)
	const value = rich === null ? finite : rich.kind === 'number' ? rich.number : rich.text
	// (Markdown emphasis round the input becomes Excel's bold, italic and strikethrough: `**5**` is a bold 5.)
	const style = context.styles.index(shownStyle(cell), rich?.kind === 'number' ? rich.format : effectiveFormat(cell, cellOf))
	const input = cell?.input ?? ''
	const shape = splitInput(input)
	const excelCell: ExcelCell = { value: calculated, comparesAtTop: shape.kind === 'formula' && comparesAtTop(shape), hasNamedRange: context.hasNamedRange }
	const formula = shape.kind === 'formula' ? excelFormula(expressionText(input, shape), shape.start, context.renames, excelCell) : null
	const isFormula = shape.kind === 'formula' && formula !== null

	let type: string | undefined
	let v: string | undefined
	if (typeof value === 'number') v = String(value)
	else if (typeof value === 'boolean') [type, v] = ['b', value ? '1' : '0']
	else if (isCellError(value)) [type, v] = ['e', excelErrors[value.error] ?? value.error]
	else if (typeof value === 'string') [type, v] = isFormula ? ['str', escapeXml(excelText(value))] : ['s', String(context.strings.index(value))]

	const f = formula === null ? '' : target.spill ? xmlElement('f', { t: 'array', ref: formatRange(target.spill) }, escapeXml(excelText(formula))) : xmlElement('f', {}, escapeXml(excelText(formula)))
	const content = f + (v === undefined ? '' : `<v>${v}</v>`)
	return {
		xml: xmlElement('c', { r: formatCell(at), s: style || undefined, t: type }, content),
		// (Text with `{{=…}}` in it goes in as the text it shows, as such a formula would.)
		asValue: shape.kind === 'template' || (shape.kind === 'formula' && formula === null),
		named: shape.kind === 'formula' && shape.name !== undefined && formula !== null
	}
}

/** What `excelFormula` may know about a cell beyond its text. */
export interface ExcelCell {
	/** The cell's calculated value: text tells a `+` at the formula's top joined text, so it goes out as `&`. */
	value?: CellValue
	/** Whether a top-level `=` compares (`comparesAtTop`); absent, it does, as after a formula's own `=`. */
	comparesAtTop?: boolean
	/** Whether the workbook has a named range of this name (a bare `e` is the constant only where it hasn't). */
	hasNamedRange?: (name: string) => boolean
}

/**
 * A formula input as Excel's formula text (no `=`): the one maths language's tree printed the way Excel reads
 * it (`excel-formula.ts`: `-2^2` goes out as `-(2^2)`, `×` as `*`), renamed sheets followed, newer functions
 * prefixed. Null when Excel can't calculate it: it doesn't parse, reads `$variables` or other notes, uses
 * notation or a function Excel doesn't have, or an open-ended range (`A2:B`).
 *
 * @param input - The input cut after its expression (`expressionText`), so closing emphasis isn't read.
 * @param start - Where the expression starts in the input (after `=`, or after `$name =`).
 * @param cell - What the cell knows beyond its text (`ExcelCell`).
 */
export function excelFormula(input: string, start: number, renames: ReadonlyMap<string, string>, cell: ExcelCell = {}): string | null {
	const parsed = parseExpression(input, start, { comparesAtTop: cell.comparesAtTop ?? true })
	if (!parsed.ok) return null
	const expression = excelExpression(parsed.node, input, { valueIsText: typeof cell.value === 'string', hasNamedRange: cell.hasNamedRange })
	if (expression === null) return null

	// (The spaces round the expression stay as written, as they always have.)
	const formula = `=${input.slice(start, parsed.node.start)}${expression}${input.slice(parsed.node.end)}`
	for (const token of tokenize(formula, 1)) {
		if (token.kind === 'variable' || token.kind === 'external' || token.kind === 'invalid') return null
		if (token.kind === 'function' && notInExcel.has(token.name)) return null
		if (token.kind === 'reference' && token.ref.end) {
			const { start: a, end: b } = token.ref
			const openEnded = (a.row === undefined) !== (b.row === undefined) || (a.col === undefined) !== (b.col === undefined)
			if (openEnded) return null
		}
	}
	const renamed = renameSheets(formula, renames)
	return rewriteFunctions(renamed, (name) => (worksheetFunctions.has(name) ? `_xlfn._xlws.${name}` : prefixedFunctions.has(name) ? `_xlfn.${name}` : name)).slice(1)
}

/** A sheet view's attributes: hidden gridlines and headings (Excel leaves out what shows), and whether its tab is the one selected. */
function sheetViewAttributes(sheet: SheetData, selected: boolean) {
	return {
		showGridLines: showsFramePart(sheet, 'gridlines') ? undefined : 0,
		showRowColHeaders: showsFramePart(sheet, 'headings') ? undefined : 0,
		tabSelected: selected,
		workbookViewId: 0
	}
}

/** The frozen pane of a sheet view, or nothing. */
function paneXml(sheet: SheetData): string {
	const rows = sheet.frozenRows ?? 0
	const cols = sheet.frozenCols ?? 0
	if (rows <= 0 && cols <= 0) return ''
	const activePane = rows > 0 && cols > 0 ? 'bottomRight' : rows > 0 ? 'bottomLeft' : 'topRight'
	return xmlElement('pane', {
		xSplit: cols > 0 ? cols : undefined,
		ySplit: rows > 0 ? rows : undefined,
		topLeftCell: formatCell({ row: rows, col: cols }),
		activePane,
		state: 'frozen'
	})
}

/** The `<cols>` of column widths and hidden columns, or nothing. */
function colsXml(sheet: SheetData): string {
	const widths = sheet.cols ?? {}
	const hidden = new Set(sheet.hiddenCols ?? [])
	const indexes = [...new Set([...Object.keys(widths).map(Number), ...hidden])].filter((i) => Number.isInteger(i) && i >= 0).sort((a, b) => a - b)
	if (!indexes.length) return ''
	const cols = indexes.map((i) => {
		const px = widths[i]
		const width = px ? Math.round(((px - columnPadding) / pixelsPerChar) * 256) / 256 : undefined
		return xmlElement('col', { min: i + 1, max: i + 1, width, customWidth: px !== undefined, hidden: hidden.has(i) })
	})
	return xmlElement('cols', {}, cols.join(''))
}

/** Rounds to two decimals. */
const round2 = (n: number) => Math.round(n * 100) / 100

/** `#rrggbb` → Excel's `FFRRGGBB`. */
const argb = (hex: string) => `FF${hex.slice(1).toUpperCase()}`

// ─── Shared strings ───────────────────────────────────────────────────────────────────────

/**
 * Text as Excel stores it in a string: characters XML can't hold written as Excel's `_xHHHH_`
 * escapes, and text that already looks like one (`_x0041_`) protected with `_x005F_`, so reading it
 * back gives the same text.
 */
function excelText(text: string): string {
	return text
		.replace(/_(x[0-9A-Fa-f]{4}_)/g, '_x005F_$1')
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, (ch) => `_x${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`)
}

/** The workbook's shared strings, each written once. */
class SharedStrings {
	private readonly indexes = new Map<string, number>()
	private uses = 0

	/** The index of a string, added when new. */
	index(text: string): number {
		this.uses++
		let index = this.indexes.get(text)
		if (index === undefined) this.indexes.set(text, (index = this.indexes.size))
		return index
	}

	/** The shared strings part. */
	xml(): string {
		const items = [...this.indexes.keys()].map((text) => `<si>${xmlElement('t', { 'xml:space': /^\s|\s$|\n/.test(text) ? 'preserve' : undefined }, escapeXml(excelText(text)))}</si>`)
		return xmlDeclaration + xmlElement('sst', { xmlns: mainNamespace, count: this.uses, uniqueCount: this.indexes.size }, items.join(''))
	}
}

// ─── Styles ───────────────────────────────────────────────────────────────────────────────

/**
 * The workbook's styles part, built as cells are written: each distinct font, fill, border, number
 * format and cell format once. Index 0 of each is Excel's default (Calibri 11, no fill, no border,
 * General), and fill 1 is the `gray125` Excel requires.
 */
class StyleTable {
	private readonly fonts = ['<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>']
	private readonly fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>']
	private readonly borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>']
	private readonly codes = new Map<string, number>()
	private readonly xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']

	/** The cell format index for a style and number format (0 for none). */
	index(style: CellStyle | undefined, format: NumberFormat | undefined): number {
		const numFmtId = this.numberFormat(format)
		const fontId = indexOf(this.fonts, fontXml(style))
		const fillId = indexOf(this.fills, fillXml(style))
		const borderId = indexOf(this.borders, borderXml(style))
		const alignment = alignmentXml(style)
		const xf = xmlElement(
			'xf',
			{
				numFmtId,
				fontId,
				fillId,
				borderId,
				xfId: 0,
				applyNumberFormat: numFmtId > 0,
				applyFont: fontId > 0,
				applyFill: fillId > 1,
				applyBorder: borderId > 0,
				applyAlignment: Boolean(alignment)
			},
			alignment
		)
		return indexOf(this.xfs, xf)
	}

	/** The styles part. */
	xml(): string {
		const numFmts = [...this.codes].map(([code, id]) => xmlElement('numFmt', { numFmtId: id, formatCode: code })).join('')
		const list = (name: string, items: string[]) => xmlElement(name, { count: items.length }, items.join(''))
		const body =
			(numFmts ? xmlElement('numFmts', { count: this.codes.size }, numFmts) : '') +
			list('fonts', this.fonts) +
			list('fills', this.fills) +
			list('borders', this.borders) +
			xmlElement('cellStyleXfs', { count: 1 }, '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>') +
			list('cellXfs', this.xfs) +
			xmlElement('cellStyles', { count: 1 }, '<cellStyle name="Normal" xfId="0" builtinId="0"/>')
		return xmlDeclaration + xmlElement('styleSheet', { xmlns: mainNamespace }, body)
	}

	/** The number format id for a format, registering a custom code when no built-in fits. */
	private numberFormat(format: NumberFormat | undefined): number {
		const written = writeNumberFormat(format)
		if (!written) return 0
		if ('id' in written) return written.id
		let id = this.codes.get(written.code)
		if (id === undefined) this.codes.set(written.code, (id = firstCustomFormatId + this.codes.size))
		return id
	}
}

/** The index of an item in a list, added at the end when new. */
function indexOf(list: string[], item: string): number {
	const at = list.indexOf(item)
	if (at !== -1) return at
	list.push(item)
	return list.length - 1
}

/** A `<font>` for a style: Calibri 11 with its flags and colour. */
function fontXml(style: CellStyle | undefined): string {
	const color = colorToHex(style?.color, 'text')
	const flags = (style?.bold ? '<b/>' : '') + (style?.italic ? '<i/>' : '') + (style?.strike ? '<strike/>' : '') + (style?.underline ? '<u/>' : '')
	const colorXml = color ? xmlElement('color', { rgb: argb(color) }) : '<color theme="1"/>'
	return `<font>${flags}<sz val="11"/>${colorXml}<name val="Calibri"/><family val="2"/><scheme val="minor"/></font>`
}

/** A `<fill>` for a style: solid in its fill colour, or none. */
function fillXml(style: CellStyle | undefined): string {
	const color = colorToHex(style?.fill, 'fill')
	if (!color) return '<fill><patternFill patternType="none"/></fill>'
	return `<fill><patternFill patternType="solid">${xmlElement('fgColor', { rgb: argb(color) })}<bgColor indexed="64"/></patternFill></fill>`
}

/** A `<border>` for a style; sides in the order Excel's schema requires. */
function borderXml(style: CellStyle | undefined): string {
	const sides = (['left', 'right', 'top', 'bottom'] as const).map((side) => {
		const border = style?.border?.[side]
		if (!border) return `<${side}/>`
		const color = colorToHex(border.color, 'text')
		return xmlElement(side, { style: border.style }, color ? xmlElement('color', { rgb: argb(color) }) : '<color auto="1"/>')
	})
	return `<border>${sides.join('')}<diagonal/></border>`
}

/** An `<alignment>` for a style, or '' when it has none. */
function alignmentXml(style: CellStyle | undefined): string {
	if (!style?.align && !style?.valign && !style?.wrap) return ''
	const vertical = style.valign === 'middle' ? 'center' : style.valign
	return xmlElement('alignment', { horizontal: style.align, vertical, wrapText: style.wrap })
}
