/*
	The palette where a note's maths is written as LaTeX: whether the cursor is in a formula's source (a
	formula the maths editor leaves to Obsidian, such as one with a `%` comment, or Vim's normal mode), and
	what a pick writes there. Pure: the button (`palette-button.ts`) reads the focus and dispatches.
*/

import { isolateHistory } from '@codemirror/commands'
import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state'
import { formulasOf } from '../formula-state'
import type { Formula } from '../formulas'

/**
 * @description The formula whose LaTeX holds the whole main selection: between its delimiters, either end
 * included, so `$|$` and a cursor just inside `$$` count, and one just outside the delimiters doesn't.
 * @param state - an editor state with the formulas' field (`formulaField`)
 * @returns the formula, or null when the selection isn't inside one's LaTeX
 */
export function formulaAtCursor(state: EditorState): Formula | null {
	const { from, to } = state.selection.main
	return formulasOf(state).find((formula) => formula.innerFrom <= from && to <= formula.innerTo) ?? null
}

/**
 * @description A pick written as LaTeX in place of the selection, in a formula's source: each box an empty
 * group or an empty matrix cell, as a field writes an unfilled one (`latex-edit.ts`), the cursor in the
 * first box (after the item, for a symbol). A command ending it (`\pi`) gets a space before a letter
 * after it, or the two would read as one command (`\pix`). Its own undo step.
 * @param state - the editor's state, its selection in a formula's LaTeX (`formulaAtCursor`)
 * @param latex - the pick, `#?` for each empty box
 * @returns the transaction to dispatch
 */
export function sourceInsertion(state: EditorState, latex: string): TransactionSpec {
	const { from, to } = state.selection.main
	const firstBox = latex.indexOf('#?')
	const written = latex.replaceAll('#?', '')
	const gluesOn = /\\[A-Za-z]+$/.test(written) && /^[A-Za-z]/.test(state.doc.sliceString(to, to + 1))
	const insert = gluesOn ? `${written} ` : written
	const cursor = from + (firstBox < 0 ? insert.length : firstBox)
	return { changes: { from, to, insert }, selection: EditorSelection.cursor(cursor), userEvent: 'input', annotations: isolateHistory.of('full'), scrollIntoView: true }
}
