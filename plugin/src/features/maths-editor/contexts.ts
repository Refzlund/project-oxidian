/*
	──────────────────────────────
	   Maths in quotes, lists and table cells
	──────────────────────────────
	Where a formula sits inside Markdown's other blocks, their marks are in its text but aren't maths:
	- A display formula over several lines in a quote has the quote's `>` at the start of each line after
	  its first; a list item's lines start with its indentation. The field reads the LaTeX without them
	  (`noteLatex`), and what it writes gets them back at the start of each of its lines. The `$$` lines
	  keep theirs: they are outside the LaTeX's range.
	- In a table cell (Obsidian's editor for one cell), a field writes `\Vert` for LaTeX's `\|`, and
	  `\vert` for `|` (`tableCellLatex`, and the GOTCHA below for why).

	→ KEY: only the block's OWN marks are taken out, as the formula's opening line shows them (`> - $$`:
	  a quote's `>` and a list item's indentation). The LaTeX's own indentation (`\begin{aligned}`'s
	  rows) stays: it is the user's, and the field gets it back as it was.
	→ KEY: what a field reads needn't come back the same text (mixed quote marks, a lazy line, a table
	  cell's `|`), so a field that hasn't been edited writes nothing (`field-widget.ts`, `commitField`).
	  Once edited, MathLive writes the formula as one line, and a line break it writes gets the marks back
	  as the opening line has them (`BlockMarks.lineStart`).
	→ GOTCHA: Obsidian's cell editor writes a bare `|` into the table row as `\|`, and reads every `\|` in
	  the row back as `|` (app.js of Obsidian 1.15.1, `c7` and `lp`), so LaTeX's `\|` (‖) would come back
	  as `|`. Hence `\Vert`; and `\vert` keeps the row free of pipes for apps that read the row without
	  undoing Obsidian's escape. An array's column rules (`{c|c}`) are left as `|`: `\vert` isn't a
	  column rule, and Obsidian's escape keeps that `|` in the cell.
	→ NOTE: a callout's maths is edited in a floating field, not in place (`floating-field.ts`). Obsidian
	  draws a callout as its widget again as soon as the note's editor doesn't have the focus (app.js:
	  `M=t.hasFocus?E.selection.ranges:[]`, then the callout's widget unless the selection touches it),
	  and a field taking the focus is exactly that. Its lines are a quote's, so the marks above apply.
*/

import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { latexRange, type Formula } from './formulas'
import { writtenLatex } from './latex-edit'

/** The marks of the blocks a formula's line opens with (`blockMarks`). */
export interface BlockMarks {
	/** The marks at the start of one of the formula's other lines, each optional (a quote's lazy line has none). */
	marks: RegExp
	/** The same marks as a line written by a field starts with: `> ` for a quote, a list item's indentation as spaces. */
	lineStart: string
	/** What the text read has after the marks: '' for a line that is nothing but marks (an empty list item). */
	after: string
}

/** One block's mark at the start of a line: a quote's `>` (and one space), or indentation. */
const blockMark = /^(?:(>[ \t]?)|([ \t]+)|((?:[-*+]|\d{1,9}[.)])[ \t]+)(?:\[.\][ \t]+)?)/

/**
 * @description The marks the blocks around a formula put at the start of its lines, read from the text
 * before the formula on its opening line: each quote's `>`, each list item's indentation (its marker's
 * width; a task's box is the item's text), and the opening line's own indentation. Text that isn't a
 * mark (`Area $$`) ends them.
 * @param before - the note's text from the start of the formula's opening line to its `$` or `$$`
 * @example blockMarks('> - $$').lineStart // '>   '
 */
export function blockMarks(before: string): BlockMarks {
	const patterns: string[] = []
	let lineStart = ''
	let rest = before
	for (let mark = blockMark.exec(rest); mark; mark = blockMark.exec(rest)) {
		const [whole, quote, indentation, listMarker] = mark
		rest = rest.slice(whole.length)
		if (quote !== undefined) {
			// Up to three spaces may stand before a `>` on the lines after.
			patterns.push('(?:[ \\t]{0,3}>[ \\t]?)?')
			lineStart += '> '
		} else {
			const width = (indentation ?? listMarker).length
			patterns.push(`(?:\\t| {0,${width}})`)
			lineStart += indentation ?? ' '.repeat(width)
		}
	}
	return { marks: new RegExp(`^${patterns.join('')}`), lineStart, after: rest }
}

/** A formula's LaTeX in the note (`noteLatex`). */
export interface NoteLatex {
	/** Where the LaTeX starts in the note. */
	from: number
	/** Where it ends. */
	to: number
	/** What a field reads: the LaTeX with its blocks' marks at the start of its lines taken out. */
	latex: string
	/** What a line the field writes starts with in the note (`BlockMarks.lineStart`). */
	lineStart: string
}

/**
 * @description A formula's LaTeX in the note: where it is, without the line breaks and marks of the lines
 * a display formula's `$$` sit on (`latexRange`), and what a field reads there, its blocks' marks at the
 * start of its other lines taken out (`blockMarks`).
 * @param doc - the note's text
 * @param formula - the formula
 */
export function noteLatex(doc: Text, formula: Formula): NoteLatex {
	const line = doc.lineAt(formula.from)
	const { marks, lineStart } = blockMarks(doc.sliceString(line.from, formula.from))
	const { from, to } = latexRange(formula, doc.sliceString(formula.innerFrom, formula.innerTo), marks)
	const lines = doc.sliceString(from, to).split('\n')
	const latex = lines.map((text, index) => (index === 0 ? text : text.replace(marks, ''))).join('\n')
	return { from, to, latex, lineStart }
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

/** An environment opening with its column rules (`\begin{array}{c|c}`), whose `|` aren't `\vert`. */
const columnRules = /\\begin\{(?:array|subarray|tabular)\}\{[^{}]*\}/

/**
 * @description LaTeX as a table cell holds it: `\vert` for `|` and `\Vert` for `\|` (see the file note),
 * with a space after where a letter follows. An array's column rules stay `|`.
 * @example tableCellLatex('|x|') // '\\vert x\\vert'
 */
export function tableCellLatex(latex: string): string {
	const tokens = new RegExp(`${columnRules.source}|\\\\(?:[A-Za-z]+|[^A-Za-z])|\\|`, 'g')
	return latex.replace(tokens, (token: string, at: number) => {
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
