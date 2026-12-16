/*
	──────────────────────────────
	      Note maths tokens
	──────────────────────────────
	Splits note maths into tokens with a list of readers, each knowing one kind of token. At each position
	(after spaces) the readers are tried in their `order`, and the first that reads a token wins, so a
	notation that must win over another (`3i` over the number `3`) takes a lower order.

	→ KEY: tokenizing is cheap and runs many times per line: `findQuery` (`query.ts`) tries every place a
	  calculation could start. A reader is one sticky regex or a character test, never a search.
	→ NOTE: a stretch no reader reads makes the whole text not note maths (null), as `readsAsNoteMaths`
	  needs: prose and LaTeX are told from maths this way.
*/

import type { ReferenceText } from '../../sheets/engine/reference-text'
import type { CellError } from '../../sheets/model'
import { findBraces, type BraceMatch } from '../brace'
import type { WrittenFraction } from './fractions'

/** What a stretch of note maths is, and where it is in the text (`start` inclusive, `end` exclusive). */
export type Token = { start: number; end: number } & (
	/** A number; `text` as written when it has more digits than a float holds (`literalText`). */
	| { kind: 'number'; value: number; text?: string }
	/** A set fraction, `½`, `1½`, `3⁄4`, `¹⁄₂` (`fractions.ts`): one operand, as a number is. */
	| { kind: 'fraction'; fraction: WrittenFraction }
	/** A number followed by the imaginary unit, `3i` (`imaginary.ts`): `value` is its imaginary part. */
	| { kind: 'imaginary'; value: number }
	/** A superscript power straight after a number, a `)` or a constant, `3²` (`notation.ts`): `value` is the power. */
	| { kind: 'superscript'; value: number }
	/** A constant written as its symbol: `π`, `∞`, or `e` beside an operator (`notation.ts`). */
	| { kind: 'constant'; name: string }
	/** A question in words read whole (`questions.ts`): what it asks, and the parts of the text it asks about. */
	| { kind: 'question'; ask: string; parts: readonly QuestionPart[] }
	| { kind: 'string'; value: string }
	/** `TRUE` or `FALSE`, in any case. */
	| { kind: 'boolean'; value: boolean }
	/** `$name` or `\$name`, without the `$`. */
	| { kind: 'variable'; name: string }
	/** `{{…}}`; `raw` is the text between the braces. */
	| { kind: 'reference'; raw: string }
	/** A function's name with the `(` straight after it, upper case. */
	| { kind: 'function'; name: string }
	/** An operator as written: `+`, `<=`, `==`… */
	| { kind: 'operator'; op: string }
	/** A bracket or separator: `( ) { } , ;`. */
	| { kind: 'punctuation'; char: string }
	/** A unit straight after a number (`km`, `m/s^2`), as written. */
	| { kind: 'unit'; unit: string }
	/** `in` or `to` and the unit it converts to, as written (`units.ts`). */
	| { kind: 'convert'; unit: string }
	/** A currency written before its amount (`$`, `€`, `USD`): the code. */
	| { kind: 'currency'; unit: string }
	/** A date written `2026-12-24`, as its Sheets serial (`dates.ts`). */
	| { kind: 'date'; serial: number }
	/**
	 * A time with its zone (`15:00 CET`, `3pm PST`, `2026-07-01 15:00 Europe/Paris`), as its Sheets serial: the
	 * time alone, or the date and time when a date is written (`times.ts`). `zone` as `time-zones.ts` writes it.
	 */
	| { kind: 'time'; serial: number; part: 'time' | 'datetime'; zone: string }
	/** An error value written out, `#N/A`, `#DIV/0!` (`core.ts`). */
	| { kind: 'error'; code: CellError['error'] }
	/** A spreadsheet's cell or range, `A1`, `$B$2:C3`, `'Sheet 2'!A1` (`cells.ts`; only in a spreadsheet). */
	| { kind: 'cell'; ref: ReferenceText }
	/** A bare word: a spreadsheet's named range (`cells.ts`; only in a spreadsheet). */
	| { kind: 'name'; name: string }
	/**
	 * A `$…$` or `$$…$$` formula written inside a spreadsheet formula (`=$\frac12$*2`; `formula-maths.ts`, only in a
	 * spreadsheet): `latex` is what is between the dollar signs.
	 */
	| { kind: 'maths'; latex: string }
)

