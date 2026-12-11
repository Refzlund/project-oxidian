import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState } from '@codemirror/state'
import { formulasIn, type Formula, type TokenNode } from './formulas'

/** The formulas of the syntax tree as far as it is parsed. */
function readFormulas(state: EditorState): Formula[] {
	const nodes: TokenNode[] = []
	syntaxTree(state).iterate({
		enter: (node) => {
			nodes.push({ name: node.name, from: node.from, to: node.to })
		}
	})
	return formulasIn(nodes)
}

/**
 * The note's formulas (`formulasIn`), read again whenever the syntax tree changes: on edits, and when
 * Obsidian's background parser gets further into the note (it dispatches its progress as a transaction).
 * → NOTE: the whole tree is walked each time; a note with thousands of lines may want only the changed
 *   ranges re-read. Measure before optimising.
 */
export const formulaField = StateField.define<Formula[]>({
	create: readFormulas,
	update(formulas, tr) {
		return syntaxTree(tr.state) === syntaxTree(tr.startState) ? formulas : readFormulas(tr.state)
	}
})

/**
 * @description The formulas Oxidian knows in an editor state.
 * @param state - an editor state with `formulaField`
 * @returns its formulas in document order (empty without the field)
 */
export const formulasOf = (state: EditorState): readonly Formula[] => state.field(formulaField, false) ?? []
