/*
	──────────────────────────────
	     Rich values as text
	──────────────────────────────
	Every place a rich value is written, and the one reader that takes the saved form back:

	| place          | function      | example                               |
	|----------------|---------------|---------------------------------------|
	| note answer    | `noteText`    | `1/2`, `5 + 1i`, `3.107 mi`, `-7, 7`  |
	| written answer | `insertText`  | as `noteText`, `$` escaped as `\$`    |
	| cell           | `cellDisplay` | number formats apply to the number    |
	| `&`            | `exactText`   | `1/3`, `3+4i`, `{-7, 7}`, every digit |
	| saved          | `savedText`   | as `exactText`, `{1/3, 7.0}`          |

	→ KEY: `exactText` and `savedText` are the ONLY ways a rich value is serialised. `JSON.stringify`
	  throws on the bigints of an exact value, so nothing may stringify one directly.
	→ NOTE: `readExact` reads an expression's exact text through the note parser (`symbolic/read.ts`),
	  which runs nothing: a `$name` there is always an unknown.
	→ NOTE: in exact text a whole number without a decimal point (`7`) reads back as an EXACT integer,
	  so `EXACTLY(6)` saved as `6` stays exact. A plain float inside a list (`{-7, 7}`) therefore
	  reads back as exact integers; they calculate and show the same. `savedText` writes such a float
	  `7.0`, so a value saved in `variables exact` comes back exactly as it was.
*/

import { numberToText } from '../sheets/engine/values'
import { hasMarkdown } from '../sheets/markdown-text'
import { isCellError, type CellValue, type NumberFormat } from '../sheets/model'
import { formatCellDisplay, type CellDisplay } from '../sheets/number-format'
import { complexText, readComplex } from './kinds/complex'
import { dateText, readDate } from './kinds/date'
import { exactText as fractionText, exactToNumber, readExactFraction } from './kinds/exact'
import { expressionText } from './kinds/expression'
import { markdownSyntax, noteSyntax } from './symbolic/print'
import { crossesToNerdamer } from './symbolic/nerdamer-syntax'
import { readExpression } from './symbolic/read'
import { intervalText, readInterval } from './kinds/interval'
import { quantityText, readQuantity, unitSuffix } from './kinds/quantity'
import { readSolutions, solutionsExactText, solutionsText } from './kinds/solutions'
import type { TextStyle } from './text-style'
import { currencyDecimals, isCurrencyCode } from './units/currency-units'
import { isRich, type Rich, type Scalar } from './value'

/** A float as a note shows it: 12 significant digits, so floating-point noise is gone (0.1 + 0.2 → 0.3). */
export function noteNumber(value: number): string {
	if (!Number.isFinite(value)) return String(value)
	return String(Number(value.toPrecision(12)))
}

/** A rich value's text in a style; exact fractions are always `1/3`, whatever the style. */
function richText(value: Rich, style: TextStyle, exact: boolean): string {
	switch (value.kind) {
		case 'exact':
			return fractionText(value)
		case 'complex':
			return complexText(value, style)
		case 'quantity':
			// Shown and written answers round money to cents; the saved exact form keeps every digit.
			return quantityText(value, style, !exact)
		case 'date':
			return dateText(value, exact)
		case 'expression':
			return expressionText(value, style)
		case 'solutions':
			return exact ? solutionsExactText(value, style) : solutionsText(value, style)
		case 'interval':
			return intervalText(value, style)
	}
}

/**
 * A list element or an interval end as a style writes it.
 * @param quoteText - write text quoted (`"a"`), so the exact form reads it back as text
 */
function scalarText(value: Scalar, style: TextStyle, exact: boolean, quoteText: boolean): string {
	if (value === null) return ''
	if (typeof value === 'number') return style.number(value)
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
	// (A `"` inside is written `""`, as the maths language reads it back: rule 10.)
	if (typeof value === 'string') return quoteText ? `"${value.replaceAll('"', '""')}"` : value
	if (isCellError(value)) return value.error
	return richText(value, style, exact)
}

/** How a note shows values. */
const noteStyle: TextStyle = {
	number: noteNumber,
	scalar: (value) => scalarText(value, noteStyle, false, false),
	symbol: (name) => `$${name}`,
	spaced: true
}

/** The exact, saved form: every digit (`String(n)` reads back as the same float), Sheets' complex form. */
const exactStyle: TextStyle = {
	number: (value) => (Object.is(value, -0) ? '0' : String(value)),
	scalar: (value) => scalarText(value, exactStyle, true, true),
	symbol: (name) => `$${name}`,
	spaced: false
}

