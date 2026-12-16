/*
	──────────────────────────────
	        Formula tokens
	──────────────────────────────
	Splits formula text into tokens that remember where they are in the text. The parser builds
	on them, and so does everything that edits formula text (shifting references, renaming sheets,
	colouring ranges), so strings and everything between tokens stay exactly as typed.

	→ KEY: tokenizing never fails. Text it can't read becomes an `invalid` token, so half-typed
	  formulas can still be coloured and completed; only the parser rejects them.
	→ KEY: a written range is one token (`'Sheet 2'!A1:B3`, `A:A`, `2:5`, `A2:B`), so editing
	  tools see it whole. A `:` between anything else (`B1:INDEX(B:B, 5)`) is the range operator.
	→ GOTCHA: `LOG10(` is a function, though `LOG10` reads as a cell (column LOG, row 10). A word
	  followed by `(` is always a function name.
	→ GOTCHA: `$Q1` is a cell and `$tax` a variable ("One formula language", point 4): a `$`
	  word is a reference whenever it reads as one, otherwise a variable.
	→ KEY: a `$…$` the grammar reads as maths (`=$\frac12$*2`, `note-syntax/formula-maths.ts`) is one `maths`
	  token, and which ones are is never decided here: the spans come from one reading of the text by the grammar
	  (`formulaMathsSpans`), where each `$` is decided with all that came before it. So nothing edits a letter
	  inside maths as a reference, and no reference (`{$A1}*$b`) is taken for maths.
*/

import { columnIndex, maxCols, maxRows } from '../address'
import type { CellError } from '../model'
import { formulaMathsSpans } from '../../variables/note-syntax/notations'
import { variableNameSource } from '../../variables/reference'
import type { ReferencePart, ReferenceText } from './reference-text'

/** What a span of text means, with its position in the text (`start` inclusive, `end` exclusive). */
export type Token = { start: number; end: number; text: string } & (
	| { kind: 'number'; value: number }
	| { kind: 'string'; value: string; closed: boolean }
	| { kind: 'boolean'; value: boolean }
	| { kind: 'error'; code: CellError['error'] }
	| { kind: 'reference'; ref: ReferenceText }
	/** A named range or another bare word. */
	| { kind: 'name'; name: string }
	/** A function name (the `(` after it is a separate token). Upper case. */
	| { kind: 'function'; name: string }
	/** `$name` or `\$name`. */
	| { kind: 'variable'; name: string }
	/** `{{…}}` (`braced`), or `Note:A1:B2` written without braces; `raw` is the text inside. */
	| { kind: 'external'; raw: string; braced: boolean }
	/** A `$…$` or `$$…$$` formula inside the formula (`=$\frac12$*2`): `latex` is what is between the dollar signs. */
	| { kind: 'maths'; latex: string }
	| { kind: 'operator'; op: Operator }
	| { kind: 'punctuation'; char: '(' | ')' | '{' | '}' | ',' | ';' }
	| { kind: 'invalid' }
)

/** The operators formulas use: arithmetic, `&` (join text), `%` (percent) and comparisons. */
export type Operator = '+' | '-' | '*' | '/' | '^' | '&' | '%' | '=' | '<>' | '<' | '>' | '<=' | '>=' | ':'

/** Every error code a formula can write out. */
export const errorCodes: readonly CellError['error'][] = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#ERROR!']

const cellSource = '(\\$?)([A-Za-z]{1,3})(\\$?)([1-9]\\d{0,6})'
const colSource = '(\\$?)([A-Za-z]{1,3})'
const rowSource = '(\\$?)([1-9]\\d{0,6})'

/** The reference shapes, longest first so `A1:B2` wins over `A1`. Each yields its parts in order. */
const referenceShapes: { pattern: RegExp; parts: ('cell' | 'col' | 'row')[] }[] = [
	{ pattern: new RegExp(`${cellSource}:${cellSource}`, 'y'), parts: ['cell', 'cell'] },
	{ pattern: new RegExp(`${cellSource}:${colSource}`, 'y'), parts: ['cell', 'col'] },
	{ pattern: new RegExp(cellSource, 'y'), parts: ['cell'] },
	{ pattern: new RegExp(`${colSource}:${colSource}`, 'y'), parts: ['col', 'col'] },
	{ pattern: new RegExp(`${rowSource}:${rowSource}`, 'y'), parts: ['row', 'row'] }
]

/** A character that would continue a word, so a reference can't end before it. */
const wordContinues = /[\p{L}\p{N}_.!$(]/u

const wordPattern = /[\p{L}_][\p{L}\p{N}_.]*/uy
/** A note's name that may stand before `:A1` without braces (`Budget:A4:A6`): no spaces, no `/`. */
export const plainWordPattern = /^[\p{L}_][\p{L}\p{N}_]*$/u
const variablePattern = new RegExp(`\\\\?\\$(${variableNameSource})`, 'uy')
const numberPattern = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/y
const quotedSheetPattern = /'((?:[^']|'')+)'!/y
const errorPattern = /#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|ERROR!)/iy
const whitespace = /\s/

