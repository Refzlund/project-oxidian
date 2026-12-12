/*
	──────────────────────────────
	   Starting a formula
	──────────────────────────────
	Two ways in, neither of which changes what a single `$` does (it still starts a `$variable` or an
	assignment): typing `$$` in a line, and the "Insert maths" command.

	→ KEY: a new inline formula is written `${}$` at once (an empty group, which every renderer reads
	  as nothing) and its field opened; leaving it empty removes it (`field-widget.ts`). An empty `$$`
	  can't stand for it: two `$` in a row open display maths.
	→ KEY: both write a formula only where it would be drawn as a field (`opensField`): the note as the
	  change would leave it must hold a formula exactly over what was written, which Live Preview draws
	  (`drawsFormula`). That one test covers what each special case would: code, a `$` inside other maths
	  (the closing `$$` of display maths typed by hand), `\$`, tables and callouts, Source mode, and a
	  formula a field would damage.
	→ GOTCHA: Obsidian doesn't pair `$` as it types (its auto-pairing covers `( [ { ' "` and `* _ \``,
	  Obsidian 1.15.1's app.js), so the second `$` is a key Oxidian sees.
*/

import { EditorSelection, type EditorState, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { hostOfFormula, openField } from './field-widget'
import { drawnRange, formulasOf } from './formula-state'
import { emptyInline, type TextChange } from './latex-edit'
import { drawsFormula, mathsEditorConfig } from './live-preview'

/** The user event of starting a formula: its own undo step. */
export const startUserEvent = 'input.maths'

/**
 * What may come before a display block's `$$` on its line: spaces, quote markers, a list item's marker
 * and a task's box (`> - [ ] `).
 */
const lineStart = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?)?$/

/**
 * @description Whether a change writing a new formula would give it a field: in the note as the change
 * leaves it, a formula lies exactly over `written`, and Live Preview draws it as Oxidian's maths.
 * @param state - the editor's state before the change
 * @param change - the change
 * @param written - where the new formula's delimiters would be, in the changed note
 * @returns false also in a read-only note, and in an editor without the maths editor (or whose MathLive didn't load)
 */
function opensField(state: EditorState, change: TextChange, written: { from: number; to: number }): boolean {
	const config = state.facet(mathsEditorConfig)
	if (!config || state.readOnly) return false
	const after = state.update({ changes: change, filter: false }).state
	const formula = formulasOf(after).find((candidate) => candidate.from === written.from && candidate.to === written.to)
	return !!formula && drawsFormula(after, config, formula)
}

/**
 * @description Puts the focus in the field of the formula starting at `from`, once it is drawn.
 * @param view - the editor
 * @param from - where the formula's opening delimiter is (or its block's line)
 * @param at - where the caret goes in it
 * @returns whether a field took the focus now
 */
export function focusFormulaAt(view: EditorView, from: number, at: 'start' | 'end'): boolean {
	const formula = formulasOf(view.state).find((candidate) => candidate.from === from || drawnRange(view.state.doc, candidate).from === from)
	const host = formula && hostOfFormula(view, formula)
	return !!host && openField(host, at)
}

/**
 * @description What typing `$` does when it makes `$$` in the middle of a line: the two become a new
 * inline formula with its field open, where that formula would be drawn as a field (`opensField`). Not
 * inside an open `{{` (a Variables reference), not with several cursors, and not with only a line's
 * start before them (spaces, quote and list markers): there `$$` begins a display block.
 * @param state - the editor's state before the key
 * @param from - where the `$` is typed; the caller refuses a `$` that replaces a selection
 * @returns the change to make; null when the `$` is just typed
 */
export function dollarDollarChange(state: EditorState, from: number): TextChange | null {
	if (state.selection.ranges.length !== 1) return null
	const line = state.doc.lineAt(from)
	const before = state.doc.sliceString(line.from, from)
	if (!before.endsWith('$') || lineStart.test(before.slice(0, -1))) return null
	if (before.lastIndexOf('{{') > before.lastIndexOf('}}')) return null
	const change = { from: from - 1, to: from, insert: `$${emptyInline}$` }
	return opensField(state, change, { from: change.from, to: change.from + change.insert.length }) ? change : null
}

/**
 * @description The `$$` key: see `dollarDollarChange`. Side effect: the new formula's field takes the focus.
 * @returns the input handler to register (with the maths editor's own extension)
 */
export function dollarDollar(): Extension {
	return EditorView.inputHandler.of((view, from, to, text) => {
		if (text !== '$' || from !== to) return false
		const change = dollarDollarChange(view.state, from)
		if (!change) return false
		view.dispatch({ changes: change, selection: EditorSelection.cursor(change.from), userEvent: startUserEvent })
		if (!focusFormulaAt(view, change.from, 'start')) requestAnimationFrame(() => focusFormulaAt(view, change.from, 'start'))
		return true
	})
}

/** What "Insert maths" writes: the change, where the new formula starts, and where its caret goes. */
export interface MathsInsertion {
	change: TextChange
	formulaFrom: number
	caret: 'start' | 'end'
}

/**
 * @description What "Insert maths" writes at the main selection: on an empty line a display block, with
 * text selected on one line that text as a formula, otherwise an empty inline formula at the cursor;
 * each only where it would be drawn as a field (`opensField`).
 * @param state - the editor's state
 * @returns the insertion; null where nothing can be inserted (several lines selected, code, maths,
 *   a table or callout, Source mode, a read-only note, a formula a field would damage)
 */
export function insertMathsChange(state: EditorState): MathsInsertion | null {
	const range = state.selection.main
	const line = state.doc.lineAt(range.head)
	let insertion: MathsInsertion
	if (range.empty && line.text.trim() === '') {
		// As Obsidian's own "Insert math block" writes it.
		insertion = { change: { from: line.from, to: line.to, insert: '$$\n\n$$' }, formulaFrom: line.from, caret: 'start' }
	} else if (range.empty) {
		insertion = { change: { from: range.head, to: range.head, insert: `$${emptyInline}$` }, formulaFrom: range.head, caret: 'start' }
	} else {
		const selected = state.doc.sliceString(range.from, range.to)
		if (selected.includes('\n')) return null
		// Inline maths can't start or end with a space (Obsidian wouldn't read it as maths).
		const from = range.from + selected.length - selected.trimStart().length
		const latex = selected.trim() || emptyInline
		insertion = { change: { from, to: from + selected.trim().length, insert: `$${latex}$` }, formulaFrom: from, caret: 'end' }
	}
	const { change, formulaFrom } = insertion
	return opensField(state, change, { from: formulaFrom, to: formulaFrom + change.insert.length }) ? insertion : null
}

/**
 * @description The "Insert maths" command on an editor. Side effect: the new formula's field takes the focus.
 * @param view - the editor
 * @returns whether something was inserted
 */
export function insertMaths(view: EditorView): boolean {
	const insertion = insertMathsChange(view.state)
	if (!insertion) return false
	const { change, formulaFrom, caret } = insertion
	view.dispatch({ changes: change, selection: EditorSelection.cursor(formulaFrom), userEvent: startUserEvent, scrollIntoView: true })
	if (!focusFormulaAt(view, formulaFrom, caret)) requestAnimationFrame(() => focusFormulaAt(view, formulaFrom, caret))
	return true
}
