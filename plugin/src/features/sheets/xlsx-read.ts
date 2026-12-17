/*
	──────────────────────────────
	     Reading Excel workbooks
	──────────────────────────────
	An `.xlsx` file (a zip of XML parts, ECMA-376) → a spreadsheet, plus a report of what couldn't
	come along. Unzipping is fflate's; the XML is our own small reader (`xlsx-xml.ts`).

	What comes along: every worksheet in tab order, values (numbers, shared and inline strings,
	booleans, errors, ISO dates), formulas the engine can calculate (shared formulas expanded per
	cell, array formulas as one formula that spills), number formats, fonts' bold, italic,
	underline, strike and colour, solid fills, alignment, wrap, borders, merges, column widths, row
	heights, hidden rows and columns, frozen panes, tab colours, the filter's range, and workbook
	names that point at a range.

	→ KEY: a formula the engine can't calculate comes in as its last calculated value, and the
	  report names the cells.
	→ KEY: a stored format that the cell's input already implies is dropped (`xlsx-input.ts`), so a
	  file written here reads back as the spreadsheet it was written from.
	→ NOTE: dates before 1900-03-01 come in one day off: Excel counts a 29 February 1900 that never
	  was. Nothing real sits there; not worth the special case.
*/

import { strFromU8, unzipSync } from 'fflate'
import { formatCell, formatRange, maxCols, parseCell, parseRange, quoteSheetName, type CellPosition, type CellRange } from './address'
import { effectiveFormat } from './display'
import { dateSerial } from './engine/dates'
import { shiftFormula } from './engine/refs'
import { tokenize } from './engine/tokens'
import { Workbook } from './engine/workbook'
import { emptySpreadsheet, type BorderSide, type CellData, type CellStyle, type CellValue, type NamedRangeData, type NumberFormat, type SheetData, type Spreadsheet } from './model'
import { importFormula, renameSheets, sameFormat, typedInput } from './xlsx-input'
import { formatCodeShows } from './format-code'
import { columnPadding, hexToColor, pixelsPerChar, pixelsPerPoint, readColor, readNumberFormat, readPalette, type ExcelPalette } from './xlsx-styles'
import { attr, child, children, parseXml, textOf, type XmlBudget, type XmlElement } from './xlsx-xml'

/** A file brought in as a spreadsheet, and what couldn't come along, in words. */
export interface ImportResult {
	spreadsheet: Spreadsheet
	/** One sentence per thing left behind or changed; empty when everything came along. */
	report: string[]
}

/** How much an import takes on, so an enormous or hostile file fails quickly with a clear message. */
export interface ImportLimits {
	/** The most an `.xlsx` file's XML parts may hold together, unpacked, in bytes. */
	maxBytes: number
	/** The most cells a file may bring in, across all its sheets. */
	maxCells: number
}

/** The limits imports run with: 64 MB of XML and 250,000 cells, far past what a note-sized spreadsheet holds. */
export const importLimits: ImportLimits = { maxBytes: 64 * 1_048_576, maxCells: 250_000 }

/** The error for a file with more cells than `maxCells`. */
export function tooManyCells(maxCells: number): Error {
	return new Error(`This file is too large to import: it has more than ${maxCells.toLocaleString('en-US')} cells.`)
}

/** The error for a file whose XML holds more nodes than the import allows. */
function tooManyNodes(maxNodes: number): Error {
	return new Error(`This file is too large to import: its sheets hold more than ${maxNodes.toLocaleString('en-US')} pieces of XML (cells, text, formatting runs and the like).`)
}

/** How many XML nodes (elements and texts) a file may have per cell allowed: a cell is `<c>`, `<v>`, maybe `<f>` and their texts, and a string a shared `<si><t>` with its text. */
const nodesPerCell = 10

/** Past this many columns, a `<col>` range is a sheet-wide default rather than widths someone set. */
const maxColumnSpan = 1000

/** How many cell addresses a report sentence lists before "and N more". */
const listedCells = 8

/** Relationship types, by the last part of their URI. */
const relTypes = {
	officeDocument: /\/officeDocument$/,
	worksheet: /\/worksheet$/,
	chartsheet: /\/chartsheet$/,
	sharedStrings: /\/sharedStrings$/,
	styles: /\/styles$/,
	theme: /\/theme$/,
	pivot: /\/pivotTable$/
}

/**
 * Reads an `.xlsx` file.
 *
 * @param bytes - The file's contents.
 * @param limits - How large a file may be; `importLimits` by default.
 * @throws Error when the file isn't a zip, has no workbook part (not an Excel workbook), or is larger than the limits.
 */
