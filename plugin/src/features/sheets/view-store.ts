import type { App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { formatRange, parseRange, type CellPosition, type CellRange } from './address'

/**
 * Where each person last was in a spreadsheet: the tab, the scroll position and the selection. Kept in
 * Obsidian's local storage (this vault, this device), not in the note, so it isn't synced: everyone comes
 * back to their own place, as drawings do with `camera-store.ts`.
 */
export interface SavedSheetView {
	/** The id of the tab shown. */
	sheet: string
	scrollTop: number
	scrollLeft: number
	active: CellPosition
	/** The selected ranges, as A1 text. */
	ranges: string[]
}

const prefix = 'oxidian-sheet-view:'

/** This device's last view of a spreadsheet note, or null when there is none (or it doesn't read). */
export function loadSheetView(app: App, path: string): SavedSheetView | null {
	const value = app.loadLocalStorage(prefix + path) as unknown
	if (!value || typeof value !== 'object') return null
	const { sheet, scrollTop, scrollLeft, active, ranges } = value as Record<string, unknown>
	if (typeof sheet !== 'string' || ![scrollTop, scrollLeft].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
	const cell = active as Partial<CellPosition> | null
	if (!cell || typeof cell.row !== 'number' || typeof cell.col !== 'number') return null
	const texts = Array.isArray(ranges) ? ranges.filter((r): r is string => typeof r === 'string' && parseRange(r) !== null) : []
	return { sheet, scrollTop: scrollTop as number, scrollLeft: scrollLeft as number, active: { row: cell.row, col: cell.col }, ranges: texts }
}

/** Remembers this device's view of a spreadsheet note. */
export function saveSheetView(app: App, path: string, view: SavedSheetView) {
	app.saveLocalStorage(prefix + path, view)
}

/** The saved ranges read back (those that don't parse are left out). */
export function savedRanges(view: SavedSheetView): CellRange[] {
	return view.ranges.map((r) => parseRange(r)).filter((r): r is CellRange => r !== null)
}

/** Ranges as saved. */
export const rangeTexts = (ranges: readonly CellRange[]) => ranges.map(formatRange)

/** Saved views follow their note when it's renamed, and go when it's deleted. */
export function registerSheetViewStore(plugin: OxidianPlugin) {
	const { app } = plugin
	plugin.registerEvent(
		app.vault.on('rename', (file, old) => {
			const saved = app.loadLocalStorage(prefix + old)
			if (saved === null || saved === undefined) return
			app.saveLocalStorage(prefix + file.path, saved)
			app.saveLocalStorage(prefix + old, null)
		})
	)
	plugin.registerEvent(app.vault.on('delete', (file) => app.saveLocalStorage(prefix + file.path, null)))
}
