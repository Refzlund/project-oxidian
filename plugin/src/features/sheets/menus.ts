/*
	──────────────────────────────
	     Right-click menus
	──────────────────────────────
	The cell menu, the tab menu and a chart's menu, as Obsidian `Menu`s (so they look, behave and read
	out like every other menu in Obsidian, and become a sheet at the bottom on phones). Each item runs an
	action from `commands.ts` (or the grid's charts), the same one its key runs.
*/

import { Menu, Notice } from 'obsidian'
import { titleWithShortcut } from '../drawings/menu-shortcut'
import { flashFillColumn } from './flash-fill-command'
import { fillSeriesAsked } from './series-modal'
import { columnName, type CellPosition } from './address'
import {
	addTab,
	clearSelection,
	colorTab,
	copySelection,
	createFilterOnSelection,
	deleteSelectedLines,
	deleteTab,
	duplicateTab,
	freeze,
	hasFilter,
	hiddenNearSelection,
	hideSelectedLines,
	insertColumns,
	insertRows,
	moveSelectedLines,
	moveTab,
	pasteData,
	removeFilterOnSheet,
	selectedLines,
	selectionEmbedLink,
	selectionHasMerge,
	showHiddenLines,
	sortBy,
	sortSelection,
	toggleMerge
} from './commands'
import { dataRegion, filterRange } from './filter'
import type { FloatingCharts } from './floating-charts.svelte'
import { isSheetPdfPart, isSheetPlot } from './model'
import { pdfPartTarget } from '../drawings/pdf-element'
import type { PasteMode } from './copy'
import type { SheetSession } from './session.svelte'
import { sortedSheets } from './tabs'
import { pickerMenu } from '../../shared/visual-picker'
import { tabColorSections } from './style-pickers'
import { looksLikeHeader } from './header-guess'
import { cleanupItems } from './cleanup-menu'
import { offerSplitAfterPaste, pasteTransposedFromClipboard, toggleFormatPainter } from './cleanup-commands'
import { autoSum } from './autosum'
import { activeInconsistency, copyNeighbourFormula } from './formula-consistency'
import { addViewItems, addViewSubmenu } from './view-menu'

/** Reading and writing the system clipboard outside a copy or paste event (menu items). */
export interface ClipboardAccess {
	read(): Promise<{ text: string; html: string | null }>
	write(text: string, html: string): Promise<void>
}

/** The system clipboard through the browser's API (text, and HTML where it can). */
export const systemClipboard: ClipboardAccess = {
	async read() {
		const clipboard = navigator.clipboard
		if (typeof clipboard.read === 'function') {
			try {
				const items = await clipboard.read()
				let text = ''
				let html: string | null = null
				for (const item of items) {
					if (item.types.includes('text/html') && html === null) html = await (await item.getType('text/html')).text()
					if (item.types.includes('text/plain') && !text) text = await (await item.getType('text/plain')).text()
				}
				return { text, html }
			} catch (error) {
				// Reading HTML can be refused where text isn't; text is enough to paste.
				console.warn('[Oxidian] Spreadsheet: reading the clipboard as HTML failed, reading text', error)
			}
		}
		return { text: await clipboard.readText(), html: null }
	},
	async write(text, html) {
		const clipboard = navigator.clipboard
		if (typeof ClipboardItem !== 'undefined' && typeof clipboard.write === 'function') {
			await clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })])
			return
		}
		await clipboard.writeText(text)
	}
}

/** Pastes from the system clipboard (a menu item or a key with no paste event). */
export async function pasteFromClipboard(session: SheetSession, clipboard: ClipboardAccess, mode: PasteMode) {
	try {
		const data = await clipboard.read()
		offerSplitAfterPaste(session, data, pasteData(session, data, mode))
	} catch (error) {
		console.error('[Oxidian] Spreadsheet: could not read the clipboard', error)
		new Notice('Oxidian: the clipboard couldn’t be read here. Use Ctrl/Cmd+V instead.')
	}
}

/** Copies or cuts the selection to the system clipboard (a menu item). */
async function copyToClipboard(session: SheetSession, clipboard: ClipboardAccess, cut: boolean) {
	const { text, html } = copySelection(session, cut)
	try {
		await clipboard.write(text, html)
	} catch (error) {
		console.error('[Oxidian] Spreadsheet: could not write to the clipboard', error)
		new Notice('Oxidian: the clipboard couldn’t be written here. Use Ctrl/Cmd+C instead.')
	}
}

/** Plural helper: `1 row`, `3 rows`. */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Where the menu was opened, for its comment items: the cell, and the point in it (null: no point, as from Shift+F10). */
export interface MenuSpot {
	at: CellPosition
	/** From the cell's (its merge's) top-left corner. */
	inCell: { x: number; y: number } | null
}

