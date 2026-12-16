/*
	──────────────────────────────
	   Starting a formula
	──────────────────────────────
	Three ways in, none of which changes what a single `$` does (it still starts a `$variable` or an
	assignment): typing `$$` in a line, an empty pair `$|$` written around the cursor (another plugin's
	`$$`), and the "Insert maths" command.

	→ KEY: a new inline formula is written `${}$` at once (an empty group, which every renderer reads
	  as nothing) and its field opened; leaving it empty removes it (`field-widget.ts`). An empty `$$`
	  can't stand for it: two `$` in a row open display maths.
	→ KEY: each writes a formula only where it would be drawn as a field (`opensField`): the note as the
	  change would leave it must hold a formula exactly over what was written, which Live Preview draws
	  (`drawsFormula`). That one test covers what each special case would: code, a `$` inside other maths
	  (the closing `$$` of display maths typed by hand), `\$`, tables, Source mode, and a formula a field
	  would damage. (In a callout, the new formula's field floats under it: `floating-field.ts`.)
	→ GOTCHA: Obsidian doesn't pair `$` as it types (its auto-pairing covers `( [ { ' "` and `* _ \``,
	  Obsidian 1.15.1's app.js), so the second `$` is a key Oxidian sees. Other plugins do write `$|$`,
	  after the keys, in a transaction of their own: Easy Typing turns `$$` typed where Oxidian leaves it
	  (a line's start, where it opens a display block) into `$|$`, an empty pair, which is no formula, so
	  nothing was drawn (the owner's). `emptyPairOpensField` gives such a pair the field `$$` would have.
*/

import { EditorSelection, Transaction, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { blockMarks } from './contexts'
import { fieldTarget, hostOfFormula, openField, type FieldTarget } from './field-widget'
import { drawnRange, formulasOf } from './formula-state'
import { emptyInline, withoutPlaceholders, type TextChange } from './latex-edit'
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
	if (inReference(before)) return null
	const change = { from: from - 1, to: from, insert: `$${emptyInline}$` }
	return opensField(state, change, { from: change.from, to: change.from + change.insert.length }) ? change : null
}

/**
 * @description Whether a line's text up to a point ends inside an open `{{` (a Variables reference).
 * @param before - the line's text before the point
 */
const inReference = (before: string): boolean => before.lastIndexOf('{{') > before.lastIndexOf('}}')

/**
 * @description What an empty pair `$|$` around the cursor becomes: a new inline formula with its field open,
 * as `$$` typed in a line gives (`dollarDollarChange`), where that formula would be drawn as a field
 * (`opensField`). Not with several cursors or a selection, and not inside an open `{{`.
 * @param state - the editor's state, the pair in it
 * @returns the change to make (the pair, written `${}$`); null when the cursor isn't in an empty pair, or
 *   no field would open there
 */
function emptyPairChange(state: EditorState): TextChange | null {
	const { ranges, main } = state.selection
	if (ranges.length !== 1 || !main.empty || main.head < 1) return null
	const at = main.head
	if (state.doc.sliceString(at - 1, at + 1) !== '$$') return null
	const line = state.doc.lineAt(at)
	if (inReference(state.doc.sliceString(line.from, at))) return null
	const change = { from: at - 1, to: at + 1, insert: `$${emptyInline}$` }
	return opensField(state, change, { from: change.from, to: change.from + change.insert.length }) ? change : null
}

/**
 * @description Whether an update wrote the characters on both sides of the cursor, as part of the note's own
 * editing: one change inserting over both, in a transaction the undo history keeps (not another device's, nor
 * the disk's, which sync keeps out of it), and not undo or redo (which give back a pair the user had). Not a
 * `$` typed before a `$` already there (the start of a formula), which writes one side only.
 * @param update - the editor's update
 */
