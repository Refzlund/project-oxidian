/*
	──────────────────────────────
	   Inside EXACTLY against outside
	──────────────────────────────
	EXACTLY makes every literal exact, so every function can meet exact values it never met before. This
	runs the same formula with and without EXACTLY around it and requires the same answer as a number:
	exactly where exact arithmetic gives the true answer (0.1 + 0.2), and within 1e-9 elsewhere.

	The corpus: every Google Sheets function in the registry called with argument tuples drawn from a fixed
	pool (seeded), every `=` formula written in a test file, and every note calculation in one.

	→ KEY: the differences allowed are the design's own: an exact value is read as text as its exact text
	  (`1/3`, design §1.4), so a text answer, and any answer of `&` or a Text function (LEN, FIND…), may
	  differ; an answer that overflows as a float (`#NUM!`) may be an exact one past a float's range; and a
	  number-theory function (ISPRIME…) that refuses a decimal past 2^53 (`#NUM!`: its digits are lost) may
	  answer inside, where the number is exact; so may a calculation where a function's float overflowed
	  (`not a finite number`): `SUMOF(1/FACT($k), $k, 0, 200)` has no answer, and inside it is e, its terms
	  past FACT(170) exact. A calculation that reads an error (ERROR.TYPE, ISERROR,
	  IFERROR…) may differ too, as that overflow is an error outside and a number inside:
	  `ERROR.TYPE(2^1024)` is 6 outside and `#N/A` inside. Errors compare by code and complex answers by
	  their parts.
	→ NOTE: the comparator is checked against a pair that does differ first, so it can't only ever pass.
*/

import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { evaluate as evaluateNode, parseStrict, isCalculation, type Resolver } from '../../variables/expression'
import { evaluate, type EvalContext } from '../../sheets/engine/evaluate'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { childNodes, parseFormula, type Node } from '../../sheets/engine/parse'
import { err, isRange } from '../../sheets/engine/values'
import { isCellError } from '../../sheets/model'
import { exactToNumber } from '../kinds/exact'
import { numberTheoryNames } from './number-theory'
import { isRich } from '../value'
import { seededSource, withVolatile } from '../../variables/volatile'

/** A context with a fixed clock, fixed randomness and a 2×2 range for every reference. */
const context: EvalContext = {
	sheetId: null,
	row: 0,
	col: 0,
	sheet: () => err('#REF!'),
	range: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[1, 2], [3, 4]] }),
	dynamicRange: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[1, 2], [3, 4]] }),
	isFormula: () => false,
	namedRange: () => undefined,
	variable: () => err('#NAME?'),
	reference: () => err('#REF!'),
	now: () => new Date(Date.UTC(2026, 11, 12)),
	random: () => 0.5
}

const noValues: Resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }

/** A `=` formula's value, or undefined when it doesn't parse. */
function formulaValue(formula: string): unknown {
	const parsed = parseFormula(formula)
	return parsed.ok ? evaluate(parsed.node, context) : undefined
}

/** What a note calculation's error compares as: its message is no Sheets code, so any error is this one. */
const noteError = Symbol('note error')

/** A note calculation's value (any error as `noteError`), or undefined when it isn't note maths. */
function noteValue(text: string): unknown {
	const node = parseStrict(text)
	if (!node) return undefined
	// RAND and NOW from one fixed source, as the formulas' context has, so both sides draw the same numbers.
	const result = withVolatile(seededSource(1, new Date(Date.UTC(2026, 11, 12))), () => evaluateNode(node, noValues))
	return 'error' in result ? noteError : result.value
}

/**
 * A value as comparable plain data: an exact value as its float, a complex one as its parts, an error as
 * `{ error: code }` (a note's as `{ error: 'note' }`, its message being no code), a range as its values.
 */
