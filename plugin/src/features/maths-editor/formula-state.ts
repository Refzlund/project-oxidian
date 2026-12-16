import { syntaxTree } from '@codemirror/language'
import { Facet, StateField, type EditorState, type Text, type Transaction } from '@codemirror/state'
import { blockRanges, formulasIn, type BlockRange, type Formula, type TokenNode } from './formulas'

/**
 * Where an editor finds its formulas by its own rules, its text not being Markdown that Obsidian's parser reads
 * (a spreadsheet cell's editor, `sheets/cell-text-editor.ts`); such a text has no tables or callouts either. An
 * editor without one, every note's, reads them from its syntax tree as before, and finds its tables and
 * callouts in its text. Whether an editor holds a note, where a formula can be a block, is another question
 * (`editsNote`): Obsidian's editor for one table cell holds none, and has no source.
 */
export interface FormulaSource {
	/**
	 * @description The formulas in an editor's text.
	 * @param text - the editor's whole text
	 * @returns them in order, never overlapping (`inText` for one never to be drawn as a block)
	 */
	formulas(text: string): Formula[]
}

/** An editor's own formula source (`FormulaSource`), the first given; null for none, as in every note's editor. */
export const formulaSource = Facet.define<FormulaSource, FormulaSource | null>({ combine: (sources) => sources[0] ?? null })

/** Whether a transaction gave the editor another formula source, or took its one away. */
const sourceChanged = (tr: Transaction): boolean => tr.state.facet(formulaSource) !== tr.startState.facet(formulaSource)

/** The editor's formulas: its source's, or else the syntax tree's as far as it is parsed. */
function readFormulas(state: EditorState): Formula[] {
	const source = state.facet(formulaSource)
	if (source) return source.formulas(state.doc.toString())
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
 * An editor with its own source (`formulaSource`) reads them from it on every change of its text instead.
 * → NOTE: the whole tree is walked each time; a note with thousands of lines may want only the changed
 *   ranges re-read. Measure before optimising.
 */
export const formulaField = StateField.define<Formula[]>({
	create: readFormulas,
	update(formulas, tr) {
		if (sourceChanged(tr)) return readFormulas(tr.state)
		if (tr.state.facet(formulaSource)) return tr.docChanged ? readFormulas(tr.state) : formulas
		return syntaxTree(tr.state) === syntaxTree(tr.startState) ? formulas : readFormulas(tr.state)
	}
})

/**
 * The note's tables and callouts (`blockRanges`). None in an editor with its own formula source, whose text is
 * read by the source's rules, not as Markdown, whether or not it holds a note (`editsNote`).
 */
const readBlocks = (state: EditorState): BlockRange[] => (state.facet(formulaSource) ? [] : blockRanges(state.doc.iterLines()))

/** The note's tables and callouts (`readBlocks`), read again on every change of the text. */
export const blockField = StateField.define<BlockRange[]>({
	create: readBlocks,
	update: (blocks, tr) => (tr.docChanged || sourceChanged(tr) ? readBlocks(tr.state) : blocks)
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
 * decides), unless its source says it is drawn in the text (`Formula.inText`); anything else is drawn over
 * exactly its delimiters.
 * @param doc - the note's text
 * @param formula - the formula
 * @returns the drawn range, and whether it is a block
 */
export function drawnRange(doc: Text, formula: Formula): { from: number; to: number; block: boolean } {
	if (formula.display && !formula.inText) {
		const first = doc.lineAt(formula.from)
		const last = doc.lineAt(formula.to)
		if (doc.sliceString(first.from, formula.from).trim() === '' && doc.sliceString(formula.to, last.to).trim() === '') {
			return { from: first.from, to: last.to, block: true }
		}
	}
	return { from: formula.from, to: formula.to, block: false }
}
