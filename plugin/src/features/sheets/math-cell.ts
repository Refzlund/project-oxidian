/*
	──────────────────────────────
	        Maths in a cell
	──────────────────────────────
	A cell whose input is one formula, `$…$`, is edited in a maths field (the maths editor's, while it is on)
	in place of the cell editor's textarea, and its input is written back as `$…$`. Typing `$$` at the start
	of an empty cell starts one. `=` formulas and every other input keep the textarea, as in Sheets. What a
	cell shows is drawn by Markdown, as any cell holding Markdown is (`display.ts`, `holdsMaths`).

	→ KEY: keys in the field. Enter commits (Shift+Enter goes up); Tab moves through the formula's boxes and,
	  from the last, commits and goes right (Shift+Tab: back, then left); Escape drops the edit. In LaTeX
	  entry (after `\`), Enter and Escape are MathLive's, which end the entry. Arrow keys stay in the field.
	  The maths keyboard on a phone sends no keys: its ⏎ commits (MathLive's `change`), and its arrows past
	  either end commit and go right or left, as Tab does (it has no Tab key).
	→ KEY: a field takes a cell only on LaTeX it keeps as written (`runtime.carries`), as in a note, and only
	  in the window MathLive was loaded in (`runtime.editsIn`): elsewhere the cell keeps its textarea.
	→ NOTE: undo while typing is the field's own (MathLive's history), as the textarea's is its own; the
	  sheet's history gets one step for the commit. (The runtime takes MathLive's undo keys away from every
	  field, for notes' sake: a note's undo is the note's. So the field's are put back here.)
	→ KEY: the maths palette (opt-in) takes a pick into the field: the note's button in a note's editor, or
	  the sheet's own, above its style button, anywhere else (`cellPalette`). With no cell edited, a pick
	  edits the selected cell, in a maths field, the pick in it (`startWithPick`).
	→ KEY: the formula bar shows such a cell's formula drawn as maths, not its LaTeX, and is edited in a maths
	  field of its own: the edit's field is wherever the typing is (`showsMathsField`), the other place draws
	  the same formula as it is typed (`drawnFormula`), and a press on that drawing moves the typing there
	  (`typeMathsIn`). Plain text and `=` formulas keep the bar's textarea.
	→ GOTCHA: a field (or textarea) taken off the page while focused gets a blur in Chrome, and MathLive
	  focuses its new field only 60 ms after being asked: that blur is never the user leaving the sheet
	  (`sessionCallbacks`, `FormulaInput.svelte`). Read as one, it ended every maths cell's edit as it
	  opened: the field showed for a frame or two.
	→ NOTE: the Svelte components (`CellEditor.svelte`, `FormulaBar.svelte`, `MathCellEditor.svelte`,
	  `DrawnFormula.svelte`) only put the field or the drawing on the page: every decision is here, where
	  the tests reach it.
*/

import type { MathfieldElement } from 'mathlive'
import { emptyInline, fieldLatex, nameBoxNames, writtenLatex } from '../maths-editor/latex-edit'
import { insertIntoField } from '../maths-editor/insert-maths'
import { spokenNames } from '../maths-editor/name-speech'
import { fieldPalette, underNoteButton } from '../maths-editor/palette/palette-button'
import { palettePopoverClass } from '../maths-editor/palette/palette-css'
import type { StartedMathsEditor } from '../maths-editor/started-editor'
import { inlineSpans } from '../variables/inline'
import type { EditState, SheetSession } from './session.svelte'
import type { CommitKey } from './selection'

/**
 * @description The LaTeX of text that is one inline formula and nothing else, `$…$` as a note reads it.
 * @param text - a cell's input, or the text being typed into it
 * @returns what is between the dollars, or null when the text is anything else (`$$…$$` too, which
 *   `inlineSpans` doesn't read as inline maths)
 */
export function cellFormula(text: string): string | null {
	// (A code span, `` `x` ``, is a span too.)
	if (!text.startsWith('$')) return null
	const [first] = inlineSpans(text)
	return first && first.from === 0 && first.to === text.length ? text.slice(1, -1) : null
}

/**
 * @description A field's maths as a cell's input: `$…$`, as a note writes it (boxes as empty groups), or
 * nothing for an empty field (the cell is emptied, as deleting every character in the textarea does).
 * @param latex - the field's value, in MathLive's `latex` format
 */
export function cellInput(latex: string): string {
	const written = writtenLatex(latex, false)
	return written === emptyInline ? '' : `$${written}$`
}

/**
 * @description The maths editor a cell's edit may use in a window: the one started, where it can make a
 * field (not in a pop-out window, `runtime.editsIn`); null while it is off, or in such a window.
 * @param editor - the maths editor as started (`startedMathsEditor`)
 * @param doc - the document of the window the sheet is in; none yet, none to use
 */