/**
 * Splits formula text into tokens, from `from` on (the character after a formula's `=`).
 * Whitespace between tokens is skipped; positions are offsets into `text`. Maths is where the grammar reads it
 * (`formulaMathsSpans`; see the header).
 */
export function tokenize(text: string, from = 0): Token[] {
	const tokens: Token[] = []
	const maths = formulaMathsSpans(text, from)
	let i = from
	while (i < text.length) {
		if (whitespace.test(text[i])) {
			i++
			continue
		}
		const span = maths.get(i)
		const token: Token = span ? { start: i, end: span.end, text: text.slice(i, span.end), kind: 'maths', latex: span.latex } : readToken(text, i)
		tokens.push(token)
		i = token.end
	}
	return tokens
}

/** Reads the token starting at `i` (never empty). */
function readToken(text: string, i: number): Token {
	const char = text[i]
	const next = text[i + 1]
	const span = (end: number) => ({ start: i, end, text: text.slice(i, end) })

	if (char === '"') return readString(text, i)

	if (/\d/.test(char) || (char === '.' && /\d/.test(next ?? ''))) {
		const reference = matchReference(text, i)
		if (reference && reference.parts[0].row !== undefined && reference.parts[0].col === undefined) {
			return { ...span(reference.end), kind: 'reference', ref: toReferenceText(reference.parts) }
		}
		numberPattern.lastIndex = i
		const number = numberPattern.exec(text) as RegExpExecArray
		return { ...span(i + number[0].length), kind: 'number', value: Number(number[0]) }
	}

	if (char === '$' || (char === '\\' && next === '$')) {
		const at = char === '\\' ? i + 1 : i
		const reference = matchReference(text, at)
		if (reference) return { ...span(reference.end), kind: 'reference', ref: toReferenceText(reference.parts) }
		variablePattern.lastIndex = i
		const variable = variablePattern.exec(text)
		if (variable) return { ...span(i + variable[0].length), kind: 'variable', name: variable[1] }
		return { ...span(at + 1), kind: 'invalid' }
	}

	if (char === "'") {
		quotedSheetPattern.lastIndex = i
		const quoted = quotedSheetPattern.exec(text)
		if (!quoted) return { ...span(text.length), kind: 'invalid' }
		return sheetReference(text, i, quoted[1].replace(/''/g, "'"), i + quoted[0].length)
	}

	if (char === '{') {
		if (next === '{') {
			const close = text.indexOf('}}', i + 2)
			if (close === -1) return { ...span(text.length), kind: 'invalid' }
			return { ...span(close + 2), kind: 'external', raw: text.slice(i + 2, close), braced: true }
		}
		return { ...span(i + 1), kind: 'punctuation', char: '{' }
	}

	if (char === '#') {
		errorPattern.lastIndex = i
		const error = errorPattern.exec(text)
		if (error) {
			const code = errorCodes.find((c) => c === error[0].toUpperCase()) as CellError['error']
			return { ...span(i + error[0].length), kind: 'error', code }
		}
		return { ...span(i + 1), kind: 'invalid' }
	}

	wordPattern.lastIndex = i
	const word = wordPattern.exec(text)
	if (word) return readWord(text, i, word[0])

	const two = text.slice(i, i + 2)
	if (two === '<=' || two === '>=' || two === '<>') return { ...span(i + 2), kind: 'operator', op: two }
	if ('+-*/^&%=<>:'.includes(char)) return { ...span(i + 1), kind: 'operator', op: char as Operator }
	if ('(),;}'.includes(char)) return { ...span(i + 1), kind: 'punctuation', char: char as '(' | ')' | '}' | ',' | ';' }
	return { ...span(i + 1), kind: 'invalid' }
}

/** A `"…"` string, with `""` standing for one `"`. An unclosed string runs to the end. */
function readString(text: string, i: number): Token {
	let value = ''
	let j = i + 1
	while (j < text.length) {
		if (text[j] === '"') {
			if (text[j + 1] === '"') {
				value += '"'
				j += 2
				continue
			}
			return { start: i, end: j + 1, text: text.slice(i, j + 1), kind: 'string', value, closed: true }
		}
		value += text[j]
		j++
	}
	return { start: i, end: text.length, text: text.slice(i), kind: 'string', value, closed: false }
}

/** A word: a function name, a sheet name before `!`, a reference, TRUE/FALSE, `Note:A1` or a name. */
function readWord(text: string, i: number, word: string): Token {
	const end = i + word.length
	const span = (to: number) => ({ start: i, end: to, text: text.slice(i, to) })

	if (text[end] === '(') return { ...span(end), kind: 'function', name: word.toUpperCase() }
	if (text[end] === '!') return sheetReference(text, i, word, end + 1)

	const reference = matchReference(text, i)
	if (reference) return { ...span(reference.end), kind: 'reference', ref: toReferenceText(reference.parts) }

	const upper = word.toUpperCase()
	if (upper === 'TRUE' || upper === 'FALSE') return { ...span(end), kind: 'boolean', value: upper === 'TRUE' }

	// `Budget:A4:A6` without braces ("One formula language", point 6): a note name without spaces or `/`.
	if (text[end] === ':' && plainWordPattern.test(word)) {
		const target = matchReference(text, end + 1)
		if (target && target.parts[0].col !== undefined && target.parts[0].row !== undefined) {
			return { ...span(target.end), kind: 'external', raw: text.slice(i, target.end), braced: false }
		}
	}

	return { ...span(end), kind: 'name', name: word }
}

