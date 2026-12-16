import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'
import { editorLivePreviewField } from 'obsidian'
import { footerNodes, isQuoteCallout, quoteBlocks } from './footer'

/*
	──────────────────────────────
	   Drawing a quote's footer
	──────────────────────────────
	Reading view (and Live Preview's rendered callouts, which go through the same post-processors): a quote
	callout's source line becomes a muted `<cite>` under the words, and clicking the words opens the passage.
	Live Preview's source lines (the cursor inside the callout): the source line is muted the same way.

	→ GOTCHA: in Live Preview a click on a rendered callout is how the person starts editing it, so there only
	  the source link itself opens the passage; the words open it in Reading view.
*/

/** Follows a link the way a note's link is followed (`workspace.openLinkText`). */
export type OpenLink = (linktext: string, newTab: boolean) => void

/** The class on a quote callout whose footer was drawn, and on its `<cite>`. */
export const quoteClass = 'oxidian-quote'
export const sourceClass = 'oxidian-quote-source'

/**
 * Draws the footers of the quote callouts in `el` (a rendered section). A callout already drawn is left.
 * @param open - follows the source link when the words are clicked (Reading view only)
 */
export function drawQuoteFooters(el: HTMLElement, open: OpenLink): void {
	const callouts = [...(el.matches('.callout') ? [el] : []), ...el.querySelectorAll<HTMLElement>('.callout')]
	for (const callout of callouts) {
		if (callout.classList.contains(quoteClass) || !isQuoteCallout(callout.getAttribute('data-callout'))) continue
		const content = callout.querySelector<HTMLElement>(':scope > .callout-content')
		const paragraph = content?.lastElementChild
		if (!content || paragraph?.tagName !== 'P') continue
		const found = footerNodes(paragraph)
		if (!found) continue

		const cite = el.ownerDocument.createElement('cite')
		cite.className = sourceClass
		for (const node of found.nodes) cite.appendChild(node)
		// The dash's own text node may start with the line break's newline.
		const first = cite.firstChild
		if (first?.nodeType === 3) first.textContent = (first.textContent ?? '').replace(/^\s+/, '')
		if (found.lineBreak) {
			found.lineBreak.remove()
			paragraph.after(cite)
		} else paragraph.replaceWith(cite)
		callout.classList.add(quoteClass)

		const link = cite.querySelector('a.internal-link')?.getAttribute('data-href') ?? cite.querySelector('a')?.getAttribute('href')
		if (!link) continue
		content.classList.add('is-clickable')
		content.addEventListener('click', (e) => {
			// (Asked at the click: Live Preview may draw the callout before putting it in the editor.)
			if (content.closest('.markdown-source-view')) return
			const target = e.target as Element | null
			// Links, checkboxes and a selection being made are the person's own.
			if (target?.closest('a, input, button') || !!el.ownerDocument.getSelection()?.toString()) return
			open(link, e.ctrlKey || e.metaKey)
		})
	}
}

/** Lines of the editor that are a quote's source line, muted in Live Preview while the callout shows as text. */
function footerDecorations(view: EditorView, enabled: () => boolean): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>()
	if (!enabled() || !view.state.field(editorLivePreviewField, false)) return builder.finish()
	const { doc } = view.state
	// The viewport, grown to whole callouts on both sides (one starting above it may end inside it).
	let first = doc.lineAt(view.viewport.from).number
	let last = doc.lineAt(view.viewport.to).number
	while (first > 1 && /^\s*>/.test(doc.line(first - 1).text)) first--
	while (last < doc.lines && /^\s*>/.test(doc.line(last + 1).text)) last++
	const lines: string[] = []
	for (let n = first; n <= last; n++) lines.push(doc.line(n).text)
	for (const block of quoteBlocks(lines)) {
		const line = doc.line(first + block.footerLine)
		builder.add(line.from, line.from, Decoration.line({ class: 'oxidian-quote-source-line' }))
	}
	return builder.finish()
}

/**
 * The Live Preview extension muting quote source lines.
 * @param enabled - read on each change, so turning PDFs off stops it without a reload
 */
export function quoteFooterExtension(enabled: () => boolean): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet
			constructor(view: EditorView) {
				this.decorations = footerDecorations(view, enabled)
			}
			update(update: ViewUpdate) {
				if (update.docChanged || update.viewportChanged || update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false))
					this.decorations = footerDecorations(update.view, enabled)
			}
		},
		{ decorations: (plugin) => plugin.decorations }
	)
}
