/*
	──────────────────────────────
	   The line below a block
	──────────────────────────────
	A display block drawn over its lines has no place of its own for the caret right after it: the note's
	cursor there is at the end of the block's last line, inside the block's drawing. The browser showed the
	caret on the line ABOVE the block instead. So while the cursor is right after a block, and always for a
	block that ends the note (as Obsidian draws its own), the block is drawn with an empty line below it,
	and the caret shows there: after a click below a block that ends the note, after → or ↓ out of a
	block's field, after ← from the line below.

	The note has no such line yet. So what is typed, pasted or entered there gets the line first, and goes on
	it, as it shows: a line break, then the block's own marks (a list item's indentation), then the text.
	Typed onto the `$$` line, the block would no longer be on lines of its own, and be drawn in the text
	instead. "Insert maths" and a palette pick there treat the line as an empty one (`insert-maths.ts`).

	→ KEY: one decision, made where the block is drawn (`lineBelowSpec`, `live-preview.ts`): whether the block
	  has the line. CodeMirror draws the line for a replacement that isn't inclusive at its end; typing, Enter
	  and a composition read the same decoration's `lineBelow` (`lineBelowAt`). Only a note's blocks have it:
	  an editor that holds no note (Obsidian's editor for one table cell, a sheet's cell) says so with
	  `editsNote.of(false)`, and its blocks keep the text after them on their line.
	→ KEY: only the user's own text goes on the line (typing, pasting, dropping: `input.type`, `input.paste`,
	  `input.drop`), never a formula started there (`input.maths`), a field writing its formula, nor changes
	  from elsewhere (sync, an answer written in).
	→ GOTCHA: Enter has a binding of its own (`enterBelowBlock`), which writes the line and the new one: the
	  filter can't know Enter from other input. (Obsidian's Enter at the end of a `$$` line was measured in
	  Obsidian 1.15.1 to dispatch with no user event at all, like sync's changes.)
	→ GOTCHA: a composition (a dead key, an input method) can't be moved once it has begun, so its own steps
	  (`input.type.compose`) pass untouched, and the line is made as it starts (`compositionstart`). Where
	  that event never comes (Android, whose keyboards CodeMirror may read through an EditContext), the
	  composed text lands on the `$$` line, as before the line existed, and nothing of it is lost.
	→ NOTE: the same holds right BEFORE a block (→ onto it from the line above, ← out of its field): the
	  caret shows at the start of the line above, and typing goes there. Not done the same way: a block
	  replacement that isn't inclusive at its START starts after Obsidian's own replacement of the formula,
	  which then wins over Oxidian's whenever the note loses the focus; the block's own field, opening, takes
	  the focus (measured: the field closed at once). It needs a place for the caret of another kind.
*/

import { ChangeSet, Compartment, EditorState, Facet, type Extension, type StateField, type Transaction, type TransactionSpec } from '@codemirror/state'
import { EditorView, ViewPlugin, type DecorationSet } from '@codemirror/view'
import { blockMarks, isTableCell } from './contexts'
import { fieldUserEvent } from './field-widget'

/**
 * Whether an editor edits a note: false for one that holds a single cell (Obsidian's editor for one table
 * cell, a sheet's cell), where a block has no line below it. Any extension may say false.
 */
export const editsNote = Facet.define<boolean, boolean>({ combine: (values) => !values.includes(false) })

/** Where Obsidian's editor for one table cell says it edits no note, once it is known to be one. */
const tableCellPlace = new Compartment()

/**
 * Obsidian's editor for one table cell edits no note (`editsNote`). It can only be told by where it sits
 * (`isTableCell`), once CodeMirror has put it in its wrapper, at the end of its making: then, before the
 * page is drawn again, it is told.
 */
export const tableCellEditsNoNote: Extension = [
	tableCellPlace.of([]),
	ViewPlugin.define((view) => {
		let gone = false
		queueMicrotask(() => {
			if (!gone && isTableCell(view)) view.dispatch({ effects: tableCellPlace.reconfigure(editsNote.of(false)) })
		})
		return { destroy: () => (gone = true) }
	})
]