/** The menu for the selected cells (right-click, long-press, Shift+F10). */
export function cellMenu(session: SheetSession, clipboard: ClipboardAccess, spot?: MenuSpot): Menu {
	const menu = new Menu()
	const rows = selectedLines(session, 'row')
	const cols = selectedLines(session, 'col')
	const { row, col } = session.selection.active
	const item = (title: string, icon: string, run: () => void, section: string) => menu.addItem((i) => i.setTitle(title).setIcon(icon).setSection(section).onClick(run))

	item('Cut', 'lucide-scissors', () => void copyToClipboard(session, clipboard, true), 'clipboard')
	item('Copy', 'lucide-copy', () => void copyToClipboard(session, clipboard, false), 'clipboard')
	if (session.host.embedLink) {
		menu.addItem((i) =>
			i
				.setTitle(titleWithShortcut('Copy embed link', ['Mod', 'Shift', 'C']))
				.setIcon('lucide-link')
				.setSection('clipboard')
				.onClick(() => copySelectionEmbedLink(session))
		)
	}
	item('Paste', 'lucide-clipboard-paste', () => void pasteFromClipboard(session, clipboard, 'all'), 'clipboard')
	item('Paste values only', 'lucide-clipboard-type', () => void pasteFromClipboard(session, clipboard, 'values'), 'clipboard')
	item('Paste formatting only', 'lucide-paintbrush', () => void pasteFromClipboard(session, clipboard, 'formats'), 'clipboard')
	item('Paste transposed', 'lucide-arrow-down-up', () => void pasteTransposedFromClipboard(session, clipboard), 'clipboard')
	item('Paint format', 'lucide-paintbrush-vertical', () => toggleFormatPainter(session, false, true), 'clipboard')

	const comments = session.commenting
	if (comments && spot) {
		const inCell = spot.inCell
		if (inCell) item('Comment', 'lucide-message-square-plus', () => comments.commentAt(spot.at, inCell), 'comment')
		menu.addItem((i) =>
			i
				.setTitle(titleWithShortcut('Comment on cell', ['Shift', 'F2']))
				.setIcon('lucide-message-square')
				.setSection('comment')
				.onClick(() => comments.commentAt(spot.at, null))
		)
	}

	item(`Insert ${count(rows.count, 'row')} above`, 'lucide-between-horizontal-start', () => insertRows(session, 'above'), 'insert')
	item(`Insert ${count(rows.count, 'row')} below`, 'lucide-between-horizontal-end', () => insertRows(session, 'below'), 'insert')
	item(`Insert ${count(cols.count, 'column')} left`, 'lucide-between-vertical-start', () => insertColumns(session, 'left'), 'insert')
	item(`Insert ${count(cols.count, 'column')} right`, 'lucide-between-vertical-end', () => insertColumns(session, 'right'), 'insert')

	item(rows.count === 1 ? `Delete row ${rows.at + 1}` : `Delete rows ${rows.at + 1}–${rows.at + rows.count}`, 'lucide-trash-2', () => deleteSelectedLines(session, 'row'), 'delete')
	item(cols.count === 1 ? `Delete column ${columnName(cols.at)}` : `Delete columns ${columnName(cols.at)}–${columnName(cols.at + cols.count - 1)}`, 'lucide-trash-2', () => deleteSelectedLines(session, 'col'), 'delete')
	item('Clear', 'lucide-eraser', () => clearSelection(session, 'contents'), 'delete')
	item('Clear formatting', 'lucide-remove-formatting', () => clearSelection(session, 'formats'), 'delete')

	item(rows.count === 1 ? 'Move row up' : 'Move rows up', 'lucide-arrow-up', () => moveSelectedLines(session, 'row', -1), 'move')
	item(rows.count === 1 ? 'Move row down' : 'Move rows down', 'lucide-arrow-down', () => moveSelectedLines(session, 'row', 1), 'move')
	item(cols.count === 1 ? 'Move column left' : 'Move columns left', 'lucide-arrow-left', () => moveSelectedLines(session, 'col', -1), 'move')
	item(cols.count === 1 ? 'Move column right' : 'Move columns right', 'lucide-arrow-right', () => moveSelectedLines(session, 'col', 1), 'move')

	item(selectionHasMerge(session) ? 'Unmerge cells' : 'Merge cells', 'lucide-merge', () => toggleMerge(session), 'cells')
	menu.addItem((i) => i.setTitle(titleWithShortcut('AutoSum', ['Alt', '='])).setIcon('lucide-sigma').setSection('cells').onClick(() => autoSum(session)))
	const inconsistent = activeInconsistency(session)
	if (inconsistent) item(`Copy formula from ${inconsistent.from}`, 'lucide-copy-check', () => copyNeighbourFormula(session), 'cells')
	menu.addItem((i) =>
		i
			.setTitle(titleWithShortcut('Flash Fill', ['Mod', 'E']))
			.setIcon('lucide-zap')
			.setSection('cells')
			.onClick(() => void flashFillColumn(session))
	)
	if (session.host.askSeries) item('Fill series…', 'lucide-list-ordered', () => void fillSeriesAsked(session), 'cells')
	const by = columnName(col)
	item(`Sort range by column ${by}, A → Z`, 'lucide-arrow-down-az', () => sortSelection(session, false), 'sort')
	item(`Sort range by column ${by}, Z → A`, 'lucide-arrow-down-za', () => sortSelection(session, true), 'sort')
	if (session.host.askSort) item('Sort range…', 'lucide-arrow-up-down', () => void sortRangeAsked(session), 'sort')
	if (session.host.app) cleanupItems(menu, session)

	const filter = filterRange(session.sheet)
	if (filter && col >= filter.start.col && col <= filter.end.col && session.gridActions) {
		item(`Filter column ${by}…`, 'lucide-filter', () => session.gridActions?.openFilter(), 'filter')
	}
	if (hasFilter(session)) item('Remove filter', 'lucide-filter-x', () => removeFilterOnSheet(session), 'filter')
	else item('Create a filter', 'lucide-filter', () => createFilterOnSelection(session), 'filter')
	if (session.gridActions) item('Insert chart', 'lucide-chart-column', () => session.gridActions?.insertChart(), 'filter')
	if (session.gridActions) {
		// On a formula cell, the plot is of that formula over the first cell it reads (`formulaPlot`).
		const formula = session.cellAt(row, col)?.input?.startsWith('=')
		item(formula ? 'Plot this formula' : 'Insert plot', 'lucide-chart-spline', () => session.gridActions?.insertPlot(), 'filter')
	}

	const frozenRows = session.sheet.frozenRows ?? 0
	const frozenCols = session.sheet.frozenCols ?? 0
	item(`Freeze up to row ${row + 1}`, 'lucide-snowflake', () => freeze(session, 'row', row + 1), 'view')
	item(`Freeze up to column ${columnName(col)}`, 'lucide-snowflake', () => freeze(session, 'col', col + 1), 'view')
	if (frozenRows || frozenCols) item('Unfreeze', 'lucide-sun', () => (freeze(session, 'row', 0), freeze(session, 'col', 0)), 'view')
	item(rows.count === 1 ? 'Hide row' : 'Hide rows', 'lucide-eye-off', () => hideSelectedLines(session, 'row'), 'view')
	item(cols.count === 1 ? 'Hide column' : 'Hide columns', 'lucide-eye-off', () => hideSelectedLines(session, 'col'), 'view')
	if ((session.sheet.hiddenRows ?? []).length) item(hiddenNearSelection(session, 'row').length ? 'Show hidden rows here' : 'Show all hidden rows', 'lucide-eye', () => showHiddenLines(session, 'row'), 'view')
	if ((session.sheet.hiddenCols ?? []).length) item(hiddenNearSelection(session, 'col').length ? 'Show hidden columns here' : 'Show all hidden columns', 'lucide-eye', () => showHiddenLines(session, 'col'), 'view')
	addViewSubmenu(menu, session, 'view')
	return menu
}

