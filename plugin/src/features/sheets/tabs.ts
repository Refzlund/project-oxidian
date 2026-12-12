/*
	──────────────────────────────
	        Sheets (tabs)
	──────────────────────────────
	Adding, renaming, deleting, duplicating, reordering and colouring the sheets of a spreadsheet,
	as the tabs along the bottom do it.

	→ KEY: a sheet's id never changes and is never reused, so renaming touches only formulas that
	  name the sheet, and two devices' cell lines can't end up on the wrong tab. New ids are random,
	  so two devices adding a sheet at once don't both make `s2`.
	→ NOTE: names are unique without regard to case, as formulas read them (`'budget'!A1`).
*/

import type { CellData, ColorName, SheetChartData, SheetData, Spreadsheet } from './model'
import { renameSheet as renameInFormula } from './engine/refs'
import { dropSheetReferences, rewriteRangeText, withRewrittenRanges } from './relocate'
import { hasContent, sheetById } from './edit'
import { copiedComments, type CopyThread } from './comment-cells'

/** Characters a sheet name can't have: they would break `![[Note#Sheet]]` links. */
const unsafeName = /[|#^[\]\\]/

/** The tabs in order. */
export function sortedSheets(spreadsheet: Spreadsheet): SheetData[] {
	return [...spreadsheet.sheets].sort((a, b) => a.order - b.order)
}

/** Why a name can't be used for a sheet (null when it can). */
export function nameProblem(spreadsheet: Spreadsheet, sheetId: string | null, name: string): string | null {
	const trimmed = name.trim()
	if (!trimmed) return 'A sheet needs a name.'
	if (trimmed.length > 100) return 'Sheet names can be at most 100 characters long.'
	if (unsafeName.test(trimmed)) return 'Sheet names can’t contain | # ^ [ ] or \\.'
	const taken = spreadsheet.sheets.some((s) => s.sheet !== sheetId && s.name.toLowerCase() === trimmed.toLowerCase())
	return taken ? `There’s already a sheet called “${trimmed}”.` : null
}

/** A name no sheet has: `Sheet 2`, `Sheet 3`, … (or `<base> 2`, … for another base). */
export function freeSheetName(spreadsheet: Spreadsheet, base = 'Sheet'): string {
	const taken = new Set(spreadsheet.sheets.map((s) => s.name.toLowerCase()))
	for (let n = spreadsheet.sheets.length + 1; ; n++) {
		const name = `${base} ${n}`
		if (!taken.has(name.toLowerCase())) return name
	}
}

/** A sheet id no sheet has, random so two devices adding sheets don't pick the same one. */
export function newSheetId(spreadsheet: Spreadsheet, random: () => number = Math.random): string {
	const taken = new Set(spreadsheet.sheets.map((s) => s.sheet))
	for (;;) {
		const id = `s${Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0')}`
		if (!taken.has(id)) return id
	}
}

/** Adds an empty sheet after the last tab. */
export function addSheet(spreadsheet: Spreadsheet, random?: () => number): { spreadsheet: Spreadsheet; sheetId: string } {
	const sheetId = newSheetId(spreadsheet, random)
	const order = Math.max(-1, ...spreadsheet.sheets.map((s) => s.order)) + 1
	const sheet: SheetData = { sheet: sheetId, name: freeSheetName(spreadsheet), order }
	return { spreadsheet: { ...spreadsheet, sheets: [...spreadsheet.sheets, sheet] }, sheetId }
}

/**
 * Renames a sheet, and every formula, named range and chart naming it follows. Throws with the reason
 * when the name can't be used (`nameProblem`).
 */
export function renameSheetTo(spreadsheet: Spreadsheet, sheetId: string, name: string): Spreadsheet {
	const problem = nameProblem(spreadsheet, sheetId, name)
	if (problem) throw new Error(problem)
	const sheet = sheetById(spreadsheet, sheetId)
	const next = name.trim()
	if (next === sheet.name) return spreadsheet
	const rename = (formula: string) => renameInFormula(formula, sheet.name, next)

	const cells = spreadsheet.cells.map((cell) => {
		if (!cell.input?.includes('=')) return cell
		const input = rename(cell.input)
		return input === cell.input ? cell : { ...cell, input }
	})
	const names = spreadsheet.names.map((named) => {
		const range = rewriteRangeText(named.range, rename)
		return range === null || range === named.range ? named : { ...named, range }
	})
	const charts = spreadsheet.charts.map((chart) => withRewrittenRanges(chart, rename))
	const sheets = spreadsheet.sheets.map((s) => (s.sheet === sheetId ? { ...s, name: next } : s))
	return { ...spreadsheet, sheets, cells, names, charts }
}

/**
 * Deletes a sheet with its cells and charts. Formulas elsewhere that named it show `#REF!`, as do named
 * ranges on it. The last sheet can't be deleted (the spreadsheet is returned unchanged).
 */
export function deleteSheet(spreadsheet: Spreadsheet, sheetId: string): Spreadsheet {
	if (spreadsheet.sheets.length <= 1) return spreadsheet
	const sheet = sheetById(spreadsheet, sheetId)
	const drop = (formula: string) => dropSheetReferences(formula, sheet.name)

	const cells = spreadsheet.cells
		.filter((cell) => cell.sheet !== sheetId)
		.map((cell) => {
			if (!cell.input?.includes('=')) return cell
			const input = drop(cell.input)
			return input === cell.input ? cell : { ...cell, input }
		})
	const first = sortedSheets(spreadsheet)[0]
	const names = spreadsheet.names.map((named) => {
		// An unqualified named range is on the first sheet; deleting that one leaves it pointing nowhere.
		const unqualifiedHere = first.sheet === sheetId && !named.range.includes('!')
		const range = unqualifiedHere ? null : rewriteRangeText(named.range, drop)
		return range === null ? { ...named, range: '#REF!' } : range === named.range ? named : { ...named, range }
	})
	const charts = spreadsheet.charts.filter((chart) => chart.sheet !== sheetId)
	const sheets = spreadsheet.sheets.filter((s) => s.sheet !== sheetId)
	return { ...spreadsheet, sheets, cells, names, charts }
}

/**
 * Copies a sheet with its cells, merges, sizes and charts into a new tab right after it, named `Copy of …`.
 * The copied cells' comments go on new threads (`copyThread`): a thread placed twice would be one
 * conversation on two cells. Without `copyThread` they are left behind, and a cell that held nothing but
 * comments isn't copied.
 * @param copyThread - makes each copied comment's new thread (`comment-cells.ts`)
 */
export function duplicateSheet(spreadsheet: Spreadsheet, sheetId: string, random?: () => number, copyThread?: CopyThread): { spreadsheet: Spreadsheet; sheetId: string } {
	const sheet = sheetById(spreadsheet, sheetId)
	const copyId = newSheetId(spreadsheet, random)
	let name = `Copy of ${sheet.name}`
	for (let n = 2; nameProblem(spreadsheet, null, name); n++) name = `Copy of ${sheet.name} ${n}`

	const ordered = sortedSheets(spreadsheet)
	const index = ordered.findIndex((s) => s.sheet === sheetId)
	const copy: SheetData = { ...structuredClone(sheet), sheet: copyId, name }
	ordered.splice(index + 1, 0, copy)
	const sheets = ordered.map((s, order) => (s.order === order ? s : { ...s, order }))

	const copiedCells = spreadsheet.cells
		.filter((c) => c.sheet === sheetId)
		.map((c): CellData => {
			const { comments, ...copy } = structuredClone(c)
			const copies = copyThread && copiedComments(comments, copyThread)
			return { ...copy, sheet: copyId, ...(copies && { comments: copies }) }
		})
		.filter(hasContent)
	const cells = [...spreadsheet.cells, ...copiedCells]
	const takenCharts = new Set(spreadsheet.charts.map((c) => c.chart))
	// Chart names are unique too (`![[Budget#Spending]]` finds one): copies are `Copy of Spending`.
	const takenNames = new Set(spreadsheet.charts.map((c) => c.name?.trim().toLowerCase()).filter(Boolean))
	const copiedCharts: SheetChartData[] = spreadsheet.charts
		.filter((c) => c.sheet === sheetId)
		.map((c) => {
			let id = `${c.chart}-copy`
			for (let n = 2; takenCharts.has(id); n++) id = `${c.chart}-copy${n}`
			takenCharts.add(id)
			const copy: SheetChartData = { ...structuredClone(c), chart: id, sheet: copyId }
			if (c.name?.trim()) {
				let name = `Copy of ${c.name.trim()}`
				for (let n = 2; takenNames.has(name.toLowerCase()); n++) name = `Copy of ${c.name.trim()} ${n}`
				takenNames.add(name.toLowerCase())
				copy.name = name
			}
			return copy
		})
	return { spreadsheet: { ...spreadsheet, sheets, cells, charts: [...spreadsheet.charts, ...copiedCharts] }, sheetId: copyId }
}

/** Moves a tab to a place among the tabs (0 = first). */
export function moveSheet(spreadsheet: Spreadsheet, sheetId: string, toIndex: number): Spreadsheet {
	const ordered = sortedSheets(spreadsheet)
	const from = ordered.findIndex((s) => s.sheet === sheetId)
	if (from === -1) return spreadsheet
	const [sheet] = ordered.splice(from, 1)
	ordered.splice(Math.max(0, Math.min(ordered.length, toIndex)), 0, sheet)
	return { ...spreadsheet, sheets: ordered.map((s, order) => (s.order === order ? s : { ...s, order })) }
}

/** A tab's colour (undefined removes it). */
export function setSheetColor(spreadsheet: Spreadsheet, sheetId: string, color: ColorName | undefined): Spreadsheet {
	return {
		...spreadsheet,
		sheets: spreadsheet.sheets.map((s) => {
			if (s.sheet !== sheetId) return s
			const next = { ...s }
			if (color) next.color = color
			else delete next.color
			return next
		})
	}
}


/**
 * Where a dragged tab goes: the gap the pointer is in (counting the tabs' middles left of it), as the
 * tab's new place once it has left its old one.
 *
 * @param middles - Each tab's middle, left to right, in the pointer's coordinates.
 * @param from - The dragged tab's place now.
 */
export function dropPlace(middles: readonly number[], x: number, from: number): number {
	const gap = middles.filter((middle) => middle < x).length
	return gap > from ? gap - 1 : gap
}
