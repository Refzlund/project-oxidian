/*
	──────────────────────────────
	   Cells, ranges and names
	──────────────────────────────
	What only a spreadsheet has, read as Google Sheets reads it (Tasks/One maths language, rules 14 and 15):
	cells and ranges (`A1`, `$B$2:C3`, `A:A`, `2:5`, `A2:B`), a sheet's cells (`Sheet1!A1`, `'Sheet 2'!A1:B3`),
	named ranges (any other bare word), and the range operator `:` between references (`A1:INDEX(B:B, 5)`).

	→ KEY: only a spreadsheet's grammar has this notation (`notations.ts`). A note has no cells and no named
	  ranges, so there a bare `A1` or a bare word stays unread and makes the text prose, and `$Q1` is the
	  variable it always was; in a spreadsheet `$Q1` is the cell Q1 (rule 14).
	→ KEY: a reference is read with the formula tokenizer's own matching (`sheets/engine/tokens.ts`
	  `matchReference`), so the editing tools that shift and rename references in the text (which still read
	  that tokenizer) agree with what is calculated.
	→ NOTE: each reader runs just before the reader that would otherwise take its text: a row range before
	  numbers, a `$` reference before money (`$5`) and variables, `'…'!` before text in quotes, and words after
	  everything that reads words (functions, TRUE and FALSE, units, `in`/`to`, `half of`, constants), so a
	  named range never takes a word the maths language already reads. `e` is the constant where `notation.ts`
	  reads it, and a named range anywhere else (`=e`); so is `pi`, which is π beside an operator (`=2*pi`).
*/

import { matchReference, sheetReference, toReferenceText } from '../../sheets/engine/tokens'
import type { InfixRule, Notation, PrefixRule } from './grammar'
import { constantWordAt } from './notation'
import type { Token, TokenReader } from './tokens'

/** A word as Sheets reads one: a name, a sheet's name before `!`, or the start of a reference. */
const wordPattern = /[\p{L}_][\p{L}\p{N}_.]*/uy

/** A quoted sheet name and its `!`: `'Sheet 2'!`, with `''` for a `'` inside it. */
const quotedSheetPattern = /'((?:[^']|'')+)'!/y

/**
 * The token after a sheet's name (`Sheet1!` or `'Sheet 2'!`): its reference, `#REF!` for a reference to a
 * deleted sheet's cells, or null when no reference follows.
 */
function afterSheetName(text: string, start: number, sheet: string, at: number): Token | null {
	const read = sheetReference(text, start, sheet, at)
	if (read.kind === 'reference') return { kind: 'cell', ref: read.ref, start, end: read.end }
	if (read.kind === 'error') return { kind: 'error', code: read.code, start, end: read.end }
	return null
}

const readers: TokenReader[] = [
	// `2:5`, rows written as a range, before numbers read the `2`.
	{
		order: 145,
		read({ text }, at) {
			if (!/\d/.test(text[at])) return null
			const reference = matchReference(text, at)
			if (!reference || reference.parts[0].row === undefined || reference.parts[0].col !== undefined) return null
			return { kind: 'cell', ref: toReferenceText(reference.parts), start: at, end: reference.end }
		}
	},
	// `$Q1`, `$A$1`, `\$B2`: a cell, before money (`$5`, 190) and variables (`$tax`, 300).
	{
		order: 185,
		read({ text }, at) {
			const escaped = text[at] === '\\' ? 1 : 0
			if (text[at + escaped] !== '$') return null
			const reference = matchReference(text, at + escaped)
			return reference && { kind: 'cell', ref: toReferenceText(reference.parts), start: at, end: reference.end }
		}
	},
	// `'Sheet 2'!A1`, before text in quotes (400).
	{
		order: 395,
		read({ text }, at) {
			if (text[at] !== "'") return null
			quotedSheetPattern.lastIndex = at
			const quoted = quotedSheetPattern.exec(text)
			return quoted && afterSheetName(text, at, quoted[1].replaceAll("''", "'"), at + quoted[0].length)
		}
	},
	// A cell, a sheet's cell, or a named range: after every reader that reads a word of its own.
	{
		order: 610,
		read({ text }, at, before) {
			wordPattern.lastIndex = at
			const word = wordPattern.exec(text)?.[0]
			if (!word) return null
			const end = at + word.length
			if (text[end] === '(') return null
			if (text[end] === '!') return afterSheetName(text, at, word, end + 1)
			const reference = matchReference(text, at)
			if (reference) return { kind: 'cell', ref: toReferenceText(reference.parts), start: at, end: reference.end }
			if (constantWordAt(text, at, before)?.end === end) return null
			return { kind: 'name', name: word, start: at, end }
		}
	},
	// The range operator, between references that aren't written as one range (`B1:INDEX(B1:B9, 3)`).
	{
		order: 705,
		read: ({ text }, at) => (text[at] === ':' ? { kind: 'operator', op: ':', start: at, end: at + 1 } : null)
	}
]

const prefix: PrefixRule[] = [
	{ symbol: 'cell', parse: (token) => (token.kind === 'cell' ? { type: 'reference', ref: token.ref, start: token.start, end: token.end } : null) },
	{ symbol: 'name', parse: (token) => (token.kind === 'name' ? { type: 'name', name: token.name, start: token.start, end: token.end } : null) }
]

const infix: InfixRule[] = [
	{
		// Tightest of all, as in Sheets: `-A1:A3` is the range negated.
		symbol: ':',
		power: 60,
		parse(left, _token, parser) {
			const right = parser.expression(60)
			return right && { type: 'range', left, right, start: left.start, end: right.end }
		}
	}
]

/** A spreadsheet's cells, ranges, sheets and named ranges. */
export const cells: Notation = { name: 'cells', readers, prefix, infix }
