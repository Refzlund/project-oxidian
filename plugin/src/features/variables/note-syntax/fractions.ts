/*
	──────────────────────────────
	   Note maths: set fractions
	──────────────────────────────
	A fraction written as one piece reads as that fraction, exactly as `(1/2)` would (Arthur, 2026-12-13: "It IS
	just a set fraction"): `½ * 6` is 3, `2^½` is √2, and inside EXACTLY `½ + ⅓` is 5/6. Three ways of writing one:

	  one character      `½ ⅓ ⅔ ¼ ¾ ⅕ … ⅒ ↉` (the table in `math/notation-symbols.ts`)
	  fraction slash     `3⁄4`: digits, U+2044 (not `/`), digits
	  super and sub      `¹⁄₂`: superscript digits, U+2044, subscript digits

	A whole number before a one-character or super/sub fraction makes a mixed number: `1½` is 1.5, `-1½` is -1.5,
	and `2¾ cups in mL` converts 2.75 cups.

	→ KEY: the fraction is one operand, as a number is, so it takes a power, a sign and a unit whole: `-1½` is
	  -(1 + ½) and `1½²` is 2.25. Its tree is the division (and, mixed, the sum) a bracketed `(1/2)` makes, so
	  EXACTLY keeps it exact and nothing that works out a tree needs to know it was written so.
	→ KEY: `3 ½`, with spaces, is the mixed number 3½ too, as recipes write it, not 3 × ½: implicit × never goes
	  before a number (`notation.ts`), and two numbers side by side were no maths before. The fraction-slash
	  form isn't mixed (`1 3⁄4` is no maths): `13⁄4` is thirteen quarters, as Unicode reads it.
	→ NOTE: a division node's two numbers both take the span of a one-character fraction (`½` has no place
	  for each), so its numbers overlap. `writtenFraction` tells such a tree apart by its text, for whatever
	  must write it out again (Excel's `(1/2)`, `sheets/excel-formula.ts`).
	→ NOTE: after a `$variable`'s name a fraction is part of the name, as a superscript is (`$a½` is the
	  variable `a½`, `reference.ts`); `$a * ½` halves it.
*/

import { fractionSlash, subscriptDigits, superscripts, vulgarFractions } from '../../math/notation-symbols'
import type { Node } from '../../sheets/engine/parse'
import type { Notation, PrefixRule } from './grammar'
import type { TokenReader } from './tokens'

/** A number in a written fraction, and where it is written. */
export interface FractionPart {
	/** Its value. */
	readonly value: number
	readonly start: number
	readonly end: number
}

/**
 * A set fraction as written: its numerator and denominator, and the whole number before it in a mixed one.
 * `start` and `end` span the whole of it, the whole number too.
 */
export interface WrittenFraction {
	/** The whole number of a mixed number (`1` in `1½`), if any. */
	readonly whole?: FractionPart
	readonly num: FractionPart
	readonly den: FractionPart
	readonly start: number
	readonly end: number
}

/** Each one-character fraction by its character. */
const vulgarByCharacter = new Map(vulgarFractions.map((fraction) => [fraction.symbol, fraction]))

/** The one-character fractions, as a regex character class's contents. */
const vulgarCharacters = vulgarFractions.map((fraction) => fraction.symbol).join('')

/**
 * A set fraction from `at`: groups 1 the whole number and 2 the fraction after it, mixed; else 3 a one-character
 * fraction or a super/sub one alone; else 4 and 5 the numerator and denominator of `3⁄4`. A fraction slash form is
 * never followed by another digit or `.` (`3⁄4.5` is no set fraction).
 */
const fractionPattern = new RegExp(
	`(\\d+)[ \\t]*([${vulgarCharacters}]|[${superscripts.digits}]+${fractionSlash}[${subscriptDigits}]+)` +
		`|([${vulgarCharacters}]|[${superscripts.digits}]+${fractionSlash}[${subscriptDigits}]+)` +
		`|(\\d+)${fractionSlash}(\\d+)(?![\\d.])`,
	'uy'
)

/** A run of superscript or subscript digits as a number (`¹²` is 12). */
function smallDigits(run: string, digits: string): number {
	let written = ''
	for (const char of run) written += digits.indexOf(char)
	return Number(written)
}

/**
 * The numerator and denominator of a one-character or super/sub fraction written from `start`.
 * @param written - the fraction's text (`½`, `¹⁄₂`)
 */
function fractionOf(written: string, start: number): Pick<WrittenFraction, 'num' | 'den'> {
	const vulgar = vulgarByCharacter.get(written)
	const end = start + written.length
	if (vulgar) return { num: { value: vulgar.num, start, end }, den: { value: vulgar.den, start, end } }
	const slash = written.indexOf(fractionSlash)
	return {
		num: { value: smallDigits(written.slice(0, slash), superscripts.digits), start, end: start + slash },
		den: { value: smallDigits(written.slice(slash + 1), subscriptDigits), start: start + slash + 1, end }
	}
}

/**
 * The set fraction written exactly at `at` in `text`, or null when none starts there (see the header).
 * @example writtenFractionAt('1½ cups', 0) // whole 1, num 1, den 2, end 2
 */
export function writtenFractionAt(text: string, at: number): WrittenFraction | null {
	fractionPattern.lastIndex = at
	const match = fractionPattern.exec(text)
	if (!match) return null
	const end = fractionPattern.lastIndex
	if (match[1] !== undefined) {
		const whole = { value: Number(match[1]), start: at, end: at + match[1].length }
		return { whole, ...fractionOf(match[2], end - match[2].length), start: at, end }
	}
	if (match[3] !== undefined) return { ...fractionOf(match[3], at), start: at, end }
	const slash = at + match[4].length
	return {
		num: { value: Number(match[4]), start: at, end: slash },
		den: { value: Number(match[5]), start: slash + 1, end },
		start: at,
		end
	}
}

/**
 * Whether `text` is one set fraction and nothing else, brackets and spaces round it aside (`½`, ` (1½) `): how a
 * tree's text tells that a division was written as one (see the NOTE above).
 */
export function writtenFraction(text: string): WrittenFraction | null {
	const bare = text.replace(/^[\s(]+|[\s)]+$/g, '')
	const fraction = writtenFractionAt(bare, 0)
	return fraction?.end === bare.length ? fraction : null
}

/** A number node from a part of a written fraction. */
const numberNode = (part: FractionPart): Node => ({ type: 'number', value: part.value, start: part.start, end: part.end })

/** The tree a set fraction stands for: `num / den`, and `whole + num / den` when mixed. */
export function fractionNode(fraction: WrittenFraction): Node {
	const { whole, num, den } = fraction
	const division: Node = { type: 'binary', op: '/', left: numberNode(num), right: numberNode(den), start: num.start, end: den.end }
	if (!whole) return division
	return { type: 'binary', op: '+', left: numberNode(whole), right: division, start: fraction.start, end: fraction.end }
}

/** Reads a set fraction, before the number reader (200) so `1½` isn't the number 1 then `½`. */
const fractionReader: TokenReader = {
	order: 190,
	read({ text }, at) {
		const fraction = writtenFractionAt(text, at)
		return fraction && { kind: 'fraction', fraction, start: fraction.start, end: fraction.end }
	}
}

const fractionRule: PrefixRule = {
	symbol: 'fraction',
	parse: (token) => (token.kind === 'fraction' ? fractionNode(token.fraction) : null)
}

/** Set fractions. */
export const fractions: Notation = {
	name: 'fractions',
	readers: [fractionReader],
	prefix: [fractionRule]
}