/** What a block's decoration holds when it has a line below it: not inclusive at its end, so CodeMirror draws the line. */
const lineBelowSpec = { inclusiveEnd: false, lineBelow: true } as const

/**
 * @description The decoration spec of a block Oxidian draws, as to the line below it: it has one in a note,
 * when it ends the note, and while the one cursor is right after it.
 * @param state - the editor state
 * @param to - where the block's drawing ends (the end of its last line)
 * @returns the spec's part for the line (none without it)
 */
export function lineBelowOf(state: EditorState, to: number): Partial<typeof lineBelowSpec> {
	const { main, ranges } = state.selection
	const cursorAfter = ranges.length === 1 && main.empty && main.head === to
	return state.facet(editsNote) && (to === state.doc.length || cursorAfter) ? lineBelowSpec : {}
}

/** The cursor on the line below a block: where it is (right after the block), and what a line there starts with. */
export interface LineBelow {
	/** The block's end, where the cursor is. */
	at: number
	/** What the line written below the block starts with: a line break, then the block's own marks (a list item's indentation). */
	start: string
	/** The block's own marks alone, which each further line of what is written there starts with. */
	lineStart: string
}

/**
 * @description The line below a block the note's one cursor is on, as the block's decoration says.
 * @param state - the editor state
 * @param drawn - the field of the formulas Oxidian draws (`live-preview.ts`)
 * @returns the line, or null when the cursor isn't on one
 */
export function lineBelowAt(state: EditorState, drawn: StateField<DecorationSet>): LineBelow | null {
	const { main, ranges } = state.selection
	if (ranges.length !== 1 || !main.empty) return null
	const at = main.head
	let from: number | null = null
	state.field(drawn, false)?.between(at, at, (blockFrom, to, decoration) => {
		if (to === at && decoration.spec.lineBelow) from = blockFrom
	})
	if (from === null) return null
	const marks = blockMarks(state.doc.lineAt(from).text.match(/^\s*/)![0])
	return { at, start: state.lineBreak + marks.lineStart, lineStart: marks.lineStart }
}

/**
 * @description Whether a transaction is the user's own text, only inserted, at one place: typed (not
 * composed, not a field's), pasted or dropped.
 * @param tr - the transaction
 * @param at - the place
 */
function textAt(tr: Transaction, at: number): boolean {
	const typed = tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose') && !tr.isUserEvent(fieldUserEvent)
	if (!tr.docChanged || !(typed || tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop'))) return false
	let only = true
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
		if (fromA !== at || toA !== at || inserted.length === 0) only = false
	})
	return only
}

/**
 * @description Puts the user's text on the line below a block (see the file note): the line's start first,
 * then the text, as one change. A cursor the text left at its start goes onto the line too.
 * @param drawn - the field of the formulas Oxidian draws (`live-preview.ts`)
 * @returns the extension
 */
export const typingBelowBlock = (drawn: StateField<DecorationSet>) =>
	EditorState.transactionFilter.of((tr): Transaction | readonly TransactionSpec[] => {
		const line = lineBelowAt(tr.startState, drawn)
		if (!line || !textAt(tr, line.at)) return tr
		const made = ChangeSet.of({ from: line.at, insert: line.start }, tr.newDoc.length, tr.startState.lineBreak)
		return [tr, { changes: made, selection: tr.newSelection.map(made, 1), sequential: true }]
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
			const line = lineBelowAt(view.state, drawn)
			if (view.state.readOnly || !line) return false
			// No user event: not the user's text, which the filter would give a second line.
			view.dispatch({ changes: { from: line.at, insert: line.start }, selection: { anchor: line.at + line.start.length } })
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
	const line = lineBelowAt(view.state, drawn)
	if (view.state.readOnly || !line) return false
	const insert = line.start + line.start
	view.dispatch({ changes: { from: line.at, insert }, selection: { anchor: line.at + insert.length }, userEvent: 'input', scrollIntoView: true })
	return true
}
