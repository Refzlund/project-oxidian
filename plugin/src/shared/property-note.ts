import { TFile, type App } from 'obsidian'

/**
 * The note an editor in the Properties panel belongs to, found from where it sits on the page rather than
 * from when it was drawn: Obsidian keeps the same row (and editor) when switching to another note whose
 * value is the same. Null outside a note's Properties panel (Bases cells and filters, hover previews).
 */
export function noteOf(app: App, el: HTMLElement): TFile | null {
	if (!el.isConnected || !el.closest('.metadata-container')) return null
	let found: TFile | null = null
	app.workspace.iterateAllLeaves((leaf) => {
		if (found || !leaf.view.containerEl.contains(el)) return
		const file = (leaf.view as { file?: unknown }).file
		if (file instanceof TFile && file.extension === 'md') found = file
	})
	return found
}

export { keyInNote } from './frontmatter'
