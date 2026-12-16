/*
	──────────────────────────────
	   Starting a formula
	──────────────────────────────
	Three ways in: typing `$$` in a line, an empty pair `$|$` written around the cursor (another plugin's
	`$$`), and the "Insert maths" command. Without a plugin that pairs `$` as it is typed, none changes what
	a single `$` does (it still starts a `$variable` or an assignment); with one, a single `$` writes the
	pair, and so opens a field. An editor with ways in of its own starts a formula with `startInlineFormula`
	(a spreadsheet cell's `$$` at the cell's start, `sheets/cell-text-editor.ts`).

	→ KEY: with such a plugin, a third `$` at a line's start made the pair a display block (Easy Typing's
	  `$$`, a line, `$$`); the pair now opens a field, which would take that `$`. So `$` typed first into a
	  new, empty inline field alone on its line makes the display block instead (`dollarMakesBlock`, the
	  owner's choice), whichever plugin wrote the pair. Elsewhere (in a sentence) a block would split the
	  line, so there the `$` is the field's, as before; and in an editor that holds no note (`editsNote`: a
	  spreadsheet cell, Obsidian's editor for one table cell), whose text has no lines to give a block.
	→ KEY: starting a formula is an undo step of its own, in the editor's history and in sync's
	  (`dispatchStart`), so undo straight after gives back the note as it was before it: the `$` typed, or
	  the pair as the other plugin wrote it.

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

import { EditorSelection, Transaction, type EditorState, type Extension, type Text, type TransactionSpec } from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { blockMarks } from './contexts'
import { fieldIn, fieldPlace, fieldTarget, hostOfFormula, isModifierKey, isShortcut, openField, undoInNote, type FieldTarget } from './field-widget'
import { drawnRange, formulasOf } from './formula-state'
import { emptyInline, withoutPlaceholders, type TextChange } from './latex-edit'
import { editsNote, lineBelowAt } from './line-below-block'
import { drawnFormulas, drawsFormula, mathsEditorConfig } from './live-preview'

/**
 * The user event of starting a formula. The editor's history never joins it to the typing before it (only
 * `input.type` and `delete` events join), so it starts an undo step there by itself; sync's does not
 * (`dispatchStart`).
 */
export const startUserEvent = 'input.maths'

/**
 * @description Writes the start of a formula into the note as an undo step of its own. Sync's undo for a
 * note bound in one segment (Yjs's) joins every change within 500 ms, the keys just typed among them, so
 * its step is ended first (`MathsEditorConfig.startUndoStep`, as a comment's write ends it); the editor's
 * own history keeps `startUserEvent` apart by itself. What is typed into the new field straight after may
 * still join the formula's step, in either history: undone, the note is as it was before the formula.
 * Side effect: the note.
 * @param view - the editor
 * @param spec - the transaction, its user event set here
 */
function dispatchStart(view: EditorView, spec: TransactionSpec) {
	view.state.facet(mathsEditorConfig)?.startUndoStep?.(view)
	view.dispatch({ ...spec, userEvent: startUserEvent })
}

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
 * editing: one change inserting over both, in a transaction the undo history keeps (sync keeps another
 * device's changes out of it), and not undo or redo (which give back a pair the user had). Not a `$` typed
 * before a `$` already there (the start of a formula), which writes one side only.
 * → NOTE: a change with no selection of its own (the file changed on disk by another program, which nothing
 *   keeps out of the history) never counts: CodeMirror maps the cursor to an edge of the text the change
 *   wrote, never strictly inside it.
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
 * note) gets the field `$$` would have given: `emptyPairChange`, written as an undo step of its own in the
 * editor's history and in sync's (`dispatchStart`), so undo straight after gives the pair back as the other
 * plugin wrote it. Side effects: the note, and the new formula's field takes the focus.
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
			dispatchStart(view, { changes: change, selection: EditorSelection.cursor(change.from) })
			openStarted(view, () => focusFormulaAt(view, change.from, 'start'), true)
		})
	})
}