export function cellMathsEditor(editor: StartedMathsEditor | null, doc: Document | null | undefined): StartedMathsEditor | null {
	return editor && doc && editor.runtime.editsIn(doc) ? editor : null
}

/** Whether a field may take a cell's text over: one formula, which a field keeps as written (`runtime.carries`). */
function fieldTakes(editor: StartedMathsEditor, text: string): boolean {
	const latex = cellFormula(text)
	return latex !== null && editor.runtime.carries(latex)
}

/**
 * @description Whether an edit now goes on in a maths field, and with what text: it was opened on a cell
 * holding one formula and the text still is one that a field keeps as written (its text), or `$$` was
 * typed at the start of an empty cell (nothing yet). In the cell's editor or in the formula bar, wherever
 * the edit is (`showsMathsField`).
 * @param editing - the edit, not yet in a maths field
 * @param editor - the maths editor the cell may use (`cellMathsEditor`)
 * @returns the text the edit goes on with, or null when it stays in the textarea
 */
export function mathsEditStart(editing: EditState, editor: StartedMathsEditor): string | null {
	if (editing.maths) return null
	const openedOnFormula = editing.original !== null && cellFormula(editing.original) !== null
	if (openedOnFormula && fieldTakes(editor, editing.text)) return editing.text
	if (editing.text === '$$' && (editing.original === null || editing.original === '')) return ''
	return null
}

/**
 * @description Whether the cell's editor or the formula bar (`place`) shows the maths field now: the edit is
 * in one, that place has the typing, and the text is still a formula a field keeps.
 * @param editing - the edit
 * @param editor - the maths editor the cell may use (`cellMathsEditor`)
 * @param place - the cell's editor or the formula bar
 */
export function showsMathsField(editing: EditState, editor: StartedMathsEditor, place: 'cell' | 'bar' = 'cell'): boolean {
	return !!editing.maths && editing.place === place && (editing.text === '' || fieldTakes(editor, editing.text))
}

/**
 * @description The formula `place` draws as maths, standing in for a field it hasn't: while the edit goes on
 * in the other place's maths field, the same formula, drawn again as it is typed; and in the formula bar,
 * nothing being typed, the active cell's formula where a maths field would edit it. Null where the place
 * shows its textarea (plain text, an `=` formula, a formula a field wouldn't keep as written, an edit typed in
 * a textarea), or its own field.
 * @param place - the cell's editor or the formula bar
 * @param editing - the edit, if any
 * @param input - the active cell's input, for the bar when nothing is being typed
 * @param editor - the maths editor the cell may use (`cellMathsEditor`)
 * @returns the formula's LaTeX (`''` for an empty maths edit), or null
 */
export function drawnFormula(place: 'cell' | 'bar', editing: EditState | null, input: string, editor: StartedMathsEditor): string | null {
	if (editing) return showsMathsField(editing, editor, place === 'cell' ? 'bar' : 'cell') ? (cellFormula(editing.text) ?? '') : null
	return place === 'bar' && fieldTakes(editor, input) ? cellFormula(input) : null
}

/**
 * @description What a screen reader hears of a formula drawn where no field is (`DrawnFormula.svelte`, whose
 * label it is part of, so the formula itself is heard): MathLive's speech for it, made readable as a field's
 * is (`spokenNames`: its markup out, a name's box as its name).
 * @param editor - the maths editor
 * @param latex - the formula, as between the cell's dollars
 * @example spokenFormula(editor, '\\frac12') // "half"
 */
export function spokenFormula(editor: StartedMathsEditor, latex: string): string {
	const shown = fieldLatex(latex)
	return spokenNames(editor.runtime.mathlive.convertLatexToSpeakableText(shown), nameBoxNames(shown)).trim()
}

/**
 * @description Typing moves to `place`'s maths field (a press on the formula drawn there, `drawnFormula`): the
 * open edit moves there, or the active cell's edit starts there, in a maths field at once (with no textarea
 * for a moment first, which `CellEditor.svelte`'s own switch to the field would leave on screen).
 * @param session - the sheet's session
 * @param place - the cell's editor or the formula bar
 * @param editor - the maths editor the cell may use (`cellMathsEditor`)
 */
export function typeMathsIn(session: Pick<SheetSession, 'editing' | 'startEdit' | 'editIn' | 'editAsMaths'>, place: 'cell' | 'bar', editor: StartedMathsEditor) {
	if (session.editing) session.editIn(place)
	else session.startEdit({ place })
	const start = session.editing ? mathsEditStart(session.editing, editor) : null
	if (start !== null) session.editAsMaths(start)
}

