import { Facet, type EditorState, type Text } from '@codemirror/state'
import { endsInsideCodeFence } from '@oxidian/comments/section'

/*
	Why comment lines can't be written into a note's editor now. The note host's `cannotWrite` and a cut's
	paste into another note (`formatting/format-section.ts` → `commentsPaste`) both ask, so a paste can't write
	what the host would refuse.
*/

/** Why nothing is written while the note ends inside a code block: a section there would be part of the code. */
export const unclosedFence = 'This note ends inside a code block that is never closed: close it to add comments.'

/** Whether each text ends inside an unclosed code fence, worked out once per text (texts are immutable). */
const fenceOpen = new WeakMap<Text, boolean>()

/**
 * @description Why comments can't be written into the note in this editor state: it's read-only, or it ends
 *   inside a code block that is never closed. Null otherwise. The build gate is separate (`commentsWriteGate`).
 */
export function noteStateRefusal(state: EditorState): string | null {
	if (state.readOnly) return 'This note is read-only.'
	const { doc } = state
	let open = fenceOpen.get(doc)
	if (open === undefined) {
		open = endsInsideCodeFence(doc.toString())
		fenceOpen.set(doc, open)
	}
	return open ? unclosedFence : null
}

/** What an editor that hosts comments says beyond its state: the build gate for its note, and how to tell. */
export interface CommentsWriteGate {
	/** The build gate's reason not to write comments into the editor's note now, or null. */
	gate(state: EditorState): string | null
	/** Tells the person something (Obsidian's `Notice`). */
	tell(message: string): void
}

/** The note host's `CommentsWriteGate` for an editor (`noteComments` provides it). */
export const commentsWriteGate = Facet.define<CommentsWriteGate, CommentsWriteGate | null>({
	combine: (values) => values[0] ?? null
})

/** Why comment lines can't be written into the note in this state: `noteStateRefusal`, then the build gate. */
export function writeRefusal(state: EditorState): string | null {
	return noteStateRefusal(state) ?? state.facet(commentsWriteGate)?.gate(state) ?? null
}