function wroteAroundCursor(update: ViewUpdate): boolean {
	if (!update.docChanged) return false
	const kept = update.transactions.filter((tr) => tr.docChanged && tr.annotation(Transaction.addToHistory) !== false)
	if (kept.length === 0 || kept.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'))) return false
	const head = update.state.selection.main.head
	let wrote = false
	update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
		if (fromB < head && head < toB) wrote = true
	})
	return wrote
}

/**
 * @description An empty pair `$|$` written around the cursor (by another plugin, after the keys: see the file
 * note) gets the field `$$` would have given: `emptyPairChange`, as its own undo step, so one undo gives the
 * pair back. Side effects: the note, and the new formula's field takes the focus.
 * @returns the extension to register (with the maths editor's own)
 */
export function emptyPairOpensField(): Extension {
	return EditorView.updateListener.of((update) => {
		if (!wroteAroundCursor(update)) return
		const { view } = update
		// Once the update is over: the plugin that wrote the pair may be dispatching from its own listener,
		// with the other listeners still to hear of the change before it. The note as it is then decides (a
		// second update that wrote around the cursor finds the pair already a formula).
		queueMicrotask(() => {
			const change = emptyPairChange(view.state)
			if (!change) return
			view.dispatch({ changes: change, selection: EditorSelection.cursor(change.from), userEvent: startUserEvent })
			if (!focusFormulaAt(view, change.from, 'start')) requestAnimationFrame(() => focusFormulaAt(view, change.from, 'start'))
		})
	})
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

/** What "Insert maths" or a palette pick writes: the change, where the new formula starts, and where its caret goes. */
export interface MathsInsertion {
	change: TextChange
	formulaFrom: number
	/** The field's start, its end, or its first box (a template from the palette). */
	caret: 'start' | 'end' | 'box'
}

/**
 * @description What "Insert maths" writes at the main selection: on an empty line (nothing but its quotes'
 * and list items' marks) a display block inside them, with text selected on one line that text as a
 * formula, otherwise an empty inline formula at the cursor;
 * with `content` (a palette pick), a formula of it in place of the selection. Each only where it would
 * be drawn as a field (`opensField`).
 * @param state - the editor's state
 * @param content - the new formula's LaTeX, `#?` for each empty box; none for "Insert maths"
 * @returns the insertion; null where nothing can be inserted (several lines selected, code, maths,
 *   a table, Source mode, a read-only note, a formula a field would damage)
 */
export function insertMathsChange(state: EditorState, content?: string): MathsInsertion | null {
	const range = state.selection.main
	const line = state.doc.lineAt(range.head)
	const selected = state.doc.sliceString(range.from, range.to)
	if (selected.includes('\n')) return null
	const marks = blockMarks(line.text)
	let insertion: MathsInsertion
	if (content !== undefined) {
		// A box is an empty group in the note, as a field writes it (`latex-edit.ts`).
		const latex = withoutPlaceholders(content.replaceAll('#?', '\\placeholder{}'))
		const caret = content.includes('#?') ? 'box' : 'end'
		insertion = { change: { from: range.from, to: range.to, insert: `$${latex}$` }, formulaFrom: range.from, caret }
	} else if (range.empty && marks.after.trim() === '') {
		// As Obsidian's own "Insert math block" writes it, inside the line's quotes and list items: their
		// marks stay on the `$$` line, and its other lines start as a field writes them (`blockMarks`).
		const opening = line.text.slice(0, line.text.length - marks.after.length)
		const insert = `${opening}$$\n${marks.lineStart}\n${marks.lineStart}$$`
		insertion = { change: { from: line.from, to: line.to, insert }, formulaFrom: line.from + opening.length, caret: 'start' }
	} else if (range.empty) {
		insertion = { change: { from: range.head, to: range.head, insert: `$${emptyInline}$` }, formulaFrom: range.head, caret: 'start' }
	} else {
		// Inline maths can't start or end with a space (Obsidian wouldn't read it as maths).
		const from = range.from + selected.length - selected.trimStart().length
		const latex = selected.trim() || emptyInline
		insertion = { change: { from, to: from + selected.trim().length, insert: `$${latex}$` }, formulaFrom: from, caret: 'end' }
	}
	const { change, formulaFrom } = insertion
	// The formula ends where the insertion does (a block's opening line may keep marks before it).
	return opensField(state, change, { from: formulaFrom, to: change.from + change.insert.length }) ? insertion : null
}

/**
 * @description Opens again the floating field of a formula whose field closed after the choice began (the
 * palette's search took the focus, and the callout closed over the formula): the note gets the focus and
 * its cursor goes to the formula, which opens the callout for it, so the formula's element is there to open
 * the field from. Side effects: the focus, the selection, the floating field.
 * @param view - the editor
 * @param target - the field that had the focus when the choice began
 * @returns the new field's target, the caret where it was; null when the target was no floating field, or
 *   its formula is gone
 */
function reopenedFloating(view: EditorView, target: FieldTarget | null): FieldTarget | null {
	if (!target || target.anchor === null) return null
	const { anchor } = target
	view.focus()
	view.dispatch({ selection: EditorSelection.cursor(anchor), userEvent: 'select.maths' })
	const formula = formulasOf(view.state).find((candidate) => candidate.from === anchor)
	const host = formula && hostOfFormula(view, formula)
	return host && openField(host, target.position) ? fieldTarget(view) : null
}

/**
 * @description Writes an insertion and opens the new formula's field, in its first box for a template.
 * Side effects: the note, and the field takes the focus (at once, or in the next frame once drawn).
 */
function applyInsertion(view: EditorView, { change, formulaFrom, caret }: MathsInsertion) {
	view.dispatch({ changes: change, selection: EditorSelection.cursor(formulaFrom), userEvent: startUserEvent, scrollIntoView: true })
	const open = () => {
		if (!focusFormulaAt(view, formulaFrom, caret === 'end' ? 'end' : 'start')) return false
		if (caret === 'box') fieldTarget(view)?.host.querySelector<MathfieldElement>('math-field')?.executeCommand('moveToNextPlaceholder')
		return true
	}
	if (!open()) requestAnimationFrame(open)
}

/**
 * @description The "Insert maths" command on an editor. Side effect: the new formula's field takes the focus.
 * @param view - the editor
 * @returns whether something was inserted
 */
export function insertMaths(view: EditorView): boolean {
	const insertion = insertMathsChange(view.state)
	if (insertion) applyInsertion(view, insertion)
	return !!insertion
}

/**
 * @description Inserts maths into a field at its caret, the first new box selected, and gives the field the
 * focus. Side effect: the field's value (its own listeners pass it on: a note's, a cell's).
 * @param field - the field, on the page
 * @param latex - the maths, `#?` for each empty box
 * @returns whether MathLive inserted it
 */
export function insertIntoField(field: MathfieldElement, latex: string): boolean {
	field.focus()
	// As maths even with the caret in `\text{}` (MathLive inserts in the caret's mode otherwise).
	return field.insert(latex, { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex', mode: 'math' })
}

/**
 * @description Inserts maths (a palette pick) where the user is writing maths: at the caret of the field
 * being edited, or of `target` (the field that was, opened again at its caret), the first new box
 * selected; else as a new formula at the note's cursor (`insertMathsChange`), its field open in its
 * first box. Side effects: the note, and the field has the focus.
 * @param view - the editor
 * @param latex - the maths, `#?` for each empty box
 * @param target - the field that had the focus when the choice began, if any (`fieldTarget`)
 * @returns whether it was inserted (not where no field can open: see `insertMathsChange`)
 */
export function insertLatex(view: EditorView, latex: string, target: FieldTarget | null = null): boolean {
	const into = target?.host.isConnected ? target : (reopenedFloating(view, target) ?? fieldTarget(view))
	if (into && openField(into.host, into.position)) {
		const field = into.host.querySelector<MathfieldElement>('math-field')
		if (field && insertIntoField(field, latex)) return true
	}
	const insertion = insertMathsChange(view.state, latex)
	if (insertion) applyInsertion(view, insertion)
	return !!insertion
}