/**
 * @description Opens the field of a formula just started (`dispatchStart`), at once or in the next frame once
 * it is drawn; there, `$` as the first key may make the formula a display block (`dollarMakesBlock`).
 * Side effects: the focus, and a listener on the field for its first key.
 * @param view - the editor, the start just written
 * @param open - puts the focus in the new formula's field; whether a field took it
 * @param pair - the start was an empty pair's (`emptyPairOpensField`), which an undo gives back
 */
function openStarted(view: EditorView, open: () => boolean, pair = false) {
	const started: Started = { doc: view.state.doc, pair }
	const opened = () => {
		if (!open()) return false
		const field = fieldTarget(view)?.host.querySelector<MathfieldElement>('math-field')
		if (field) dollarMakesBlock(view, field, started)
		return true
	}
	if (!opened()) requestAnimationFrame(opened)
}

/** A formula's start, as `dollarMakesBlock` decides whether undoing it gives back what was there before. */
interface Started {
	/**
	 * The note just after the start. Still the note's, the start is the top step of its undo history; after any
	 * change it may not be (a `Text` is new with every change, another device's too, which can't be told apart).
	 */
	doc: Text
	/** The start was an empty pair's, so undoing it gives `$|$` back. */
	pair: boolean
}

/** A new inline formula, empty, as the note holds it. */
const emptyFormula = `$${emptyInline}$`

/**
 * @description The display block an empty new inline formula alone on its line becomes (`dollarMakesBlock`):
 * `$$`, a line, `$$`, its lines inside the line's quotes and list items as "Insert maths" writes a block.
 * → NOTE: where the inline formula's field opened, the block's opens too (code, tables, Source mode and a
 *   read-only note give neither), so it isn't asked again (`opensField`).
 * @param state - the editor's state
 * @param from - where the formula starts
 * @returns the block's text, for the formula's place; null when the formula there isn't `${}$`, or isn't
 *   alone on its line (nothing but quote and list marks before it, nothing after), or the editor holds no
 *   note (`editsNote`), whose text has no lines to give a block
 */
function blockFor(state: EditorState, from: number): string | null {
	if (!state.facet(editsNote)) return null
	const to = from + emptyFormula.length
	if (state.sliceDoc(from, to) !== emptyFormula) return null
	const line = state.doc.lineAt(from)
	const before = state.sliceDoc(line.from, from)
	if (!lineStart.test(before) || state.sliceDoc(to, line.to).trim() !== '') return null
	const continuation = blockMarks(before).lineStart
	return `$$\n${continuation}\n${continuation}$$`
}

/**
 * @description `$` typed first into the empty field of an inline formula just started, alone on its line
 * (`blockFor`), makes it a display block, as Easy Typing's third `$` makes one of the `$|$` its `$$` wrote
 * (the owner's choice). The block is written in the formula's place as a start of its own, its field open.
 * When the formula was a pair's and the note hasn't changed since (`Started`), the start is undone first
 * through the note's own undo, so one undo after the block gives `$|$` back; otherwise the empty formula is
 * replaced as it is (an undo then might take back some other step). A first key other than `$`, and a `$`
 * anywhere else, are the field's as before.
 * Side effects: a listener on the field for its first key; on `$`, the note, and the block's field takes the focus.
 * @param view - the editor
 * @param field - the new formula's field, just opened
 * @param started - the formula's start
 */
