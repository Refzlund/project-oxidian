/*
	──────────────────────────────
	        Not calculating
	──────────────────────────────
	"Don't calculate" in an answer's menu, and "Calculate", which takes it back: the `=` that asks for an
	answer written so that it asks for nothing, and written plainly again. Written into the note, as every
	edit the menu makes is (`answer-actions.ts`), so it holds after a reload, through sync, and in Reading view.

	  dontCalculateChange(text, query)       the edit that stops a calculation asking
	  calculateChange(text, from, to)        the edit that makes a calculation in [from, to] ask again, if any

	→ KEY: each mark draws as the `=` it stands for, so the note reads as before. An `=` after the maths or the
	  calculation (`$\frac12$ =`, `2 + 2 =`, `=SUM(1, 2) =`) is written `\=`: Markdown shows `=`, Live Preview hides
	  the `\` away from the cursor, and the scanner reads no question (the PDF's escapes rely on the same,
	  `pdf/core/markdown-escape.ts`). An `=` inside a formula (`$\frac12=$`, `$$…=$$`) is written `\mathrel{=}`,
	  as `\=` is no LaTeX: MathJax and MathLive draw it as `=` exactly (a relation, spaced as one), it ends in `}`
	  so the formula's last character is no `=` (`latex/calculate.ts` `equalsInMaths`), and a field keeps it
	  through its edits (measured in MathLive 0.111.4).
	→ NOTE: a formula answered after it (`=SUM(1, 2)`, which shows ` = 3`) has its own leading `=` written `\=`:
	  its text is then no formula.
	→ GOTCHA: the mark is no maths in code (a `\` would show there), nor where the `=` is part of an assignment's
	  value (`**$r = 1/2 =**`: `\=` there would become part of what `$r` holds). The menu checks both before
	  offering it (`answer-actions.ts`).
*/

import type { TextChange } from './convert-to'
import { scan, type Query } from './scan'

/** An `=` written after maths that asks for nothing: Markdown's escape, which shows `=`. */
export const escapedEquals = '\\='

/** An `=` inside a formula that asks for nothing: a relation, which draws as `=`. */
export const relationEquals = '\\mathrel{=}'

/**
 * @description The edit that stops a calculation asking for its answer (see the file note): its asking `=` written
 * `\mathrel{=}` inside a formula, `\=` elsewhere. Null where it has no `=` of its own to write so: one in code, one
 * whose answer is written already, or text that changed under it.
 * @param text - the text the calculation is placed in
 * @param query - the calculation, placed in `text`
 * @example dontCalculateChange('$\\frac12=$', query) // { from: 8, to: 9, insert: '\\mathrel{=}' }
 * @example dontCalculateChange('2 + 2 =', query) // { from: 6, to: 7, insert: '\\=' }
 */
export function dontCalculateChange(text: string, query: Query): TextChange | null {
	if (query.inCode || query.written) return null
	if (query.equalsInMaths) {
		const at = query.equalsInMaths.to - 1
		return text[at] === '=' ? { from: at, to: at + 1, insert: relationEquals } : null
	}
	// A formula answered after it (` = 3`) has no asking `=` but its own leading one.
	const at = query.withEquals ? query.start : query.end - 1
	return text[at] === '=' ? { from: at, to: at + 1, insert: escapedEquals } : null
}

/** A mark `dontCalculateChange` writes (`\mathrel{=}` or `\=`); `\\=` is an escaped backslash and then an `=`, no mark. */
const mark = /\\mathrel\{=\}|(?<!\\)\\=/g

/**
 * @description The edit that makes a calculation ask for its answer again ("Calculate"): one mark `dontCalculateChange`
 * writes, between `from` and the end of `to`'s line, written `=` again, where that makes a calculation of the
 * note's ask with that `=` and the calculation reaches into [from, to]. Each mark there is tried, the last first
 * (a line's asking `=` ends it); null when none asks. Reads the whole text once per mark tried, as a calculation
 * is read in its paragraph (`scan`): only when a menu is opened.
 * @param text - the note
 * @param from - where the formula, or the line, starts
 * @param to - where it ends
 * @example calculateChange('$\\frac12$ \\=', 0, 9) // { from: 10, to: 12, insert: '=' }
 */
export function calculateChange(text: string, from: number, to: number): TextChange | null {
	const lineEnd = text.indexOf('\n', to)
	const end = lineEnd === -1 ? text.length : lineEnd
	const marks = [...text.slice(from, end).matchAll(mark)].map((found) => ({ at: from + found.index, length: found[0].length }))
	for (const { at, length } of marks.reverse()) {
		const change = { from: at, to: at + length, insert: '=' }
		const restored = text.slice(0, at) + '=' + text.slice(at + length)
		if (scan(restored).queries.some((query) => asksWith(query, at) && query.start <= to && query.end >= from)) return change
	}
	return null
}

/** Whether a calculation asks for its answer with the `=` at `at`: its own `=` inside a formula, the `=` after it, or a formula's leading `=`. */
function asksWith(query: Query, at: number): boolean {
	if (query.written) return false
	if (query.equalsInMaths) return query.equalsInMaths.to - 1 === at
	return query.withEquals ? query.start === at : query.end - 1 === at
}