export function readXlsx(bytes: Uint8Array, limits: ImportLimits = importLimits): ImportResult {
	const pkg = openPackage(bytes, limits)
	const budget: Budget = { maxCells: limits.maxCells, cells: limits.maxCells, covered: limits.maxCells }
	const arrays: ArrayFormula[] = []
	const report: string[] = []

	const workbookPath = pkg.rels('').find((rel) => relTypes.officeDocument.test(rel.type))?.target ?? 'xl/workbook.xml'
	const workbook = pkg.xml(workbookPath)
	if (!workbook) throw new Error('This file has no workbook in it; it may not be an Excel (.xlsx) file.')
	const workbookRels = pkg.rels(workbookPath)
	const relPart = (pattern: RegExp) => workbookRels.find((rel) => pattern.test(rel.type))?.target

	const styles = pkg.xml(relPart(relTypes.styles))
	const palette = readPalette(pkg.xml(relPart(relTypes.theme)), styles)
	const xfs = readCellFormats(styles, palette)
	const shared = readSharedStrings(pkg.xml(relPart(relTypes.sharedStrings)))
	const date1904 = ['1', 'true'].includes(attr(child(workbook, 'workbookPr'), 'date1904') ?? '')
	if (workbookRels.some((rel) => relTypes.pivot.test(rel.type)) || pkg.has(/^xl\/pivotTables\//)) report.push('Pivot tables were left out; their cells came in as values.')

	const listed = children(child(workbook, 'sheets'), 'sheet')
	const names = sheetNames(listed.map((sheet) => attr(sheet, 'name') ?? ''), report)
	const spreadsheet = emptySpreadsheet()
	spreadsheet.sheets = []

	const definedNames = readDefinedNames(workbook, names, report)
	spreadsheet.names = definedNames
	const nameSet = new Set(definedNames.map((name) => name.name.toLowerCase()))

	for (const [index, entry] of listed.entries()) {
		const id = attr(entry, 'id')
		const rel = workbookRels.find((r) => r.id === id)
		const name = names.renamed[index]
		if (!rel || !relTypes.worksheet.test(rel.type)) {
			report.push(`“${name}” is a chart sheet or another kind of sheet, and was left out.`)
			continue
		}
		const sheetId = `s${spreadsheet.sheets.length + 1}`
		const read = readWorksheet(pkg, rel.target, {
			sheetId,
			name,
			order: spreadsheet.sheets.length,
			shared,
			xfs,
			palette,
			date1904,
			names: nameSet,
			report,
			budget,
			arrays
		})
		if (attr(entry, 'state') === 'hidden' || attr(entry, 'state') === 'veryHidden') report.push(`“${name}” was a hidden sheet; it shows here like the others.`)
		spreadsheet.sheets.push(read.sheet)
		// One at a time: spreading a big array into push() overflows the call stack in V8.
		for (const cell of read.cells) spreadsheet.cells.push(cell)
	}
	if (!spreadsheet.sheets.length) spreadsheet.sheets = emptySpreadsheet().sheets

	applyRenames(spreadsheet, names.changes)
	reportShortArrays(spreadsheet, arrays, report)
	return { spreadsheet, report }
}

/** An array formula that came along as a formula: its sheet, cell, and the area Excel filled with it. */
interface ArrayFormula {
	sheetId: string
	sheetName: string
	range: CellRange
}

/**
 * Reports array formulas whose result here doesn't fill the area Excel filled (a legacy Ctrl+Shift+Enter
 * formula over a range, say): the file's values in the rest of that area weren't brought in.
 */
function reportShortArrays(spreadsheet: Spreadsheet, arrays: readonly ArrayFormula[], report: string[]) {
	const multi = arrays.filter((a) => a.range.start.row !== a.range.end.row || a.range.start.col !== a.range.end.col)
	if (!multi.length) return
	const workbook = new Workbook(spreadsheet)
	const short = multi.filter(({ sheetId, range }) => {
		for (let row = range.start.row; row <= range.end.row; row++) {
			for (let col = range.start.col; col <= range.end.col; col++) {
				if (row === range.start.row && col === range.start.col) continue
				const source = workbook.spillSource(sheetId, row, col)
				if (source?.row !== range.start.row || source.col !== range.start.col) return true
			}
		}
		return false
	})
	for (const sheetName of new Set(short.map((a) => a.sheetName))) {
		const ranges = short.filter((a) => a.sheetName === sheetName).map((a) => formatRange(a.range))
		report.push(`“${sheetName}”: array formulas whose results here don’t fill the cells they filled in Excel, so the rest of those cells are empty (${listed(ranges)}).`)
	}
}

/** Up to `listedCells` items joined, then "and N more". */
function listed(items: readonly string[]): string {
	const more = items.length > listedCells ? ` and ${items.length - listedCells} more` : ''
	return items.slice(0, listedCells).join(', ') + more
}

// ─── The package ──────────────────────────────────────────────────────────────────────────

/** One relationship of a part: its id, type URI and target part path. */
interface Relationship {
	id: string
	type: string
	/** The target's path inside the package, resolved and without a leading `/`. */
	target: string
}

/** An opened zip: its parts by lower-case path. */
interface Package {
	/** A part's XML, or undefined when it isn't there. */
	xml(path: string | undefined): XmlElement | undefined
	/** A part's relationships (from `_rels/<name>.rels` beside it); `''` for the package's own. */
	rels(path: string): Relationship[]
	/** Whether any part's path matches. */
	has(pattern: RegExp): boolean
}

/**
 * Unzips a package's XML parts and gives access to them. Other parts (images, embedded files) are
 * never unpacked.
 *
 * → KEY: memory is bounded: the budget is checked against each part's declared size before it is
 *   unpacked, and fflate unpacks a part into a buffer of exactly that size. Time isn't, quite: a part
 *   lying about its size is still inflated to the end of its stream, which the zip's own size bounds
 *   (deflate expands at most about 1000 to 1).
 * → KEY: parsing is bounded too: at most `nodesPerCell` × `maxCells` XML nodes across all parts,
 *   so 64 MB of `<c/>` can't become millions of objects before the cell count is checked.
 *
 * @param limits - The most the XML parts may hold together, unpacked, and the cell limit elements are counted against.
 * @throws Error when the file isn't a zip, or its XML is bigger than the limits.
 */
function openPackage(bytes: Uint8Array, limits: ImportLimits): Package {
	const { maxBytes, maxCells } = limits
	const nodeBudget: XmlBudget = { nodes: maxCells * nodesPerCell, tooLarge: () => tooManyNodes(maxCells * nodesPerCell) }
	let files: Record<string, Uint8Array>
	const names: string[] = []
	let total = 0
	try {
		files = unzipSync(bytes, {
			filter: (file) => {
				names.push(file.name.replace(/^\/+/, '').toLowerCase())
				if (!/\.(xml|rels)$/i.test(file.name)) return false
				total += file.originalSize
				return total <= maxBytes
			}
		})
	} catch (error) {
		throw new Error('This file isn’t a valid Excel (.xlsx) file: it couldn’t be unzipped.', { cause: error })
	}
	if (total > maxBytes) throw new Error(`This file is too large to import: its sheets hold more than ${Math.round(maxBytes / 1_048_576)} MB of data.`)
	const byPath = new Map(Object.entries(files).map(([path, data]) => [path.replace(/^\/+/, '').toLowerCase(), data]))
	const cache = new Map<string, XmlElement | undefined>()

	const xml = (path: string | undefined) => {
		if (!path) return undefined
		const key = path.toLowerCase()
		if (!cache.has(key)) {
			const data = byPath.get(key)
			cache.set(key, data ? parseXml(strFromU8(data), nodeBudget) : undefined)
		}
		return cache.get(key)
	}

	const rels = (path: string): Relationship[] => {
		const slash = path.lastIndexOf('/')
		const folder = path.slice(0, slash + 1)
		const relsPath = `${folder}_rels/${path.slice(slash + 1)}.rels`
		return children(xml(relsPath), 'Relationship').map((rel) => ({
			id: attr(rel, 'Id') ?? '',
			type: attr(rel, 'Type') ?? '',
			target: resolvePath(folder, attr(rel, 'Target') ?? '')
		}))
	}

	return { xml, rels, has: (pattern) => names.some((path) => pattern.test(path)) }
}

/** A relationship target resolved against the folder of the part it belongs to. */
function resolvePath(folder: string, target: string): string {
	if (target.startsWith('/')) return target.slice(1)
	const parts = (folder + target).split('/')
	const out: string[] = []
	for (const part of parts) {
		if (part === '..') out.pop()
		else if (part !== '.' && part !== '') out.push(part)
	}
	return out.join('/')
}

// ─── Workbook parts ───────────────────────────────────────────────────────────────────────

/** The shared strings: plain text of each `<si>`, rich runs joined, phonetic hints left out. */
function readSharedStrings(part: XmlElement | undefined): string[] {
	return children(part, 'si').map(stringItem)
}

/** The text of a string item (`<si>` or `<is>`): its `<t>`, or its runs' `<t>`s joined. */
function stringItem(item: XmlElement): string {
	const plain = child(item, 't')
	const text = plain ? textOf(plain) : children(item, 'r').map((run) => textOf(child(run, 't'))).join('')
	return unescapeExcel(text)
}

/** Excel's `_xHHHH_` escapes (for characters XML can't hold) replaced by the characters. */
function unescapeExcel(text: string): string {
	if (!text.includes('_x')) return text
	return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

/** A cell format (`<xf>` of `cellXfs`) as our style and number format. */
interface CellFormat {
	style?: CellStyle
	format?: NumberFormat
}

/** Every cell format of the styles part, by index. */
function readCellFormats(styles: XmlElement | undefined, palette: ExcelPalette): CellFormat[] {
	const codes = new Map<number, string>()
	for (const numFmt of children(child(styles, 'numFmts'), 'numFmt')) codes.set(Number(attr(numFmt, 'numFmtId')), attr(numFmt, 'formatCode') ?? '')

	const fontList = children(child(styles, 'fonts'), 'font')
	const defaultColor = readColor(child(fontList[0], 'color'), palette) ?? '#000000'
	const fonts = fontList.map((font) => readFont(font, palette, defaultColor))
	const fills = children(child(styles, 'fills'), 'fill').map((fill) => readFill(fill, palette))
	const borders = children(child(styles, 'borders'), 'border').map((border) => readBorder(border, palette))

	return children(child(styles, 'cellXfs'), 'xf').map((xf) => {
		const style: CellStyle = {
			...fonts[Number(attr(xf, 'fontId') ?? 0)],
			...fills[Number(attr(xf, 'fillId') ?? 0)],
			...borders[Number(attr(xf, 'borderId') ?? 0)],
			...readAlignment(child(xf, 'alignment'))
		}
		const format = readNumberFormat(Number(attr(xf, 'numFmtId') ?? 0), codes)
		return { style: Object.keys(style).length ? style : undefined, format }
	})
}

/** Whether a flag element (`<b/>`, `<b val="0"/>`) is on. */
function flag(element: XmlElement | undefined): boolean {
	if (!element) return false
	const value = attr(element, 'val')
	return value === undefined || !['0', 'false', 'none'].includes(value)
}

/** A font's part of a style: bold, italic, underline, strike and a colour other than the workbook's default. */
function readFont(font: XmlElement, palette: ExcelPalette, defaultColor: string): CellStyle {
	const style: CellStyle = {}
	if (flag(child(font, 'b'))) style.bold = true
	if (flag(child(font, 'i'))) style.italic = true
	if (flag(child(font, 'u'))) style.underline = true
	if (flag(child(font, 'strike'))) style.strike = true
	const color = readColor(child(font, 'color'), palette)
	if (color && color !== defaultColor) style.color = hexToColor(color, 'text')
	return style
}

/** A fill's part of a style: a solid fill's colour. Patterns other than solid are left out. */
function readFill(fill: XmlElement, palette: ExcelPalette): CellStyle {
	const pattern = child(fill, 'patternFill')
	if (attr(pattern, 'patternType') !== 'solid') return {}
	const color = readColor(child(pattern, 'fgColor'), palette) ?? readColor(child(pattern, 'bgColor'), palette)
	return color ? { fill: hexToColor(color, 'fill') } : {}
}

/** Excel's border styles → ours (the nearest look). */
const borderStyles: Record<string, BorderSide['style']> = {
	thin: 'thin',
	hair: 'dotted',
	medium: 'medium',
	thick: 'thick',
	dashed: 'dashed',
	mediumDashed: 'dashed',
	dashDot: 'dashed',
	mediumDashDot: 'dashed',
	slantDashDot: 'dashed',
	dashDotDot: 'dotted',
	mediumDashDotDot: 'dotted',
	dotted: 'dotted',
	double: 'double'
}

/** A border's part of a style: each side with a style. */
function readBorder(border: XmlElement, palette: ExcelPalette): CellStyle {
	const sides: NonNullable<CellStyle['border']> = {}
	for (const side of ['top', 'right', 'bottom', 'left'] as const) {
		const element = child(border, side)
		const style = borderStyles[attr(element, 'style') ?? '']
		if (!style) continue
		const color = readColor(child(element, 'color'), palette)
		sides[side] = color && color !== '#000000' ? { style, color: hexToColor(color, 'text') } : { style }
	}
	return Object.keys(sides).length ? { border: sides } : {}
}

/** An `<alignment>` as our alignment and wrap. */
function readAlignment(alignment: XmlElement | undefined): CellStyle {
	const style: CellStyle = {}
	const horizontal = attr(alignment, 'horizontal')
	if (horizontal === 'left' || horizontal === 'right') style.align = horizontal
	else if (horizontal === 'center' || horizontal === 'centerContinuous') style.align = 'center'
	const vertical = attr(alignment, 'vertical')
	if (vertical === 'top' || vertical === 'bottom') style.valign = vertical
	else if (vertical === 'center') style.valign = 'middle'
	const wrap = attr(alignment, 'wrapText')
	if (wrap === '1' || wrap === 'true') style.wrap = true
	return style
}

/** The sheets' names as they will be here, and the renames needed for our naming rules. */
interface SheetNames {
	/** The name of each listed sheet, in the workbook's order. */
	renamed: string[]
	/** Excel name → new name, for the ones that changed. */
	changes: Map<string, string>
	/** Excel name, lower case → the name here, for every sheet (references may differ in case). */
	byLower: Map<string, string>
}

/** Characters Excel allows in sheet names and we don't. */
const unsafeNameChars = /[|#^[\]\\]/g

/** Sheet names that follow our rules (no `| # ^ [ ] \`, at most 100 characters, unique), renaming where needed. */
function sheetNames(original: string[], report: string[]): SheetNames {
	const taken = new Set<string>()
	const suffixes = new Map<string, number>()
	const changes = new Map<string, string>()
	const renamed = original.map((name, i) => {
		const base = name.replace(unsafeNameChars, '-').trim().slice(0, 100) || `Sheet ${i + 1}`
		let next = base
		// The next suffix to try is kept per base name, so a thousand sheets of one name don't each count up from 2.
		let n = suffixes.get(base.toLowerCase()) ?? 2
		for (; taken.has(next.toLowerCase()); n++) next = `${base} ${n}`
		suffixes.set(base.toLowerCase(), n)
		taken.add(next.toLowerCase())
		if (next !== name) {
			changes.set(name, next)
			report.push(`The sheet “${name}” is called “${next}” here (sheet names can’t hold | # ^ [ ] or \\); formulas naming it follow, text inside INDIRECT doesn’t.`)
		}
		return next
	})
	const byLower = new Map(original.map((name, i) => [name.toLowerCase(), renamed[i]]))
	return { renamed, changes, byLower }
}

/** Workbook names that point at one range (`Sheet1!$A$1:$B$4`), as named ranges. Others are reported. */
function readDefinedNames(workbook: XmlElement, names: SheetNames, report: string[]): NamedRangeData[] {
	const out: NamedRangeData[] = []
	const skipped: string[] = []
	for (const element of children(child(workbook, 'definedNames'), 'definedName')) {
		const name = attr(element, 'name') ?? ''
		// Print areas, print titles and the filter's own range are Excel's bookkeeping.
		if (name.startsWith('_xlnm.') || attr(element, 'hidden') === '1') continue
		const range = namedRange(textOf(element).trim(), names)
		const valid = /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && !parseCell(name) && attr(element, 'localSheetId') === undefined
		if (range && valid) out.push({ name, range })
		else skipped.push(name)
	}
	if (skipped.length) report.push(`Names that aren’t one range on the workbook were left out: ${skipped.join(', ')}.`)
	return out
}

/** `Sheet1!$A$1:$B$4` → `Sheet1!A1:B4` with the sheet's name as it is here; null for anything but one range on a sheet. */
function namedRange(text: string, names: SheetNames): string | null {
	const tokens = tokenize(text)
	const token = tokens[0]
	if (tokens.length !== 1 || token.kind !== 'reference' || token.ref.sheet === undefined) return null
	const sheet = names.byLower.get(token.ref.sheet.toLowerCase()) ?? token.ref.sheet
	const range = parseRange(text.slice(text.lastIndexOf('!') + 1))
	return range ? `${quoteSheetName(sheet)}!${formatRange(range)}` : null
}

/** Rewrites formulas that name a renamed sheet. */
function applyRenames(spreadsheet: Spreadsheet, changes: ReadonlyMap<string, string>) {
	if (!changes.size) return
	for (const cell of spreadsheet.cells) {
		if (cell.input?.startsWith('=')) cell.input = renameSheets(cell.input, changes)
	}
}

// ─── Worksheets ───────────────────────────────────────────────────────────────────────────

/** What reading one worksheet needs from the workbook. */
interface SheetContext {
	sheetId: string
	name: string
	order: number
	shared: readonly string[]
	xfs: readonly CellFormat[]
	palette: ExcelPalette
	date1904: boolean
	/** The named ranges that came along, lower case: formulas naming others stay values. */
	names: ReadonlySet<string>
	report: string[]
	/** What's left of the import's limits: cells still allowed, and cells array formulas and merges may still cover. */
	budget: Budget
	/** Array formulas that came along, collected for `reportShortArrays`. */
	arrays: ArrayFormula[]
}

/** Days between Excel's 1904 date system and the 1900 one. */
const days1904 = 1462

/** One worksheet's sheet line and cells. */
function readWorksheet(pkg: Package, path: string, context: SheetContext): { sheet: SheetData; cells: CellData[] } {
	const root = pkg.xml(path)
	const sheet: SheetData = { sheet: context.sheetId, name: context.name, order: context.order }
	if (!root) {
		context.report.push(`“${context.name}” couldn’t be read and came in empty.`)
		return { sheet, cells: [] }
	}

	readSheetLayout(root, sheet, context.palette, context.budget)
	const cells = readCells(root, context)
	const merged = mergesOf(root)
	if (merged.length) {
		sheet.merges = merged.map(formatRange)
		dropCovered(cells, merged, context.budget)
	}
	dropImpliedFormats(cells)
	reportLeftOut(pkg, path, root, context)
	return { sheet, cells }
}

/** Column widths, row heights, hidden lines, frozen panes, tab colour and the filter's range. */
function readSheetLayout(root: XmlElement, sheet: SheetData, palette: ExcelPalette, budget: Budget) {
	const tab = readColor(child(child(root, 'sheetPr'), 'tabColor'), palette)
	if (tab) sheet.color = hexToColor(tab, 'text')

	const cols: Record<string, number> = {}
	const hiddenCols = new Set<number>()
	for (const col of children(child(root, 'cols'), 'col')) {
		const min = Number(attr(col, 'min')) - 1
		const max = Math.min(Number(attr(col, 'max')) - 1, maxCols - 1)
		if (!(min >= 0) || !(max >= min) || max - min > maxColumnSpan) continue
		// Every column a range names is work; overlapping ranges repeated many times are spent against the same budget as cells.
		const span = max - min + 1
		if (span > budget.covered) break
		budget.covered -= span
		const width = Number(attr(col, 'width'))
		const custom = attr(col, 'customWidth') === '1' || attr(col, 'customWidth') === 'true'
		const hidden = attr(col, 'hidden') === '1' || attr(col, 'hidden') === 'true'
		for (let i = min; i <= max; i++) {
			if (custom && width > 0) cols[i] = Math.round(width * pixelsPerChar + columnPadding)
			if (hidden) hiddenCols.add(i)
		}
	}
	if (Object.keys(cols).length) sheet.cols = cols
	if (hiddenCols.size) sheet.hiddenCols = [...hiddenCols].sort((a, b) => a - b)

	const rows: Record<string, number> = {}
	const hiddenRows = new Set<number>()
	for (const row of children(child(root, 'sheetData'), 'row')) {
		const index = Number(attr(row, 'r')) - 1
		if (!(index >= 0)) continue
		const height = Number(attr(row, 'ht'))
		if ((attr(row, 'customHeight') === '1' || attr(row, 'customHeight') === 'true') && height > 0) rows[index] = Math.round(height * pixelsPerPoint)
		if (attr(row, 'hidden') === '1' || attr(row, 'hidden') === 'true') hiddenRows.add(index)
	}
	if (Object.keys(rows).length) sheet.rows = rows
	if (hiddenRows.size) sheet.hiddenRows = [...hiddenRows].sort((a, b) => a - b)

	const view = child(child(root, 'sheetViews'), 'sheetView')
	// (Excel writes `0`; the schema's boolean also allows `false`.)
	const off = (name: string) => attr(view, name) === '0' || attr(view, name) === 'false'
	if (off('showGridLines')) sheet.gridlines = false
	if (off('showRowColHeaders')) sheet.headings = false
	const pane = child(view, 'pane')
	const state = attr(pane, 'state')
	if (state === 'frozen' || state === 'frozenSplit') {
		const frozenRows = Math.round(Number(attr(pane, 'ySplit') ?? 0))
		const frozenCols = Math.round(Number(attr(pane, 'xSplit') ?? 0))
		if (frozenRows > 0) sheet.frozenRows = frozenRows
		if (frozenCols > 0) sheet.frozenCols = frozenCols
	}

	const filter = parseRange(attr(child(root, 'autoFilter'), 'ref') ?? '')
	if (filter) sheet.filter = { range: formatRange(filter), columns: {} }
}

/** A formula shared by several cells: its text where it is written, and that cell. */
interface SharedFormula {
	text: string
	at: CellPosition
}

/** The sheet's cells, in row-major order. */
function readCells(root: XmlElement, context: SheetContext): CellData[] {
	const cells: CellData[] = []
	const sharedFormulas = new Map<string, SharedFormula>()
	// Cells an array formula's result fills (its own cell excluded), by address: what the file holds there is only its last result.
	const spilled = new Set<string>()
	const asValues: string[] = []
	let row = -1

	for (const rowElement of children(child(root, 'sheetData'), 'row')) {
		const written = Number(attr(rowElement, 'r'))
		row = written >= 1 ? written - 1 : row + 1
		let col = -1
		for (const cellElement of children(rowElement, 'c')) {
			if (--context.budget.cells < 0) throw tooManyCells(context.budget.maxCells)
			const at = parseCell(attr(cellElement, 'r') ?? '')
			col = at ? at.col : col + 1
			const position = { row: at ? at.row : row, col }
			const xf = context.xfs[Number(attr(cellElement, 's') ?? 0)] ?? {}
			const format = xf.format && { ...xf.format }
			const address = formatCell(position)
			const covered = spilled.has(address)
			const value = covered ? null : cellValue(cellElement, context, format)
			const formula: CellFormula = covered ? { written: false } : cellFormula(cellElement, position, sharedFormulas, context.names)

			let entry: { input: string; format?: NumberFormat }
			if (formula.input && (!formula.spill || cover(formula.spill, spilled, context.budget))) {
				entry = { input: formula.input, format }
				if (formula.spill) context.arrays.push({ sheetId: context.sheetId, sheetName: context.name, range: formula.spill })
			} else {
				if (formula.written) asValues.push(address)
				entry = typedInput(value, format)
			}

			const cell: CellData = { sheet: context.sheetId, cell: address }
			if (entry.input) cell.input = entry.input
			if (entry.format) cell.format = entry.format
			if (xf.style) cell.style = structuredClone(xf.style)
			if (cell.input !== undefined || cell.style || cell.format) cells.push(cell)
		}
	}

	if (asValues.length) {
		const shown = asValues.slice(0, listedCells).join(', ')
		const more = asValues.length > listedCells ? ` and ${asValues.length - listedCells} more` : ''
		context.report.push(`“${context.name}”: ${asValues.length === 1 ? 'a formula' : `${asValues.length} formulas`} the engine can’t calculate came in as ${asValues.length === 1 ? 'its value' : 'their values'} (${shown}${more}).`)
	}
	return cells
}

/** What's left of an import's limits, counted down as the file is read. */
interface Budget {
	/** The limit on cells, for the message. */
	maxCells: number
	/** Cells still allowed. */
	cells: number
	/** Cells array formulas and merges may still cover (each covered cell is remembered by address). */
	covered: number
}

/**
 * Adds the cells a range covers, its top-left cell excluded, to `set`, if the budget allows that many.
 *
 * @returns Whether it fit; when it didn't, nothing was added or spent.
 */
function cover(range: CellRange, set: Set<string>, budget: Budget): boolean {
	const area = (range.end.row - range.start.row + 1) * (range.end.col - range.start.col + 1) - 1
	if (area > budget.covered) return false
	budget.covered -= area
	for (let row = range.start.row; row <= range.end.row; row++) {
		for (let col = range.start.col; col <= range.end.col; col++) {
			if (row !== range.start.row || col !== range.start.col) set.add(formatCell({ row, col }))
		}
	}
	return true
}

/**
 * A cell's value as written in the file (its cached value for a formula).
 *
 * @param format - The cell's number format; ISO dates and 1904-system dates are turned into serials for it.
 */
function cellValue(cell: XmlElement, context: SheetContext, format: NumberFormat | undefined): CellValue {
	const type = attr(cell, 't') ?? 'n'
	const v = child(cell, 'v')
	const raw = v ? textOf(v) : undefined
	switch (type) {
		case 's':
			return raw === undefined ? null : (context.shared[Number(raw)] ?? '')
		case 'inlineStr': {
			const is = child(cell, 'is')
			return is ? stringItem(is) : (raw ?? null)
		}
		case 'str':
			return raw === undefined ? null : unescapeExcel(raw)
		case 'b':
			return raw === undefined ? null : raw === '1' || raw === 'true'
		case 'e':
			return raw === undefined ? null : { error: errorCode(raw) }
		case 'd':
			return raw === undefined ? null : isoSerial(raw)
		default: {
			if (raw === undefined || raw.trim() === '') return null
			const number = Number(raw)
			if (!Number.isFinite(number)) return raw
			const isDate = format?.kind === 'date' || format?.kind === 'datetime' || (format?.kind === 'custom' && formatCodeShows(String(format.code)) === 'date')
			return context.date1904 && isDate ? number + days1904 : number
		}
	}
}

/**
 * Error codes formulas here can write (`=#N/A`); Excel's `#SPILL!` reads as `#REF!` (what a blocked
 * spill shows here), and its others (`#GETTING_DATA`, `#CALC!`, …) as `#VALUE!`.
 */
function errorCode(raw: string): '#NULL!' | '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#NUM!' | '#N/A' {
	const code = raw.trim()
	if (code === '#SPILL!') return '#REF!'
	const known = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A'] as const
	return known.find((candidate) => candidate === code) ?? '#VALUE!'
}

/** An ISO date (`2026-12-10` or `2026-12-10T13:45:00`) as a serial; the text itself when it isn't one. */
function isoSerial(text: string): CellValue {
	const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?/.exec(text)
	if (!match) return text
	const date = dateSerial(Number(match[1]), Number(match[2]), Number(match[3]))
	const time = (Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0)) / 86_400
	return date + time
}

/** A cell's formula as an input here, whether the file had one at all, and the area an array formula fills. */
interface CellFormula {
	/** The formula input, or undefined when there is none or the engine can't calculate it. */
	input?: string
	/** The file had a formula in this cell. */
	written: boolean
	/** For an array formula that came along: the cells its result fills. */
	spill?: CellRange
}

/** Reads a cell's `<f>`: plain, shared (expanded from where it's written), or array. */
function cellFormula(cell: XmlElement, at: CellPosition, shared: Map<string, SharedFormula>, names: ReadonlySet<string>): CellFormula {
	const f = child(cell, 'f')
	if (!f) return { written: false }
	const type = attr(f, 't')
	// Formula text is an Excel string too: `_xHHHH_` escapes stand for characters XML can't hold.
	let text = unescapeExcel(textOf(f))

	if (type === 'shared') {
		const index = attr(f, 'si') ?? ''
		const master = shared.get(index)
		if (text.trim()) shared.set(index, { text, at })
		else if (master) text = shiftFormula(`=${master.text}`, at.row - master.at.row, at.col - master.at.col).slice(1)
		else return { written: true }
	}
	if (type === 'dataTable' || !text.trim()) return { written: true }

	const input = importFormula(text, names) ?? undefined
	if (type !== 'array' || !input) return { input, written: true }
	const spill = parseRange(attr(f, 'ref') ?? '')
	return { input, written: true, spill: spill ?? undefined }
}

/** The sheet's merged ranges. */
function mergesOf(root: XmlElement): CellRange[] {
	return children(child(root, 'mergeCells'), 'mergeCell')
		.map((merge) => parseRange(attr(merge, 'ref') ?? ''))
		.filter((range): range is CellRange => range !== null && (range.start.row !== range.end.row || range.start.col !== range.end.col))
}

/**
 * Drops the input of cells a merge covers (the top-left cell holds the content, as here). Merges too
 * big for what's left of the budget keep their covered cells' inputs; the grid shows only the
 * top-left cell's either way.
 */
function dropCovered(cells: CellData[], merges: readonly CellRange[], budget: Budget) {
	const covered = new Set<string>()
	for (const merge of merges) cover(merge, covered, budget)
	for (const cell of cells) if (covered.has(cell.cell)) delete cell.input
}

/**
 * Drops a stored format the cell's input already implies (`2026-12-10` is a date; `=B2` shows as B2
 * does), so the cell shows exactly as before.
 *
 * → GOTCHA: `effectiveFormat` follows a formula's first reference only a few steps deep, so dropping
 *   a format can change how the cells reading that cell show. Cells are therefore settled in the order
 *   they follow each other, the followed cell first: whatever a cell's check reads is final by then,
 *   and dropping its format changes only cells checked after it, against the state that holds. A
 *   loop of references keeps its formats.
 */
function dropImpliedFormats(cells: CellData[]) {
	const byAddress = new Map(cells.map((cell) => [cell.cell, cell]))
	const cellOf = (row: number, col: number) => byAddress.get(formatCell({ row, col }))
	const settled = new Set<CellData>()

	for (const first of cells) {
		// Walk to the first cell whose followed cell is settled (or that follows none), then settle back.
		const chain: CellData[] = []
		const onChain = new Set<CellData>()
		let cell: CellData | undefined = first
		while (cell && !settled.has(cell) && !onChain.has(cell)) {
			chain.push(cell)
			onChain.add(cell)
			cell = followedCell(cell, cellOf)
		}
		const loop = cell !== undefined && onChain.has(cell)
		for (let i = chain.length - 1; i >= 0; i--) {
			const link = chain[i]
			settled.add(link)
			if (loop || !link.format) continue
			const implied = effectiveFormat({ ...link, format: undefined }, cellOf)
			if (sameFormat(implied, link.format)) delete link.format
		}
	}
}

/** The cell a formula's look follows (its first reference, on the same sheet), as `effectiveFormat` reads it. */
function followedCell(cell: CellData, cellOf: (row: number, col: number) => CellData | undefined): CellData | undefined {
	const input = cell.input
	if (!input?.startsWith('=')) return undefined
	for (const token of tokenize(input, 1)) {
		if (token.kind !== 'reference') continue
		const start = token.ref.start
		if (token.ref.sheet !== undefined || start.row === undefined || start.col === undefined) return undefined
		return cellOf(start.row, start.col)
	}
	return undefined
}

/** Adds the report's sentences for what a sheet has that doesn't come along. */
function reportLeftOut(pkg: Package, path: string, root: XmlElement, context: SheetContext) {
	const rels = pkg.rels(path)
	const left: string[] = []
	if (child(root, 'drawing') || rels.some((rel) => /\/drawing$/.test(rel.type))) left.push('charts and images')
	if (child(root, 'legacyDrawing') || rels.some((rel) => /\/comments$/.test(rel.type))) left.push('comments')
	if (child(root, 'conditionalFormatting')) left.push('conditional formatting')
	if (child(root, 'dataValidations')) left.push('data validation')
	if (child(root, 'hyperlinks')) left.push('links on cells (their text came along)')
	if (child(root, 'tableParts')) left.push('tables (their cells came along)')
	if (children(child(root, 'autoFilter'), 'filterColumn').length) left.push('filter conditions (the filter’s range came along)')
	if (left.length) context.report.push(`“${context.name}”: ${joinWords(left)} didn’t come along.`)
}

/** `a`, `a and b`, `a, b and c`. */
function joinWords(words: readonly string[]): string {
	const first = words.slice(0, -1).join(', ')
	const last = words[words.length - 1]
	const sentence = first ? `${first} and ${last}` : last
	return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