function plain(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(plain)
	if (value === noteError) return { error: 'note' }
	if (isRich(value)) {
		if (value.kind === 'exact') return exactToNumber(value)
		return value.kind === 'complex' ? { re: value.re, im: value.im } : value.kind
	}
	if (isCellError(value)) return { error: value.error }
	if (typeof value === 'object' && value !== null && 'kind' in value && isRange(value as never)) return plain((value as unknown as { values: unknown }).values)
	return value
}

/** Whether two plain answers agree: numbers (and complex parts) within 1e-9, relative; errors by code; anything else equal. */
function agree(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => agree(x, b[i]))
	if (typeof a === 'number' && typeof b === 'number') return a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))
	if (isPart(a, 're') && isPart(b, 're') && isPart(a, 'im') && isPart(b, 'im')) return agree(a.re, b.re) && agree(a.im, b.im)
	if (isPart(a, 'error') && isPart(b, 'error')) return a.error === b.error
	return a === b
}

/** Whether a plain answer is an object with this key (a complex number's parts, an error's code). */
const isPart = <K extends string>(value: unknown, key: K): value is Record<K, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && key in value

/**
 * Whether a formula or calculation reads a value as text: it joins with `&` or calls a Text function (LEN,
 * LEFT, FIND…). Those read an exact value as its exact text, `1/2` where the float is `0.5`.
 */
function readsText(text: string): boolean {
	const parsed = text.startsWith('=') ? parseFormula(text) : null
	const node = parsed ? (parsed.ok ? parsed.node : null) : parseStrict(text)
	const walk = (part: Node): boolean => {
		if (part.type === 'binary' && part.op === '&') return true
		if (part.type === 'call' && functionDefinitions.get(part.name)?.category === 'Text') return true
		return childNodes(part).some(walk)
	}
	return node !== null && walk(node)
}

/** The functions that read an error as a value, whose answer changes when EXACTLY turns an overflow into a number. */
const errorReaders = new Set(['ERROR.TYPE', 'ISERROR', 'ISERR', 'ISNA', 'IFERROR', 'IFNA'])

/** Whether a formula or calculation calls a function that reads an error as a value (`errorReaders`). */
function readsErrors(text: string): boolean {
	const parsed = text.startsWith('=') ? parseFormula(text) : null
	const node = parsed ? (parsed.ok ? parsed.node : null) : parseStrict(text)
	const walk = (part: Node): boolean => (part.type === 'call' && errorReaders.has(part.name)) || childNodes(part).some(walk)
	return node !== null && walk(node)
}

/** Whether a calculation calls a number-theory function, which refuses a decimal past 2^53 and takes an exact one. */
function callsNumberTheory(text: string): boolean {
	const parsed = text.startsWith('=') ? parseFormula(text) : null
	const node = parsed ? (parsed.ok ? parsed.node : null) : parseStrict(text)
	const walk = (part: Node): boolean => (part.type === 'call' && numberTheoryNames.has(part.name)) || childNodes(part).some(walk)
	return node !== null && walk(node)
}

/**
 * Whether a calculation's answer outside EXACTLY is an error a float's limits caused, anywhere in it: a
 * number-theory function's refusal of a decimal whose digits are lost (its message says "past 2^53"), or a
 * function's answer that overflowed ("not a finite number", as FACT(171) in `SUMOF(1/FACT($k), $k, 0, 200)`).
 * A note's error is read again for its message.
 */
function floatLimitOutside(text: string, outside: unknown): boolean {
	const lostDigits = callsNumberTheory(text)
	const limited = (message: string) => message.includes('not a finite number') || (lostDigits && message.includes('past 2^53'))
	const said = (value: unknown): boolean => {
		if (Array.isArray(value)) return value.some(said)
		if (value === noteError) {
			const result = evaluateNode(parseStrict(text) as Node, noValues)
			return 'error' in result && limited(result.error)
		}
		return isCellError(value) && limited(value.message ?? '')
	}
	return said(outside)
}

