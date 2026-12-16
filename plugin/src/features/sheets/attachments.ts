import { setIcon } from 'obsidian'
import { untrack } from 'svelte'
import type { MarkdownCells } from './markdown-cells.svelte'

let ids = 0

/**
 * A unique DOM id, for naming a container with `aria-labelledby` and a hidden label: Obsidian shows a hover
 * tooltip for any element with an `aria-label`, so only controls carry one.
 */
export const uniqueId = (prefix: string) => `oxidian-sheet-${prefix}-${++ids}`

/** A Svelte attachment drawing a Lucide icon into the element. */
export const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)

/**
 * What each cell element shows now (`cellText`): the rendered Markdown it holds a copy of, or the plain text
 * it shows until that is ready.
 */
const shownIn = new WeakMap<HTMLElement, HTMLElement | string>()

/**
 * A Svelte attachment showing a cell's text: a copy of its rendered Markdown once that is ready, the plain
 * text until then (and when Markdown can't be rendered here). An element already showing that copy, or that
 * text, is left as it is.
 * @param text - the Markdown to render
 * @param fallback - what shows until it is rendered: the text itself, or for a typeset value its plain text
 *   (`1/3` rather than the `$\frac{1}{3}$` drawn for it, which nobody typed)
 *
 * → GOTCHA: rendering is started inside `untrack`: Obsidian's renderer may call back synchronously, and
 *   nothing it touches may become a dependency of this attachment (see the reviewer's note on effects that
 *   call imperative libraries).
 * → GOTCHA: never a fresh copy of what is already shown. The grid makes every cell's view again whenever the
 *   selection changes (`GridView.rowsIn`), so this runs again for every Markdown cell on every press: a fresh
 *   copy took the drawing (a cell's maths, a link) from under the pointer as the press selected the cell, and
 *   Chrome sends no `click` or `dblclick` when the element pressed has left the page before the button comes
 *   up. A double-click on a cell's drawn maths started no edit (the owner, 2026-12-16; measured in Chromium's
 *   headless shell 159). So what an element shows is kept (`shownIn`), and only something else replaces it.
 */
export function cellText(markdown: MarkdownCells, text: string, fallback = text) {
	return (el: HTMLElement) => {
		void markdown.version
		const rendered = untrack(() => markdown.get(text))
		const shows = rendered ?? fallback
		if (shownIn.get(el) === shows) return
		shownIn.set(el, shows)
		if (rendered) el.replaceChildren(...Array.from(rendered.cloneNode(true).childNodes))
		else el.textContent = fallback
	}
}
