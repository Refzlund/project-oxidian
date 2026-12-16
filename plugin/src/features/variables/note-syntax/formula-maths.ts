/*
	──────────────────────────────
	   Maths written in a formula
	──────────────────────────────
	A `$…$` or `$$…$$` formula inside a spreadsheet's formula is one operand: the value the formula works out to,
	as typed maths in a cell works it out (`sheets/engine/typed-maths.ts` `formulaMathsValue`). So `=$1+1$` is 2,
	`=$\frac12$*2` is 1 and `=SUM(A1:A3)+$\sqrt{4}$` adds 2.

	The rule, both halves needed:
	  1. the `$` opens maths as a note's line reads it (`inlineSpans`): followed by no space, closed by the NEXT
	     unescaped `$`, with no space before it and no digit after it; or `$$`, text without a `$`, and `$$`;
	  2. and the formula, read without this notation, can't be read through that closing `$`: its reading stops
	     (some stretch no reader reads) at or before it.

	→ KEY: half 2 is what keeps every formula that worked before working the same. A formula whose reading reaches
	  past the closing `$` keeps that reading, so `$A$1`, `A$1`, `$A1:$B1`, `$tax*$rate`, `$5*$ 2` (money), `"$5"`
	  and a sheet called `'X$'` are never maths; one whose reading stopped at or before it was `#ERROR!` before.
	  Half 1 alone would read `=$A1+$B1` as the maths `A1+`.
	→ KEY: the sheet's editing tokenizer (`sheets/engine/tokens.ts`) never decides this itself: it takes the spans
	  from one reading of the expression by the grammar (`notations.ts` `formulaMathsSpans`), with everything read
	  before each `$` as context (an array's `{` makes its `}` a token, so `{$A1}*$b` reads through its `$`). So
	  shifting references when rows move never rewrites a letter inside the maths (`=$\frac{A1}{2}$` stays so),
	  nor treats a reference as maths.
	→ NOTE: deciding a `$` reads only as far as the next `$`: half 1 looks no further (`inlineMathsClose`), and half
	  2 reads tokens only up to the closing `$` (`readOnto`'s `until`), onto the list being read rather than a copy
	  of it per `$`. So across a formula the check reads each stretch between two `$` about once more. (The rest of
	  the grammar's reading is its own cost; a reader looking through every token so far at each token made long
	  formulas quadratic, `times.ts`, and was fixed with this.)
	→ NOTE: only a spreadsheet has this notation (`notations.ts`): in a note `$…$` is maths already.
	→ NOTE: the maths reads the sheet's `$variables` as a note's maths reads the note's (`=$x^2$` squares the named
	  cell `$x`), but no cells: its `A1` is the letters A times 1 (`sheets/engine/typed-maths.ts`).
*/

import type { PrefixRule, Notation } from './grammar'
import { inlineMathsClose } from '../inline'
import { readOnto, sourceOf, type Source, type Token, type TokenReader } from './tokens'

/** A formula's maths found at a `$`: where it ends (just after its closing `$`) and its LaTeX. */
export interface MathsSpan {
	end: number
	latex: string
}

/** `$$`, LaTeX without a `$`, and `$$`: display maths, read from where it starts. */
const displayMaths = /\$\$([^$]+)\$\$/y

/**
 * @description Half 1 of the rule (see the header): the maths a note's line would read starting at `at`, or null.
 * Pure: reads only `text`.
 * @param text - the formula's text
 * @param at - where a token starts (never inside one)
 * @example mathsSpanAt('=$\\frac12$*2', 1) // { end: 10, latex: '\\frac12' }
 * @example mathsSpanAt('=$A$1', 1) // null: the second `$` has a digit after it
 */
export function mathsSpanAt(text: string, at: number): MathsSpan | null {
	if (text[at] !== '$') return null
	if (text[at + 1] === '$') {
		displayMaths.lastIndex = at
		const display = displayMaths.exec(text)
		return display ? { end: at + display[0].length, latex: display[1] } : null
	}
	// (As a text starting at `at` reads it, so nothing before the `$`, emphasis or code, changes it.)
	const close = inlineMathsClose(text, at)
	return close === -1 ? null : { end: close + 1, latex: text.slice(at + 1, close) }
}

/**
 * @description The maths a formula holds at `at`, by both halves of the rule (see the header), or null.
 * @param plainReaders - the formula's readers without this notation's: what read the formula before it existed
 * @param source - the formula's text (or its source, as the reader is given it, whose `{{…}}` are found once)
 * @param before - the tokens read before `at`, which some readers read their token by; read onto and restored
 */
export function formulaMathsAt(source: Source | string, at: number, plainReaders: readonly TokenReader[], before: readonly Token[] = []): MathsSpan | null {
	const read = typeof source === 'string' ? sourceOf(source) : source
	const span = mathsSpanAt(read.text, at)
	if (!span) return null
	// → GOTCHA: the look-ahead reads onto the very list being read and takes its tokens off again: a copy of it per
	//   `$` made a formula with thousands of `$` quadratic. Nothing else reads the list meanwhile (it is synchronous);
	//   `arrays.ts` counts it afresh after.
	const tokens = before as Token[]
	const length = tokens.length
	let stoppedAt: number | null
	try {
		// (Only until a token reaches past the closing `$`, at `span.end - 1`: one that stopped there or before never got past it.)
		stoppedAt = readOnto(read, plainReaders, at, tokens, span.end)
	} finally {
		tokens.length = length
	}
	return stoppedAt !== null && stoppedAt < span.end ? span : null
}

/** The maths operand: its token's LaTeX as a `maths` node. */
const prefix: PrefixRule[] = [{ symbol: 'maths', parse: (token) => (token.kind === 'maths' ? { type: 'maths', latex: token.latex, start: token.start, end: token.end } : null) }]

/**
 * @description The notation of maths written in a formula, for a spreadsheet's grammar.
 * @param plainReaders - the spreadsheet's readers without this notation's (half 2 of the rule); called on first
 *   read, as the grammar's tables are built only then
 */
export function formulaMaths(plainReaders: () => readonly TokenReader[]): Notation {
	const reader: TokenReader = {
		// Before every reader that reads a `$`: a cell (185), money (190) and a variable (300). Half 2 of the rule
		// hands each of them back any `$` they read before.
		order: 180,
		read(source, at, before) {
			const span = formulaMathsAt(source, at, plainReaders(), before)
			return span && { kind: 'maths', latex: span.latex, start: at, end: span.end }
		}
	}
	return { name: 'formula maths', readers: [reader], prefix }
}