/**
 * "Copy embed link" (menu, palette, Ctrl/Cmd+Shift+C): `![[Note#A1:C4]]` for the selection, on the clipboard.
 *
 * @returns False when the spreadsheet can't be linked to (it isn't a note of its own).
 */
export function copySelectionEmbedLink(session: SheetSession): boolean {
	const link = selectionEmbedLink(session)
	if (!link) return false
	void navigator.clipboard.writeText(link).then(
		() => new Notice(`Oxidian: copied ${link}`),
		(error: unknown) => console.error('[Oxidian] Spreadsheet: could not copy the embed link', error)
	)
	return true
}

/**
 * "Sort range…": the selected range (with one cell selected, the filter's range when it's in one, else the
 * data around it) sorted by the columns chosen in a dialog, with or without a header row.
 */
async function sortRangeAsked(session: SheetSession) {
	const picked = session.targetRanges().at(-1)!
	const single = picked.start.row === picked.end.row && picked.start.col === picked.end.col
	const filter = filterRange(session.sheet)
	const inFilter = filter && picked.start.row >= filter.start.row && picked.start.row <= filter.end.row && picked.start.col >= filter.start.col && picked.start.col <= filter.end.col
	const range = single ? (inFilter ? filter : dataRegion(picked.start, session.gridInfo().isEmpty, session.gridInfo())) : picked
	// A first row holding text over numbers below reads as a header, as Sheets guesses it.
	const firstRow = Array.from({ length: range.end.col - range.start.col + 1 }, (_, i) => session.value(range.start.row, range.start.col + i))
	const header = !!inFilter || looksLikeHeader(firstRow, range.end.row - range.start.row + 1)
	const choice = await session.host.askSort?.(range, header, (c) => (header ? session.shown(range.start.row, c) : ''))
	if (choice) sortBy(session, range, choice.keys, choice.header)
}

