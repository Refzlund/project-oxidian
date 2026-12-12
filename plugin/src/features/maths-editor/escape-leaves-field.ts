import { Facet } from '@codemirror/state'

/**
 * Escape in a maths field in place leaves it for the editor, the cursor after the formula, instead of starting
 * MathLive's LaTeX entry (a note's own behaviour, `field-widget.ts`). For an editor in which Escape means more:
 * in a drawing's text, the next Escape ends the editing (`drawings/markdown-editor.ts`). In LaTeX entry, Escape
 * stays MathLive's, which ends the entry.
 */
export const escapeLeavesField = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })
