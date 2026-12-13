/*
	──────────────────────────────
	     Note maths: units
	──────────────────────────────
	Quantities and conversions ([[Unit conversions]]): a unit straight after a number (`5 km`, `30°`,
	`9.81 m/s^2`, `2 cups`), a currency before its amount (`$5`, `€20`, `USD 5`), and `in` or `to` with
	a unit after any value (`5 km in mi`, `$d to m/s`). The unit table and arithmetic are `math/units/`.
	A `convert` node whose target is a time zone rather than a unit (`15:00 CET in PST`) is `times.ts`'s,
	worked out here too, since one node type has one evaluator.

	Precedence: a unit binds to its number tighter than anything (`2 * 3 m` is 2 times 3 m), and `in`/`to`
	looser than anything (`2 km + 300 m in mi` converts the sum), at 3, below the comparisons.

	→ KEY: `in` is the conversion keyword. It is the inch only straight after a number when no unit follows
	  it (`3 in =`, `3 in in cm =`); `5 in mi` converts. Neither word is ever read inside a longer word or a
	  `$variable` (`$width`, `begin`, `into`): a token starts only where the one before it ended, and a unit's
	  name is read whole.
	→ KEY: a fraction written with no spaces straight before a unit is one number (`1/2 cup` is half a
	  cup, not 1 divided by 2 cups), as recipes write it.
	→ NOTE: only a number takes a unit: `(2 + 3) km` and `$x km` are not maths; write `$x * 1 km`.
	→ KEY: a unit written with no space after its number must be a symbol of two characters or more
	  (`5km`, `2GB`) or a sign (`30°`, `20€`), and not `st`, `pt` or `in`: `1st`, `4K`, `2B`, `12pt` are words,
	  and assignments of them stay text (`gluedWords`).
	→ NOTE: a node keeps its unit as written (`kilometres`, `KB`), so the hover can say how it was read;
	  its value is in the canonical unit (`km`, `kB`).
	→ GOTCHA: new notation widens which prose counts as a calculation (Math Q10). A lone quantity is not a
	  calculation (`expression.ts` `isCalculation`), so "I ran 5 km =" asks for nothing, as before.
*/

import { exactToNumber } from '../../math/kinds/exact'
import { convertAmount } from '../../math/units/convert'
import { currencyCodes, symbolsBefore } from '../../math/units/currency-units'
import { zoneNamed } from '../../math/units/time-zones'
import { isUnitProblem, parseUnit, readUnitAt, type UnitReading } from '../../math/units/unit'
import { isRich, quantity } from '../../math/value'
import type { Node } from '../../sheets/engine/parse'
import { isCellError } from '../../sheets/model'
import type { Result } from '../expression'
import type { NodeEvaluator, Notation, NotationNode } from './grammar'
import { writtenFractionAt } from './fractions'
import { inZoneResult } from './times'
import type { Token, TokenReader } from './tokens'

/** Whether a token list ends with a number or a set fraction (`2¾ cups`), so a unit may follow it. */
const afterNumber = (before: readonly Token[]): boolean => {
	const kind = before[before.length - 1]?.kind
	return kind === 'number' || kind === 'fraction'
}

/** Spaces and tabs from `at`, and where they end. */
function skipSpaces(text: string, at: number): number {
	let end = at
	while (text[end] === ' ' || text[end] === '\t') end++
	return end
}

/** The unit straight after a number: `km`, `m/s^2`, `°C`; the inch `in` only when no unit follows it. */
const unitReader: TokenReader = {
	order: 210,
	read({ text }, at, before) {
		if (!afterNumber(before)) return null
		const glued = before[before.length - 1].end === at
		const read = readUnitAt(text, at)
		if (!read) return null
		if (read.written === 'in' && keywordFollows(text, read.end)) return null
		if (glued && !readsGlued(read.written, read.reading)) return null
		return { kind: 'unit', unit: read.written, start: at, end: read.end }
	}
}

/**
 * Unit names that aren't read straight after a number with no space, because text writes them so for
 * other things: `1st`, `12pt` (a font size), and `3in`, which is one letter from the imaginary `3i`.
 */
const gluedWords: ReadonlySet<string> = new Set(['st', 'pt', 'in'])

