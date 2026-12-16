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
	  entry (after `\`), Enter and Escape are MathLive's, which end the entry. Up and Down stay in the field.
	  The maths keyboard on a phone sends no keys: its ⏎ commits (MathLive's `change`), and its arrows past
	  either end commit and go right or left, as Tab does (it has no Tab key).
	→ KEY: the caret leaves the formula (the owner, 2026-12-16: "allow the user to move the caret OUTSIDE it").
	  A cell's field holds the whole input, so outside the formula is only text: Right past its end, Left past
	  its start, or a press beside it (left or right of it, in the cell's editor or the formula bar's box) goes
	  on with the edit as text, in the textarea, the caret after or before the formula's `$…$`
	  (`leavesForText`, `pressBesideField`). The edit stays text until it ends, so text typed beside the formula
	  stays (a cell holding more than one formula is text, as before); opened again, a cell still holding one
	  formula is maths again. An empty field (`$$` just typed) keeps its caret: leaving it would empty the cell.
	→ KEY: presses. One on the formula is MathLive's, which puts the caret there; one that opens the edit or
	  moves it (a double-click on the cell, a press on the formula drawn in the other place) puts the new field's
	  caret where it landed, or at the nearest end (`EditState.press`, MathLive's `getOffsetFromPoint`). A
	  press in the box around the field never takes the focus from it: the box isn't focusable, so the focus
	  went to the grid (the field left unfocused, the keys going nowhere) or out of the sheet from the bar
	  (which ended the edit: "it simply unfocuses it").
	→ GOTCHA: a field takes no presses where `user-select` is `none`: MathLive reads it as it goes on the page
	  and on every press (0.111.4, `connectedCallback`, `userSelect`), and Chrome inherits it, from Obsidian's
	  `body { user-select: none }` (app.css 1.15.1) here. A note's fields are inside CodeMirror's
	  `contenteditable`, which Obsidian turns it back on for; a cell's and the bar's aren't, so a press on the
	  formula placed no caret ("I cannot click on the math expression to place the caret inside it"). So a
	  cell's field turns it back on itself (`mathCellField`), before it goes on the page. Measured in Chromium's
	  headless shell 159. With it come MathLive's other `user-select` gates, as in a note: its menu (a right-click,
	  a long press; `clipboard.ts` adds its copy items), and `contenteditable="true"` on the field. Copy and paste
	  never depended on it (MathLive's check also needs `contenteditable="false"`).
	→ KEY: a field takes a cell only on LaTeX it keeps as written (`runtime.carries`), as in a note, and only
	  in the window MathLive was loaded in (`runtime.editsIn`): elsewhere the cell keeps its textarea.
	→ NOTE: undo while typing is the field's own (MathLive's history), as the textarea's is its own; the
	  sheet's history gets one step for the commit. (The runtime takes MathLive's undo keys away from every
	  field, for notes' sake: a note's undo is the note's. So the field's are put back here.)
	→ KEY: the maths palette (opt-in) takes a pick into the field: the note's button in a note's editor, or
	  the sheet's own, above its style button, anywhere else (`cellPalette`). It shows only while a cell is
	  edited in a maths field, in the cell or in the formula bar.
	→ KEY: the formula bar shows such a cell's formula drawn as maths, not its LaTeX, and is edited in a maths
	  field of its own: the edit's field is wherever the typing is (`showsMathsField`), the other place draws
	  the same formula as it is typed (`drawnFormula`), and a press on that drawing moves the typing there
	  (`typeMathsIn`). Plain text and `=` formulas keep the bar's textarea.
	→ NOTE: a cell's maths drawn in the grid is Markdown's (`attachments.ts`, `cellText`), whose drawing must
	  stay put under a press for a double-click on it to start the edit.
	→ GOTCHA: a field (or textarea) taken off the page while focused gets a blur in Chrome, and the focus is
	  nowhere until the new field takes it (at once with the runtime's fields, `focusAtOnce`; 60 ms later with
	  MathLive's own `focus()`): that blur is never the user leaving the sheet (`sessionCallbacks`,
	  `FormulaInput.svelte`). Read as one, it ended every maths cell's edit as it opened: the field showed for
	  a frame or two.
	→ NOTE: the Svelte components (`CellEditor.svelte`, `FormulaBar.svelte`, `MathCellEditor.svelte`,
	  `DrawnFormula.svelte`) only put the field or the drawing on the page: every decision is here, where
	  the tests reach it.
*/

import type { MathfieldElement } from 'mathlive'
import { keepFractionsLineSize } from '../maths-editor/conversions'
import { emptyInline, fieldLatex, nameBoxNames, writtenLatex } from '../maths-editor/latex-edit'
import { insertIntoField } from '../maths-editor/insert-maths'
import { spokenNames } from '../maths-editor/name-speech'
import { fieldPalette, underNoteButton } from '../maths-editor/palette/palette-button'
import { palettePopoverClass } from '../maths-editor/palette/palette-css'
import type { StartedMathsEditor } from '../maths-editor/started-editor'
import { inlineSpans } from '../variables/inline'
import type { EditState, PressPoint, SheetSession } from './session.svelte'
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
 * the edit is (`showsMathsField`). Never an edit that has left its field for the textarea (`editAsText`),
 * though its text may still be one formula: the caret was taken out of it.
 * @param editing - the edit, not yet in a maths field
 * @param editor - the maths editor the cell may use (`cellMathsEditor`)
 * @returns the text the edit goes on with, or null when it stays in the textarea
 */
export function mathsEditStart(editing: EditState, editor: StartedMathsEditor): string | null {
	if (editing.maths !== undefined) return null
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
 * @param press - where the press landed, for the field's caret (`EditState.press`); null for a key (Enter,
 *   Space), which leaves the caret at the formula's end
 */
export function typeMathsIn(session: Pick<SheetSession, 'editing' | 'startEdit' | 'editIn' | 'editAsMaths'>, place: 'cell' | 'bar', editor: StartedMathsEditor, press: PressPoint | null = null) {
	const pressed = press ?? undefined
	if (session.editing) session.editIn(place, pressed)
	else session.startEdit({ place, press: pressed })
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
	 * The caret left the formula (Right past its end, Left past its start, a press beside it): the edit goes
	 * on as text (`update` has told what the field holds first). Without it, the caret stays at the formula's
	 * edge, as it did before there was one (a field made for a test of something else).
	 * @param side - which end of the formula the caret went out by
	 */
	leave?(side: FormulaEnd): void
	/**
	 * The field lost the focus (the cell editor decides, once it has landed, whether typing ended).
	 * @param field - the field, which may be leaving the page (its edit moving between the cell and the bar)
	 */
	blur(field: MathfieldElement): void
}

/** An end of a cell's formula: its start (before the opening `$`) or its end (after the closing one). */
export type FormulaEnd = 'start' | 'end'

/** What of the session a cell's maths field acts on. */
export type CellEditSession = Pick<SheetSession, 'editing' | 'hasFocus' | 'updateEdit' | 'cancelEdit' | 'commitEdit' | 'editAsText'>

/**
 * @description What a cell's maths field tells the session (`MathCellEditor.svelte` passes these). Losing
 * the focus ends the typing, as the textarea's does, once the focus has landed outside the sheet; the
 * formula bar keeps the edit, and so does the maths palette, whose pick goes into the field. The caret
 * leaving the formula goes on as text, the caret before or after the cell's whole input (`editAsText`).
 * → GOTCHA: not a field taken off the page (the edit moving between the cell and the bar, or ending):
 *   Chrome sends it a blur as it goes, and the focus is nowhere until the field that replaced it has it
 *   (see the file note). Read as leaving the sheet, that ended the edit (`FormulaInput.svelte` has the same
 *   rule).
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
		leave: (side) => session.editAsText(side === 'start' ? 0 : (session.editing?.text.length ?? 0)),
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
 * the pick that started the edit, if one did, goes into the field once it has mounted
 * (after the cell's formula, which `mathCellField` gives it then), its first box selected; and the palette's
 * button stands on the sheet while the cell is edited, a pick going into the field (opt-in: it shows while
 * the "Maths palette" setting is on). The button only where no note's button serves the sheet (its own view, a note in Reading
 * view, a hover preview, a Canvas card): under a note's, that one takes a pick into the field already
 * (`standaloneField`). Side effects: the field's value, the button on the sheet's element.
 * @param editor - the maths editor, started
 * @param field - the cell's field, on the page
 * @param pick - the palette pick the edit started with (`SheetSession.takePick`), or null. → NOTE: nothing
 *   starts an edit with a pick since the palette shows only while a maths cell is edited (2026-12-13); this,
 *   `EditState.pick` and `takePick` can go once `MathCellEditor.svelte` stops passing it.
 * @returns what takes the button down (nothing to do where none was put up)
 */
export function cellPalette(editor: StartedMathsEditor, field: MathfieldElement, pick: string | null = null): () => void {
	if (pick !== null) field.addEventListener('mount', () => insertIntoField(field, pick), { once: true })
	const sheet = field.closest<HTMLElement>('.oxidian-sheet')
	if (!sheet || !editor.palette || underNoteButton(sheet)) return () => {}
	return fieldPalette(sheet, editor.palette, field)
}

/**
 * @description Which way leaving the formula (MathLive's `move-out`) commits, or null when it doesn't. Tab out
 * of the last box commits and goes right (Shift+Tab, out of the first, left); an arrow key at an edge is
 * `leavesForText`'s. The maths keyboard on screen sends no keys, and has no Tab: its arrow past either end
 * commits, as Tab would.
 * @param key - the key MathLive is acting on, or null for none (the maths keyboard)
 * @param direction - the way out, as MathLive tells it (`forward`, `backward`, `upward`, `downward`)
 */
export function leavingCommits(key: Pick<KeyboardEvent, 'key' | 'shiftKey'> | null, direction: string | undefined): CommitKey | null {
	if (key === null) return direction === 'forward' ? 'tab' : direction === 'backward' ? 'shift-tab' : null
	if (key.key !== 'Tab') return null
	return key.shiftKey ? 'shift-tab' : 'tab'
}

/**
 * @description Which end of the formula the caret leaves it by for text (MathLive's `move-out`; see the file
 * note), or null when it stays: Right past the formula's end, Left past its start. Not with Shift, which
 * stretches a selection in the formula; nor Up and Down; nor the maths keyboard's arrows, which send no key
 * and commit as Tab would (`leavingCommits`).
 * @param key - the key MathLive is acting on, or null for none (the maths keyboard)
 * @param direction - the way out, as MathLive tells it (`forward`, `backward`, `upward`, `downward`)
 */
export function leavesForText(key: Pick<KeyboardEvent, 'key' | 'shiftKey'> | null, direction: string | undefined): FormulaEnd | null {
	if (key === null || key.shiftKey) return null
	if (key.key === 'ArrowRight' && direction === 'forward') return 'end'
	if (key.key === 'ArrowLeft' && direction === 'backward') return 'start'
	return null
}

/**
 * @description Where a press beside a cell's field (in the box it sits in) puts the caret: left of the field,
 * out of the formula by its start; right of it, by its end; within its width (above or below it), in it.
 * @param field - the field's box on the screen (`getBoundingClientRect`)
 * @param x - the press's `clientX`
 * @returns the end the caret leaves the formula by, or null for a caret in the formula
 */
export function pressBeside(field: Pick<DOMRect, 'left' | 'right'>, x: number): FormulaEnd | null {
	if (x < field.left) return 'start'
	if (x > field.right) return 'end'
	return null
}

/**
 * @description Answers a press in the box a cell's field sits in (the cell's editor, the formula bar's box),
 * beside the field: a press on the field is MathLive's own. The press is cancelled, since the box can't take
 * the focus and the browser would move it away from the field (see the file note), and the caret goes where
 * it landed: out of the formula beside it (`pressBeside`; not out of an empty one, `leaveFormula`), or into it
 * above or below it, or at its nearer end. Only the main button. (A press on the box's own scrollbar is the
 * scrollbar's: whoever listens on the box asks `pressOnScrollbar` first.)
 * @param field - the cell's field, on the page
 * @param event - a `mousedown` anywhere in the box
 * @param callbacks - what the field tells the cell editor (`update`, then `leave`, when the caret leaves)
 */
export function pressBesideField(field: MathfieldElement, event: MouseEvent, callbacks: Pick<MathCellCallbacks, 'update' | 'leave'>) {
	if (event.button !== 0 || field.contains(event.target as Node | null)) return
	event.preventDefault()
	const side = pressBeside(field.getBoundingClientRect(), event.clientX)
	if (side && leaveFormula(field, callbacks, side)) return
	if (!field.hasFocus()) field.focus()
	caretToX(field, event.clientX)
}

/**
 * @description Whether a press in a box is on the box's own scrollbar: past its content and padding
 * (`clientTop + clientHeight` down, `clientLeft + clientWidth` across) but inside its border. The formula bar's
 * maths box scrolls a long formula sideways, and its scrollbar is the box's, not a press beside the formula.
 * @param box - the box listened on
 * @param event - the press, in the window's coordinates
 */
export function pressOnScrollbar(box: Element, event: Pick<MouseEvent, 'clientX' | 'clientY'>): boolean {
	const rect = box.getBoundingClientRect()
	const style = box.ownerDocument.defaultView?.getComputedStyle(box)
	const x = event.clientX - rect.left
	const y = event.clientY - rect.top
	const below = y >= box.clientTop + box.clientHeight && y < rect.height - (Number.parseFloat(style?.borderBottomWidth ?? '') || 0)
	const beside = x >= box.clientLeft + box.clientWidth && x < rect.width - (Number.parseFloat(style?.borderRightWidth ?? '') || 0)
	return below || beside
}

/**
 * @description Puts a field's caret where `x` falls in its formula, or at the nearer end beside it (MathLive's
 * `getOffsetFromPoint`), asked on the field's middle line: the press it follows may have been on a drawing
 * higher or lower than the field (a cell's text sits at its foot unless aligned otherwise), and MathLive puts
 * a point well above or below the formula at its start or end whatever its `x`. So only `x` places the caret:
 * in a fraction or a matrix, the middle line picks the part (the bar, the middle row), not the press.
 * @param field - the field, its formula drawn
 * @param x - the press's `clientX`
 */
function caretToX(field: MathfieldElement, x: number) {
	const box = field.getBoundingClientRect()
	const at = field.getOffsetFromPoint(x, box.top + box.height / 2)
	if (at >= 0) field.position = at
}

/**
 * @description The caret leaves the formula by `side`, unless the field is empty: what the field holds is told
 * first, since MathLive sends its `input` a moment after a key (from a timer), and the cell's text may not have
 * caught up yet.
 * → GOTCHA: never an empty field. It has nothing to be beside, and its input is nothing (`cellInput`), so
 *   leaving emptied the cell's text, the `$$` that started it gone with no way back into maths in that edit
 *   (an edit that left its field stays text). Its caret stays in it.
 * @param field - the cell's field
 * @param callbacks - what the field tells the cell editor
 * @param side - the end the caret leaves by
 * @returns whether it left
 */
function leaveFormula(field: MathfieldElement, callbacks: Pick<MathCellCallbacks, 'update' | 'leave'>, side: FormulaEnd): boolean {
	const input = cellInput(field.getValue('latex'))
	if (!callbacks.leave || input === '') return false
	callbacks.update(input)
	callbacks.leave(side)
	return true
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
 * note). Once on the page, it shows `latex` and takes the focus, the caret where `press` landed in the
 * formula, or at its end (where MathLive's `setValue` leaves it).
 * @param editor - the maths editor, started
 * @param doc - the document of the window the sheet is in
 * @param latex - the formula, as between the cell's dollars
 * @param callbacks - what the field tells the cell editor
 * @param press - the press that opened the field (`SheetSession.takePress`), or null
 * @returns the field, to be put on the page (and taken off when the edit ends)
 */
export function mathCellField(editor: StartedMathsEditor, doc: Document, latex: string, callbacks: MathCellCallbacks, press: PressPoint | null = null): MathfieldElement {
	const field = editor.runtime.createField(doc, { display: false, phone: editor.mathsKeyboard(), readOnly: false })
	// A cell is a line high: a full-size fraction (`\dfrac`, the setting's default for typed ones) would be cut off.
	keepFractionsLineSize(field)
	// Presses reach MathLive, under Obsidian's `body { user-select: none }` (see the file note). Before the field
	// goes on the page: MathLive decides there whether to listen for them at all.
	field.style.userSelect = 'text'
	field.addEventListener(
		'mount',
		() => {
			field.setValue(fieldLatex(latex), { silenceNotifications: true, mode: 'math' })
			field.focus()
			if (!press) return
			// Measured on the formula as drawn: MathLive draws a value set with `setValue` at its next frame
			// (`requestUpdate`), and a frame asked for after that runs after its drawing.
			const win = doc.defaultView ?? window
			win.requestAnimationFrame(() => caretToX(field, press.x))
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
		const direction = (event as CustomEvent<{ direction?: string }>).detail?.direction
		const leaving = leavingCommits(key, direction)
		if (leaving) return commit(leaving)
		const side = leavesForText(key, direction)
		if (side) leaveFormula(field, callbacks, side)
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
