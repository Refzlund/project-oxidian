import type { App, Component } from 'obsidian'
import { renderWithSource } from '../variables/own-render'

/**
 * @description A cell's text rendered by Obsidian (links, tags, emphasis, `{{…}}` values) into a new element kept
 * detached; the grid shows copies of it. If rendering fails, the element holds the text as written.
 * → KEY: through `renderWithSource`, so Reading view's post-processor pairs the cell's `{{…}}` with the cell's own
 *   text (Obsidian gives it no section and the note's text holds the cell only inside the sheet's block, which
 *   its scan skips): a `{{Location}}` the cell writes shows the note's value, an escaped `\{\{` stays text.
 * @param sourcePath - the note the sheet is in: links resolve, and `{{…}}` read values, from it
 * @param component - owns what the render loads; the caller unloads it
 * @returns the element, and a promise that settles once it is drawn
 */
export function renderCellMarkdown(app: App, text: string, sourcePath: string, component: Component): { el: HTMLElement; done: Promise<void> } {
	const el = createDiv()
	const done = renderWithSource(app, text, el, sourcePath, component).catch((error: unknown) => {
		console.error('[Oxidian] Spreadsheet: could not render a cell', error)
		el.setText(text)
	})
	return { el, done }
}
