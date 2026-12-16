/*
	──────────────────────────────
	   Maths in Live Preview
	──────────────────────────────
	Replaces every formula Obsidian's parser finds with Oxidian's maths (`MathsWidget`), always: unlike
	Obsidian's own drawing, it doesn't turn into LaTeX source when the cursor reaches it.

	→ KEY: the decorations come from a StateField, because a display formula on its own lines is a block
	  widget, which CodeMirror accepts only from state. The same set is `atomicRanges`, so the note's
	  cursor jumps over a formula, never into its source; ← and → at a formula's edge enter its field.
	→ KEY: like Obsidian's own, a formula steps aside (shows its text) while the note's selection has an
	  end strictly inside it. Arrow keys and clicks never put it there; search, Vim and other plugins can,
	  and then the text is what they mean.
	→ KEY: some formulas are left to Obsidian: those a field would damage on its first edit
	  (`runtime.carries`: comments, definitions, colours…), and those inside a table, which Obsidian draws
	  as a widget of its own whose cells are edited in Obsidian's own editor for one cell (where this
	  extension runs too: `contexts.ts`).
	→ KEY: a callout is Obsidian's widget too, except while it is being edited. Then its formulas are
	  drawn here, and edited in a floating field (`floating-field.ts`): giving a field in the note the focus
	  blurs the note, Obsidian then draws the callout again, and the field would vanish under it.
	→ GOTCHA: Obsidian's own Live Preview also replaces each formula (its MathJax widget). Of two replace
	  decorations over one range only one is drawn: the higher-precedence one, or at equal precedence the
	  one registered first, which is Obsidian's (measured with CodeMirror 6.43 on happy-dom; Obsidian 1.15.1
	  adds its Live Preview decorations at default precedence, before the plugins' extensions). So Oxidian's
	  is `Prec.highest`. Obsidian's replacement is then never drawn, so MathJax doesn't run for it either.
	  But while the selection touches a `$$` formula (the caret at an edge), Obsidian draws its maths AFTER
	  the formula instead, as a preview, which no replacement ending there hides: `obsidian-preview.ts` hides
	  it. A larger replacement wins over a smaller one inside it whatever their precedence, so a table's or
	  callout's widget would hide Oxidian's maths even where `blockRanges` missed it.
	→ KEY: a block has an empty line below it while the cursor is right after it (always when it ends the
	  note, as Obsidian's own has): the caret shows there, and what is typed or entered there goes on a new
	  line after the block (`line-below-block.ts`).
	→ GOTCHA: the keys are `Prec.highest` too: the formatting feature's Backspace and ← (`Prec.high`,
	  registered earlier) would otherwise see them first.
*/

import { Facet, Prec, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet } from '@codemirror/view'
import { closeFloatingField, followFloatingField, hostOfFormula, MathsWidget, openField, type MathsWidgetContext } from './field-widget'
import { blockField, blocksOf, drawnRange, formulaField, formulasOf } from './formula-state'
import { noteLatex } from './contexts'
import { formulaAt, type BlockRange, type Formula } from './formulas'
import { enterBelowBlock, hasLineBelow, lineBeforeComposition, typingBelowBlock } from './line-below-block'
import { hideObsidianPreviews } from './obsidian-preview'

/** What the maths editor needs from its host. */
export interface MathsEditorConfig extends MathsWidgetContext {
	/** Whether the editor shows Live Preview (Obsidian's `editorLivePreviewField`); Source mode shows text. */
	isLivePreview: (state: EditorState) => boolean
	/**
	 * Ends the note's current undo step in sync's history, which joins changes made within 500 ms (sync's
	 * `bindings.startUndoStep`): a formula started is a step of its own there too (`insert-maths.ts`). None
	 * without sync; the editor's own history needs none.
	 */
	startUndoStep?: (view: EditorView) => void
}

/** The maths editor's configuration in an editor that has it (null: none, or MathLive didn't load). */
export const mathsEditorConfig = Facet.define<MathsEditorConfig, MathsEditorConfig | null>({ combine: (configs) => configs[0] ?? null })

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

/** The table or callout a formula lies in, if any. */
function blockOf(blocks: readonly BlockRange[], formula: Formula): BlockRange | null {
	return blocks.find((block) => block.from <= formula.from && formula.to <= block.to) ?? null
}