/**
 * Whether a difference is the design's own (see the header), element by element: text where text was, any
 * answer of a calculation that reads values as text (`readsText`) or errors as values (`readsErrors`), an
 * overflow (an error outside) that is a number past a float's range inside, or an error a float's limits
 * caused outside that answers inside.
 * @param floatLimit - whether the answer outside was such an error (`floatLimitOutside`)
 */
function designed(text: string, outside: unknown, inside: unknown, floatLimit = false): boolean {
	if (readsText(text) || readsErrors(text)) return true
	const element = (a: unknown, b: unknown): boolean => {
		if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => element(x, b[i]))
		if (typeof a === 'string' && typeof b === 'string') return true
		const refused = isPart(a, 'error') && (a.error === '#NUM!' || a.error === 'note')
		const overflow = refused && typeof b === 'number' && !Number.isFinite(b)
		const madeExact = refused && floatLimit && !isPart(b, 'error')
		return agree(a, b) || overflow || madeExact
	}
	return element(outside, inside)
}

/** The pool arguments are drawn from: whole and fractional numbers, arrays, text, a boolean, a range. */
const pool = ['2', '0.5', '3', '-1.5', '{1,2;3,4}', '{1,2,3,4}', '{0.5;1.5;2.5}', '"a"', 'TRUE', 'A1:B2', '10']

/**
 * Tuples every function is also called with: two different arrays of one shape first, as a test of two
 * samples (CHISQ.TEST, a paired T.TEST) needs, so a function that skipped exact values would answer otherwise.
 */
const paired = [
	['{1,2;3,4}', '{2,1;4,3}', '2', '1'],
	['{1,2;3,4}', '{2,1;4,3}', '2', '2'],
	['{0.5;1.5;2.5}', '{1;2;4}', '1', '3']
]

/** A seeded random source (mulberry32), so a failing case can be found again. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Calls of every function that takes values, with tuples from the pool at its two smallest argument counts. */
function generatedCalls(): string[] {
	const random = seeded(20261212)
	const calls: string[] = []
	for (const definition of functionDefinitions.values()) {
		if (definition.call !== 'values' || definition.volatile || definition.name === 'EXACTLY') continue
		const counts = [...new Set([definition.minArgs, Math.min(definition.minArgs + 1, definition.maxArgs)])].filter((count) => count <= 4)
		for (const count of counts) {
			const tuples = [...paired.map((tuple) => tuple.slice(0, count)), ...Array.from({ length: 12 }, () => Array.from({ length: count }, () => pool[Math.floor(random() * pool.length)]))]
			for (const args of tuples) if (args.length === count) calls.push(`=${definition.name}(${args.join(', ')})`)
		}
	}
	return calls
}

/** Every `=` formula and every other string literal in the test files. */
async function harvested(): Promise<{ formulas: string[]; texts: string[] }> {
	const root = join(import.meta.dir, '..', '..', '..')
	const formulas = new Set<string>()
	const texts = new Set<string>()
	for await (const path of new Bun.Glob('**/*.test.ts').scan(root)) {
		const source = await Bun.file(join(root, path)).text()
		for (const m of source.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) {
			const text = (m[1] ?? m[2]).replace(/\\(.)/g, '$1')
			if (text.startsWith('=')) formulas.add(text)
			else if (text.length < 200) texts.add(text.replace(/\s*=\s*$/, ''))
		}
	}
	return { formulas: [...formulas], texts: [...texts] }
}

/** The formulas and note calculations whose answer inside EXACTLY isn't the one outside it, described. */
function differences(formulas: readonly string[], texts: readonly string[]): string[] {
	const found: string[] = []
	const compare = (text: string, outside: unknown, inside: unknown) => {
		if (outside === undefined || inside === undefined) return
		const [a, b] = [plain(outside), plain(inside)]
		if (agree(a, b) || designed(text, a, b, floatLimitOutside(text, outside))) return
		found.push(`${text}: ${JSON.stringify(a)?.slice(0, 80)} became ${JSON.stringify(b)?.slice(0, 80)}`)
	}
	for (const formula of formulas) compare(formula, formulaValue(formula), formulaValue(`=EXACTLY(${formula.slice(1)})`))
	for (const text of texts) {
		const node = parseStrict(text)
		if (!node || !isCalculation(node) || text.includes('EXACTLY')) continue
		compare(text, noteValue(text), noteValue(`EXACTLY(${text})`))
	}
	return found
}

