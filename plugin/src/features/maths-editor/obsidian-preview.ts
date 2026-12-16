/*
	──────────────────────────────
	   Obsidian's preview of a formula
	──────────────────────────────
	While the note's selection touches a `$$` formula, Obsidian's Live Preview shows the formula's text and
	draws its maths after it, as a preview. Oxidian's maths covers that text, so the preview is a second
	copy of the formula: under a block, or beside a `$$` formula in a line. It is hidden.

	→ KEY: read in app.js of Obsidian 1.15.1 (the Live Preview field that draws maths): a `$$` formula the
	  focused editor's selection touches, an edge included (`range.from <= to && range.to >= from`), gets
	  `Decoration.widget({ widget, block, side: 1 }).range(to)` instead of its replacement. A widget after
	  `to` lies outside every replacement that ends at `to`, whatever their precedence, so Oxidian's
	  (`Prec.highest`, `live-preview.ts`) doesn't hide it. The caret beside a formula touches it: after a
	  click below a block that ends the note, after → or ← out of a field, after ↓ onto a block.
	→ NOTE: not a CSS rule on the sibling after Oxidian's element: between the two, CodeMirror puts up to two
	  widget buffers (in a line), an empty line (below a block that ends the note) or another widget at the
	  same place (a Variables answer), and a mark (a search match) wraps the preview in a span of its own;
	  and whether there is a preview at all follows the focus, which Obsidian
	  reads 10 ms after it moves. A sibling rule would miss some previews, or hide the formula Obsidian draws
	  right after Oxidian's.
	→ GOTCHA: the preview is Obsidian's element, which CodeMirror draws again whenever the decorations change.
	  So it is looked for each time CodeMirror has drawn (`docViewUpdate`), and hidden then, before CodeMirror
	  measures the heights: hidden in a later measuring phase (`requestMeasure`), the preview kept its height
	  in CodeMirror's map (measured: 104 px for a 48 px block and its line). A new editor draws no preview
	  to begin with: Obsidian's field starts empty (`create` gives none), and previews come with a transaction.
*/

import type { DecorationSet, EditorView, PluginValue } from '@codemirror/view'
import { ViewPlugin } from '@codemirror/view'
import type { StateField } from '@codemirror/state'
import { formulasOf } from './formula-state'

/** What draws maths of its own inside it, which is then no widget of a line's: Oxidian's, an answer's, a table's or a callout's. */
const drawsInside = '.math, .oxidian-maths, .oxidian-answer, .cm-embed-block'

/**
 * @description Obsidian's maths widgets in an editor's content: in a line, also inside a mark's span (a
 * search match, a styled stretch), but not maths inside another widget (`drawsInside`). Only the content's
 * own elements count: an editor may itself sit in a widget (a table cell's, in the note's table).
 * @param content - the editor's content element
 */
function obsidianMathsIn(content: HTMLElement): HTMLElement[] {
	const ownWidget = (element: HTMLElement) => {
		for (let parent = element.parentElement; parent && parent !== content; parent = parent.parentElement) if (parent.matches(drawsInside)) return false
		return true
	}
	return [...content.querySelectorAll<HTMLElement>('.math')].filter(ownWidget)
}

/**
 * @description Where Obsidian's preview of a formula Oxidian draws would be: the end of each formula drawn,
 * unless a formula Oxidian leaves to Obsidian starts there (`$$a$$$$\color{red}b$$`), whose own drawing then
 * starts at that place too and must stay.
 * @param view - the editor
 * @param drawn - the formulas Oxidian draws (`live-preview.ts`'s decorations)
 * @returns the positions
 */
function previewPlaces(view: EditorView, drawn: DecorationSet): Set<number> {
	const starts = new Set<number>()
	const ends = new Set<number>()
	for (let range = drawn.iter(); range.value; range.next()) {
		starts.add(range.from)
		ends.add(range.to)
	}
	for (const formula of formulasOf(view.state)) if (!starts.has(formula.from)) ends.delete(formula.from)
	return ends
}

/**
 * @description Obsidian's previews of the formulas Oxidian draws, as the editor's content shows them now.
 * @param view - the editor
 * @param drawn - the formulas Oxidian draws
 * @returns the previews' elements
 */
function previewsIn(view: EditorView, drawn: DecorationSet): Set<HTMLElement> {
	const previews = new Set<HTMLElement>()
	// Mostly there is none: the formulas are walked only when Obsidian draws maths of its own.
	const candidates = obsidianMathsIn(view.contentDOM)
	if (candidates.length === 0) return previews
	const places = previewPlaces(view, drawn)
	for (const element of candidates) if (places.has(view.posAtDOM(element))) previews.add(element)
	return previews
}

/** Hides the previews in one editor, and shows again what stops being one. */
class PreviewHider implements PluginValue {
	/** The elements hidden: CodeMirror may keep one that stops being a preview, which must show again. */
	private hidden = new Set<HTMLElement>()

	/** @param drawn - the field of the formulas Oxidian draws */
	constructor(private readonly drawn: StateField<DecorationSet>) {}

	/** CodeMirror has drawn (the decorations or the viewport changed), and hasn't measured yet. */
	docViewUpdate(view: EditorView) {
		const previews = previewsIn(view, view.state.field(this.drawn))
		for (const element of this.hidden) if (!previews.has(element)) element.style.removeProperty('display')
		for (const element of previews) element.style.setProperty('display', 'none', 'important')
		this.hidden = previews
	}

	destroy() {
		for (const element of this.hidden) element.style.removeProperty('display')
	}
}

/**
 * @description Hides Obsidian's preview of each formula Oxidian draws (see the file note). An editor without
 * the maths editor, or in Source mode, draws no formula, so no preview there is touched.
 * @param drawn - the field holding the formulas Oxidian draws (`live-preview.ts`)
 * @returns the extension
 */
export const hideObsidianPreviews = (drawn: StateField<DecorationSet>) => ViewPlugin.define(() => new PreviewHider(drawn))
