import type { Menu } from 'obsidian'
import { titleWithShortcut } from '../drawings/menu-shortcut'
import { columnName } from './address'
import { openFindReplace, pasteTransposedFromClipboard, removeDuplicates, showColumnStats, splitTextToColumns, toggleFormatPainter, trimSelection } from './cleanup-commands'
import { systemClipboard } from './menus'
import type { SheetSession } from './session.svelte'

/** A cleanup command, in the command palette and (with `inMenu`) in the cell menu's data section. */
interface CleanupCommand {
	id: string
	name: string
	icon: string
	run(session: SheetSession): void
	/** Its cell-menu title, when it is in the cell menu (the clipboard ones sit with Paste there instead). */
	inMenu?: (session: SheetSession) => string | DocumentFragment
}

/** The cleanup commands (`cleanup-commands.ts`); `palette.ts` lists them with the grid's other actions. */
export const cleanupCommands: readonly CleanupCommand[] = [
	{ id: 'split-text-to-columns', name: 'Split text to columns…', icon: 'lucide-split-square-horizontal', run: (s) => void splitTextToColumns(s), inMenu: () => 'Split text to columns…' },
	{ id: 'paste-transposed', name: 'Paste transposed', icon: 'lucide-arrow-down-up', run: (s) => void pasteTransposedFromClipboard(s, systemClipboard) },
	{ id: 'remove-duplicates', name: 'Remove duplicates…', icon: 'lucide-copy-minus', run: (s) => void removeDuplicates(s), inMenu: () => 'Remove duplicates…' },
	{ id: 'trim-whitespace', name: 'Trim whitespace', icon: 'lucide-text-cursor', run: trimSelection, inMenu: () => 'Trim whitespace' },
	{ id: 'find-replace', name: 'Find and replace…', icon: 'lucide-text-search', run: openFindReplace, inMenu: () => titleWithShortcut('Find and replace…', ['Mod', 'H']) },
	{ id: 'paint-format', name: 'Paint format onto the next selection', icon: 'lucide-paintbrush-vertical', run: (s) => toggleFormatPainter(s, false, true) },
	{ id: 'paint-format-keep', name: 'Paint format onto every selection until Escape', icon: 'lucide-paintbrush-vertical', run: (s) => toggleFormatPainter(s, true, true) },
	{ id: 'column-stats', name: 'Column stats…', icon: 'lucide-chart-no-axes-column', run: showColumnStats, inMenu: (s) => `Column ${columnName(s.selection.active.col)} stats…` }
]

/** The cell menu's data cleanup items, in their own section. */
export function cleanupItems(menu: Menu, session: SheetSession) {
	for (const command of cleanupCommands) {
		if (!command.inMenu) continue
		menu.addItem((i) =>
			i
				.setTitle(command.inMenu!(session))
				.setIcon(command.icon)
				.setSection('data')
				.onClick(() => command.run(session))
		)
	}
}
