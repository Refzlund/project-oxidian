import type OxidianPlugin from '../../main'
import {
	addTab,
	clearSelection,
	createFilterOnSelection,
	deleteSelectedLines,
	fillSelection,
	freeze,
	hideSelectedLines,
	insertColumns,
	insertRows,
	moveSelectedLines,
	removeFilterOnSheet,
	showHiddenLines,
	sortSelection,
	toggleMerge
} from './commands'
import { copySelectionEmbedLink } from './menus'
import { flashFillColumn } from './flash-fill-command'
import { fillSeriesAsked } from './series-modal'
import { autoSum } from './autosum'
import { cleanupCommands } from './cleanup-menu'
import { viewCommands } from './view-menu'
import type { SheetSession } from './session.svelte'
import { SheetView } from './view'

/** A command acting on the spreadsheet in the active pane. */
interface SheetCommand {
	id: string
	name: string
	icon: string
	run(session: SheetSession): void
}

const commands: SheetCommand[] = [
	{ id: 'insert-row-above', name: 'Insert row above', icon: 'lucide-between-horizontal-start', run: (s) => insertRows(s, 'above') },
	{ id: 'insert-row-below', name: 'Insert row below', icon: 'lucide-between-horizontal-end', run: (s) => insertRows(s, 'below') },
	{ id: 'insert-column-left', name: 'Insert column left', icon: 'lucide-between-vertical-start', run: (s) => insertColumns(s, 'left') },
	{ id: 'insert-column-right', name: 'Insert column right', icon: 'lucide-between-vertical-end', run: (s) => insertColumns(s, 'right') },
	{ id: 'delete-rows', name: 'Delete selected rows', icon: 'lucide-trash-2', run: (s) => deleteSelectedLines(s, 'row') },
	{ id: 'delete-columns', name: 'Delete selected columns', icon: 'lucide-trash-2', run: (s) => deleteSelectedLines(s, 'col') },
	{ id: 'move-rows-up', name: 'Move rows up', icon: 'lucide-arrow-up', run: (s) => moveSelectedLines(s, 'row', -1) },
	{ id: 'move-rows-down', name: 'Move rows down', icon: 'lucide-arrow-down', run: (s) => moveSelectedLines(s, 'row', 1) },
	{ id: 'merge-cells', name: 'Merge or unmerge cells', icon: 'lucide-table-cells-merge', run: toggleMerge },
	{ id: 'freeze-rows', name: 'Freeze rows up to the selected one', icon: 'lucide-snowflake', run: (s) => freeze(s, 'row', s.selection.active.row + 1) },
	{ id: 'freeze-columns', name: 'Freeze columns up to the selected one', icon: 'lucide-snowflake', run: (s) => freeze(s, 'col', s.selection.active.col + 1) },
	{ id: 'unfreeze', name: 'Unfreeze rows and columns', icon: 'lucide-sun', run: (s) => (freeze(s, 'row', 0), freeze(s, 'col', 0)) },
	{ id: 'hide-rows', name: 'Hide selected rows', icon: 'lucide-eye-off', run: (s) => hideSelectedLines(s, 'row') },
	{ id: 'hide-columns', name: 'Hide selected columns', icon: 'lucide-eye-off', run: (s) => hideSelectedLines(s, 'col') },
	{ id: 'show-rows', name: 'Show hidden rows', icon: 'lucide-eye', run: (s) => showHiddenLines(s, 'row') },
	{ id: 'show-columns', name: 'Show hidden columns', icon: 'lucide-eye', run: (s) => showHiddenLines(s, 'col') },
	{ id: 'sort-ascending', name: 'Sort range A → Z by the active column', icon: 'lucide-arrow-down-az', run: (s) => sortSelection(s, false) },
	{ id: 'sort-descending', name: 'Sort range Z → A by the active column', icon: 'lucide-arrow-down-za', run: (s) => sortSelection(s, true) },
	{ id: 'sort-ascending-header', name: 'Sort range A → Z by the active column, header row stays', icon: 'lucide-arrow-down-az', run: (s) => sortSelection(s, false, true) },
	{ id: 'sort-descending-header', name: 'Sort range Z → A by the active column, header row stays', icon: 'lucide-arrow-down-za', run: (s) => sortSelection(s, true, true) },
	{ id: 'create-filter', name: 'Create a filter', icon: 'lucide-filter', run: createFilterOnSelection },
	{ id: 'remove-filter', name: 'Remove filter', icon: 'lucide-filter-x', run: removeFilterOnSheet },
	{ id: 'filter-column', name: 'Filter the active column', icon: 'lucide-filter', run: (s) => s.gridActions?.openFilter() },
	{ id: 'insert-chart', name: 'Insert chart', icon: 'lucide-chart-column', run: (s) => s.gridActions?.insertChart() },
	{ id: 'insert-plot', name: 'Insert plot (on a formula cell: plot this formula)', icon: 'lucide-chart-spline', run: (s) => s.gridActions?.insertPlot() },
	{ id: 'fill-down', name: 'Fill down', icon: 'lucide-arrow-down-to-line', run: (s) => fillSelection(s, 'down') },
	{ id: 'fill-right', name: 'Fill right', icon: 'lucide-arrow-right-to-line', run: (s) => fillSelection(s, 'right') },
	{ id: 'fill-series', name: 'Fill series…', icon: 'lucide-list-ordered', run: (s) => void fillSeriesAsked(s) },
	{ id: 'flash-fill', name: 'Flash Fill', icon: 'lucide-zap', run: (s) => void flashFillColumn(s) },
	{ id: 'autosum', name: 'AutoSum', icon: 'lucide-sigma', run: autoSum },
	{ id: 'clear-formatting', name: 'Clear formatting', icon: 'lucide-remove-formatting', run: (s) => clearSelection(s, 'formats') },
	...cleanupCommands,
	...viewCommands,
	{ id: 'add-sheet', name: 'Add sheet', icon: 'lucide-plus', run: addTab },
	{
		id: 'copy-embed-link',
		name: 'Copy embed link to the selection',
		icon: 'lucide-link',
		run: (s) => void copySelectionEmbedLink(s)
	}
]

/** The grid's actions in the command palette, for the spreadsheet in the active pane (as Sheets' menus). */
export function registerSheetCommands(plugin: OxidianPlugin) {
	for (const command of commands) {
		plugin.addCommand({
			id: `spreadsheet-${command.id}`,
			name: `Spreadsheet: ${command.name.charAt(0).toLowerCase()}${command.name.slice(1)}`,
			icon: command.icon,
			checkCallback: (checking) => {
				const view = plugin.app.workspace.getActiveViewOfType(SheetView)
				if (!view) return false
				if (!checking) {
					view.session.commitEdit(null)
					command.run(view.session)
				}
				return true
			}
		})
	}
}