/** A rich value as a note shows it: `1/2`, every digit of a big integer, `5 + 1i`, `3.107 mi`, `2026-12-24`, `-7, 7`, `INTERVAL(-2, 2)`, `$x^3 + 6 * $x^2`. */
export function noteText(value: Rich): string {
	return richText(value, noteStyle, false)
}

/**
 * A rich value as it is written into a note (an answer taken with Tab or a click): `noteText`, with a `$`
 * written `\$` wherever the note would otherwise read it as maths (Q4).
 * @param escapeDollar - whether a `$` placed after this much of the answer must be escaped; the caller
 *   joins the line's text before the answer and asks `shouldEscapeDollar` (`variables/escape.ts`)
 */
export function insertText(value: Rich, escapeDollar: (before: string) => boolean): string {
	// An expression knows which `$` are its unknowns'; a `$` in one of its texts (`"$5"`) stays as it is.
	if (value.kind === 'expression') return noteSyntax(value.node, noteStyle, escapeDollar)
	const shown = noteText(value)
	let written = ''
	let from = 0
	for (let at = shown.indexOf('$'); at !== -1; at = shown.indexOf('$', at + 1)) {
		written += shown.slice(from, at)
		if (escapeDollar(written)) written += '\\'
		from = at
	}
	return written + shown.slice(from)
}

/** A rich value's exact text: the form that is saved and that `&` joins (`1/3`, `3+4i`, `{-7, 7}`). Reads back through `readExact`. */
export function exactText(value: Rich): string {
	return richText(value, exactStyle, true)
}

/**
 * The saved form: `exactText`, except that a whole-number float inside a list, an interval or a matrix is
 * written `7.0`. Bare `7` there reads back as an EXACT integer (see the note at the top), so without the
 * `.0` a saved `{1/3, 7}` would come back with a different seven.
 */
const savedStyle: TextStyle = {
	...exactStyle,
	scalar: (value) => {
		if (typeof value === 'number') return savedFloat(value)
		// An expression is read back by the note parser, where `7` is already a float.
		if (isRich(value) && value.kind === 'expression') return exactText(value)
		return scalarText(value, savedStyle, true, true)
	}
}

/** A float that `readExact` reads back as the same float: `7` as `7.0`, anything else as `String(n)`. */
function savedFloat(value: number): string {
	const text = exactStyle.number(value)
	return Number.isInteger(value) && /^-?\d+$/.test(text) ? `${text}.0` : text
}

/**
 * A value's text in `variables exact` (`variables/saved-values.ts`): a rich value or a matrix element,
 * written so `readExact` gives back the very same value. Text is quoted, a float keeps every digit.
 * @example savedText(solutions([exact(1n, 3n), 7])) // '{1/3, 7.0}'
 */
export function savedText(value: Scalar): string {
	return savedStyle.scalar(value)
}

/*
	──────────────────────────────
	           Cells
	──────────────────────────────
	A number format applies to a value's number: an exact value shows `1/3` in automatic and as a
	decimal in a number format, a quantity its formatted number plus its unit, a date its serial in
	the format (or its own part's short form in automatic). Complex numbers keep Sheets' text form.
*/

/** Whether a format leaves a value as it is: none, automatic, or plain text. */
const isAutomatic = (format: NumberFormat | undefined): boolean => !format || format.kind === 'automatic' || format.kind === 'text'

/**
 * What a cell shows for a rich value, and the colour its format's `[Red]`-style section gives it. The
 * rich half of `formatCellDisplay` (`sheets/number-format.ts`).
 * @param locale - a BCP 47 tag for separators and date order, as for `formatCellDisplay`
 */
export function cellDisplay(value: Rich, format: NumberFormat | undefined, locale?: string): CellDisplay {
	switch (value.kind) {
		case 'exact':
			return isAutomatic(format) ? { text: fractionText(value) } : formatCellDisplay(exactToNumber(value), format, locale)
		case 'quantity': {
			// An amount of money shows as the cell's own currency format would (`DKK 1,776.19`).
			if (isAutomatic(format) && isCurrencyCode(value.unit)) {
				return formatCellDisplay(value.value, { kind: 'currency', currency: value.unit, decimals: currencyDecimals(value.unit) }, locale)
			}
			const shown = formatCellDisplay(value.value, format, locale)
			return { ...shown, text: `${shown.text}${unitSuffix(value.unit)}` }
		}
		case 'date':
			return formatCellDisplay(value.serial, isAutomatic(format) ? { kind: value.part } : format, locale)
		case 'expression': {
			// A cell renders text with Markdown in it, where `$x … $y` would turn into inline maths.
			const style = cellStyle(format, locale)
			const text = richText(value, style, false)
			return { text: hasMarkdown(text) ? markdownSyntax(value.node, style) : text }
		}
		default:
			return { text: richText(value, cellStyle(format, locale), false) }
	}
}

