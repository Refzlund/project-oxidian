import type { Modifier } from 'obsidian'

/*
	The PDF view's own keys (`Docs/PDFs (design).md` → Keys). The drawing editor runs over the pages and keeps
	its keys, so these must never take one of its: bare letters pick its tools, and `registerShortcuts` takes
	Ctrl/Cmd keys. `keys.test.ts` checks this against the editor's code, not against the design's table.
*/

/** One key of the PDF view. */
export interface PdfKey {
	modifiers: Modifier[]
	/** Lower case, as Obsidian's `Scope` matches it. */
	key: string
	does: string
	/** Built by this view (the others arrive with the tasks that build what they do). */
	built: boolean
}

export const pdfKeys: readonly PdfKey[] = [
	{ modifiers: ['Mod'], key: 'f', does: 'Find', built: true },
	{ modifiers: ['Mod', 'Shift'], key: 'b', does: 'Bookmark here', built: false },
	{ modifiers: [], key: 'z', does: 'Back to the previous zoom', built: false },
	{ modifiers: [], key: 'q', does: 'Hold to show originals of cleared areas', built: false }
]