/**
 * @description Whether the sheet's shortcut for a key is held back while the edit is in a maths field: a
 * look (bold, italic, underline, strikethrough) would wrap the whole input in its marks, which is no
 * formula then, and the field would close on it. The key does nothing instead.
 * @param editing - the edit, if any
 * @param key - the key with Ctrl/Cmd (`b`), or `5` with Alt+Shift
 * @param alt - whether Alt is down
 */
export function heldInMathsField(editing: EditState | null, key: string, alt: boolean): boolean {
	return !!editing?.maths && (key === 'b' || key === 'i' || key === 'u' || (key === '5' && alt))
}

/** What a cell's maths field tells the cell editor. */
export interface MathCellCallbacks {
	/** The maths changed: the cell's input now (`cellInput`). */
	update(input: string): void
	/** Enter, or Tab out of the last box (with Shift, the other way). */
	commit(then: CommitKey): void
	/** Escape: what was typed is dropped. */
	cancel(): void
	/**
	 * The field lost the focus (the cell editor decides, once it has landed, whether typing ended).
	 * @param field - the field, which may be leaving the page (its edit moving between the cell and the bar)
	 */
	blur(field: MathfieldElement): void
}

/** What of the session a cell's maths field acts on. */
export type CellEditSession = Pick<SheetSession, 'editing' | 'hasFocus' | 'updateEdit' | 'cancelEdit' | 'commitEdit'>

/**
 * @description What a cell's maths field tells the session (`MathCellEditor.svelte` passes these). Losing
 * the focus ends the typing, as the textarea's does, once the focus has landed outside the sheet; the
 * formula bar keeps the edit, and so does the maths palette, whose pick goes into the field.
 * → GOTCHA: not a field taken off the page (the edit moving between the cell and the bar, or ending):
 *   Chrome sends it a blur as it goes, and the focus is nowhere until the field that replaced it has it,
 *   which MathLive gives it 60 ms after being asked (0.111.4, `onFocus`). Read as leaving the sheet, that
 *   ended the edit (`FormulaInput.svelte` has the same rule).
 * @param session - the sheet's session
 * @param oncommit - commits, and moves on as the key says
 * @param doc - the document the field is in
 */
export function sessionCallbacks(session: CellEditSession, oncommit: (then: CommitKey) => void, doc: Document): MathCellCallbacks {
	const win = doc.defaultView ?? window
	return {
		update: (input) => session.updateEdit(input, input.length),
		commit: oncommit,
		cancel: () => session.cancelEdit(),
		blur: (field) =>
			win.setTimeout(() => {
				if (!field.isConnected) return
				const inPalette = !!doc.activeElement?.closest(`.${palettePopoverClass}`)
				if (session.editing && !session.hasFocus() && !inPalette) session.commitEdit(null)
			}, 0)
	}
}

/**
 * @description The maths palette's part in a cell edited in `field`, called as the field is put on the page:
 * the pick that started the edit, if one did (`startWithPick`), goes into the field once it has mounted
 * (after the cell's formula, which `mathCellField` gives it then), its first box selected; and the palette's
 * button stands on the sheet while the cell is edited, a pick going into the field (opt-in: it shows while
 * the "Maths palette" setting is on). The button only where no note's button serves the sheet (its own view, a note in Reading
 * view, a hover preview, a Canvas card): under a note's, that one takes a pick into the field already
 * (`standaloneField`). Side effects: the field's value, the button on the sheet's element.
 * @param editor - the maths editor, started
 * @param field - the cell's field, on the page
 * @param pick - the palette pick the edit started with (`SheetSession.takePick`), or null
 * @returns what takes the button down (nothing to do where none was put up)
 */
export function cellPalette(editor: StartedMathsEditor, field: MathfieldElement, pick: string | null = null): () => void {
	if (pick !== null) field.addEventListener('mount', () => insertIntoField(field, pick), { once: true })
	const sheet = field.closest<HTMLElement>('.oxidian-sheet')
	if (!sheet || !editor.palette || underNoteButton(sheet)) return () => {}
	return fieldPalette(sheet, editor.palette, field)
}

/**
 * @description A maths palette pick on a sheet with no cell edited (`viewPalette`): edits the selected cell
 * in a maths field, the pick put in as it opens (`cellPalette`). A cell holding one formula is edited, the
 * pick at its end; any other is typed over with a new formula, as typing `$$` into it starts one (Escape
 * gives its input back). → NOTE: a formula the field can't keep as written opens in the textarea, as F2
 * opens it, and the pick goes nowhere.
 * @param session - the sheet's session
 * @param latex - the pick, `#?` for each empty box
 */
export function startWithPick(session: Pick<SheetSession, 'selection' | 'inputText' | 'startEdit'>, latex: string) {
	const { row, col } = session.selection.active
	if (cellFormula(session.inputText(row, col)) !== null) session.startEdit({ pick: latex })
	else session.startEdit({ text: '$$', pick: latex })
}