/** A chart's menu (right-click on it, or the menu key while it's picked). */
export function chartMenu(charts: FloatingCharts, chartId: string): Menu {
	const menu = new Menu()
	const chart = charts.session.spreadsheet.charts.find((c) => c.chart === chartId)
	const pdf = chart && isSheetPdfPart(chart) ? pdfPartTarget(chart.definition.link) : null
	const kind = chart && isSheetPlot(chart) ? 'plot' : chart && isSheetPdfPart(chart) ? 'PDF part' : 'chart'
	// A PDF part is opened in its PDF, not edited here.
	if (pdf) menu.addItem((i) => i.setTitle('Open in the PDF view').setIcon('lucide-file-text').setSection('chart').onClick(() => charts.session.host.openLink(pdf, false)))
	else menu.addItem((i) => i.setTitle(`Edit ${kind}`).setIcon('lucide-pencil').setSection('chart').onClick(() => charts.edit(chartId)))
	const link = charts.embedLink(chartId)
	if (link) {
		menu.addItem((i) =>
			i
				.setTitle('Copy embed link')
				.setIcon('lucide-link')
				.setSection('chart')
				.onClick(() => {
					void navigator.clipboard.writeText(link).then(
						() => new Notice(`Oxidian: copied ${link}`),
						(error: unknown) => console.error('[Oxidian] Spreadsheet: could not copy the chart’s embed link', error)
					)
				})
		)
	}
	menu.addItem((i) => i.setTitle(`Delete ${kind}`).setIcon('lucide-trash-2').setSection('danger').setWarning(true).onClick(() => charts.remove(chartId)))
	return menu
}

/** The menu for a tab (right-click or long-press on it). */
export function tabMenu(session: SheetSession, sheetId: string, rename: () => void): Menu {
	const menu = new Menu()
	const sheets = sortedSheets(session.spreadsheet)
	const index = sheets.findIndex((s) => s.sheet === sheetId)
	const sheet = sheets[index]
	const item = (title: string, icon: string, run: () => void, section: string, warning = false) => menu.addItem((i) => i.setTitle(title).setIcon(icon).setSection(section).setWarning(warning).onClick(run))

	item('Rename', 'lucide-pencil', rename, 'tab')
	item('Duplicate', 'lucide-copy', () => duplicateTab(session, sheetId), 'tab')
	item('Colour…', 'lucide-palette', () => keepOnScreen(colorMenu(session, sheetId)).showAtPosition(lastMenuPosition), 'tab')
	if (index > 0) item('Move left', 'lucide-arrow-left', () => moveTab(session, sheetId, index - 1), 'order')
	if (index < sheets.length - 1) item('Move right', 'lucide-arrow-right', () => moveTab(session, sheetId, index + 1), 'order')
	item('New sheet', 'lucide-plus', () => addTab(session), 'add')
	// (This tab's gridlines and headings, ticked while they show: the tab may not be the one shown.)
	addViewItems(menu, session, 'view', sheetId)
	if (sheets.length > 1) item(`Delete “${sheet?.name ?? ''}”`, 'lucide-trash-2', () => deleteTab(session, sheetId), 'danger', true)
	return menu
}

/** Where the last tab menu opened, so its colour menu opens there too. */
let lastMenuPosition = { x: 0, y: 0 }

/** Remembers where a menu is being opened (for the colour menu that follows it). */
export function rememberMenuPosition(x: number, y: number) {
	lastMenuPosition = { x, y }
}

/**
 * Keeps a menu inside the window while it grows: the tab colour picker grows with a long palette (and,
 * without the colour tabs, gains its opacity row once a colour is picked), and the tabs sit at the window's
 * bottom, so it would grow below the edge.
 */
function keepOnScreen(menu: Menu): Menu {
	const dom = (menu as unknown as { dom?: HTMLElement }).dom
	const view = dom?.ownerDocument.defaultView
	if (!dom || !view) return menu
	const observer = new view.ResizeObserver(() => {
		const rect = dom.getBoundingClientRect()
		const over = rect.bottom - (view.innerHeight - 8)
		if (over > 0) dom.style.top = `${Math.max(8, rect.top - over)}px`
	})
	observer.observe(dom)
	menu.onHide(() => observer.disconnect())
	return menu
}

/** A tab's colour: the colours as swatches (in their tabs, as the style bar's pickers), and its opacity. */
function colorMenu(session: SheetSession, sheetId: string): Menu {
	const current = () => session.spreadsheet.sheets.find((s) => s.sheet === sheetId)?.color
	return pickerMenu('Tab colour', () => tabColorSections(current, (color) => colorTab(session, sheetId, color), session.host.colors))
}
