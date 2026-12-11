/*
	──────────────────────────────
	   Maths fields in Live Preview
	──────────────────────────────
	Replaces every formula Obsidian's parser finds with a maths field (`MathFieldWidget`), always:
	unlike Obsidian's own drawing, it doesn't turn into LaTeX source when the cursor reaches it.

	→ KEY: the decorations come from a StateField, because a display formula on its own lines is a block
	  widget, which CodeMirror accepts only from state. The same set is `atomicRanges`, so the note's
	  cursor jumps over a formula, never into its source; ← and → at a formula's edge enter its field.
	→ KEY: like Obsidian's own, a formula steps aside (shows its text) while the note's selection has an
	  end strictly inside it. Arrow keys and clicks never put it there; search, Source mode habits and other
	  plugins can, and then the text is what they mean.
	→ GOTCHA: Obsidian's own Live Preview also replaces each formula (its MathJax widget). Of two replace
	  decorations over one range only one is drawn: the higher-precedence one, or at equal precedence the
	  one registered first, which is Obsidian's (measured with CodeMirror 6.43 on happy-dom). So Oxidian's
	  is `Prec.highest`; at what precedence Obsidian adds its own is checked in Obsidian (the open question
	  "Taking over `$…$`" in `Docs/Maths editor (design).md`). Obsidian's widget is then never drawn,
	  so MathJax doesn't run for it either.
	→ GOTCHA: the keys are `Prec.highest` too: the formatting feature's Backspace and ← (`Prec.high`,
	  registered earlier) would otherwise see them first.
*/

import { Prec, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view'
import { fieldIn, hostOfFormula, MathFieldWidget, type MathsWidgetContext } from './field-widget'
import { formulaField, formulasOf } from './formula-state'
import { formulaAt, latexRange, type Formula } from './formulas'

/** What the maths editor needs from its host. */
export interface MathsEditorConfig extends MathsWidgetContext {
	/** Whether the editor shows Live Preview (Obsidian's `editorLivePreviewField`); Source mode shows text. */
	isLivePreview: (state: EditorState) => boolean
}

/** Whether an end of the selection lies strictly inside a formula, so it shows its text. */
function selectionInside(state: EditorState, formula: Formula): boolean {
	return state.selection.ranges.some(
		(range) => (range.from > formula.from && range.from < formula.to) || (range.to > formula.from && range.to < formula.to)
	)
}

/** Whether a non-empty selection covers the whole formula. */
function selectionCovers(state: EditorState, formula: Formula): boolean {
	return state.selection.ranges.some((range) => !range.empty && range.from <= formula.from && range.to >= formula.to)
}

/** Whether a formula has its first and last lines to itself, so it can be drawn as a block. */
function ownsLines(state: EditorState, formula: Formula): boolean {
	const { doc } = state
	return doc.lineAt(formula.from).from === formula.from && doc.lineAt(formula.to).to === formula.to
}

/**
 * @description The maths fields for an editor state.
 * @param state - the editor state
 * @param config - the editor's maths context
 * @returns a replace decoration per formula that isn't showing its text
 */
export function mathsDecorations(state: EditorState, config: MathsEditorConfig): DecorationSet {
	if (!config.isLivePreview(state)) return Decoration.none
	const ranges: Range<Decoration>[] = []
	for (const formula of formulasOf(state)) {
		if (selectionInside(state, formula)) continue
		const range = latexRange(formula, state.doc.sliceString(formula.innerFrom, formula.innerTo))
		const latex = state.doc.sliceString(range.from, range.to)
		const block = formula.display && ownsLines(state, formula)
		const widget = new MathFieldWidget(latex, formula.display, block, selectionCovers(state, formula), config)
		ranges.push(Decoration.replace({ widget, block }).range(formula.from, formula.to))
	}
	return Decoration.set(ranges, true)
}

/** The decorations, re-made when the text, the selection, the formulas or the mode change. */
function decorationField(config: MathsEditorConfig) {
	return StateField.define<DecorationSet>({
		create: (state) => mathsDecorations(state, config),
		update(decorations, tr) {
			const changed =
				tr.docChanged ||
				tr.selection ||
				formulasOf(tr.state) !== formulasOf(tr.startState) ||
				config.isLivePreview(tr.state) !== config.isLivePreview(tr.startState)
			return changed ? mathsDecorations(tr.state, config) : decorations
		},
		provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))]
	})
}

/**
 * @description Puts the focus in the field of the formula beside the cursor.
 * @param view - the editor
 * @param edge - which side of the cursor the formula must be: `after` (→, Delete) or `before` (←, Backspace)
 * @returns whether a field took the focus (the key is then handled)
 */
export function enterFormula(view: EditorView, edge: 'after' | 'before'): boolean {
	const { selection } = view.state
	if (selection.ranges.length !== 1 || !selection.main.empty) return false
	const head = selection.main.head
	const formula = formulaAt(formulasOf(view.state), head)
	if (!formula || head !== (edge === 'after' ? formula.from : formula.to)) return false
	const host = hostOfFormula(view, formula)
	const field = host && fieldIn(host)
	if (!field) return false
	field.focus()
	field.position = edge === 'after' ? 0 : field.lastOffset
	return true
}

/**
 * @description The maths editor for Live Preview: the formulas, their fields, and the keys that enter them.
 * @param config - what the fields need
 * @returns the extension to register
 */
export function mathsEditorExtension(config: MathsEditorConfig): Extension {
	return [
		formulaField,
		Prec.highest(decorationField(config)),
		Prec.highest(
			keymap.of([
				{ key: 'ArrowRight', run: (view) => enterFormula(view, 'after') },
				{ key: 'ArrowLeft', run: (view) => enterFormula(view, 'before') },
				// Deleting next to a formula enters it rather than deleting it whole (it is one atomic range).
				{ key: 'Delete', run: (view) => enterFormula(view, 'after') },
				{ key: 'Backspace', run: (view) => enterFormula(view, 'before') }
			])
		)
	]
}