/**
 * What a cell shows for any value: a rich value by `cellDisplay`, a plain one by `formatCellDisplay`, untouched.
 * The cell's callers use it so rich values show right whether or not `formatCellDisplay` has its own rich
 * branch (`sheets/number-format.ts` is edited elsewhere, so that branch lands as its own commit).
 */
export function shownInCell(value: CellValue, format: NumberFormat | undefined, locale?: string): CellDisplay {
	return isRich(value) ? cellDisplay(value, format, locale) : formatCellDisplay(value, format, locale)
}

/**
 * How a cell writes the parts of a rich value: plain numbers in the cell's format, complex numbers in
 * Sheets' text form with up to 15 digits (`5+1i`).
 */
function cellStyle(format: NumberFormat | undefined, locale: string | undefined): TextStyle {
	const style: TextStyle = {
		number: numberToText,
		scalar: (value) => {
			if (typeof value === 'number') return formatCellDisplay(value, format, locale).text
			return isRich(value) && value.kind !== 'complex' ? cellDisplay(value, format, locale).text : scalarText(value, style, false, false)
		},
		symbol: (name) => `$${name}`,
		spaced: false,
		// What a cell shows calculates again where a formula reads it, which has no ∞ literal.
		quotesInfinity: true
	}
	return style
}


/*
	──────────────────────────────
	         Reading back
	──────────────────────────────
	The restricted reader for saved exact text (`variables exact`): literals, a leading minus, integer
	fractions, `{…}` lists and `INTERVAL(…)` only. No other function and no reference is ever run, so
	a hand-edited property can't make a note calculate something.
*/

/** A plain float as `String(n)` writes it, with a decimal point or an exponent (a bare integer is exact). */
const floatPattern = /^[-+]?(?:\d+\.\d*|\.\d+|\d+(?:\.\d*)?[eE][-+]?\d+)$/

/** A quoted text as `exactText` writes one: a `"` inside written `""` (rule 10). */
const quotedPattern = /^"((?:[^"]|"")*)"$/

/** A quoted text as `exactText` wrote one before the one maths language: a `"` inside written `\"`. */
const escapedQuotedPattern = /^"((?:[^"\\]|\\.)*)"$/

/**
 * Exact text back as the value it was written from.
 * @returns the value, or undefined when the text isn't one this reader knows (anything typed by hand that
 *   isn't exact text), so the caller keeps the plain `variables` value
 * @example readExact('1/3') // the exact fraction 1/3
 * @example readExact('{-7, 7}') // solutions -7 and 7
 */
export function readExact(text: string): Scalar | undefined {
	const trimmed = text.trim()
	if (trimmed === '') return undefined
	const quoted = quotedPattern.exec(trimmed)
	if (quoted) return quoted[1].replaceAll('""', '"')
	// (Saved before the one maths language, which still reads in other notes' `variables exact`.)
	const escaped = escapedQuotedPattern.exec(trimmed)
	if (escaped) return escaped[1].replace(/\\(.)/g, '$1')
	const upper = trimmed.toUpperCase()
	if (upper === 'TRUE' || upper === 'FALSE') return upper === 'TRUE'
	if (floatPattern.test(trimmed)) return Number(trimmed)
	return (
		readInterval(trimmed, readExact) ??
		readSolutions(trimmed, readExact) ??
		readDate(trimmed) ??
		readExactFraction(trimmed) ??
		readComplex(trimmed) ??
		readQuantity(trimmed) ??
		// An expression has an unknown (a `$`); one without is a symbolic answer such as `2 * SQRT(2)` or
		// FACTOR's `2^2 * 3`, read only with the functions such answers hold. Other text never goes
		// through the parser.
		(trimmed.includes('$') ? readExpression(trimmed) : /[\^(]/.test(trimmed) ? readExpression(trimmed, crossesToNerdamer) : null) ??
		undefined
	)
}
