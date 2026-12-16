/*
	──────────────────────────────
	   A cell's editor, told to the session
	──────────────────────────────
	What the cell's editor and the formula bar (`cell-text-editor.ts`, put on the page by `FormulaInput.svelte`)
	tell the sheet, passed on to the session and to the grid's input: the text typed and the caret, the keys, the
	focus coming and going, and what a maths field in the editor does (commit, cancel, the caret leaving it).

	→ KEY: what the editor reports is the user's own doing: the session's changes come back to the editor
	  (`CellTextEditor.show`) and are never told again. So a report is taken as it comes, whichever place the
	  edit is in. A press in the formula bar gives it the focus first (`focused`: the edit starts there, or moves
	  there), and CodeMirror then places the caret where the press landed, which comes as a report.
	→ GOTCHA: leaving is decided once the focus has landed (the editor tells it so), and is no leaving while the
	  focus is still the sheet's (the other place, the grid while cells are picked) or in the maths palette's
	  popover, whose pick goes into the edit's field.
*/

import { palettePopoverClass } from '../maths-editor/palette/palette-css'
import { cellBraceKey } from './cell-braces'
import type { CellTextHost } from './cell-text-editor'
import type { EditorAssist } from './editor-assist.svelte'
import type { CommitKey } from './selection'
import type { SheetSession } from './session.svelte'

/** What of the grid's input a cell's editor uses (`GridInput`). */
export interface EditorHostInput {
	readonly session: SheetSession
	readonly assist: Pick<EditorAssist, 'autoComplete'>
	/** The sheet's keys in the editor's text (`GridInput.onEditorKeyDown`). */
	onEditorKeyDown(event: KeyboardEvent): void
	/** Commits the edit, moving on as the key says, as Enter or Tab in the text does (`GridInput.commitTyping`). */
	commitTyping(then: CommitKey): void
}

/**
 * @description What a cell's editor in `place` tells the sheet (see the file note).
 * @param input - the grid's input
 * @param place - the cell's editor or the formula bar
 * @returns the host to make the editor with (`cellTextEditor`)
 */
export function editorHost(input: EditorHostInput, place: 'cell' | 'bar'): CellTextHost {
	const { session } = input
	return {
		edited(text, from, to, change) {
			if (!session.editing) return
			session.updateEdit(text, from, to)
			// AutoComplete finishes what is typed in the cell's editor (a change of any other kind takes its offer away).
			if (change && place === 'cell') input.assist.autoComplete(change === 'typed' ? 'insertText' : '')
		},
		key: (event) => input.onEditorKeyDown(event),
		brace: cellBraceKey,
		focused(caret) {
			if (!session.editing) session.startEdit({ place, caret })
			else session.editIn(place)
		},
		blurred(active) {
			const inPalette = !!active?.closest(`.${palettePopoverClass}`)
			if (session.editing && !session.hasFocus() && !inPalette) session.commitEdit(null)
		},
		commit: (then) => input.commitTyping(then),
		cancel: () => session.cancelEdit(),
		inField: (on) => session.editInField(on),
		leftField: () => session.leaveField()
	}
}
