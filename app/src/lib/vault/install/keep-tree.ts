/*
	"Choose what to keep": the rows the screen shows, decided apart from it so `keep-tree.test.ts` checks it. The native
	side answers one level at a time (Kotlin vault/install/KeepTree.kt); the screen keeps the levels it has opened.
*/

import type { KeepEntry, KeepMode } from '../../native/contract'

/** One row on screen: an entry, how deep it is, and whether it is open (a folder). */
export interface KeepRow {
	entry: KeepEntry
	depth: number
	open: boolean
}

/**
 * @description The rows to show: the top level, and under each open folder its own level (opened before), depth
 * first, as a file tree reads.
 * @param levels - each loaded level's entries, by folder path ('' for the top)
 * @param open - the folders open now
 */
export function visibleRows(levels: Readonly<Record<string, KeepEntry[]>>, open: ReadonlySet<string>): KeepRow[] {
	const rows: KeepRow[] = []
	const walk = (folder: string, depth: number) => {
		for (const entry of levels[folder] ?? []) {
			const isOpen = entry.folder && open.has(entry.path)
			rows.push({ entry, depth, open: isOpen })
			if (isOpen) walk(entry.path, depth + 1)
		}
	}
	walk('', 0)
	return rows
}

/** The modes, in the order the screen offers them, with short words for a row. */
export const KEEP_CHOICES: readonly { value: KeepMode; label: string }[] = [
	{ value: 'keep', label: 'Keep' },
	{ value: 'demand', label: 'On demand' },
	{ value: 'skip', label: 'Don’t keep' }
]

/** The quiet periods offered for "On demand" files (days; null: Oxidian's default, 7). */
export const QUIET_CHOICES: readonly { value: number | null; label: string }[] = [
	{ value: null, label: '7 days (default)' },
	{ value: 3, label: '3 days' },
	{ value: 14, label: '14 days' },
	{ value: 30, label: '30 days' },
	{ value: 90, label: '90 days' },
	{ value: 0, label: 'Never' }
]