/** A reference after a sheet prefix (`Sheet1!` / `'Sheet 2'!`), or `Sheet1!#REF!`, or an invalid token. */
export function sheetReference(text: string, i: number, sheet: string, at: number): Token {
	const reference = matchReference(text, at)
	if (reference) {
		return { start: i, end: reference.end, text: text.slice(i, reference.end), kind: 'reference', ref: { sheet, ...toReferenceText(reference.parts) } }
	}
	errorPattern.lastIndex = at
	const error = errorPattern.exec(text)
	if (error && error[0].toUpperCase() === '#REF!') return { start: i, end: at + 5, text: text.slice(i, at + 5), kind: 'error', code: '#REF!' }
	return { start: i, end: at, text: text.slice(i, at), kind: 'invalid' }
}

/** A matched reference: its parts in order, and where it ends. */
interface ReferenceMatch {
	parts: ReferencePart[]
	end: number
}

/**
 * The reference starting exactly at `i`, if one does: the longest shape that fits, whose numbers
 * are inside the grid, and that isn't followed by more of a word (`A1x`, `LOG10(`).
 */
export function matchReference(text: string, i: number): ReferenceMatch | null {
	for (const shape of referenceShapes) {
		shape.pattern.lastIndex = i
		const m = shape.pattern.exec(text)
		if (!m) continue
		const end = i + m[0].length
		if (end < text.length && wordContinues.test(text[end])) continue
		const parts: ReferencePart[] = []
		let group = 1
		let valid = true
		for (const kind of shape.parts) {
			const part = readPart(kind, m, group)
			group += kind === 'cell' ? 4 : 2
			if (!part) valid = false
			else parts.push(part)
		}
		if (valid) return { parts, end }
	}
	return null
}

/** One reference part from regex groups starting at `group`; null when outside the grid. */
function readPart(kind: 'cell' | 'col' | 'row', m: RegExpExecArray, group: number): ReferencePart | null {
	if (kind === 'row') {
		const row = Number(m[group + 1]) - 1
		return row >= 0 && row < maxRows ? { row, absCol: false, absRow: m[group] === '$' } : null
	}
	const col = columnIndex(m[group + 1])
	if (col === null) return null
	if (kind === 'col') return { col, absCol: m[group] === '$', absRow: false }
	const row = Number(m[group + 3]) - 1
	if (row < 0 || row >= maxRows) return null
	return { col, row, absCol: m[group] === '$', absRow: m[group + 2] === '$' }
}

/** Parts in order → a reference (one part is one cell; two are a range). */
export function toReferenceText(parts: ReferencePart[]): ReferenceText {
	return parts.length === 1 ? { start: parts[0] } : { start: parts[0], end: parts[1] }
}

/** Whether a column index is inside the grid. */
export const validCol = (col: number) => col >= 0 && col < maxCols

/** Whether a row index is inside the grid. */
export const validRow = (row: number) => row >= 0 && row < maxRows

/** The smallest normal float: below it a float carries fewer than 15 significant digits. */
const smallestNormal = 2.2250738585072014e-308

/** The zeros (and point) before a literal's first significant digit. */
const leadingZeros = /^[0.]*/

/**
 * A number node's `text`, for a literal a float can't hold, else nothing: one with more than 15 significant
 * digits (`98765432109876543210`), or one past a float's full precision: beyond its range (`1e400`,
 * `1e-400` or 400 zeros written out, which read as Infinity and 0) or so small the float holds fewer digits
 * (`1.234567e-320`, a subnormal). EXACTLY reads the text and keeps the number written; `0.1` needs none (a normal float with at
 * most 15 significant digits writes back as the decimal written).
 * @param literal - the literal as written, without a sign
 */
export function literalText(literal: string): { text?: string } {
	const exponent = literal.includes('e') || literal.includes('E')
	// Most literals are short and plain, and this runs on every number note maths reads while looking for calculations.
	if (literal.length <= 15 && !exponent) return {}
	// One rule: a normal, finite float with at most 15 significant digits writes back as the decimal written;
	// any other literal keeps its text. (A plain literal of 15 characters or fewer is always such a float.)
	const mantissa = literal.replace(/[eE].*$/, '').replace(leadingZeros, '').replace('.', '')
	const value = Number(literal)
	const subnormal = value !== 0 && Math.abs(value) < smallestNormal
	if (!Number.isFinite(value) || subnormal || (value === 0 && /[1-9]/.test(mantissa))) return { text: literal }
	return mantissa.replace(/0+$/, '').length > 15 ? { text: literal } : {}
}
