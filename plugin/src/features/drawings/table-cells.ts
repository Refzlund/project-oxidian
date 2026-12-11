/*
	Editing a Markdown table in a drawing's text (markdown-editor.ts): which keys in a table cell end
	editing, and where a click is played to so the cursor lands in the cell clicked.
	→ A table is Obsidian's own Live Preview widget, its cells editors of their own. They don't run the
	  editor's key bindings, and the cursor is put in a cell by clicking it, so both are done from outside.
*/

/** What a key event is judged by (the DOM's `KeyboardEvent`, as far as used). */
export type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented' | 'isComposing'>

/**
 * Whether a key pressed in a table cell ends editing: Escape, or Ctrl/Cmd+Enter, as in the rest of the
 * text. Not a key something in the cell already took (a suggestion list's Escape), nor one finishing a
 * composition (typing with an IME).
 */
export function endsEditing(e: KeyPress): boolean {
	if (e.defaultPrevented || e.isComposing) return false
	const escape = e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
	return escape || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))
}

/** What does something when clicked: a link, a checkbox, a button, a table's handles and + buttons. */
const controls = 'a, button, input, select, textarea, label, [role="button"], .table-row-drag-handle, .table-col-drag-handle, .table-row-btn, .table-col-btn'

/**
 * The element a click at `target` is played to, so the table puts the cursor in that cell; null when it
 * isn't in a table's cell (its + buttons hang outside the cells).
 * → GOTCHA: never a control. A click played to a link follows it, to a checkbox ticks it: the cell
 *   gets it instead (the table places the cursor by where it was, so it lands in the same cell).
 */
export function clickTarget(target: Element): Element | null {
	const cell = target.closest('.cm-table-widget td, .cm-table-widget th')
	if (!cell) return null
	const control = target.closest(controls)
	return control && cell.contains(control) ? cell : target
}