/** A stretch of a question in words that the question is about (`Oct 14` in `days until Oct 14`). */
export interface QuestionPart {
	readonly text: string
	readonly start: number
	readonly end: number
}

/** The text being read, with what its readers share about it. */
export interface Source {
	readonly text: string
	/** The `{{…}}` that starts exactly at `at`, if one does. */
	braceAt(at: number): BraceMatch | undefined
}

/** Reads one kind of token. */
export interface TokenReader {
	/**
	 * Its place among the readers: lower runs first, and the first to read a token wins. Today's readers are
	 * 100 apart (`core.ts`), so a notation can slot in between them.
	 */
	readonly order: number
	/**
	 * The token starting exactly at `at` (never at a space), or null when it isn't one of this reader's.
	 * @param before - the tokens read so far, for a token that only exists in context (an array's `}`)
	 */
	read(source: Source, at: number, before: readonly Token[]): Token | null
}

const spaces = /\s/
const spacesAfter = /\s*/y

/**
 * The tokens of `text`, or null when some stretch of it is no token any reader reads.
 * @param readers - sorted by `order`
 * @param from - where to start: a cell's formula is read from just after its `=` (or its name's), and its
 *   tokens keep their places in the whole input
 */
export function tokenize(text: string, readers: readonly TokenReader[], from = 0): Token[] | null {
	const read = readTokens(text, readers, from)
	return read.stoppedAt === null ? read.tokens : null
}

/**
 * The tokens of `text` up to where no reader reads one: all of them with `stoppedAt` null, or those before
 * `stoppedAt`, the offset of the first stretch no reader reads (where a formula's parse error points).
 * @param readers - sorted by `order`
 * @param from - where to start (see `tokenize`)
 */
export function readTokens(text: string, readers: readonly TokenReader[], from = 0): { tokens: Token[]; stoppedAt: number | null } {
	const tokens: Token[] = []
	return { tokens, stoppedAt: readOnto(sourceOf(text), readers, from, tokens) }
}

/**
 * @description `readTokens` reading onto `tokens`, which the readers see as what came before `from` (a reader
 * reading on from the middle of a text, `formula-maths.ts`). Side effect: pushes the tokens read onto `tokens`.
 * @param until - where to stop: once a token ends at or past it, the rest is not read (null), for a reader that
 *   only asks whether the text reads through some place
 * @returns where the reading stopped at a stretch no reader reads, or null when it read through (or to `until`)
 */
export function readOnto(source: Source, readers: readonly TokenReader[], from: number, tokens: Token[], until = source.text.length): number | null {
	const { text } = source
	let at = from
	while (at < until) {
		// Plain spaces by hand, as most gaps are one; any other whitespace through the regex.
		let start = at
		while (text.charCodeAt(start) === 32) start++
		if (start < text.length && spaces.test(text[start])) {
			spacesAfter.lastIndex = start
			spacesAfter.exec(text)
			start = spacesAfter.lastIndex
		}
		if (start === text.length) break
		const token = readAt(source, start, readers, tokens)
		if (!token) return start
		tokens.push(token)
		at = token.end
	}
	return null
}

/** The first token a reader reads at `at`, in reader order. */
function readAt(source: Source, at: number, readers: readonly TokenReader[], before: readonly Token[]): Token | null {
	for (const reader of readers) {
		const token = reader.read(source, at, before)
		if (token) return token
	}
	return null
}

/**
 * A text's source. Its `{{…}}` are found once, the first time a reader asks: looking for each one's end
 * from where it starts made a line full of them quadratic.
 */
export function sourceOf(text: string): Source {
	let braces: Map<number, BraceMatch> | null = null
	return {
		text,
		braceAt(at) {
			braces ??= new Map(findBraces(text).map((match) => [match.from, match]))
			return braces.get(at)
		}
	}
}
