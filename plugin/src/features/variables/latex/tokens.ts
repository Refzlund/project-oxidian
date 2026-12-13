/*
	──────────────────────────────
	      LaTeX maths: tokens
	──────────────────────────────
	Splits the LaTeX of a maths region (`$…$`, `$$…$$`) into what `read.ts` parses: numbers, single
	letters, commands (`\frac`), symbols, and the pieces of note syntax that LaTeX can carry, `\$name`,
	`\{\{…\}\}`, spacing, set fractions (`½`, `1½`, `3⁄4`) and ISO dates (`2026-12-24`), read as a calculation
	reads them.

	→ KEY: a letter is one token (`ab` is a times b, as typeset maths reads it), and so is each digit
	  group (`23`): `read.ts` splits a number when a single-token argument takes only its first digit
	  (`x^23` is x² times 3, as LaTeX typesets it).
	→ NOTE: spacing and size commands (`\,`, `\quad`, `\big`, `\displaystyle`) change how the maths looks,
	  never what it means, so they are dropped here and no reader rule has to skip them.
*/

import { dateAt } from '../note-syntax/dates'
import { writtenFractionAt, type WrittenFraction } from '../note-syntax/fractions'

/** One piece of LaTeX. Offsets are in the LaTeX source, `start` inclusive and `end` exclusive. */
export type LatexToken = { start: number; end: number } & (
	| { kind: 'number'; text: string }
	/** A set fraction, `½`, `1½`, `3⁄4`, `¹⁄₂`, read as note maths reads it (`note-syntax/fractions.ts`). */
	| { kind: 'fraction'; fraction: WrittenFraction }
	/** An ISO date, `2026-12-24`, as its serial: a date, as a calculation reads it (`note-syntax/dates.ts`, rule 9). */
	| { kind: 'date'; serial: number }
	/** A single letter, Latin or not (`x`, `α`). */
	| { kind: 'letter'; text: string }
	/** `\name` (letters) or `\` and one other character (`\%`, `\{`, `\\`); `name` without the `\`. */
	| { kind: 'command'; name: string }
	/** Any other character: `+`, `(`, `^`, `_`, `{`, `&`, `·`, `≤`… */
	| { kind: 'symbol'; text: string }
	/** `\$name`: the note's variable `$name`, written with the `\` that keeps the `$` from closing the maths. */
	| { kind: 'variable'; name: string }
	/** `\{\{…\}\}`: a `{{…}}` reference written inside maths ([[Maths editor (design)]]); `raw` is the text between the braces, as `brace.ts` takes it. */
	| { kind: 'reference'; raw: string }
)

/** Commands that only space or size the maths: dropped (see the NOTE above). */
const layoutCommands = new Set([
	',',
	':',
	';',
	'!',
	' ',
	'>',
	'quad',
	'qquad',
	'enspace',
	'thinspace',
	'medspace',
	'thickspace',
	'negthinspace',
	'displaystyle',
	'textstyle',
	'scriptstyle',
	'scriptscriptstyle',
	'limits',
	'nolimits',
	'big',
	'Big',
	'bigg',
	'Bigg',
	'bigl',
	'Bigl',
	'biggl',
	'Biggl',
	'bigr',
	'Bigr',
	'biggr',
	'Biggr',
	'bigm',
	'Bigm'
])

const nameChar = /[\p{L}\p{N}_]/u
const letter = /\p{L}/u
const digit = /[0-9]/

/** Thrown for LaTeX that can't be read; `read.ts` turns it into the answer's error. */
export class LatexError extends Error {}

/**
 * The tokens of a LaTeX maths source, spacing dropped.
 * @throws LatexError for a `\{\{` reference that is never closed
 */
export function latexTokens(source: string): LatexToken[] {
	const tokens: LatexToken[] = []
	let i = 0
	while (i < source.length) {
		const c = source[i]
		if (/\s/.test(c) || c === '~') {
			i++
			continue
		}

		if (c === '\\') {
			const token = commandToken(source, i)
			i = token.end
			if (token.kind === 'command' && layoutCommands.has(token.name)) continue
			tokens.push(token)
			continue
		}

		// Before a number, so `2026-12-24` is a date (rule 9), not 2026 - 12 - 24.
		const date = digit.test(c) ? dateAt(source, i) : null
		if (date) {
			tokens.push({ kind: 'date', serial: date.serial, start: i, end: date.end })
			i = date.end
			continue
		}

		// Before a number, so `1½` is one mixed number.
		const fraction = writtenFractionAt(source, i)
		if (fraction) {
			tokens.push({ kind: 'fraction', fraction, start: fraction.start, end: fraction.end })
			i = fraction.end
			continue
		}

		if (digit.test(c) || (c === '.' && digit.test(source[i + 1] ?? ''))) {
			const number = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(source.slice(i))![0]
			tokens.push({ kind: 'number', text: number, start: i, end: i + number.length })
			i += number.length
			continue
		}

		// One character (a whole code point: a letter outside the basic plane is two UTF-16 units).
		const char = String.fromCodePoint(source.codePointAt(i)!)
		const kind = letter.test(char) ? 'letter' : 'symbol'
		tokens.push({ kind, text: char, start: i, end: i + char.length })
		i += char.length
	}
	return tokens
}

/** The token of the `\` at `at`: a command, or `\$name` and `\{\{…\}\}`, which carry note syntax. */
function commandToken(source: string, at: number): LatexToken {
	const next = source[at + 1] ?? ''

	if (next === '$') {
		let end = at + 2
		while (end < source.length && nameChar.test(source[end])) end++
		if (end > at + 2 && !/\p{N}/u.test(source[at + 2])) return { kind: 'variable', name: source.slice(at + 2, end), start: at, end }
		return { kind: 'command', name: '$', start: at, end: at + 2 }
	}

	if (source.startsWith('\\{\\{', at)) {
		const close = source.indexOf('\\}\\}', at + 4)
		if (close === -1) throw new LatexError('A reference written \\{\\{…\\}\\} is never closed')
		// Inside, `\$`, `\{` and `\}` are what they escape: `\{\{Budget\$total\}\}` is `{{Budget$total}}`.
		const inner = source.slice(at + 4, close).replace(/\\([${}])/g, '$1')
		return { kind: 'reference', raw: inner, start: at, end: close + 4 }
	}

	if (/[a-zA-Z]/.test(next)) {
		let end = at + 1
		while (end < source.length && /[a-zA-Z]/.test(source[end])) end++
		return { kind: 'command', name: source.slice(at + 1, end), start: at, end }
	}
	// `\` and one character (`\%`, `\,`, `\\`); a lone `\` at the very end is a command with no name.
	const char = next ? String.fromCodePoint(source.codePointAt(at + 1)!) : ''
	return { kind: 'command', name: char, start: at, end: at + 1 + char.length }
}
