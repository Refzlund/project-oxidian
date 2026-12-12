/*
	──────────────────────────────
	   Maths in quotes, lists and table cells
	──────────────────────────────
	Where a formula sits inside Markdown's other blocks, their marks are in its text but aren't maths:
	- A display formula over several lines in a quote has the quote's `>` at the start of each line after
	  its first; a list item's lines start with its indentation. The field reads the LaTeX without them
	  (`noteLatex`), and what it writes gets them back at the start of each of its lines. The `$$` lines
	  keep theirs: they are outside the LaTeX's range.
	- In a table cell (Obsidian's editor for one cell), a `|` would end the cell: a field writes `\vert`
	  for it, and `\Vert` for `\|` (`tableCellLatex`).

	→ NOTE: a field writes line breaks only where the note had them: MathLive keeps a formula's own text,
	  line breaks and all, until an edit rewrites it as one line. So leaving a field unedited writes the
	  formula back as it was.
	→ GOTCHA: Obsidian's cell editor writes a bare `|` into the table row as `\|`, and reads every `\|` in
	  the row back as `|` (app.js of Obsidian 1.15.1, `c7` and `lp`), so LaTeX's `\|` (‖) would come back
	  as `|`. Hence `\Vert`; and `\vert` keeps the row free of pipes for apps that read the row without
	  undoing Obsidian's escape.
	→ NOTE: a callout's maths stays Obsidian's (`blockRanges`). Obsidian draws a callout as its widget
	  again as soon as the note's editor doesn't have the focus (app.js: `M=t.hasFocus?E.selection.ranges:[]`,
	  then the callout's widget unless the selection touches it), and a field taking the focus is exactly
	  that: the callout would close over the field at the first keystroke.
*/

import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { latexRange, type Formula } from './formulas'
import { writtenLatex } from './latex-edit'

/** The marks a line's content starts after: quote markers, list markers and a task's box. */
const containerMarks = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)]|\[.\])(?=[ \t])))*/

/** How many quotes the text before a formula on its first line opens (`> > $$` → 2, `- > $$` → 1). */
export function quoteDepth(before: string): number {
	return (containerMarks.exec(before)![0].match(/>/g) ?? []).length
}

/**
 * @description The marks at the start of a line inside `depth` quotes: up to that many `>`, each with
 * a space after it, then indentation (a list item's, or the LaTeX's own, which LaTeX ignores).
 */
export const lineMarks = (depth: number) => new RegExp(`^(?:[ \\t]*>[ \\t]?){0,${depth}}[ \\t]*`)

/** A formula's LaTeX in the note (`noteLatex`). */
export interface NoteLatex {
	/** Where the LaTeX starts in the note. */
	from: number
	/** Where it ends. */
	to: number
	/** What a field reads: the LaTeX with the marks at the start of its lines taken out. */
	latex: string
	/** The marks its lines after the first start with in the note (`> `, a list item's indentation), or ''. */
	lineStart: string
}

/**
 * @description A formula's LaTeX in the note: where it is, without the line breaks and marks of the lines
 * a display formula's `$$` sit on (`latexRange`), and what a field reads there, the marks at the start of
 * its other lines taken out.
 * @param doc - the note's text
 * @param formula - the formula
 */
export function noteLatex(doc: Text, formula: Formula): NoteLatex {
	const line = doc.lineAt(formula.from)
	const marks = lineMarks(quoteDepth(doc.sliceString(line.from, formula.from)))
	const { from, to } = latexRange(formula, doc.sliceString(formula.innerFrom, formula.innerTo), marks)
	const lines = doc.sliceString(from, to).split('\n')
	const latex = lines.map((text, index) => (index === 0 ? text : text.replace(marks, ''))).join('\n')
	// The formula's second line in the note, the first after its opening `$$`, shows its block's marks.
	const second = doc.lines > line.number && formula.to > line.to ? doc.line(line.number + 1).text : ''
	return { from, to, latex, lineStart: marks.exec(second)![0] }
}

/**
 * @description LaTeX a field writes, as the note holds it: the block's marks put back at the start of each
 * line after the first.
 * @param written - what the field writes (`writtenIn`)
 * @param lineStart - the marks (`NoteLatex.lineStart`)
 */
export const withLineStarts = (written: string, lineStart: string) => written.replaceAll('\n', `\n${lineStart}`)

/** Whether an editor is Obsidian's editor for one table cell (it sits in the cell's wrapper). */
export const isTableCell = (view: EditorView) => view.dom.closest('.table-cell-wrapper') !== null

/**
 * @description LaTeX as a table cell holds it: `\vert` for `|` and `\Vert` for `\|` (see the file note),
 * with a space after where a letter follows.
 * @example tableCellLatex('|x|') // '\\vert x\\vert'
 */
export function tableCellLatex(latex: string): string {
	return latex.replace(/\\(?:[A-Za-z]+|[^A-Za-z])|\|/g, (token: string, at: number) => {
		const command = token === '|' ? '\\vert' : token === '\\|' ? '\\Vert' : null
		if (!command) return token
		return /[A-Za-z]/.test(latex.charAt(at + token.length)) ? `${command} ` : command
	})
}

/**
 * @description What a field's maths is written as in an editor's note: `writtenLatex`, and in a table
 * cell `tableCellLatex` of it.
 * @param view - the editor the field is in
 * @param latex - the field's value in MathLive's `latex` format
 * @param display - whether the formula is display maths
 */
export function writtenIn(view: EditorView, latex: string, display: boolean): string {
	const written = writtenLatex(latex, display)
	return isTableCell(view) ? tableCellLatex(written) : written
}
