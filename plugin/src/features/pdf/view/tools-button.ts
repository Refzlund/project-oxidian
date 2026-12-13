import { setIcon } from 'obsidian'
import type { PdfViewContext } from './extensions'

/*
	The PDF view's *PDF tools* button (design → The controls: top right, after the display menu). Its menu is
	`tools-wiring.ts`'s; this only places the button, so it's tested without the tools.
*/

/**
 * Puts the *PDF tools* button in a view's top right, right after the display menu's button (the view places
 * that before mounting extensions). An embed's editor has neither: its PDF's tools are a click away in the view.
 * @param open - opens the menu at the click
 * @returns its removal
 */
export function mountToolsButton(ctx: PdfViewContext, open: (e: MouseEvent) => void): () => void {
	if (ctx.embed) return () => {}
	const display = ctx.el.querySelector<HTMLElement>('.oxidian-pdf-display')
	if (!display) {
		// REPORT: a view always has its display button by now; without it there is no top right to use.
		console.error('[Oxidian] PDF tools: the PDF view has no display button to put the PDF tools button after')
		return () => {}
	}
	const button = createEl('button', { cls: 'clickable-icon oxidian-pdf-tools-button', attr: { type: 'button', 'aria-label': 'PDF tools: organise, merge, split, convert, save a copy, print…' } })
	setIcon(button, 'lucide-file-cog')
	button.addEventListener('click', open)
	display.after(button)
	return () => button.remove()
}
