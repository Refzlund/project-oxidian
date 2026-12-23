/*
	──────────────────────────────
	        Text functions
	──────────────────────────────
	Numbers given to text functions are read as Sheets writes them without formatting
	(`LEN(1/4)` is 4, from "0.25"). Positions are 1-based, as in Sheets.
*/

import { richToNumber } from '../../../math/coerce'
import { isRich } from '../../../math/value'
import { isCellError, type CellError } from '../../model'
import { hasWildcards, wildcardRegex } from '../criteria'
import { formatWithCode } from '../../number-format'
import { parseLiteral } from '../literal'
import { err, isMatrix, isRange, textToNumber, toBoolean, toMatrix, toNumber, toText, type Scalar, type Value } from '../values'
import { roundTo } from './math'
import { booleanArg, collectValues, failed, lifted, numeric, textArg } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** The longest text TEXTJOIN may produce, as in Sheets. */
const maxTextLength = 50_000

/** The longest text REPT may produce, as in Sheets. */
const maxRepeatLength = 32_000

/**
 * A per-cell text function whose arguments are read as text (`texts`) and whole numbers
 * (`counts`), in that order. Coercion failures come back as errors.
 * @param texts - how many leading arguments are text
 */
function textFunction(name: string, texts: number, fn: (strings: string[], counts: number[]) => Scalar) {
	return lifted((scalars) => {
		const strings: string[] = []
		const counts: number[] = []
		for (let i = 0; i < scalars.length; i++) {
			if (i < texts) {
				const text = toText(scalars[i])
				if (isCellError(text)) return text
				strings.push(text)
			} else {
				const number = toNumber(scalars[i], name, i + 1)
				if (isCellError(number)) return number
				counts.push(Math.trunc(number))
			}
		}
		return fn(strings, counts)
	})
}

/** `#VALUE!` for a count that must not be negative. */
const negative = (name: string, position: number) => err('#VALUE!', `Function ${name} parameter ${position} value is negative. It should be positive or zero.`)

/** Joins values as text; the first error wins. */
function joinTexts(values: Scalar[], separator: string): string | CellError {
	const parts: string[] = []
	for (const value of values) {
		const text = toText(value)
		if (isCellError(text)) return text
		parts.push(text)
	}
	return parts.join(separator)
}

/** SEARCH's match: case-insensitive, with wildcards. Returns the 0-based index or -1. */
function searchIndex(needle: string, haystack: string, from: number): number {
	if (!hasWildcards(needle)) return haystack.toLowerCase().indexOf(needle.toLowerCase(), from)
	const anchored = wildcardRegex(needle)
	const regex = new RegExp(anchored.source.slice(1, -1), 'i')
	const match = regex.exec(haystack.slice(from))
	return match ? from + match.index : -1
}

/** FIND / SEARCH: the 1-based position of `needle` in `haystack` from `start`. */
function finder(name: 'FIND' | 'SEARCH') {
	return textFunction(name, 2, ([needle, haystack], [start = 1]) => {
		if (start < 1 || start > haystack.length + 1) {
			return err('#VALUE!', `Function ${name} parameter 3 value is ${start}. It should be between 1 and ${haystack.length + 1}.`)
		}
		const index = name === 'FIND' ? haystack.indexOf(needle, start - 1) : searchIndex(needle, haystack, start - 1)
		return index === -1 ? err('#VALUE!', `${name} could not find '${needle}' in '${haystack}'.`) : index + 1
	})
}

/** SPLIT: one row of pieces; pieces that read as numbers (or dates) become numbers, as in Sheets. */
function split(args: Value[]): Value {
	const text = textArg(args, 0)
	const delimiter = textArg(args, 1)
	if (failed(text)) return text
	if (failed(delimiter)) return delimiter
	const byEach = booleanArg(args, 2, true, 'SPLIT')
	const removeEmpty = booleanArg(args, 3, true, 'SPLIT')
	if (failed(byEach)) return byEach
	if (failed(removeEmpty)) return removeEmpty
	if (delimiter === '') return err('#VALUE!', 'Function SPLIT parameter 2 value should be non-empty.')
	if (text === '') return err('#VALUE!', 'Function SPLIT parameter 1 value should be non-empty.')

	let pieces: string[]
	if (byEach) {
		const separators = new Set(delimiter)
		pieces = ['']
		for (const char of text) {
			if (separators.has(char)) pieces.push('')
			else pieces[pieces.length - 1] += char
		}
	} else pieces = text.split(delimiter)
	if (removeEmpty) pieces = pieces.filter((piece) => piece !== '')
	if (pieces.length === 0) return err('#VALUE!', 'SPLIT produced no values.')
	return [
		pieces.map((piece) => {
			const value = parseLiteral(piece).value
			return typeof value === 'number' && !piece.startsWith("'") ? value : piece
		})
	]
}

/**
 * TEXT: a value formatted with an Excel format code (`format-code.ts`, the same reading as a cell's custom
 * format, in English marks). Text that reads as a number is formatted as one; other text goes through the
 * code's text section, or comes back unchanged. A code that can't be read is #VALUE!.
 */
