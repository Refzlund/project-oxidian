import type { EditorState } from '@codemirror/state'
import { editorInfoField } from 'obsidian'

/**
 * The path of the note an editor shows ('' while it has none). Obsidian's editor info holds the view and
 * reads its note live, so editor extensions compare this on every update rather than trusting their
 * first draw.
 */
export const notePath = (state: EditorState) => state.field(editorInfoField, false)?.file?.path ?? ''
