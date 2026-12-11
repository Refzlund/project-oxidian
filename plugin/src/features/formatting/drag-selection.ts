/*
	──────────────────────────────
	   Dragging a selection that holds an image
	──────────────────────────────
	Dragging selected text moves it (CodeMirror's own drag). But when the drag starts on an embedded image
	inside the selection, two things make it a drag of the image instead: Obsidian's window-wide `dragstart`
	handler takes it as a drag of the image FILE (whenever the page's own selection is collapsed, which it is
	while CodeMirror draws the selection itself), and the browser puts the image's address on the drag, which
	Obsidian's drop prefers to text. Either way the drop inserts a new link to the image and nothing is
	removed, so the image is duplicated and the rest of the selection (a caption, say) stays where it was.

	→ This makes such a drag CodeMirror's: it does what CodeMirror's own `dragstart` does (which skips
	  embeds, whose widgets ignore events), with the selected text as the drag's only data, and keeps the
	  event from the window, so the drop moves the whole selection. A drag on an image outside the selection is left to Obsidian (dragging an image out, say).
	→ GOTCHA: that means setting CodeMirror's internal `inputState.draggedContent` (as of @codemirror/view
	  6.43): its `drop` handler reads it to delete the dragged text. If a CodeMirror update renames it, the
	  drop copies instead of moving, as before this fix.
	→ GOTCHA: read from Obsidian 1.15.1 (`DragManager.onDragStartGlobal`: no element of its own, a check of
	  `window.getSelection()` and `nodeName === "IMG"`), and seen there with a drag driven through Obsidian's
	  debugging port (2026-12-10).
*/
import type { EditorState, SelectionRange } from '@codemirror/state'
import { ViewPlugin } from '@codemirror/view'
import { rememberCopied } from './format-section'

/**
 * Whether a drag starting at `pos` (where the dragged element starts in the text) drags the selection: the
 * main selection holds something and `pos` is in it. Not at its end: an image starting there is just after
 * the selection (a selection ending at the start of the image's line, say).
 */
export function dragsSelection(state: EditorState, pos: number): boolean {
	const { main } = state.selection
	return !main.empty && pos >= main.from && pos < main.to
}

/** CodeMirror's internal drag state, which its `drop` handler reads to move (not copy) dropped text. */
interface DragState {
	draggedContent: SelectionRange | null
}

/** Keeps a drag that starts on an image inside the selection a move of the selection (see above). */
export const dragSelectionWithImages = ViewPlugin.define((view) => {
	const onDragStart = (event: DragEvent) => {
		const target = event.target as Element | null
		if (!target || target.nodeName !== 'IMG' || !view.contentDOM.contains(target)) return
		// (Inside the editor's content, so CodeMirror can place it.)
		if (!dragsSelection(view.state, view.posAtDOM(target))) return
		const range = view.state.selection.main
		// What CodeMirror's own dragstart does, which it skips for an embed's widget (they ignore events).
		;(view as unknown as { inputState: DragState }).inputState.draggedContent = range
		if (event.dataTransfer) {
			// Only the text: the browser also offers the image itself (its address, as HTML and a URL), and Obsidian's
			// drop prefers those, inserting a new link to the image file instead of moving the selection.
			// (`items.clear()`, not `clearData()`: it also drops the image as a file, should the browser add one, which Obsidian would import as a copy.)
			event.dataTransfer.items.clear()
			event.dataTransfer.setData('Text', rememberCopied(view.state.sliceDoc(range.from, range.to), view.state))
			event.dataTransfer.effectAllowed = 'copyMove'
		}
		// Not to the window, where Obsidian would make it a file drag.
		event.stopPropagation()
	}
	view.contentDOM.addEventListener('dragstart', onDragStart)
	return { destroy: () => view.contentDOM.removeEventListener('dragstart', onDragStart) }
})
