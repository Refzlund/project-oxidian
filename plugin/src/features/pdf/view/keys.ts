import type { Modifier, Scope } from 'obsidian'
import { registerShortcuts, type DrawingSession } from '../../drawings/session.svelte'

/*
	The PDF view's own keys (`Docs/PDFs (design).md` → Keys). The drawing editor runs over the pages and keeps
	its keys, so these must never take one of its: bare letters pick its tools, and `registerShortcuts` takes
	Ctrl/Cmd keys. `keys.test.ts` checks this against the editor's code, not against the design's table.

	→ NOTE: `Q` is left free on purpose: it is the comment tool's key (`Docs/Comments (design).md`), which
	  the comments system adds.
	→ NOTE: Ctrl/Cmd+Shift+C is the one key shared with the editor ON PURPOSE (`shared`): *Copy embed* here, a
	  frame's embed in drawings, the same idea in each. The view takes it first (`takeSharedKeys`); on its
	  element the selection pop-up hears it first over selected text (`highlighter.ts`, its *Copy region*), and
	  the *Region* tool's extension otherwise (`region/region-tool.ts`: the region just drawn, else the page).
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
	 * The same key as one of the editor's shortcuts, on purpose (design → Keys): Ctrl/Cmd+Shift+C copies an embed
	 * of what's picked, a frame in the editor, a part of a page here. The view's meaning wins in the PDF view
	 * (`takeSharedKeys`). `keys.test.ts` checks the editor really has it, so the claim can't go stale.
	 */
	shared?: true
}

export const pdfKeys: readonly PdfKey[] = [
	{ modifiers: ['Mod'], key: 'f', does: 'Find', built: true },
	{ modifiers: ['Mod', 'Shift'], key: 'b', does: 'Bookmark here', built: true },
	{ modifiers: ['Mod', 'Shift'], key: 'c', does: 'Copy embed: the region just drawn, the selected text’s region, else the page in view', built: true, shared: true },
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

/**
 * Ends Obsidian's search for the view's shared keys (`shared`) in the view's scope, so the editor's own handler
 * for them never runs there. Call it BEFORE `registerShortcuts`: Obsidian asks a scope's handlers in the order
 * they were registered, and the first one for a key ends the search, whatever it returns. Returning true (not
 * false) tells Obsidian it didn't handle the key, so the key goes on to the view's element, where the
 * extension that does it hears it (`PdfViewContext.onKey`).
 */
export function takeSharedKeys(scope: Pick<Scope, 'register'>): void {
	for (const { modifiers, key } of pdfKeys.filter((k) => k.shared)) scope.register(modifiers, key, () => true)
}

/**
 * The keys of a PDF view's scope, in the order Obsidian must ask them: the view's shared keys first
 * (`takeSharedKeys`), then the editor's shortcuts (`registerShortcuts`). The other way round, Ctrl/Cmd+Shift+C
 * would run the editor's frame-embed copy and never reach *Copy embed*.
 * @param obsidian - Obsidian's own scope, the view scope's parent: keys the editor hands on go there
 */
export function registerViewKeys(scope: Scope, session: DrawingSession, obsidian: Scope): void {
	takeSharedKeys(scope)
	registerShortcuts(scope, session, obsidian)
}
