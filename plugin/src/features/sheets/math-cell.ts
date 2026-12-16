/*
	──────────────────────────────
	        Maths in a cell
	──────────────────────────────
	A cell's maths is typed among its text, in the cell's editor and the formula bar (`cell-text-editor.ts`),
	while the maths editor is on: each formula the sheet reads (`cell-maths-spans.ts`) is drawn as maths, ← and
	→ enter it, a press on it opens its field there, and `$$` starts one. This file holds what the sheet decides
	around that: where the maths editor may make fields, which shortcuts wait while a field has the focus, and
	the maths palette on a sheet. What a cell shows in the grid is drawn by Markdown, as any cell holding Markdown
	is (`display.ts`, `holdsMaths`).

	→ KEY: a cell holding one formula, and nothing else, opens with the caret in its field (F2, a double-click, the
	  owner's choice), where a double-click landed or at its end (`FormulaInput.svelte`, `CellTextEditor.openFormula`).
	→ KEY: a field takes a cell's formula only where the maths editor makes fields: while it is on, and in the window
	  MathLive was loaded in (`cellMathsEditor`). Elsewhere (a pop-out window) the editor shows the text alone.
	→ KEY: the maths palette (opt-in) takes a pick into the field with the focus in the cell's editor or the bar:
	  the note's button where the sheet is in a note's editor, which finds that field among the note's own
	  (`fieldTarget`), or the sheet's own, above its style button, anywhere else (`cellPalette`).
*/

import type { EditorView } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import { fractionSizeAt } from '../maths-editor/conversions'
import { fieldTarget, openField } from '../maths-editor/field-widget'
import { insertLatex } from '../maths-editor/insert-maths'
import { PaletteControl, underNoteButton } from '../maths-editor/palette/palette-button'
import type { StartedMathsEditor } from '../maths-editor/started-editor'
import type { EditState } from './session.svelte'

/**
 * @description The maths editor a cell's edit may use in a window: the one started, where it can make a
 * field (not in a pop-out window, `runtime.editsIn`); null while it is off, or in such a window.
 * @param editor - the maths editor as started (`startedMathsEditor`)
 * @param doc - the document of the window the sheet is in; none yet, none to use
 */
export function cellMathsEditor(editor: StartedMathsEditor | null, doc: Document | null | undefined): StartedMathsEditor | null {
	return editor && doc && editor.runtime.editsIn(doc) ? editor : null
}

/**
 * @description Whether the sheet's shortcut for a key is held back while a maths field in the cell's editor has
 * the focus: a look (bold, italic, underline, strikethrough) would wrap the whole input in its marks, round the
 * formula the caret is in. The key does nothing instead.
 * @param editing - the edit, if any
 * @param key - the key with Ctrl/Cmd (`b`), or `5` with Alt+Shift
 * @param alt - whether Alt is down
 */
export function heldInMathsField(editing: EditState | null, key: string, alt: boolean): boolean {
	return !!editing?.inField && (key === 'b' || key === 'i' || key === 'u' || (key === '5' && alt))
}

/**
 * @description The maths palette's button on the sheet a cell's editor (or the formula bar) is in, shown while a
 * maths field in that editor has the focus and while its popover is open, a pick going into the field at its
 * caret (opt-in: it follows the "Maths palette" setting). None where a note's button serves the sheet
 * (`underNoteButton`), nor without the palette. Side effects: the button on the sheet's element, focus listeners
 * on its document.
 * @param editor - the maths editor, started
 * @param view - the cell's editor or the bar's, on the page
 * @returns what takes the button down (nothing to do where none was put up)
 */
export function cellPalette(editor: StartedMathsEditor | null, view: EditorView): () => void {
	const sheet = view.dom.closest<HTMLElement>('.oxidian-sheet')
	if (!editor?.palette || !sheet || underNoteButton(sheet)) return () => {}
	const control: PaletteControl = new PaletteControl(sheet, editor.palette, {
		host: () => (control.popover || fieldTarget(view) ? sheet : null),
		target: () => {
			const target = fieldTarget(view)
			const field = target?.host.querySelector<MathfieldElement>('math-field')
			return {
				// (A cell's field is a line high: its fractions are `\frac`, whatever the settings choose.)
				fractionSize: (chosen) => (field ? fractionSizeAt(field, chosen) : chosen),
				insert: (latex) => insertLatex(view, latex, target),
				refocus: () => {
					if (target?.host.isConnected) openField(target.host, target.position)
				}
			}
		}
	})
	let stopped = false
	// (A field taking or losing the focus is no change of the editor: looked at once the focus has landed.)
	const onFocusChange = () =>
		queueMicrotask(() => {
			if (!stopped) control.refresh()
		})
	const doc = sheet.ownerDocument
	doc.addEventListener('focusin', onFocusChange)
	doc.addEventListener('focusout', onFocusChange)
	control.refresh()
	return () => {
		stopped = true
		doc.removeEventListener('focusin', onFocusChange)
		doc.removeEventListener('focusout', onFocusChange)
		control.destroy()
	}
}