function dollarMakesBlock(view: EditorView, field: MathfieldElement, started: Started) {
	const firstKey = (event: KeyboardEvent) => {
		// Shift on its way to `$`: the `$` is the first key.
		if (isModifierKey(event.key)) return
		field.removeEventListener('keydown', firstKey, true)
		const config = view.state.facet(mathsEditorConfig)
		const from = fieldPlace(field)?.position
		if (event.key !== '$' || event.isComposing || isShortcut(event) || !config || from === undefined || view.state.readOnly) return
		// Whether the formula is still empty is read from the note (`blockFor`): what reaches the field without a
		// key (the maths keyboard's buttons) is written into the note at once.
		const block = blockFor(view.state, from)
		if (!block) return
		// (Before MathLive's own listener, inside the field, and before the field's other steps.)
		event.preventDefault()
		event.stopImmediatePropagation()
		if (started.pair && view.state.doc === started.doc) undoInNote(view, config.mac)
		// After the undo's own: the field it took away gives the note the focus in a microtask (`MathsWidget.destroy`).
		queueMicrotask(() => {
			// Undone, the start's `$|$` is back. Not undone, or undone by an undo key that took nothing (bound to
			// something else), the empty formula is there, replaced whole. Neither (an undo key bound to some other
			// edit): nothing here can tell what it did, so nothing more is written, and the `$` makes nothing.
			const there = view.state.sliceDoc(from, from + emptyFormula.length)
			const replaced = there === emptyFormula ? emptyFormula.length : there.startsWith('$$') ? 2 : 0
			if (replaced === 0) return
			dispatchStart(view, { changes: { from, to: from + replaced, insert: block }, selection: EditorSelection.cursor(from) })
			// After the note's focus a field replaced now asks for (the empty formula itself, when the undo took nothing).
			queueMicrotask(() => openStarted(view, () => focusFormulaAt(view, from, 'start')))
		})
	}
	field.addEventListener('keydown', firstKey, true)
}

/**
 * @description Starts a new, empty inline formula in place of `from`..`to` (the `$` just typed, say) and opens
 * its field, as `$$` typed in a line does, where that formula would be drawn as a field (`opensField`): for an
 * editor with ways in of its own, such as a spreadsheet cell's `$$` at the cell's start, which in a note
 * begins a display block (`dollarDollarChange`). Written as a start of its own (`dispatchStart`), so one undo
 * gives back what was there.
 * Side effects: the editor's text, and the new formula's field takes the focus (at once, or once drawn).
 * @param view - the editor
 * @param from - where the formula starts
 * @param to - the end of what it replaces; `from` to replace nothing
 * @returns whether it was written: not where no field would open (a read-only editor, one without the maths
 *   editor, inside code or other maths)
 */
export function startInlineFormula(view: EditorView, from: number, to: number): boolean {
	const change = { from, to, insert: emptyFormula }
	if (!opensField(view.state, change, { from, to: from + emptyFormula.length })) return false
	dispatchStart(view, { changes: change, selection: EditorSelection.cursor(from) })
	openStarted(view, () => focusFormulaAt(view, from, 'start'))
	return true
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
		dispatchStart(view, { changes: change, selection: EditorSelection.cursor(change.from) })
		openStarted(view, () => focusFormulaAt(view, change.from, 'start'))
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
 * with `content` (a palette pick), a formula of it in place of the selection. The line below a block
 * (`line-below-block.ts`) is an empty line: what is written there starts with that line. Each only where
 * it would be drawn as a field (`opensField`).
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
	// On the line below a block, which isn't in the note yet: an empty line, written with what it starts with.
	const below = range.empty ? lineBelowAt(state, drawnFormulas) : null
	let insertion: MathsInsertion
	if (below) {
		const { at, start, lineStart } = below
		const formula = content === undefined ? `$$\n${lineStart}\n${lineStart}$$` : `$${withoutPlaceholders(content.replaceAll('#?', '\\placeholder{}'))}$`
		const caret = content === undefined ? 'start' : content.includes('#?') ? 'box' : 'end'
		insertion = { change: { from: at, to: at, insert: start + formula }, formulaFrom: at + start.length, caret }
	} else if (content !== undefined) {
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
	dispatchStart(view, { changes: change, selection: EditorSelection.cursor(formulaFrom), scrollIntoView: true })
	const open = () => {
		if (!focusFormulaAt(view, formulaFrom, caret === 'end' ? 'end' : 'start')) return false
		if (caret === 'box') fieldTarget(view)?.host.querySelector<MathfieldElement>('math-field')?.executeCommand('moveToNextPlaceholder')
		return true
	}
	openStarted(view, open)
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
	// The field opened is found by its focus: opening it can draw the formula in a new element (`openField`).
	const opened = into && openField(into.host, into.position) ? fieldTarget(view) : null
	if (opened) {
		const field = fieldIn(opened.host)
		if (field && insertIntoField(field, latex)) return true
	}
	const insertion = insertMathsChange(view.state, latex)
	if (insertion) applyInsertion(view, insertion)
	return !!insertion
}