let corpus: { formulas: string[]; texts: string[] } = { formulas: [], texts: [] }

beforeAll(async () => {
	const found = await harvested()
	corpus = { formulas: [...generatedCalls(), ...found.formulas], texts: found.texts }
})

describe('inside EXACTLY against outside', () => {
	test('the comparator notices a formula whose answer changed, and excuses only what the design allows', () => {
		expect(differences(['=1'], [])).toEqual([])
		const changed = (text: string) => {
			const [a, b] = [plain(formulaValue(text)), plain(formulaValue('=2'))]
			return agree(a, b) || designed(text, a, b)
		}
		expect(changed('=1')).toBe(false)
		expect(changed('=2')).toBe(true)
		// An error is told apart by its code, a complex answer by its parts, and only an overflow is excused.
		expect(designed('=X()', plain(formulaValue('=NA()')), plain(formulaValue('=1/0')))).toBe(false)
		expect(designed('=X()', plain(formulaValue('=NA()')), 'text')).toBe(false)
		expect(designed('IMSQRT(-4)', plain(noteValue('IMSQRT(-4)')), plain(noteValue('IMSQRT(-1)')))).toBe(false)
		expect(designed('=X()', { error: '#NUM!' }, 5)).toBe(false)
		expect(designed('=X()', { error: '#NUM!' }, Number.POSITIVE_INFINITY)).toBe(true)
		expect(designed('ERROR.TYPE(2^1024)', 6, { error: 'note' })).toBe(true)
		expect(designed('ROUND(2^1024)', 6, { error: 'note' })).toBe(false)
		// A number-theory function refusing a decimal past 2^53 may answer inside; it may not change an answer.
		const lost = (text: string, outside: unknown) => designed(text, plain(outside), true, floatLimitOutside(text, outside))
		expect(lost('ISPRIME(2^61 - 1)', noteValue('ISPRIME(2^61 - 1)'))).toBe(true)
		expect(lost('=ISPRIME(2^61 - 1)', formulaValue('=ISPRIME(2^61 - 1)'))).toBe(true)
		expect(lost('=ISPRIME(7)', false)).toBe(false)
		// Any other #NUM! from one is still a difference: only the lost-digits refusal is excused.
		expect(lost('=PREVPRIME(2)', formulaValue('=PREVPRIME(2)'))).toBe(false)
		expect(lost('PREVPRIME(2)', noteValue('PREVPRIME(2)'))).toBe(false)
		expect(designed('=ISPRIME(7)', { error: '#NUM!' }, { error: '#VALUE!' }, true)).toBe(false)
		// A float that overflowed on the way may answer inside, in any function; another #NUM! may not.
		expect(lost('SUMOF(1/FACT($k), $k, 0, 200)', noteValue('SUMOF(1/FACT($k), $k, 0, 200)'))).toBe(true)
		expect(lost('=FACT(171) - 1', formulaValue('=FACT(171) - 1'))).toBe(true)
		expect(lost('=SQRT(-1)', formulaValue('=SQRT(-1)'))).toBe(false)
	})

	test('every function, formula and calculation answers the same number inside EXACTLY', () => {
		expect(corpus.formulas.length).toBeGreaterThan(5000)
		expect(corpus.texts.length).toBeGreaterThan(1000)
		expect(differences(corpus.formulas, corpus.texts).slice(0, 20)).toEqual([])
		// → NOTE: over 5000 formulas, each worked out twice, so it grows with the registry: about 5 s
		// on a busy machine, past bun's 5 s default. The budget is for that, not for a hang.
	}, 30_000)
})
