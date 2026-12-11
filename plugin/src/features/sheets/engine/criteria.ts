/*
	──────────────────────────────
	   Criteria and wildcards
	──────────────────────────────
	The tests behind SUMIF, COUNTIFS and friends (`">5"`, `"<>"`, `"a*"`, `5`, `TRUE`), and the
	`*` / `?` / `~` wildcards they share with MATCH, VLOOKUP, XLOOKUP and SEARCH.

	→ NOTE: text matching ignores case, as in Sheets. A criterion's value is read like typed input,
	  so `">2026-01-01"` and `">"&DATE(2026,1,1)` both compare dates.
*/

import { equalValues } from '../../math/compare'
import { isRich } from '../../math/value'
import { isCellError } from '../model'
import { parseLiteral } from './literal'
import { compareText, rangeNumber, type Scalar } from './values'

/** A wildcard pattern (`*` any text, `?` one character, `~` escapes them) as a whole-text, case-insensitive regex. */
export function wildcardRegex(pattern: string): RegExp {
	let source = ''
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i]
		if (char === '~' && i + 1 < pattern.length && '*?~'.includes(pattern[i + 1])) {
			source += escapeRegex(pattern[++i])
		} else if (char === '*') source += '[\\s\\S]*'
		else if (char === '?') source += '[\\s\\S]'
		else source += escapeRegex(char)
	}
	return new RegExp(`^${source}$`, 'i')
}

/** Whether a pattern uses wildcards (`*` or `?`, or `~` escaping one of them). */
export const hasWildcards = (pattern: string) => /[*?~]/.test(pattern)

/** A literal string escaped for use inside a regex. */
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One comparison a criterion makes. */
type Comparison = '=' | '<>' | '<' | '>' | '<=' | '>='

const criterionPattern = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/

/**
 * A criterion as a test on values. Numbers and booleans match equal values; text criteria may
 * start with a comparison (`">5"`, `"<>done"`, `"<=2026-01-01"`) and use wildcards when they
 * test equality. `""` matches blank cells and empty text, `"="` only blank cells, `"<>"` anything
 * not blank.
 */
export function criterionTest(criterion: Scalar): (value: Scalar) => boolean {
	if (isCellError(criterion)) return (value) => isCellError(value) && value.error === criterion.error
	// (A rich value in the range counts as its number, so `COUNTIF(A1:A9, 0.5)` finds an exact 1/2.)
	if (typeof criterion === 'number') return (value) => rangeNumber(value) === criterion
	if (typeof criterion === 'boolean') return (value) => value === criterion
	if (criterion === null) return (value) => value === null || value === ''
	// A rich criterion (`COUNTIF(A1:A9, $third)`) matches the values `=` calls equal to it; never a blank.
	if (isRich(criterion)) return (value) => value !== null && !isCellError(value) && equalValues(value, criterion) === true

	const [, written, rest] = criterionPattern.exec(criterion) as RegExpExecArray
	const op = (written ?? '=') as Comparison

	if (rest === '') {
		if (written === undefined) return (value) => value === null || value === ''
		if (op === '=') return (value) => value === null
		if (op === '<>') return (value) => value !== null
		return () => false
	}

	const literal = parseLiteral(rest).value
	if (typeof literal === 'boolean') {
		if (op === '=') return (value) => value === literal
		if (op === '<>') return (value) => value !== literal
		return () => false
	}
	if (typeof literal === 'number') {
		const equal = (value: Scalar) => rangeNumber(value) === literal || (typeof value === 'string' && compareText(value.trim(), rest.trim()) === 0)
		if (op === '=') return equal
		if (op === '<>') return (value) => !equal(value)
		return (value) => {
			const number = rangeNumber(value)
			return number !== null && compareNumbers(number, literal, op)
		}
	}

	if (op === '=' || op === '<>') {
		const matches = hasWildcards(rest)
			? ((regex) => (text: string) => regex.test(text))(wildcardRegex(rest))
			: (text: string) => compareText(text, rest) === 0
		const equal = (value: Scalar) => typeof value === 'string' && matches(value)
		return op === '=' ? equal : (value) => !equal(value)
	}
	return (value) => typeof value === 'string' && compareNumbers(compareText(value, rest), 0, op)
}

/** `a op b` for an ordering comparison. */
function compareNumbers(a: number, b: number, op: Comparison): boolean {
	switch (op) {
		case '<':
			return a < b
		case '>':
			return a > b
		case '<=':
			return a <= b
		case '>=':
			return a >= b
		case '=':
			return a === b
		case '<>':
			return a !== b
	}
}
