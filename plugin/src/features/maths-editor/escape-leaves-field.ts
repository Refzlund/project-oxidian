import { Facet } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/**
 * Escape in a maths field in place leaves it for the editor, the cursor after the formula, instead of starting
 * MathLive's LaTeX entry (a note's own behaviour, `field-widget.ts`). For an editor in which Escape means more:
 * in a drawing's text, the next Escape ends the editing (`drawings/markdown-editor.ts`). In LaTeX entry, Escape
 * stays MathLive's, which ends the entry.
 */
export const escapeLeavesField = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })

/**
 * @description Whether Escape leaves a maths field in an editor: it asks for that (`escapeLeavesField`), or
 * an editor it sits in does. A table's cell in a drawing's text is an editor of Obsidian's own, made with
 * the plugins' extensions only, so the drawing's text editor is what asks for it there.
 * @param view - the editor the field is in
 */
export function escapeLeavesIn(view: EditorView): boolean {
	for (let editor: EditorView | null = view; editor; editor = enclosingEditor(editor)) {
		if (editor.state.facet(escapeLeavesField)) return true
	}
	return false
}

/** The editor an editor's element sits in (a table cell's editor, in its note's or text's), or null. */
function enclosingEditor(view: EditorView): EditorView | null {
	const outer = view.dom.parentElement?.closest<HTMLElement>('.cm-editor')
	return outer ? EditorView.findFromDOM(outer) : null
}