/** A formula's LaTeX as the note holds it, without a quote's or a list's marks (`noteLatex`). */
const latexOf = (state: EditorState, formula: Formula): string => noteLatex(state.doc, formula).latex

/**
 * @description Whether Oxidian draws a formula as its own maths (when the selection doesn't make it show
 * its text): in Live Preview, not in a table, and nothing in it a field would lose.
 * @param state - the editor state
 * @param config - the editor's maths context
 * @param formula - one of the state's formulas
 */
export function drawsFormula(state: EditorState, config: MathsEditorConfig, formula: Formula): boolean {
	return (
		config.isLivePreview(state) && blockOf(blocksOf(state), formula)?.kind !== 'table' && config.runtime.carries(latexOf(state, formula))
	)
}

/**
 * @description The maths for an editor state.
 * @param state - the editor state
 * @param config - the editor's maths context
 * @returns a replace decoration per formula Oxidian draws (not showing its text, not left to Obsidian)
 */
export function mathsDecorations(state: EditorState, config: MathsEditorConfig): DecorationSet {
	if (!config.isLivePreview(state)) return Decoration.none
	const ranges: Range<Decoration>[] = []
	for (const formula of formulasOf(state)) {
		if (selectionInside(state, formula) || !drawsFormula(state, config, formula)) continue
		const { from, to, block } = drawnRange(state.doc, formula)
		// In a callout, a field would close with it: it is edited in a floating field (`floating-field.ts`).
		const floating = blockOf(blocksOf(state), formula)?.kind === 'callout'
		const covered = selectionCovers(state, formula)
		const widget = new MathsWidget(latexOf(state, formula), formula.display, block, covered, state.readOnly, config, floating)
		// Not inclusive at its end, CodeMirror draws an empty line below a block, where the cursor right after
		// it shows (`line-below-block.ts`).
		const lineBelow = block && hasLineBelow(state, to)
		ranges.push(Decoration.replace({ widget, block, ...(lineBelow ? { inclusiveEnd: false } : {}) }).range(from, to))
	}
	return Decoration.set(ranges, true)
}

/** The decorations, re-made when the text, the selection, the formulas, read-only or the mode change. */
function decorationField(config: MathsEditorConfig) {
	return StateField.define<DecorationSet>({
		create: (state) => mathsDecorations(state, config),
		update(decorations, tr) {
			const changed =
				tr.docChanged ||
				tr.selection ||
				formulasOf(tr.state) !== formulasOf(tr.startState) ||
				tr.state.readOnly !== tr.startState.readOnly ||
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
 * @returns whether a field took the focus (the key is then handled); never in a read-only note (`openField`)
 */
export function enterFormula(view: EditorView, edge: 'after' | 'before'): boolean {
	const { selection } = view.state
	if (selection.ranges.length !== 1 || !selection.main.empty) return false
	const head = selection.main.head
	const formula = formulaAt(formulasOf(view.state), head)
	if (!formula || head !== (edge === 'after' ? formula.from : formula.to)) return false
	const host = hostOfFormula(view, formula)
	return !!host && openField(host, edge === 'after' ? 'start' : 'end')
}

/** Keeps an editor's floating field with its formula, and closes it with the editor. */
const floatingFields = ViewPlugin.define((view) => ({
	update: (update) => followFloatingField(update.view, update.changes),
	destroy: () => closeFloatingField(view)
}))

/**
 * @description The maths editor for Live Preview: the formulas, how they're drawn, and the keys that enter them.
 * @param config - what the widgets need
 * @returns the extension to register
 */
export function mathsEditorExtension(config: MathsEditorConfig): Extension {
	const drawn = decorationField(config)
	return [
		mathsEditorConfig.of(config),
		formulaField,
		blockField,
		Prec.highest(drawn),
		hideObsidianPreviews(drawn),
		typingBelowBlock(drawn),
		lineBeforeComposition(drawn),
		floatingFields,
		Prec.highest(
			keymap.of([
				{ key: 'ArrowRight', run: (view) => enterFormula(view, 'after') },
				{ key: 'ArrowLeft', run: (view) => enterFormula(view, 'before') },
				// Deleting next to a formula enters it rather than deleting it whole (it is one atomic range).
				{ key: 'Delete', run: (view) => enterFormula(view, 'after') },
				{ key: 'Backspace', run: (view) => enterFormula(view, 'before') },
				{ key: 'Enter', run: (view) => enterBelowBlock(view, drawn) }
			])
		)
	]
}