/** The prefixes a unit glued to its number may have: the everyday ones (`5km`, `2GB`, `10ms`, `4KiB`), not `3ds` or `2fA`. */
const gluedPrefixes: ReadonlySet<string> = new Set(['k', 'M', 'G', 'T', 'P', 'm', 'c', 'µ', 'n', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi'])

/**
 * Whether a unit written straight after its number, with no space, is read as one. Notes written before units
 * existed hold such text (`1st`, `4K`, `2B`, `2FA`, `6ft2`), and what it meant must not change (Math Q10), so
 * only an unmistakable unit is: two characters or more (`5km`, not `4K`; `30°` and `20€` are signs, not
 * letters), no power written as a bare digit (`6ft2`), an everyday prefix (`2FA` would be femtoamperes), and
 * none of `gluedWords`.
 */
function readsGlued(written: string, reading: UnitReading): boolean {
	if (/^\p{L}$/u.test(written) || gluedWords.has(written) || /\d$/.test(written)) return false
	return isUnitProblem(reading) || reading.parts.every(({ named }) => named.prefix === null || gluedPrefixes.has(named.prefix.symbol))
}

/** Whether `in` ending at `end` is the keyword: a space, then a unit other than `in` itself (`3 in in cm`). */
function keywordFollows(text: string, end: number): boolean {
	const next = skipSpaces(text, end)
	if (next === end) return false
	const target = readUnitAt(text, next)
	return target !== null && target.written !== 'in'
}

/** `in` or `to`, at least one space, then a unit: what a value is converted to. */
const convertReader: TokenReader = {
	order: 220,
	read({ text }, at, before) {
		if (before.length === 0) return null
		const word = text.slice(at, at + 2)
		if (word !== 'in' && word !== 'to') return null
		const unitAt = skipSpaces(text, at + 2)
		if (unitAt === at + 2) return null
		const read = readUnitAt(text, unitAt)
		if (!read) return null
		return { kind: 'convert', unit: read.written, start: at, end: read.end }
	}
}

/** A currency before its amount: `$5`, `R$ 10`, `€20`, `USD 5`, `kr 100` (a digit must follow). */
const currencyReader: TokenReader = {
	order: 190,
	read({ text }, at) {
		const escaped = text[at] === '\\' && text[at + 1] === '$' ? 1 : 0
		const from = at + escaped
		const symbol = symbolsBefore.find(([written]) => text.startsWith(written, from))
		const code = symbol ? null : codeAt(text, from)
		const written = symbol?.[0] ?? code?.written
		if (!written) return null
		const amountAt = skipSpaces(text, from + written.length)
		if (!/[\d.]/.test(text[amountAt] ?? '') || !/\d/.test(text[amountAt] === '.' ? text[amountAt + 1] : text[amountAt])) return null
		return { kind: 'currency', unit: symbol?.[1] ?? (code as { code: string }).code, start: at, end: from + written.length }
	}
}

/** A currency code (`USD`) or `kr` at `at`, as a whole word. */
function codeAt(text: string, at: number): { written: string; code: string } | null {
	const word = /[\p{L}]+\.?/uy
	word.lastIndex = at
	const match = word.exec(text)?.[0]
	if (!match) return null
	if (match === 'kr' || match === 'kr.') return { written: match, code: 'DKK' }
	const bare = match.replace(/\.$/, '')
	return (currencyCodes as readonly string[]).includes(bare) ? { written: bare, code: bare } : null
}

/** `1/2` with no spaces, straight before a unit (`1/2 cup`): one number, so the unit takes the whole fraction. */
const fractionReader: TokenReader = {
	order: 195,
	read({ text }, at) {
		const fraction = /(\d+)\/(\d+)(?![\d.eE])/y
		fraction.lastIndex = at
		const match = fraction.exec(text)
		if (!match || Number(match[2]) === 0) return null
		const after = skipSpaces(text, fraction.lastIndex)
		const unit = readUnitAt(text, after)
		// A unit must follow (a space between is fine), and not `in` taken as the keyword.
		if (!unit || (unit.written === 'in' && keywordFollows(text, unit.end))) return null
		return { kind: 'number', value: Number(match[1]) / Number(match[2]), start: at, end: fraction.lastIndex }
	}
}

/** The error result for a value that `in`/`to` can't convert, or a unit that can't be read. */
const failed = (error: string): Result => ({ error })

/** `5 km`: the number before a unit, as a quantity in it. */
const unitEvaluator: NodeEvaluator = {
	type: 'unit',
	value(operand, node) {
		const unit = parseUnit(unitText(node))
		if (!unit) return failed(`${unitText(node)} is not a unit`)
		if (isUnitProblem(unit)) return failed(unit.problem)
		// Inside EXACTLY the number is exact (`exactly.ts` `exactLiterals`); a quantity's amount is a float.
		const amount = isRich(operand) && operand.kind === 'exact' ? exactToNumber(operand) : operand
		if (typeof amount !== 'number') return failed(`Only a number takes a unit: write ${unitText(node)} after a number`)
		if (unit.parts.length === 0) return { value: amount }
		return { value: quantity(amount, unit.text) }
	}
}

/** `… in mi`: a quantity (or each one in a list) converted to the unit; `… in PST`, a time to a zone (`times.ts`). */
const convertEvaluator: NodeEvaluator = {
	type: 'convert',
	value(operand, node) {
		const unit = parseUnit(unitText(node))
		const zone = unit ? null : zoneNamed(unitText(node))
		if (zone) return inZoneResult(operand, zone, Date.now())
		if (!unit) return failed(`${unitText(node)} is not a unit`)
		if (isUnitProblem(unit)) return failed(unit.problem)
		return converted(operand, unit.text)
	}
}

/** A value converted to a unit's text: a quantity, or each element of a list or array. */
function converted(value: unknown, unit: string): Result {
	if (Array.isArray(value)) {
		const items: unknown[] = []
		for (const item of value) {
			const result = converted(item, unit)
			if ('error' in result) return result
			items.push(result.value)
		}
		return { value: items }
	}
	if (!isRich(value) || value.kind !== 'quantity') {
		const shown = typeof value === 'number' ? String(value) : 'This value'
		return failed(`${shown} has no unit to convert from: write one after the number, as in 5 km in ${unit}`)
	}
	const from = parseUnit(value.unit)
	const to = parseUnit(unit)
	if (!from || isUnitProblem(from)) return failed(`${value.unit} is not a unit Oxidian knows`)
	if (!to || isUnitProblem(to)) return failed(`${unit} is not a unit`)
	const amount = convertAmount(value.value, from, to)
	if (isCellError(amount)) return failed(amount.message ?? amount.error)
	return { value: quantity(amount, to.text) }
}

/** A unit or convert node's unit text. */
const unitText = (node: NotationNode): string => (node.type === 'unit' || node.type === 'convert' ? node.unit : '')

/** Quantities, conversions and currencies. */
export const units: Notation = {
	name: 'units',
	readers: [currencyReader, fractionReader, unitReader, convertReader],
	prefix: [
		{
			symbol: 'currency',
			parse(token, parser) {
				if (token.kind !== 'currency') return null
				const amount = parser.take('number')
				if (!amount || amount.kind !== 'number') return null
				const operand: Node = { type: 'number', value: amount.value, start: amount.start, end: amount.end }
				return { type: 'unit', operand, unit: token.unit, start: token.start, end: amount.end }
			}
		}
	],
	infix: [
		{
			symbol: 'unit',
			power: 45,
			parse(left, token, parser) {
				// (A set fraction is one number, though its tree is a division: `2¾ cups`, `fractions.ts`. Bracketed, it
				// isn't, as `(2) cups` is no maths.)
				const number = left.type === 'number' || writtenFractionAt(parser.source(0, left.end), left.start)?.end === left.end
				if (!number || token.kind !== 'unit') return null
				return { type: 'unit', operand: left, unit: token.unit, start: left.start, end: token.end }
			}
		},
		{
			symbol: 'convert',
			power: 3,
			parse(left, token) {
				if (token.kind !== 'convert') return null
				return { type: 'convert', operand: left, unit: token.unit, start: left.start, end: token.end }
			}
		}
	],
	evaluators: [unitEvaluator, convertEvaluator]
}
