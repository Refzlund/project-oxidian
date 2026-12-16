import { MarkdownRenderer, type App, type Component } from 'obsidian'

/**
 * @description A cell's text rendered by Obsidian (links, tags, emphasis, `{{…}}` values) into a new element kept
 * detached; the grid and a note's inline sheet both show copies of it. If rendering fails, the element holds the
 * text as written.
 * → NOTE: Obsidian runs Reading view's post-processor on it with no section, so a `{{…}}` the cell writes shows
 *   the note's value at its end (`reading-view.ts`), and a calculation stays text. A PDF's escaped braces
 *   (`\{` U+200C `\{`, `markdown-escape.ts`) render as `{` U+200C `{`, which that post-processor doesn't read as one.
 * @param sourcePath - the note the sheet is in: links resolve, and `{{…}}` read values, from it
 * @param component - owns what the render loads; the caller unloads it
 * @returns the element, and a promise that settles once it is drawn
 */
export function renderCellMarkdown(app: App, text: string, sourcePath: string, component: Component): { el: HTMLElement; done: Promise<void> } {
	const el = createDiv()
	const done = MarkdownRenderer.render(app, text, el, sourcePath, component).catch((error: unknown) => {
		console.error('[Oxidian] Spreadsheet: could not render a cell', error)
		el.setText(text)
	})
	return { el, done }
}
