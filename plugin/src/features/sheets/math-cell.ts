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
	  entry (after `\`), Enter and Escape are MathLive's, which end the entry. Arrows stay in the field.
	→ NOTE: undo while typing is the field's own (MathLive's history), as the textarea's is its own; the
	  sheet's history gets one step for the commit. (The runtime takes MathLive's undo keys away from every
	  field, for notes' sake: a note's undo is the note's. So the field's are put back here.)
*/

import type { MathfieldElement } from 'mathlive'
import { emptyInline, fieldLatex, writtenLatex } from '../maths-editor/latex-edit'
import type { StartedMathsEditor } from '../maths-editor/started-editor'
import { inlineSpans } from '../variables/inline'
import type { EditState } from './session.svelte'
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
 * @description Whether an edit now goes on in a maths field, and with what text: it was opened on a cell
 * holding one formula and the text still is one (its text), or `$$` was typed at the start of an empty
 * cell (nothing yet). In the cell's own editor only: the formula bar keeps its textarea.
 * @param editing - the edit, not yet in a maths field
 * @returns the text the edit goes on with, or null when it stays in the textarea
 */
export function mathsEditStart(editing: EditState): string | null {
	if (editing.place !== 'cell' || editing.maths) return null
	const openedOnFormula = editing.original !== null && cellFormula(editing.original) !== null
	if (openedOnFormula && cellFormula(editing.text) !== null) return editing.text
	if (editing.text === '$$' && (editing.original === null || editing.original === '')) return ''
	return null
}

/**
 * @description Whether the cell's editor shows the maths field now: the edit is in one, the cell's editor
 * has the typing, and the text is still a formula (the formula bar may have made it something else).
 * @param editing - the edit
 */
export function showsMathsField(editing: EditState): boolean {
	return !!editing.maths && editing.place === 'cell' && (editing.text === '' || cellFormula(editing.text) !== null)
}

/** What a cell's maths field tells the cell editor. */
export interface MathCellCallbacks {
	/** The maths changed: the cell's input now (`cellInput`). */
	update(input: string): void
	/** Enter, or Tab out of the last box (with Shift, the other way). */
	commit(then: CommitKey): void
	/** Escape: what was typed is dropped. */
	cancel(): void
	/** The field lost the focus (the cell editor decides, once it has landed, whether typing ended). */
	blur(): void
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
	field.addEventListener('focusout', () => callbacks.blur())

	// Tab is MathLive's (its next box) until there is none: then MathLive tells of leaving (`move-out`),
	// which commits. An arrow at the formula's edge tells of leaving too, and stays.
	let tabbing: CommitKey | null = null
	field.addEventListener('move-out', (event) => {
		event.preventDefault()
		if (tabbing) callbacks.commit(tabbing)
	})
	field.addEventListener(
		'keydown',
		(event) => {
			if (event.isComposing) return
			const mod = event.ctrlKey || event.metaKey
			const handled = () => {
				event.preventDefault()
				event.stopPropagation()
			}
			if (event.key === 'Tab') {
				tabbing = event.shiftKey ? 'shift-tab' : 'tab'
				// (Cleared after MathLive has had the key: it hears it after this listener, on its own input.)
				setTimeout(() => (tabbing = null), 0)
				return
			}
			if (field.mode === 'latex') return
			if (event.key === 'Escape') {
				handled()
				callbacks.cancel()
			} else if (event.key === 'Enter' && !mod && !event.altKey) {
				handled()
				callbacks.commit(event.shiftKey ? 'shift-enter' : 'enter')
			} else if (mod && !event.altKey && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
				handled()
				const redo = event.key.toLowerCase() === 'y' || event.shiftKey
				field.executeCommand(redo ? 'redo' : 'undo')
			}
		},
		{ capture: true }
	)
	return field
}
