/*
	──────────────────────────────
	   Starting a formula
	──────────────────────────────
	Two ways in, neither of which changes what a single `$` does (it still starts a `$variable` or an
	assignment): typing `$$` in a line, and the "Insert maths" command.

	→ KEY: a new inline formula is written `${}$` at once (an empty group, which every renderer reads
	  as nothing) and its field opened; leaving it empty removes it (`field-widget.ts`). An empty `$$`
	  can't stand for it: two `$` in a row open display maths.
	→ GOTCHA: Obsidian doesn't pair `$` as it types (its auto-pairing covers `( [ { ' "` and `* _ \``,
	  Obsidian 1.15.1's app.js), so the second `$` is a key Oxidian sees.
*/

import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { hostOfFormula, openField } from './field-widget'
import { drawnRange, formulaField, formulasOf } from './formula-state'
import { emptyInline } from './latex-edit'

/** The user event of starting a formula: its own undo step. */
export const startUserEvent = 'input.maths'

/** Whether a position is in code (inline or a block), where `$` is just a character. */
function inCode(state: EditorState, pos: number): boolean {
	for (let node: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent as typeof node) {
		if (/code/i.test(node.name)) return true
	}
	return false
}

/**
 * @description Puts the focus in the field of the formula starting at `from`, once it is drawn.
 * @param view - the editor
 * @param from - where the formula's opening delimiter is
 * @param at - where the caret goes in it
 * @returns whether a field took the focus now
 */
export function focusFormulaAt(view: EditorView, from: number, at: 'start' | 'end'): boolean {
	const formula = formulasOf(view.state).find((candidate) => candidate.from === from)
	const host = formula && hostOfFormula(view, formula)
	return !!host && openField(host, at)
}

/**
 * @description What typing `$` does when it makes `$$` in the middle of a line: the two become a new inline
 * formula with its field open. Not after `\$`, not after `$$`, not inside an open `{{`, not in code, not
 * at a formula's closing `$`, and not on a line with nothing else before them (there `$$` begins
 * Obsidian's display block, which then becomes a block field).
 * @param state - the editor's state before the key
 * @param from - where the `$` is typed; the caller refuses a `$` that replaces a selection
 * @returns the change to make, with where the new formula starts; null when the `$` is just typed
 */
export function dollarDollarChange(state: EditorState, from: number): { from: number; to: number; insert: string } | null {
	if (state.readOnly || state.selection.ranges.length !== 1) return null
	const line = state.doc.lineAt(from)
	const before = state.doc.sliceString(line.from, from)
	if (!before.endsWith('$') || before.endsWith('\\$') || before.endsWith('$$')) return null
	if (before.slice(0, -1).trim() === '') return null
	if (before.lastIndexOf('{{') > before.lastIndexOf('}}')) return null
	const first = from - 1
	if (inCode(state, first)) return null
	if (formulasOf(state).some((formula) => formula.from <= first && first < formula.to)) return null
	return { from: first, to: from, insert: `$${emptyInline}$` }
}

/**
 * @description The `$$` key in Live Preview: see `dollarDollarChange`. Side effect: the new formula's field
 * takes the focus.
 * @param isLivePreview - whether the editor shows Live Preview (in Source mode `$$` is just typed)
 * @returns the input handler to register
 */
export function dollarDollar(isLivePreview: (state: EditorState) => boolean): Extension {
	return EditorView.inputHandler.of((view, from, to, text) => {
		if (text !== '$' || from !== to || !isLivePreview(view.state)) return false
		const change = dollarDollarChange(view.state, from)
		if (!change) return false
		view.dispatch({ changes: change, selection: EditorSelection.cursor(change.from), userEvent: startUserEvent })
		if (!focusFormulaAt(view, change.from, 'start')) requestAnimationFrame(() => focusFormulaAt(view, change.from, 'start'))
		return true
	})
}

/**
 * @description What "Insert maths" writes at the main selection: on an empty line a display block, with
 * text selected on one line that text as a formula, otherwise an empty inline formula at the cursor.
 * @param state - the editor's state
 * @returns the change, where the new formula starts, and where its caret goes; null when nothing can be inserted
 */
export function insertMathsChange(state: EditorState): { changes: { from: number; to: number; insert: string }; formulaFrom: number; caret: 'start' | 'end' } | null {
	if (state.readOnly) return null
	const range = state.selection.main
	const line = state.doc.lineAt(range.head)
	if (range.empty && line.text.trim() === '') {
		// As Obsidian's own "Insert math block" writes it.
		return { changes: { from: line.from, to: line.to, insert: '$$\n\n$$' }, formulaFrom: line.from, caret: 'start' }
	}
	if (range.empty) return { changes: { from: range.head, to: range.head, insert: `$${emptyInline}$` }, formulaFrom: range.head, caret: 'start' }
	const selected = state.doc.sliceString(range.from, range.to)
	if (selected.includes('\n')) return null
	// Inline maths can't start or end with a space (Obsidian wouldn't read it as maths).
	const lead = selected.length - selected.trimStart().length
	const latex = selected.trim() || emptyInline
	return { changes: { from: range.from + lead, to: range.from + lead + selected.trim().length, insert: `$${latex}$` }, formulaFrom: range.from + lead, caret: 'end' }
}

/**
 * @description The "Insert maths" command on an editor. Side effect: the new formula's field takes the focus.
 * @param view - the editor (it must have the maths editor's extension)
 * @returns whether something was inserted
 */
export function insertMaths(view: EditorView): boolean {
	if (!view.state.field(formulaField, false)) return false
	const insert = insertMathsChange(view.state)
	if (!insert) return false
	view.dispatch({ changes: insert.changes, selection: EditorSelection.cursor(insert.formulaFrom), userEvent: startUserEvent, scrollIntoView: true })
	const open = () => {
		const formula = formulasOf(view.state).find((candidate) => drawnRange(view.state.doc, candidate).from === insert.formulaFrom || candidate.from === insert.formulaFrom)
		const host = formula && hostOfFormula(view, formula)
		return !!host && openField(host, insert.caret)
	}
	if (!open()) requestAnimationFrame(open)
	return true
}