const text = lifted(([value, pattern]) => {
	if (isCellError(value)) return value
	const format = toText(pattern)
	if (isCellError(format)) return format
	let number: number | null = null
	if (typeof value === 'number') number = value
	else if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
	else if (value === null) number = 0
	else if (isRich(value)) {
		// The number a rich value stands for (an exact fraction's float, a date's serial), else its #VALUE!.
		const read = richToNumber(value, 'TEXT', 1)
		if (isCellError(read)) return read
		number = read
	} else number = textToNumber(value)
	return formatWithCode(number ?? String(value), format)
})

/** CHAR: the character with a Unicode code point (cut to a whole number). */
function char(value: number): Scalar {
	const code = Math.trunc(value)
	const valid = code >= 1 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
	return valid ? String.fromCodePoint(code) : err('#VALUE!', `Function CHAR parameter 1 value ${code} is out of range.`)
}

/** FIXED: a number rounded to `places` decimals as text, with thousands separators unless `noCommas`. */
const fixed = lifted(([value, places, noCommas]) => {
	const number = toNumber(value, 'FIXED', 1)
	if (isCellError(number)) return number
	const decimals = places === undefined ? 2 : toNumber(places, 'FIXED', 2)
	if (isCellError(decimals)) return decimals
	const plain = noCommas === undefined ? false : toBoolean(noCommas, 'FIXED', 3)
	if (isCellError(plain)) return plain
	// (`toFixed` takes no more.)
	if (decimals >= 101) return err('#VALUE!', `Function FIXED parameter 2 value ${Math.trunc(decimals)} is out of range.`)
	const rounded = roundTo(number, decimals, 'nearest')
	const [whole, fraction] = Math.abs(rounded).toFixed(Math.max(0, Math.trunc(decimals))).split('.')
	const grouped = plain ? whole : whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
	return `${rounded < 0 ? '-' : ''}${grouped}${fraction === undefined ? '' : `.${fraction}`}`
})

/** JOIN: the values of each argument (blanks included) joined with a delimiter; each array must be one row or column. */
function join(args: Value[]): Value {
	const delimiter = textArg(args, 0)
	if (failed(delimiter)) return delimiter
	const values: Scalar[] = []
	for (const arg of args.slice(1)) {
		if (isRange(arg) || isMatrix(arg)) {
			const matrix = toMatrix(arg)
			if (matrix.length > 1 && matrix[0].length > 1) return err('#VALUE!', 'JOIN range must be a single row or a single column.')
			values.push(...collectValues([arg]))
		} else values.push(arg)
	}
	return joinTexts(values, delimiter)
}

