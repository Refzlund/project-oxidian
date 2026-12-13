import type { Modifier } from 'obsidian'

/*
	The PDF view's own keys (`Docs/PDFs (design).md` → Keys). The drawing editor runs over the pages and keeps
	its keys, so these must never take one of its: bare letters pick its tools, and `registerShortcuts` takes
	Ctrl/Cmd keys. `keys.test.ts` checks this against the editor's code, not against the design's table.

	→ NOTE: `Q` is left free on purpose: it is the comment tool's key (`Docs/Comments (design).md`), which
	  the comments system adds.
*/

/** One key of the PDF view. */
export interface PdfKey {
	modifiers: Modifier[]
	/** Lower case, as Obsidian's `Scope` matches it. */
	key: string
	does: string
	/** Built by this view (the others arrive with the tasks that build what they do). */
	built: boolean
	/**
	 * The editor's shortcut for the same thing, shared on purpose (design → Keys): Ctrl/Cmd+Shift+C copies an
	 * embed of what's selected, a frame in the editor, the selected text's region here. The view takes it only
	 * over selected text; elsewhere it's the editor's.
	 */
	shared?: true
}

export const pdfKeys: readonly PdfKey[] = [
	{ modifiers: ['Mod'], key: 'f', does: 'Find', built: true },
	{ modifiers: ['Mod', 'Shift'], key: 'b', does: 'Bookmark here', built: true },
	{ modifiers: ['Mod', 'Shift'], key: 'c', does: 'Copy an embed of the selected text’s region', built: true, shared: true },
	{ modifiers: [], key: 'z', does: 'Back to the previous zoom, after zoom to area', built: true },
	{ modifiers: [], key: 'u', does: 'Hold to show originals of cleared areas', built: true },
	...['1', '2', '3', '4', '5', '6'].map((key, i) => ({ modifiers: [] as Modifier[], key, does: `Highlight selected text in the pop-up’s colour ${i + 1}`, built: true }))
]

/** Whether a key event is one of the view's bare keys, typed outside any field (fields keep their keys). */
export function bareKey(e: KeyboardEvent, key: string): boolean {
	if (e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== key) return false
	const target = e.target as HTMLElement | null
	return !target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}
