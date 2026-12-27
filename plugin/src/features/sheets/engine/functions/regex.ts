/*
	──────────────────────────────
	  Regular expression functions
	──────────────────────────────
	REGEXMATCH, REGEXEXTRACT and REGEXREPLACE. Sheets uses RE2 syntax; patterns run here as
	JavaScript regular expressions after translating what RE2 writes differently (leading inline
	flags like `(?i)`, `(?P<name>…)`, `\A`, `\z`).

	→ GOTCHA: like Sheets, the text argument must be text: a number is `#VALUE!`
	  (`REGEXMATCH(123, "2")`), wrap it in TO_TEXT or `&""`. Blank reads as "".
	→ NOTE: JavaScript accepts some patterns RE2 rejects (lookarounds, backreferences); those work
	  here where Sheets gives `#REF!`.
*/

import { plainNumber } from '../../../math/coerce'
import { isRich } from '../../../math/value'
import { isCellError, type CellError } from '../../model'
import { nestedTooDeep } from '../pattern-depth'
import { err, isMulti, mapScalars, numberToText, toScalar, toText, type Scalar, type Value } from '../values'
import { define, type FunctionDefinition } from './definition'

/** RE2 inline flags JavaScript knows as regex flags. */
const flagLetters = new Set(['i', 'm', 's'])

/**
 * An RE2 pattern as a JavaScript regular expression, or `#REF!` when it isn't valid.
 * @param position - the pattern's 1-based parameter position, for the message
 */
function compile(pattern: string, name: string, position: number, global = false): RegExp | CellError {
	let source = pattern
	let flags = global ? 'g' : ''
	// Leading `(?i)`, `(?ims)`: flags for the whole pattern.
	for (let leading = /^\(\?([a-zA-Z]+)\)/.exec(source); leading; leading = /^\(\?([a-zA-Z]+)\)/.exec(source)) {
		const letters = [...leading[1]]
		if (!letters.every((letter) => flagLetters.has(letter))) break
		for (const letter of letters) if (!flags.includes(letter)) flags += letter
		source = source.slice(leading[0].length)
	}
	source = source.replace(/\(\?P</g, '(?<').replace(/\\A/g, '^').replace(/\\z/g, '(?![\\s\\S])')
	const unreadable = err('#REF!', `Function ${name} parameter ${position} value "${pattern}" is not a valid regular expression.`)
	if (nestedTooDeep(source)) return unreadable
	for (const unicode of [true, false]) {
		try {
			return new RegExp(source, unicode ? `${flags}u` : flags)
		} catch {
			// Unicode mode rejects escapes RE2 allows (`\-` outside a class); try without it.
		}
	}
	return unreadable
}

/**
 * An argument that must be text: numbers and booleans are `#VALUE!`, as in Sheets, and so is a rich value that
 * is a number (an exact fraction, a date, a quantity); blank is "".
 */
function textOnly(value: Scalar, name: string, position: number): string | CellError {
	const number = typeof value === 'number' || (isRich(value) && plainNumber(value) !== null)
	if (number || typeof value === 'boolean') {
		const shown = typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : typeof value === 'number' ? numberToText(value) : toText(value)
		return err('#VALUE!', `Function ${name} parameter ${position} expects text values. But '${shown}' is a ${number ? 'number' : 'boolean'} and cannot be coerced to a text.`)
	}
	return toText(value)
}

/** Reads the text (strictly) and pattern of a REGEX function, or the first error. */
function readArguments(scalars: Scalar[], name: string, global = false): { text: string; regex: RegExp; rest: string[] } | CellError {
	const text = textOnly(scalars[0], name, 1)
	if (isCellError(text)) return text
	const pattern = textOnly(scalars[1], name, 2)
	if (isCellError(pattern)) return pattern
	const rest: string[] = []
	for (let i = 2; i < scalars.length; i++) {
		const extra = textOnly(scalars[i], name, i + 1)
		if (isCellError(extra)) return extra
		rest.push(extra)
	}
	const regex = compile(pattern, name, 2, global)
	return isCellError(regex) ? regex : { text, regex, rest }
}

/** REGEXEXTRACT's match: the whole match, or its capture groups (an unmatched group is ""). */
function extract(scalars: Scalar[]): string[] | CellError {
	const read = readArguments(scalars, 'REGEXEXTRACT')
	if (isCellError(read)) return read
	const match = read.regex.exec(read.text)
	if (!match) return err('#N/A', `Function REGEXEXTRACT parameter 2 value "${toText(scalars[1])}" does not match text of Function REGEXEXTRACT parameter 1 value "${read.text}".`)
	return match.length === 1 ? [match[0]] : match.slice(1).map((group) => group ?? '')
}

/** REGEXEXTRACT: several capture groups give a row; given arrays, each cell gets its first group. */
function regexExtract(args: Value[]): Value {
	if (!args.some(isMulti)) {
		const groups = extract(args.map(toScalar))
		if (isCellError(groups)) return groups
		return groups.length === 1 ? groups[0] : [groups]
	}
	return mapScalars(args, (scalars) => {
		const groups = extract(scalars)
		return isCellError(groups) ? groups : groups[0]
	})
}

/** The regular expression functions. */
export const regexFunctions: FunctionDefinition[] = [
	define('Text', 'REGEXMATCH(text, regular_expression)', 'Returns TRUE when a piece of text matches a regular expression.', (args) =>
		mapScalars(args, (scalars) => {
			const read = readArguments(scalars, 'REGEXMATCH')
			return isCellError(read) ? read : read.regex.test(read.text)
		})
	),
	define('Text', 'REGEXEXTRACT(text, regular_expression)', 'Returns the first part of a text that matches a regular expression (its capture groups, when it has some).', regexExtract),
	define('Text', 'REGEXREPLACE(text, regular_expression, replacement)', 'Replaces every part of a text that matches a regular expression; $1 in the replacement is the first capture group.', (args) =>
		mapScalars(args, (scalars) => {
			const read = readArguments(scalars, 'REGEXREPLACE', true)
			return isCellError(read) ? read : read.text.replace(read.regex, read.rest[0])
		})
	)
]
