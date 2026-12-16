/*
	──────────────────────────────
	   The line below a block
	──────────────────────────────
	A display block drawn over its lines has no place of its own for the caret right after it: the note's
	cursor there is at the end of the closing `$$`, inside the block's drawing. The browser then showed the
	caret on the line ABOVE the block, and what was typed went there. So while the cursor is right after a
	block, and always for a block that ends the note (as Obsidian draws its own), the block is drawn with an
	empty line below it (`live-preview.ts`), and the caret shows there: after a click below a block that ends
	the note, after → or ↓ out of a block's field, after ← from the line below.

	The note has no such line yet. So what is typed, pasted or entered there gets the line first, and goes on
	it, as it shows. (Typed onto the `$$` line, the block would no longer be on lines of its own, and be
	drawn in the text instead.)

	→ KEY: CodeMirror draws that line for a block replacement that isn't inclusive at its end
	  (`inclusiveEnd: false`): the place is then the line's, not the block's. Obsidian's own replacement of
	  a block that ends the note is made so (app.js of Obsidian 1.15.1).
	→ KEY: only the user's input (`input…` events: typing, pasting, a formula started) with the one cursor
	  right after a block Oxidian draws, inserting there. Text after a formula in a line, after text, changes
	  from elsewhere (sync, a field writing its formula) are left as they are.
	→ GOTCHA: Obsidian's own Enter (Live Preview's) dispatches with no user event at all, like sync's changes,
	  so the filter can't tell it from them: Enter there has a binding of its own.
	→ GOTCHA: a composition (a dead key, an input method) can't be moved once it has begun: the line is made
	  as it starts, and its steps pass the filter untouched.
	→ NOTE: the same holds right BEFORE a block (→ onto it from the line above, ← out of its field): the
	  caret shows at the start of the line above, and typing goes there. Not done the same way: a block
	  replacement that isn't inclusive at its START starts after Obsidian's own replacement of the formula,
	  which then wins over Oxidian's whenever the note loses the focus; the block's own field, opening, takes
	  the focus (measured: the field closed at once). It needs a place for the caret of another kind.
*/

import { EditorState, type StateField, type Transaction, type TransactionSpec } from '@codemirror/state'
import { EditorView, type DecorationSet } from '@codemirror/view'

/**
 * @description Whether the note's one cursor is at a place, empty.
 * @param state - the editor state
 * @param pos - the place
 */
function cursorAt(state: EditorState, pos: number): boolean {
	const { main, ranges } = state.selection
	return ranges.length === 1 && main.empty && main.head === pos
}

/**
 * @description Whether a block Oxidian draws is drawn with a line below it: when it ends the note, and while
 * the cursor is right after it.
 * @param state - the editor state
 * @param to - where the block's drawing ends (the end of its last line)
 */
export const hasLineBelow = (state: EditorState, to: number): boolean => to === state.doc.length || cursorAt(state, to)

/**
 * @description Where the note's one cursor is when it is on the line below a block Oxidian draws: right
 * after the block.
 * @param state - the editor state
 * @param drawn - the field of the formulas Oxidian draws
 * @returns the cursor's place, or null when it isn't below a block
 */
function belowBlock(state: EditorState, drawn: StateField<DecorationSet>): number | null {
	const { head } = state.selection.main
	if (!cursorAt(state, head)) return null
	let block = false
	state.field(drawn, false)?.between(head, head, (_from, to, decoration) => {
		if (to === head && decoration.spec.block) block = true
	})
	return block ? head : null
}

/**
 * @description Whether a transaction is the user's input that only inserts, at one place.
 * @param tr - the transaction
 * @param at - the place
 */
function inputAt(tr: Transaction, at: number): boolean {
	// A composition's own steps are left alone: the line came before it (`lineBeforeComposition`).
	if (!tr.docChanged || !tr.isUserEvent('input') || tr.isUserEvent('input.type.compose')) return false
	let only = true
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
		if (fromA !== at || toA !== at || inserted.length === 0) only = false
	})
	return only
}

/**
 * @description Puts what the user types on the line below a block (see the file note): a line break first,
 * then the input, the cursor after it, as one change.
 * @param drawn - the field of the formulas Oxidian draws (`live-preview.ts`)
 * @returns the extension
 */
export const typingBelowBlock = (drawn: StateField<DecorationSet>) =>
	EditorState.transactionFilter.of((tr): Transaction | readonly TransactionSpec[] => {
		const at = belowBlock(tr.startState, drawn)
		if (at === null || !inputAt(tr, at)) return tr
		return [tr, { changes: { from: at, insert: tr.startState.lineBreak }, sequential: true }]
	})

/**
 * @description Makes the line below a block as a composition starts there (a dead key's `´` before its
 * `é`, an input method), so that it is composed on that line. The composition's own steps can't be moved
 * once begun: given a line break before the first, the browser kept the dead key's `´`.
 * @param drawn - the field of the formulas Oxidian draws
 * @returns the extension
 */
export const lineBeforeComposition = (drawn: StateField<DecorationSet>) =>
	EditorView.domEventHandlers({
		compositionstart: (_event, view) => {
			const { state } = view
			const at = belowBlock(state, drawn)
			if (state.readOnly || at === null) return false
			// No user event: not the user's input, which the filter would give a second line.
			view.dispatch({ changes: { from: at, insert: state.lineBreak }, selection: { anchor: at + state.lineBreak.length } })
			return false
		}
	})

/**
 * @description Enter on the line below a block: that line, then a new one, the cursor on it, as Enter on any
 * empty line. Side effect: the note.
 * @param view - the editor
 * @param drawn - the field of the formulas Oxidian draws
 * @returns whether the key was taken (elsewhere it is Obsidian's)
 */
export function enterBelowBlock(view: EditorView, drawn: StateField<DecorationSet>): boolean {
	const { state } = view
	const at = belowBlock(state, drawn)
	if (state.readOnly || at === null) return false
	// A plain line break as input: the filter above puts the line below the block before it.
	view.dispatch({ changes: { from: at, insert: state.lineBreak }, selection: { anchor: at + state.lineBreak.length }, userEvent: 'input', scrollIntoView: true })
	return true
}
