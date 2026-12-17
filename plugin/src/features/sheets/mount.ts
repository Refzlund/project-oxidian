import { flushSync, mount, unmount } from 'svelte'
import Sheet from './Sheet.svelte'
import SheetTable from './SheetTable.svelte'
import type { CellRange } from './address'
import type { SheetSession } from './session.svelte'

/** Shows a spreadsheet in `target`; returns a function that removes it. */
export function mountSheet(target: HTMLElement, session: SheetSession): () => void {
	const component = mount(Sheet, { target, props: { session } })
	flushSync()
	return () => void unmount(component)
}

/**
 * Shows a spreadsheet read-only in `target` (an embed or a block in a note), limited to `area` of the tab
 * the session shows and at most `maxHeight()` px tall (both read as the spreadsheet changes); returns a function
 * that removes it.
 */
export function mountSheetTable(target: HTMLElement, session: SheetSession, area: () => CellRange | null, maxHeight: () => number): () => void {
	const component = mount(SheetTable, { target, props: { session, area, maxHeight } })
	flushSync()
	return () => void unmount(component)
}