/**
 * @description Which way leaving the formula (MathLive's `move-out`) commits, or null when the field keeps
 * the caret. Tab out of the last box commits and goes right (Shift+Tab, out of the first, left); an arrow
 * key at an edge stays. The maths keyboard on screen sends no keys, and has no Tab: its arrow past either
 * end commits, as Tab would.
 * @param key - the key MathLive is acting on, or null for none (the maths keyboard)
 * @param direction - the way out, as MathLive tells it (`forward`, `backward`, `upward`, `downward`)
 */
export function leavingCommits(key: Pick<KeyboardEvent, 'key' | 'shiftKey'> | null, direction: string | undefined): CommitKey | null {
	if (key === null) return direction === 'forward' ? 'tab' : direction === 'backward' ? 'shift-tab' : null
	if (key.key !== 'Tab') return null
	return key.shiftKey ? 'shift-tab' : 'tab'
}

/** What a key does in a cell's field before MathLive has it; null leaves it to MathLive. */
export type CellFieldKey = { commit: CommitKey } | 'cancel' | 'undo' | 'redo' | null

/**
 * @description What a key does in a cell's field (see the file note): Enter commits, Escape drops the edit,
 * Ctrl/Cmd+Z undoes and Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z redoes. Every other key is MathLive's: Tab (its next box),
 * Alt+Enter, and every key in LaTeX entry.
 * @param event - the key, as pressed
 * @param mode - the field's mode at the caret (`latex` in LaTeX entry)
 */
export function cellFieldKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>, mode: string): CellFieldKey {
	if (mode === 'latex') return null
	const mod = event.ctrlKey || event.metaKey
	if (event.key === 'Escape') return 'cancel'
	if (event.key === 'Enter' && !mod && !event.altKey) return { commit: event.shiftKey ? 'shift-enter' : 'enter' }
	const letter = event.key.toLowerCase()
	if (!mod || event.altKey || (letter !== 'z' && letter !== 'y')) return null
	return letter === 'y' || event.shiftKey ? 'redo' : 'undo'
}

/**
 * @description Makes the maths field for a cell holding `latex`, wired to the cell editor (see the file
 * note). Once on the page, it shows `latex` and takes the focus, the caret at the end (where MathLive's
 * `setValue` leaves it).
 * @param editor - the maths editor, started
 * @param doc - the document of the window the sheet is in
 * @param latex - the formula, as between the cell's dollars
 * @param callbacks - what the field tells the cell editor
 * @returns the field, to be put on the page (and taken off when the edit ends)
 */
export function mathCellField(editor: StartedMathsEditor, doc: Document, latex: string, callbacks: MathCellCallbacks): MathfieldElement {
	const field = editor.runtime.createField(doc, { display: false, phone: editor.mathsKeyboard(), readOnly: false })
	field.addEventListener(
		'mount',
		() => {
			field.setValue(fieldLatex(latex), { silenceNotifications: true, mode: 'math' })
			field.focus()
		},
		{ once: true }
	)
	field.addEventListener('input', () => callbacks.update(cellInput(field.getValue('latex'))))
	field.addEventListener('focusout', () => callbacks.blur(field))
	// What the field holds now goes with a commit: MathLive sends its `input` a moment after a key (from a
	// timer), so the cell's text may not have caught up yet.
	const commit = (then: CommitKey) => {
		callbacks.update(cellInput(field.getValue('latex')))
		callbacks.commit(then)
	}

	/** The key MathLive is acting on; null for what the maths keyboard on screen does, which sends none. */
	let key: KeyboardEvent | null = null
	field.addEventListener('move-out', (event) => {
		// (MathLive would move the focus on, to the next thing on the page.)
		event.preventDefault()
		const leaving = leavingCommits(key, (event as CustomEvent<{ direction?: string }>).detail?.direction)
		if (leaving) commit(leaving)
	})
	// The maths keyboard's ⏎ runs MathLive's `commit`, told as `change`. (MathLive also sends one when the
	// field loses the focus with its value changed: that is the blur's to decide.)
	field.addEventListener('change', () => {
		if (field.hasFocus()) commit('enter')
	})
	field.addEventListener(
		'keydown',
		(event) => {
			// (A key confirming what an input method composed is the method's.)
			if (event.isComposing) return
			key = event
			// MathLive acts on the key after this listener, within its own event: once that is over, a
			// `move-out` is the maths keyboard's again.
			setTimeout(() => {
				if (key === event) key = null
			}, 0)
			const action = cellFieldKey(event, field.mode)
			if (action === null) return
			event.preventDefault()
			event.stopPropagation()
			if (action === 'cancel') callbacks.cancel()
			else if (action === 'undo' || action === 'redo') field.executeCommand(action)
			else commit(action.commit)
		},
		{ capture: true }
	)
	return field
}
