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
	→ KEY: `\=` is also how a PDF's quoted words escape an assignment's or an equation's `=` (`escapeStatements`), and
	  "Calculate" may find those on the line it is asked about. It never writes one back as an assignment or an
	  equation: `calculateChange` compares the note's statements with the `=` and without it.
*/

import type { TextChange } from './convert-to'
import { scan, type Query, type Scan } from './scan'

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

/** A mark found in the text: where it starts, and how long it is (2 for `\=`, 11 for `\mathrel{=}`). */
interface Mark {
	at: number
	length: number
}

/**
 * @description The edit that makes a calculation ask for its answer again ("Calculate"): one mark `dontCalculateChange`
 * writes, between `from` and the end of `to`'s line, written `=` again, where that makes a calculation of the
 * note's ask with that `=`, the calculation reaches into [from, to], and the `=` is nobody's statement (see the
 * GOTCHA). The marks a calculation could ask with are tried, the last first (a line's asking `=` ends it); null
 * when none asks. Reads the whole text (`scan`, as a calculation is read in its paragraph) a few times, however
 * many marks the line holds: only when a menu is opened.
 * @param text - the note
 * @param from - where the formula, or the line, starts
 * @param to - where it ends
 * @example calculateChange('$\\frac12$ \\=', 0, 9) // { from: 10, to: 12, insert: '=' }
 * → GOTCHA: an `=` written back can be read two ways at once. A PDF's quoted `$total = |` is written
 *   `\$total \= |` (`pdf/core/markdown-escape.ts` `escapeStatements`), so that nothing gives a variable a value;
 *   written back, `$total =` asks (the `|` closes a table's cell) AND `$total = |` assigns. So the `=` is refused
 *   when the note's assignments and equations, read with it written back, are not the ones it had: one added,
 *   one gone, or one holding the `=` (whose value it would change).
 */
export function calculateChange(text: string, from: number, to: number): TextChange | null {
	const lineEnd = text.indexOf('\n', to)
	const end = lineEnd === -1 ? text.length : lineEnd
	const marks = [...text.slice(from, end).matchAll(mark)].map((found): Mark => ({ at: from + found.index, length: found[0].length }))
	if (marks.length === 0) return null
	const candidates = askedMarks(text, marks)
	if (candidates.length === 0) return null

	const statements = statementsOf(scan(text), 0, 0)
	for (const { at, length } of candidates.reverse()) {
		const restored = text.slice(0, at) + '=' + text.slice(at + length)
		const read = scan(restored)
		// (In the text written back, the line's end moved by what the mark lost.)
		const reachTo = at < to ? to - (length - 1) : to
		if (!read.queries.some((query) => asksWith(query, at) && query.start <= reachTo && query.end >= from)) continue
		if (!sameStatements(statements, statementsOf(read, at, length - 1))) continue
		return { from: at, to: at + length, insert: '=' }
	}
	return null
}

/**
 * @description The marks a calculation could ask with: those some calculation asks with when every mark on the line is
 * written `=` again, in one reading, so a line of escaped `=`s (a PDF's quote) costs one reading, not one per mark.
 * Each is then read alone (`calculateChange`), which decides.
 * @param marks - the line's marks, in order
 */
function askedMarks(text: string, marks: readonly Mark[]): Mark[] {
	let restored = ''
	let last = 0
	// Where each mark's `=` lands once the marks before it are written `=`.
	const places: number[] = []
	for (const { at, length } of marks) {
		restored += text.slice(last, at)
		places.push(restored.length)
		restored += '='
		last = at + length
	}
	restored += text.slice(last)
	const { queries } = scan(restored)
	return marks.filter((_, i) => queries.some((query) => asksWith(query, places[i])))
}

/**
 * @description A reading's assignments and equations, each by its kind, source, place and text (an assignment's name
 * and value, an equation's two sides), its places as they are in the text before an `=` at `at` was written back for
 * a mark `shift` longer. A statement holding the mark has another text once it is written back, so it differs too.
 * @param at - where the `=` was written back (0 with `shift` 0: the text as it is)
 * @param shift - how much longer the mark was than the `=`
 */
function statementsOf(read: Scan, at: number, shift: number): Set<string> {
	const place = (pos: number) => (pos > at ? pos + shift : pos)
	const keys = new Set<string>()
	for (const { source, name, expression, start, end } of read.assignments) {
		keys.add(`assignment ${source} ${place(start)} ${place(end)} ${name} = ${expression}`)
	}
	for (const { source, left, right, start, end } of read.equations) keys.add(`equation ${source} ${place(start)} ${place(end)} ${left} = ${right}`)
	return keys
}

/** Whether two sets of statements (`statementsOf`) are the same. */
const sameStatements = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((key) => b.has(key))

/** Whether a calculation asks for its answer with the `=` at `at`: its own `=` inside a formula, the `=` after it, or a formula's leading `=`. */
function asksWith(query: Query, at: number): boolean {
	if (query.written) return false
	if (query.equalsInMaths) return query.equalsInMaths.to - 1 === at
	return query.withEquals ? query.start === at : query.end - 1 === at
}
