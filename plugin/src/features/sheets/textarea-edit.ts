/*
	──────────────────────────────
	   Editing the cell's textarea
	──────────────────────────────
	How the cell editor and the formula bar (`FormulaInput.svelte`, wired by `grid-input.ts`) pair a typed
	brace and make the editor's own changes (a picked function, link or `{{` entry), so that Ctrl+Z undoes
	them as it undoes typing.

	→ KEY: braces are paired on `beforeinput`, not keydown, because the typed character is only known for
	  sure there: on a Danish keyboard `{` is AltGr+7, which keydown reports as Ctrl+Alt, and phone
	  keyboards report keydown as "Unidentified". Backspace (`deleteContentBackward`) is read there too, so
	  phones get it as well.
	→ GOTCHA: setting `textarea.value` wipes the textarea's undo history. A change goes in through
	  `execCommand('insertText')`, the one way a script's edit joins it; only where that fails (it returns
	  false) is the text set directly, and that undo history is lost.
*/

import type { BraceEdit } from '../variables/brace-pairing'
import { cellBraceKey } from './cell-braces'

/** Set while `applyTextareaEdit` types into a textarea: its own `beforeinput` is no typing to pair. */
let applying = false

/**
 * What a `beforeinput` in a cell editor does to pair braces (`cellBraceKey`), or null when the input
 * should go ahead as typed: a `{` or `}` typed (with any keys held, AltGr included), or Backspace.
 */
export function braceTypingEdit(e: InputEvent, textarea: HTMLTextAreaElement): BraceEdit | null {
	if (applying || e.isComposing) return null
	const key = e.inputType === 'insertText' ? e.data : e.inputType === 'deleteContentBackward' ? 'Backspace' : null
	if (key === null) return null
	return cellBraceKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, key)
}

/**
 * Answers a `beforeinput` in a cell editor: a brace pairs (`braceTypingEdit`) in place of the typed input,
 * made as typing would (`applyTextareaEdit`). Returns the edit made, for the caller to follow; null when
 * the input goes ahead as typed.
 */
export function pairBraceOnInput(e: InputEvent, textarea: HTMLTextAreaElement): BraceEdit | null {
	const edit = braceTypingEdit(e, textarea)
	if (!edit) return null
	e.preventDefault()
	applyTextareaEdit(textarea, edit)
	return edit
}

/**
 * Makes one change to a textarea's text as typing would (so Ctrl+Z undoes it), then puts its caret or
 * selection where the edit says. Its `input` event fires as for typing.
 */
export function applyTextareaEdit(textarea: HTMLTextAreaElement, edit: BraceEdit) {
	if (edit.from !== edit.to || edit.insert) {
		textarea.setSelectionRange(edit.from, edit.to)
		applying = true
		let typed = false
		try {
			typed = textarea.ownerDocument.execCommand?.(edit.insert ? 'insertText' : 'delete', false, edit.insert) ?? false
		} finally {
			applying = false
		}
		if (!typed) textarea.setRangeText(edit.insert, edit.from, edit.to)
	}
	textarea.setSelectionRange(edit.caret, edit.caretEnd)
}

/** The one change turning `before` into `after` (what differs between their common start and end), with the caret at `caret`. */
export function textChange(before: string, after: string, caret: number): BraceEdit {
	let start = 0
	while (start < before.length && start < after.length && before[start] === after[start]) start++
	let end = 0
	while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
	return { from: start, to: before.length - end, insert: after.slice(start, after.length - end), caret, caretEnd: caret }
}
