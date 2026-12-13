import { MarkdownRenderer, type App, type Component } from 'obsidian'

/*
	──────────────────────────────
	  Markdown Oxidian renders itself
	──────────────────────────────
	A sheet's cell or a drawing's text is drawn by Obsidian's `MarkdownRenderer.render`, which runs every
	post-processor (Reading view's, `reading-view.ts`) with no section and no text: only the element it rendered
	into, as both `el` and `ctx.containerEl` (Obsidian 1.15.1). Reading view leaves a `{{…}}` it can't pair with
	one its source writes as text, so a render whose source is known says so here, and is paired with that.

	→ KEY: render Markdown that may hold `{{…}}` through `renderWithSource`, never `MarkdownRenderer.render`, or
	  its `{{…}}` show raw (a cell's `{{Location}}`), and an escaped `\{\{` in it is still never worked out.
*/

/** By the element Markdown was rendered into, the Markdown. */
const sources = new WeakMap<HTMLElement, string>()

/**
 * @description `MarkdownRenderer.render`, remembering `markdown` as the source of what it draws into `el`, for
 * Reading view to pair the page's `{{…}}` with (`renderedSource`).
 * @param el - the element Obsidian renders into, which it hands to the post-processors
 * @returns what `MarkdownRenderer.render` returns
 */
export function renderWithSource(app: App, markdown: string, el: HTMLElement, sourcePath: string, component: Component): Promise<void> {
	sources.set(el, markdown)
	return MarkdownRenderer.render(app, markdown, el, sourcePath, component)
}

/**
 * The Markdown `renderWithSource` rendered into `el`, or into `container` (the post-processor's
 * `ctx.containerEl`); null for any other render.
 */
export function renderedSource(el: HTMLElement, container: HTMLElement | null): string | null {
	return sources.get(el) ?? (container ? sources.get(container) : undefined) ?? null
}