/** The text functions. */
export const textFunctions: FunctionDefinition[] = [
	define('Text', 'CONCAT(value1, value2)', 'Joins two values as text (the same as `&`).', textFunction('CONCAT', 2, ([a, b]) => a + b)),
	define('Text', 'CONCATENATE(string1, [string2, …])', 'Joins values and ranges as text, cell by cell.', (args) => joinTexts(collectValues(args), '')),
	define('Text', 'TEXTJOIN(delimiter, ignore_empty, text1, [text2, …])', 'Joins values and ranges as text with a delimiter, optionally skipping empty ones.', (args) => {
		const delimiter = textArg(args, 0)
		if (failed(delimiter)) return delimiter
		const ignoreEmpty = booleanArg(args, 1, true, 'TEXTJOIN')
		if (failed(ignoreEmpty)) return ignoreEmpty
		const values = collectValues(args.slice(2)).filter((value) => !ignoreEmpty || (value !== null && value !== ''))
		const joined = joinTexts(values, delimiter)
		if (typeof joined === 'string' && joined.length > maxTextLength) return err('#VALUE!', `Text result of TEXTJOIN is longer than the limit of ${maxTextLength} characters.`)
		return joined
	}),
	define('Text', 'LEFT(string, [number_of_characters])', 'Returns the first characters of a string (1 when left out).', textFunction('LEFT', 1, ([s], [n = 1]) => (n < 0 ? negative('LEFT', 2) : s.slice(0, n)))),
	define('Text', 'RIGHT(string, [number_of_characters])', 'Returns the last characters of a string (1 when left out).', textFunction('RIGHT', 1, ([s], [n = 1]) => (n < 0 ? negative('RIGHT', 2) : n === 0 ? '' : s.slice(-n)))),
	define('Text', 'MID(string, starting_at, extract_length)', 'Returns part of a string, from a 1-based position.', textFunction('MID', 1, ([s], [start, length]) => {
		if (start < 1) return err('#VALUE!', `Function MID parameter 2 value is ${start}. It should be greater than or equal to 1.`)
		if (length < 0) return negative('MID', 3)
		return s.slice(start - 1, start - 1 + length)
	})),
	define('Text', 'LEN(text)', 'Returns the length of a string.', textFunction('LEN', 1, ([s]) => s.length)),
	define('Text', 'LOWER(text)', 'Converts text to lower case.', textFunction('LOWER', 1, ([s]) => s.toLowerCase())),
	define('Text', 'UPPER(text)', 'Converts text to upper case.', textFunction('UPPER', 1, ([s]) => s.toUpperCase())),
	define('Text', 'PROPER(text_to_capitalize)', 'Capitalizes the first letter of each word and lowers the rest.', textFunction('PROPER', 1, ([s]) =>
		s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_match, before: string, letter: string) => before + letter.toUpperCase())
	)),
	define('Text', 'TRIM(text)', 'Removes spaces at the start and end, and repeated spaces inside.', textFunction('TRIM', 1, ([s]) => s.replace(/ {2,}/g, ' ').replace(/^ | $/g, ''))),
	define('Text', 'SUBSTITUTE(text_to_search, search_for, replace_with, [occurrence_number])', 'Replaces text with new text, everywhere or only at one occurrence.', textFunction('SUBSTITUTE', 3, ([s, search, replacement], [occurrence]) => {
		if (search === '') return s
		if (occurrence === undefined) return s.split(search).join(replacement)
		if (occurrence < 1) return err('#VALUE!', `Function SUBSTITUTE parameter 4 value is ${occurrence}. It should be greater than or equal to 1.`)
		let at = -1
		for (let seen = 0; seen < occurrence; seen++) {
			at = s.indexOf(search, at + 1)
			if (at === -1) return s
		}
		return s.slice(0, at) + replacement + s.slice(at + search.length)
	})),
	define('Text', 'REPLACE(text, position, length, new_text)', 'Replaces part of a string, from a 1-based position, with new text.', lifted((scalars) => {
		const [source, position, length, replacement] = scalars
		const s = toText(source)
		const r = toText(replacement)
		const p = toNumber(position, 'REPLACE', 2)
		const n = toNumber(length, 'REPLACE', 3)
		if (isCellError(s)) return s
		if (isCellError(p)) return p
		if (isCellError(n)) return n
		if (isCellError(r)) return r
		if (Math.trunc(p) < 1) return err('#VALUE!', `Function REPLACE parameter 2 value is ${p}. It should be greater than or equal to 1.`)
		if (n < 0) return negative('REPLACE', 3)
		const at = Math.trunc(p) - 1
		return s.slice(0, at) + r + s.slice(at + Math.trunc(n))
	})),
	define('Text', 'FIND(search_for, text_to_search, [starting_at])', 'Returns the position of text within a string, case-sensitive.', finder('FIND')),
	define('Text', 'SEARCH(search_for, text_to_search, [starting_at])', 'Returns the position of text within a string, ignoring case and allowing * and ? wildcards.', finder('SEARCH')),
	define('Text', 'TEXT(number, format)', 'Converts a number to text with a format pattern such as "0.00", "#,##0" or "yyyy-mm-dd" (for today’s date, TODAY("DD-MM-YYYY") does it too).', text),
	define('Text', 'VALUE(text)', 'Converts text that reads as a number, percent, date or time to a number.', lifted(([value]) => {
		if (isCellError(value) || typeof value === 'number') return value
		if (value === null) return 0
		if (isRich(value)) return toNumber(value, 'VALUE', 1)
		const number = typeof value === 'string' ? textToNumber(value) : null
		return number === null ? err('#VALUE!', `VALUE parameter '${toText(value)}' cannot be parsed to number.`) : number
	})),
	define('Text', 'REPT(text_to_repeat, number_of_repetitions)', 'Returns text repeated a number of times.', textFunction('REPT', 1, ([s], [times]) => {
		if (times < 0) return negative('REPT', 2)
		if (s.length * times > maxRepeatLength) return err('#VALUE!', `Text result of REPT is longer than the limit of ${maxRepeatLength} characters.`)
		return s.repeat(times)
	})),
	define('Text', 'SPLIT(text, delimiter, [split_by_each], [remove_empty_text])', 'Splits text into a row of cells at each delimiter character (or the whole delimiter).', split),
	define('Text', 'CHAR(table_number)', 'Returns the character with a Unicode code point.', numeric('CHAR', char)),
	define('Text', 'CODE(string)', 'Returns the Unicode code point of the first character of a string.', textFunction('CODE', 1, ([s]) =>
		s === '' ? err('#VALUE!', 'Function CODE parameter 1 value should be non-empty.') : (s.codePointAt(0) as number)
	)),
	define('Text', 'EXACT(string1, string2)', 'Returns TRUE when two strings are identical, case included.', textFunction('EXACT', 2, ([a, b]) => a === b)),
	define('Text', 'FIXED(number, [number_of_places], [suppress_separator])', 'Returns a number rounded to a number of decimals as text, with thousands separators.', fixed),
	define('Text', 'JOIN(delimiter, value_or_array1, [value_or_array2, …])', 'Joins values and one-dimensional arrays as text with a delimiter, empty values included.', join),
	define('Text', 'T(value)', 'Returns a value when it is text, and empty text otherwise.', lifted(([value]) => (typeof value === 'string' || isCellError(value) ? value : '')))
]
