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
 * A Svelte attachment showing a cell's text: a copy of its rendered Markdown once that is ready, the plain
 * text until then (and when Markdown can't be rendered here).
 * @param text - the Markdown to render
 * @param fallback - what shows until it is rendered: the text itself, or for a typeset value its plain text
 *   (`1/3` rather than the `$\frac{1}{3}$` drawn for it, which nobody typed)
 *
 * → GOTCHA: rendering is started inside `untrack`: Obsidian's renderer may call back synchronously, and
 *   nothing it touches may become a dependency of this attachment (see the reviewer's note on effects that
 *   call imperative libraries).
 */
export function cellText(markdown: MarkdownCells, text: string, fallback = text) {
	return (el: HTMLElement) => {
		void markdown.version
		const rendered = untrack(() => markdown.get(text))
		if (rendered) el.replaceChildren(...Array.from(rendered.cloneNode(true).childNodes))
		else el.textContent = fallback
	}
}
