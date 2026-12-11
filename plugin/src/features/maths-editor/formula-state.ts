import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState, type Text } from '@codemirror/state'
import { blockRanges, formulasIn, type BlockRange, type Formula, type TokenNode } from './formulas'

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

/** The note's tables and callouts (`blockRanges`), read again on every change of the text. */
export const blockField = StateField.define<BlockRange[]>({
	create: (state) => blockRanges(state.doc.iterLines()),
	update: (blocks, tr) => (tr.docChanged ? blockRanges(tr.state.doc.iterLines()) : blocks)
})

/**
 * @description The formulas Oxidian knows in an editor state.
 * @param state - an editor state with `formulaField`
 * @returns its formulas in document order (empty without the field)
 */
export const formulasOf = (state: EditorState): readonly Formula[] => state.field(formulaField, false) ?? []

/**
 * @description The tables and callouts in an editor state.
 * @param state - an editor state with `blockField`
 * @returns them in document order (empty without the field)
 */
export const blocksOf = (state: EditorState): readonly BlockRange[] => state.field(blockField, false) ?? []

/**
 * @description Where Oxidian draws a formula: a display formula with nothing but spaces before it on its
 * first line and after it on its last is a block over those whole lines (as Obsidian's own Live Preview
 * decides); anything else is drawn over exactly its delimiters.
 * @param doc - the note's text
 * @param formula - the formula
 * @returns the drawn range, and whether it is a block
 */
export function drawnRange(doc: Text, formula: Formula): { from: number; to: number; block: boolean } {
	if (formula.display) {
		const first = doc.lineAt(formula.from)
		const last = doc.lineAt(formula.to)
		if (doc.sliceString(first.from, formula.from).trim() === '' && doc.sliceString(formula.to, last.to).trim() === '') {
			return { from: first.from, to: last.to, block: true }
		}
	}
	return { from: formula.from, to: formula.to, block: false }
}
