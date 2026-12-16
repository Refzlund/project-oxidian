/*
	──────────────────────────────
	   Old parser against new, side by side
	──────────────────────────────
	Runs the note maths modules as they were before note-syntax (`base/`, copied from git by
	`scripts/note-syntax-base.ts`) and as they are now over one corpus, and requires the same answers:
	which text is maths, the tree, every predicate the scanner asks, the value, the calculation a line
	asks for, an assignment's expression, and whole notes scanned and evaluated.

	The corpus is every string literal in every test file (each line, and each place a calculation could
	start in it, as `findQuery` tries them), plus expressions generated from a seeded random source.

	→ KEY: the only differences allowed are the new notation's own: text the old parser refused that now
	  holds an array literal (`{1, 2}`), an equation (`==` in an argument of a function that reads
	  trees), an imaginary number (`3i`, the Complex numbers task), a unit, currency or conversion (`5 km`,
	  `$5`, `in mi`), an ISO date (`2026-12-24 - 1`; Unit conversions), a time with its zone (`15:00 CET in PST`), or the paper notation, percentages and
	  questions in words (`√16`, `5!`, `2 $x`, `20% of 150`, `half of 10`: the Maths notation and Port Tahoe
	  Math extras tasks, told apart by how a node was written, `writtenAsNewNotation`), set fractions (`½`, `1½`,
	  `3⁄4`, written as no `/`); a date function's
	  answer (`TODAY()`), now a date with the same serial; and a value, the text read alike, where an arithmetic
	  operator meets a list with no text on the other side (`$list * 2`), which now works element by element.
	  In a note, a value may also change because a variable it reads did. A value may also differ where the
	  text calls a function whose answer depends on the dialect (`sheetsForm`, as the IM functions) or that
	  reads trees (`call: 'nodes'`, as EXACTLY): the old copy calls every function in Sheets' dialect through
	  placeholders, so it can't give note maths' answer. And a `=` formula reading a cell or bare word inside an
	  `==` equation is prose now, where the old copy's prose check didn't look inside the equation; and a
	  `D(…)` in the equations of ODE or DSOLVE is notation they read, not a call of an unknown function.
	  Each one is checked to be exactly that; anything else is a regression and fails with the inputs listed.
	→ KEY: the one language ("One maths language") changes note maths on purpose, and each change explains
	  only itself (`oneLanguageChange`): `%` is a percentage, so `10 % 3` is refused, naming MOD (rule 3);
	  `=` and `&` read, as do error literals (`#N/A`), a number ending in its point (`5.`), a note's cells
	  without braces (`Budget:A4:A6`), empty arguments, and Sheets' strings, where `""` is a quote and `\` an
	  ordinary character (rules 5–7, 10, 11, 13, 15, 23); a value may differ where a function reads an
	  error's code (`ERROR.TYPE`, `IFNA`: rule 23), or where a sign or arithmetic operator meets text, which
	  is a number when Sheets reads one from it (`"50%" * 2`) and otherwise joins with `+` (rule 2). An
	  unknown function's message is compared without its wording, the one evaluator's now.
	→ KEY: one scanner change explains only itself too: since 2026-12-16 a plain assignment line's `$` pairs only
	  within its line, so what the old copy read as maths across a line break from or to one (`$a = 1⏎$b = 2`) is
	  found as that assignment and whatever its other line holds (`pairedWithAssignmentLine`), and an equation
	  reading a name declared so solves for what is left. A statement that changed there is still a difference.
	→ NOTE: those value explanations hold for a whole tree that holds such a node anywhere (an error reader, an
	  operator on text, a comparison of non-numbers), so a regression elsewhere in the same tree would pass
	  here; `one-language.test.ts` grades each of those rules on its own examples, and narrowing them to the
	  node whose value changed is the upgrade if this oracle is kept.
	→ NOTE: the comparators are first run against a deliberately broken parser, so a comparator that could
	  only ever pass is caught (see "the oracle notices").
	→ GOTCHA: both sides share every live module the copies import (`scripts/note-syntax-base.ts`), so a
	  change there, the engine's `callDefinition` above all, is invisible here and graded by its own tests.
	  That includes `parseFormula`, the one grammar since the one language: the old side's `=` formulas read
	  as today's, so this grades note maths, and `one-language.test.ts` grades every form against the rules.
*/

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test'
import { join } from 'node:path'
import { derivativeNotation } from '../../math/functions/ode-system'
import { complex, exact, isRich } from '../../math/value'
import { valueKey } from '../../math/value-key'
import { isCellError } from '../../sheets/model'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { childNodes, parseFormula, type Node } from '../../sheets/engine/parse'
import { readBlocks } from '../blocks'
import type { BraceTarget } from '../brace'
import { inlineSpans } from '../inline'
import { evaluateNote } from '../evaluate'
import { callsUnknownFunction, evaluate, freeVariablesOf, hasComparison, isCalculation, parseStrict, readsAsNoteMaths, variablesOf, type Resolver, type Result } from '../expression'
import { findQuery, mistakeRefusal, refusedValue } from '../query'
import { equationRefused } from './equations'
import { variableNameSource, type ReferenceTarget } from '../reference'
import { calculateQuery } from '../latex/calculate'
import { asksForFormulaAnswer, assignedExpression, parseEquation, scan, type Query } from '../scan'
import { evaluateNote as oldEvaluateNote } from './base/evaluate'
import * as old from './base/expression'
import { findQuery as oldFindQuery } from './base/query'
import { assignedExpression as oldAssignedExpression, parseEquation as oldParseEquation, scan as oldScan } from './base/scan'
import { notationOperators } from './notation'
import { noteTokens } from './notations'
import { percentageOperators } from './percentages'

/*
	──────────────────────────────
	          The corpus
	──────────────────────────────
*/

/** A JS string literal's text as the program sees it (`'\\$x'` is `\$x`). */
function unescapeLiteral(body: string): string {
	return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, escape: string) => {
		if (escape.startsWith('u{')) return String.fromCodePoint(Number.parseInt(escape.slice(2, -1), 16))
		if (escape.length > 1) return String.fromCharCode(Number.parseInt(escape.slice(1), 16))
		return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' }[escape] ?? escape
	})
}

// Quoted strings on one line, and template literals with nothing interpolated (notes, often several lines).
const literalPattern = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\[\s\S]|\$(?!\{))*)`/g

/** Every string literal in every test file under `src/`. */
async function harvestedStrings(): Promise<string[]> {
	const root = join(import.meta.dir, '..', '..', '..')
	const found: string[] = []
	for await (const path of new Bun.Glob('**/*.test.ts').scan(root)) {
		const source = await Bun.file(join(root, path)).text()
		for (const m of source.matchAll(literalPattern)) found.push(unescapeLiteral(m[1] ?? m[2] ?? m[3]))
	}
	return found
}

/** Where `findQuery` would try a calculation in a line: its start, and after each space or punctuation mark. */
function startsInLine(line: string): string[] {
	const end = line.lastIndexOf('=')
	const before = end > 0 ? line.slice(0, end) : line
	const starts: string[] = []
	for (let i = 0; i < before.length && starts.length < 40; i++) {
		if (i === 0 || /[\s*_|>:,;(["'“‘=]/.test(before[i - 1])) starts.push(before.slice(i).trimEnd())
	}
	return starts
}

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

const pieces = {
	number: ['0', '1', '2', '2.5', '.5', '10', '1e3', '1.26765060023e+30', '1E-2', '007', '2e', '3e4x', '12', '-0'],
	variable: ['$a', '$b', '$s', '$t', '$list', '$m', '$z', '$third', '$c', '$n5', '$err', '$none', '\\$a', '$x²', '$Q1'],
	text: ['"x"', "'y'", '"a\\"b"', '""', '"5"', '"Total: "'],
	boolean: ['TRUE', 'false', 'True', 'Trueman', 'FALSE.X'],
	reference: ['{{$a}}', '{{=1 + 2}}', '{{This$b}}', '{{Note$x}}', '{{$a = 3}}', '{{rate}}', '{{ }}', '{{', '{{=SUM(1, 2)}}', '}}'],
	function: ['SUM(', 'ROUND(', 'IF(', 'IFERROR(', 'NORM.DIST(', 'foo(', 'CONCATENATE(', 'AND(', 'SEQUENCE(', 'ABS(', 'MOD(', 'POWER(', 'sum(', 'Smith(', 'LEN(', 'MAX(', 'CHOOSE('],
	operator: ['+', '-', '*', '/', '%', '^', '<', '<=', '>', '>=', '<>', '=', '==', '!', '&'],
	punctuation: ['(', ')', ',', ';', '{', '}', '(', ')'],
	word: ['Arthur', 'x', 'e', 'i', 'km', 'apples']
}
const pieceKinds = Object.keys(pieces) as (keyof typeof pieces)[]

/** Operands that read as maths on their own, for well-formed expressions. */
const operands = [
	['0', '1', '2', '2.5', '.5', '10', '1e3', '1.26765060023e+30', '1E-2', '12'],
	['$a', '$b', '$s', '$t', '$list', '$m', '$z', '$third', '$c', '$n5', '$err', '$none', '\\$a', '$Q1'],
	['"x"', "'y'", '"a\\"b"', '""', '"5"', '"Total: "'],
	['TRUE', 'false', 'True'],
	['{{$a}}', '{{=1 + 2}}', '{{This$b}}', '{{Note$x}}', '{{$a = 3}}', '{{rate}}', '{{=SUM(1, 2)}}']
]

/** Random token soup: mostly not maths, which is what the parser must keep refusing. */
function soup(random: () => number): string {
	const count = 1 + Math.floor(random() * 10)
	let text = ''
	for (let i = 0; i < count; i++) {
		const kind = pieceKinds[Math.floor(random() * pieceKinds.length)]
		const options = pieces[kind]
		text += [' ', '', '  ', ''][Math.floor(random() * 4)] + options[Math.floor(random() * options.length)]
	}
	return text
}

/** A random expression that is mostly well formed, so values get compared too. */
function expression(random: () => number, depth = 0): string {
	const pick = <T>(options: readonly T[]) => options[Math.floor(random() * options.length)]
	const space = () => pick([' ', '', ' '])
	const leaf = () => pick(pick(operands))
	const shape = depth > 3 ? 0 : Math.floor(random() * 7)
	switch (shape) {
		case 1:
			return `${pick(['-', '+'])}${expression(random, depth + 1)}`
		case 2:
		case 3:
			return `${expression(random, depth + 1)}${space()}${pick(['+', '-', '*', '/', '%', '^', '<', '<=', '>', '>=', '<>'])}${space()}${expression(random, depth + 1)}`
		case 4:
			return `(${space()}${expression(random, depth + 1)}${space()})`
		case 5: {
			const args = Array.from({ length: Math.floor(random() * 3) }, () => expression(random, depth + 1))
			if (args.length && random() < 0.1) args[0] = `${args[0]} == ${expression(random, depth + 1)}`
			return `${pick(pieces.function)}${args.join(pick([', ', ',', '; ']))})`
		}
		case 6:
			return random() < 0.1 ? `{${expression(random, depth + 1)}${pick([', ', '; '])}${expression(random, depth + 1)}}` : leaf()
		default:
			return leaf()
	}
}

/** Every input, each once. */
async function corpus(): Promise<{ inputs: string[]; notes: string[]; harvested: number }> {
	const harvested = await harvestedStrings()
	const inputs = new Set<string>()
	for (const text of harvested) {
		inputs.add(text)
		for (const line of text.split('\n')) {
			inputs.add(line)
			if (line.length <= 300) for (const start of startsInLine(line)) inputs.add(start)
		}
	}
	const random = seeded(20261211)
	for (let i = 0; i < 15000; i++) inputs.add(soup(random))
	for (let i = 0; i < 50000; i++) inputs.add(expression(random))
	const notes = [...new Set(harvested.filter((text) => text.includes('=') || text.includes('{{')))]
	return { inputs: [...inputs], notes, harvested: harvested.length }
}

/*
	──────────────────────────────
	      Values to evaluate with
	──────────────────────────────
*/

const assigned: Record<string, unknown> = {
	a: 3,
	b: -2.5,
	s: 'text',
	t: true,
	list: [1, 2, 3],
	m: [
		[1, 2],
		[3, 4]
	],
	z: 0,
	third: exact(1n, 3n),
	c: complex(1, 2),
	n5: '5',
	Q1: 4
}

/** One resolver for both sides: fixed variables, references by kind, any calculation 42. */
const resolver: Resolver = {
	variable: (name) => (name in assigned ? { value: assigned[name] } : name === 'err' ? { error: 'Boom' } : { error: `$${name} is not assigned above this line` }),
	reference: (target: ReferenceTarget) => {
		if (target.kind === 'variable') return target.name in assigned ? { value: assigned[target.name], from: target.note } : { error: `No $${target.name}` }
		return target.kind === 'property' ? { value: 7, from: 'Note', property: target.name } : { error: 'Not found' }
	},
	calculation: () => ({ value: 42 }),
	isAssigned: (name) => name in assigned || name === 'err'
}

/**
 * A result as comparable text. An unknown function's message is the one evaluator's on both sides: the old
 * copy's wording ("No function FOO") is not a reading.
 */
function resultKey(result: Result): string {
	if ('error' in result) return `error ${result.error.replace(/^No function (\S+)$/, "Unknown function: '$1'.")}`
	// A list whose every element is the one error is that error now (`value-crossing.ts` `fromEngineValue`).
	const cells = Array.isArray(result.value) ? result.value.flat() : []
	const first = cells[0]
	if (isCellError(first) && cells.every((cell) => isCellError(cell) && cell.error === first.error && cell.message === first.message)) return `error ${first.message ?? first.error}`
	return `value ${valueKey(result.value)} ${result.from ?? ''} ${result.property ?? ''}`
}

/** Runs `work` twice with the same random numbers, so RAND answers alike on both sides. */
function sameRandom<T>(work: () => T): T {
	const original = Math.random
	Math.random = seeded(7)
	try {
		return work()
	} finally {
		Math.random = original
	}
}

/*
	──────────────────────────────
	      Comparing the parsers
	──────────────────────────────
*/

/** An old tree in the new tree's shape, without positions: `reference` is `external`, `%` is `mod`. */
function fromOld(node: old.Node): unknown {
	switch (node.type) {
		case 'reference':
			return { type: 'external', raw: node.raw, target: node.target }
		case 'binary':
			return { type: 'binary', op: node.op === '%' ? 'mod' : node.op, left: fromOld(node.left), right: fromOld(node.right) }
		case 'unary':
			return { type: 'unary', op: node.op, operand: fromOld(node.operand) }
		case 'call':
			return { type: 'call', name: node.name, args: node.args.map(fromOld) }
		default:
			return { ...node }
	}
}

/**
 * A new tree without its positions, nor a number's `text`: the digits of a literal longer than a float holds,
 * which only EXACTLY reads (`math/functions/exactly.ts`). The number's value is the old float, so the
 * reading is the same; the parser's own tests check `text`.
 */
function withoutSpans(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(withoutSpans)
	if (typeof node !== 'object' || node === null || !('type' in node)) return node
	const { start: _start, end: _end, ...withText } = node as Node
	const { text: _text, ...rest } = withText as typeof withText & { text?: string }
	return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, key === 'target' ? value : withoutSpans(value)]))
}

/**
 * Whether a tree holds notation the old parser didn't have: an array literal, an equation, a value written
 * as itself (`3i`, `∞`, an ISO date; the old parser made no `value` node at all), a unit or a conversion, or
 * the paper notation, percentages and questions in words (`writtenAsNewNotation`).
 * @param text - the text the tree was read from, for notation that makes the old node types
 */
function holdsNewNotation(node: Node, text: string): boolean {
	const units = node.type === 'unit' || node.type === 'convert'
	const own = units || node.type === 'array' || node.type === 'equation' || node.type === 'value' || writtenAsNewNotation(node, text) || writesDerivatives(node)
	return own || oneLanguageNode(node, text) || childNodes(node).some((child) => holdsNewNotation(child, text))
}

/*
	──────────────────────────────
	   The one language's changes
	──────────────────────────────
	What "One maths language" changed in note maths on purpose (see the header's KEY), each told from the
	old notation by its own node, token or operator, so none can wave through a difference of another kind.
*/

/**
 * Whether a node is one the old note parser couldn't make, read by the one language: a percentage (`50%`,
 * rule 3), an empty argument, an error literal (`#N/A`, rule 23), `=` or `&` between operands (rules 5–7,
 * 11), a note's cells without braces (`Budget:A4:A6`, rule 15), a number written ending in its point (`5.`,
 * rule 13), or a string written with Sheets' escapes, `""` for a quote or a `\` kept (rule 10).
 */
function oneLanguageNode(node: Node, text: string): boolean {
	const written = text.slice(node.start, node.end)
	switch (node.type) {
		case 'percent':
		case 'empty':
		case 'error':
			return true
		case 'binary':
			return node.op === '=' || node.op === '&'
		case 'external':
			return !written.startsWith('{{')
		case 'number':
			return /\.$/.test(written)
		case 'string':
			return sheetsStringEscapes(written)
		default:
			return false
	}
}

/** Whether a string literal's text uses Sheets' escapes, which the old note parser read otherwise: a doubled quote, or a `\`. */
function sheetsStringEscapes(written: string): boolean {
	return written.includes('\\') || /^(["'])[\s\S]*\1\1[\s\S]*\1$/.test(written)
}

/**
 * Whether text reads with a token only the one language reads in a note (`oneLanguageNode`'s pieces): `=` or
 * `&`, an error literal, a number ending in its point, a string with Sheets' escapes, a note's cells without
 * braces. The old note parser had a reader for none of them, so text that reads with one couldn't read before.
 */
function hasOneLanguageTokens(text: string): boolean {
	return (noteTokens(text) ?? []).some((token) => {
		const written = text.slice(token.start, token.end)
		if (token.kind === 'operator') return token.op === '=' || token.op === '&'
		if (token.kind === 'number') return /\.$/.test(written)
		if (token.kind === 'string') return sheetsStringEscapes(written)
		if (token.kind === 'reference') return !written.startsWith('{{')
		return token.kind === 'error'
	})
}

/** Whether an old tree holds `%` between two operands, the remainder it was in notes. */
function holdsRemainder(tree: unknown): boolean {
	if (Array.isArray(tree)) return tree.some(holdsRemainder)
	if (typeof tree !== 'object' || tree === null) return false
	if ((tree as { op?: unknown }).op === 'mod') return true
	return Object.values(tree).some(holdsRemainder)
}

/**
 * Whether two trees (positions left out) are the same but for the text of string literals: Sheets' strings
 * keep a `\` the old note parser dropped (`"a\b"`, rule 10).
 */
function sameBesideStrings(old: unknown, now: unknown): boolean {
	const isString = (tree: unknown) => typeof tree === 'object' && tree !== null && (tree as { type?: unknown }).type === 'string'
	if (isString(old) && isString(now)) return true
	if (Array.isArray(old) || Array.isArray(now)) {
		return Array.isArray(old) && Array.isArray(now) && old.length === now.length && old.every((item, i) => sameBesideStrings(item, now[i]))
	}
	if (typeof old !== 'object' || old === null || typeof now !== 'object' || now === null) return Bun.deepEquals(old, now, true)
	const keys = new Set([...Object.keys(old), ...Object.keys(now)])
	return [...keys].every((key) => sameBesideStrings((old as Record<string, unknown>)[key], (now as Record<string, unknown>)[key]))
}

/** The functions that read an error's code, which the one evaluator keeps (rule 23) where the old copy's was `#VALUE!`. */
const errorReaders = new Set(['ERROR.TYPE', 'ISNA', 'IFNA', 'ISERR', 'ISERROR', 'IFERROR'])

/** Whether a tree calls a function that reads an error's code. */
function readsErrorCode(node: Node): boolean {
	return (node.type === 'call' && errorReaders.has(node.name)) || childNodes(node).some(readsErrorCode)
}

/**
 * Whether a tree applies a sign or an arithmetic operator to text: Sheets reads a number from text that holds
 * one (`"50%" * 2` is 1, `"1,000" + 1` is 1001), and `+` joins text that holds none (rule 2), where the old
 * copy joined or refused.
 */
function operatesOnText(node: Node, values: Resolver): boolean {
	const isText = (part: Node) => {
		const result = evaluate(part, values)
		return 'value' in result && (typeof result.value === 'string' || (Array.isArray(result.value) && result.value.flat().some((item) => typeof item === 'string')))
	}
	if (node.type === 'unary' && isText(node.operand)) return true
	if (node.type === 'binary' && ['+', '-', '*', '/', '^'].includes(node.op) && (isText(node.left) || isText(node.right))) return true
	return childNodes(node).some((child) => operatesOnText(child, values))
}

/**
 * Whether a tree compares as Sheets does where the old copy compared otherwise: a comparison with text, a
 * boolean or a list on a side (numbers come before text, and text before TRUE and FALSE, rule 18; a list
 * compares element by element, rule 19), or a `+` sign on TRUE or FALSE, which Sheets leaves as it is where
 * the old copy made it 1 or 0.
 */
function comparesAsSheets(node: Node, values: Resolver): boolean {
	const valueOf = (part: Node) => {
		const result = evaluate(part, values)
		return 'value' in result ? result.value : undefined
	}
	const notNumber = (value: unknown) => typeof value === 'string' || typeof value === 'boolean' || Array.isArray(value)
	if (node.type === 'binary' && ['=', '<', '<=', '>', '>=', '<>'].includes(node.op) && (notNumber(valueOf(node.left)) || notNumber(valueOf(node.right)))) return true
	if (node.type === 'unary' && node.op === '+' && typeof valueOf(node.operand) === 'boolean') return true
	return childNodes(node).some((child) => comparesAsSheets(child, values))
}

/** Whether a tree holds a percentage (`10%`). */
function holdsPercent(node: Node): boolean {
	return node.type === 'percent' || childNodes(node).some(holdsPercent)
}

/**
 * Whether a remainder the old copy read before a sign (`10 % -3`) is a percentage and an operator now, as in
 * Sheets (`10% - 3`, rule 3): the old tree held the remainder, the new one a percentage, the text a `%` before
 * a sign. The tree and the value change together there.
 */
function percentBeforeSign(text: string, oldTree: unknown, node: Node): boolean {
	return /%\s*[-+]/.test(text) && holdsRemainder(oldTree) && holdsPercent(node)
}

/** Whether an old tree holds a string with a quote in it, which the old note parser read from `\"` or `\'`. */
function holdsQuotedQuote(tree: unknown): boolean {
	if (Array.isArray(tree)) return tree.some(holdsQuotedQuote)
	if (typeof tree !== 'object' || tree === null) return false
	const { type, value } = tree as { type?: unknown; value?: unknown }
	if (type === 'string' && typeof value === 'string' && /["']/.test(value)) return true
	return Object.values(tree).some(holdsQuotedQuote)
}

/**
 * Whether one text's difference is one the one language makes (the header's KEY), told by the old reading and
 * the new: a remainder now refused, or before a sign now a percentage; a `\"` that no longer escapes its quote;
 * strings that keep a `\`; or the same reading whose value differs where a function reads an error's code, an
 * operator meets text, a comparison or a `+` sign follows Sheets, or zero to a negative power divides by zero.
 */
function oneLanguageChange(text: string, before: Reading, after: Reading, node: Node | null): boolean {
	if (!after.parsed) {
		const remainder = holdsRemainder(before.tree) && mistakeRefusal(text, { place: 'note' }) !== null
		const escapedQuote = holdsQuotedQuote(before.tree) && /\\["']/.test(text)
		return remainder || escapedQuote
	}
	if (node === null) return false
	if (percentBeforeSign(text, before.tree, node)) return true
	if (!Bun.deepEquals(before.tree, after.tree, true)) return sameBesideStrings(before.tree, after.tree) && text.includes('\\')
	const sameReading = before.maths === after.maths && Bun.deepEquals(before.facts, after.facts, true)
	return sameReading && (readsErrorCode(node) || operatesOnText(node, resolver) || comparesAsSheets(node, resolver) || zeroToNegativePower(node, before, after))
}

/** Whether a tree holds an ODE or DSOLVE whose equations write a derivative as `D(…)` (`writesDerivatives`). */
function holdsDerivativeNotation(node: Node): boolean {
	return writesDerivatives(node) || childNodes(node).some(holdsDerivativeNotation)
}

/** Whether a node is an ODE or DSOLVE whose equations write a derivative as `D(…)`, notation they read (`derivativeNotation`). */
function writesDerivatives(node: Node): boolean {
	const callsD = (inner: Node): boolean => (inner.type === 'call' && inner.name === 'D') || childNodes(inner).some(callsD)
	const equations = node.type === 'call' ? derivativeNotation.get(node.name) : undefined
	return equations !== undefined && node.type === 'call' && node.args[equations] !== undefined && callsD(node.args[equations])
}

/**
 * Whether a node of an old type was written in the new notation (`notation.ts`, `percentages.ts`, `words.ts`):
 * a prefix or postfix node (`√`, `!`, `20% of`, `+ 20%`, `half of`), a call not written as its name (`π` as
 * PI(), `e` as EXP(1)), a sign not written `-`/`+` (`−3`), or an operator not written as its symbol (implicit
 * ×, `·`, `÷`, `≥`, a superscript power). The old parser wrote each node type only from its own symbol.
 */
function writtenAsNewNotation(node: Node, text: string): boolean {
	switch (node.type) {
		case 'prefix':
		case 'postfix':
			return true
		case 'call':
			// (A constant written as a symbol or word, `π`, `pi`, `e`, keeps it as its `symbol`.)
			return node.symbol !== undefined || written(node, text).slice(0, node.name.length).toUpperCase() !== node.name
		case 'unary':
			return written(node, text)[0] !== node.op
		case 'binary':
			return text.slice(node.left.end, node.right.start).trim() !== (node.op === ('mod' as string) ? '%' : node.op)
		default:
			return false
	}
}

/**
 * A node's text from its first symbol on: a bracketed node's span starts at its `(` (`(-1)`, `(SUM(1))`), which
 * isn't how the node itself was written.
 */
function written(node: Node, text: string): string {
	return text.slice(node.start, node.end).replace(/^[\s(]+/, '')
}

/** Whether any node of a tree was written in the paper notation, percentages or words (`writtenAsNewNotation`). */
function holdsPaperNotation(node: Node, text: string): boolean {
	return writtenAsNewNotation(node, text) || childNodes(node).some((child) => holdsPaperNotation(child, text))
}

/** Whether text reads with a token only the paper notation, percentages or questions in words read. */
function hasNotationTokens(text: string): boolean {
	const tokens = noteTokens(text) ?? []
	return tokens.some((token) => {
		if (token.kind === 'superscript' || token.kind === 'constant' || token.kind === 'question' || token.kind === 'fraction') return true
		return token.kind === 'operator' && (notationOperators.has(token.op) || percentageOperators.has(token.op) || token.op.startsWith('words: '))
	})
}

/**
 * Whether two trees (positions left out) are the same but where the new one has a date, or a sign on a date:
 * there the old one may hold anything (`2026-12-24 - 1` was ((2026 - 12) - 24) - 1, and is date - 1; `- 2026-12-01`
 * negated the year alone, and is the date negated). Any other difference, an operator or an operand moved by the
 * date's place in the precedence (`5 * 2026-12-24`), is not one the dates notation explains.
 */
function sameBesideDates(old: unknown, now: unknown): boolean {
	if (isDateNode(now)) return true
	if (typeof now === 'object' && now !== null && (now as { type?: unknown }).type === 'unary' && isDateNode((now as { operand?: unknown }).operand)) return true
	if (Array.isArray(old) || Array.isArray(now)) {
		return Array.isArray(old) && Array.isArray(now) && old.length === now.length && old.every((item, i) => sameBesideDates(item, now[i]))
	}
	if (typeof old !== 'object' || old === null || typeof now !== 'object' || now === null) return Bun.deepEquals(old, now, true)
	const keys = new Set([...Object.keys(old), ...Object.keys(now)])
	return [...keys].every((key) => sameBesideDates((old as Record<string, unknown>)[key], (now as Record<string, unknown>)[key]))
}

/** Whether a tree (positions left out) is a date written as one. */
function isDateNode(tree: unknown): boolean {
	if (typeof tree !== 'object' || tree === null || (tree as { type?: unknown }).type !== 'value') return false
	const value = (tree as { value?: unknown }).value
	return isRich(value) && value.kind === 'date'
}

/** Whether a tree holds a date written as one (`2026-12-24`). */
function holdsDateLiteral(node: Node): boolean {
	return (node.type === 'value' && isRich(node.value) && node.value.kind === 'date') || childNodes(node).some(holdsDateLiteral)
}

/** The functions whose answer note maths now gives as a date (`spreadsheet-functions.ts` `noteDateFunctions`). */
const dateFunctions = new Set(['TODAY', 'NOW', 'DATE', 'DATEVALUE', 'EDATE', 'EOMONTH', 'WORKDAY', 'WORKDAY.INTL'])

/** Whether a tree calls a function whose answer is now a date. */
function callsDateFunction(node: Node): boolean {
	return (node.type === 'call' && dateFunctions.has(node.name)) || childNodes(node).some(callsDateFunction)
}

/** A value with each date as its serial, so a date answer compares with the serial the old parser gave. */
function asSerials(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(asSerials)
	return isRich(value) && value.kind === 'date' ? value.serial : value
}

/**
 * Whether a text's new value is its old one with dates where the old had their serials: a date function's
 * answer (`TODAY() + 1`), the one value change that isn't new notation.
 */
function onlyDatesForSerials(text: string, node: Node): boolean {
	if (!callsDateFunction(node)) return false
	const oldNode = old.parseStrict(text)
	if (!oldNode) return false
	const before = sameRandom(() => old.evaluate(oldNode, resolver))
	const after = sameRandom(() => evaluate(node, resolver))
	if ('error' in before || 'error' in after) return 'error' in before && 'error' in after && before.error === after.error
	return Bun.deepEquals(asSerials(before.value), asSerials(after.value), true)
}

/**
 * The token kinds only the units, dates and times notations read: a unit after a number, `in`/`to` and a unit or zone,
 * a currency before an amount, an ISO date, a time with its zone.
 */
const unitTokenKinds = new Set(['unit', 'convert', 'currency', 'date', 'time'])

/**
 * Whether text reads with a unit, currency or conversion token. The old parser had no reader for any of
 * them (a letter it read only as a function's name or TRUE/FALSE, and `$` only before a name), so a text
 * that reads with one couldn't read before.
 */
function hasUnitTokens(text: string): boolean {
	return noteTokens(text)?.some((token) => unitTokenKinds.has(token.kind)) ?? false
}

/** Whether a tree's positions are sane: each part inside its parent, the root covering the text. */
function spansNest(node: Node, text: string, outer = { start: 0, end: text.length }): boolean {
	// An empty argument (`SUM(1,)`) is the one node with nothing written: it sits where its comma ends.
	const width = node.type === 'empty' ? node.start <= node.end : node.start < node.end
	if (node.start < outer.start || node.end > outer.end || !width) return false
	return childNodes(node).every((child) => spansNest(child, text, node))
}

/** What the old and the new side say about one text, as comparable values. */
interface Reading {
	maths: boolean
	tree: unknown
	parsed: boolean
	facts?: unknown
	value?: string
}

const ownAll = () => true
const ownByNote = (target: BraceTarget) => target.kind === 'variable' && !target.note

/** The old side's reading of a text. */
function readOld(text: string): Reading {
	const node = old.parseStrict(text)
	if (!node) return { maths: old.readsAsNoteMaths(text), tree: null, parsed: false }
	return {
		maths: old.readsAsNoteMaths(text),
		tree: fromOld(node),
		parsed: true,
		facts: [old.isCalculation(node), old.hasComparison(node), old.callsUnknownFunction(node), [...old.variablesOf(node, ownAll)], [...old.variablesOf(node, ownByNote)]],
		value: sameRandom(() => resultKey(old.evaluate(node, resolver)))
	}
}

/** The new side's reading of a text, through `parse` (today's `parseStrict`, or a broken one for the oracle check). */
function readNew(text: string, parse: (text: string) => Node | null = parseStrict): Reading {
	const node = parse(text)
	if (!node) return { maths: readsAsNoteMaths(text), tree: null, parsed: false }
	return {
		maths: readsAsNoteMaths(text),
		tree: withoutSpans(node),
		parsed: true,
		facts: [isCalculation(node), hasComparison(node), callsUnknownFunction(node), [...variablesOf(node, ownAll)], [...variablesOf(node, ownByNote)]],
		value: sameRandom(() => resultKey(evaluate(node, resolver)))
	}
}

/**
 * Whether text has the new notation's pieces: `==`, a digit straight before an `i` that ends a word (`3i`),
 * a unit, currency, conversion or date token, a token only the one language reads (`hasOneLanguageTokens`),
 * or a `{` or `}` that isn't part of a `{{…}}`. Only such text may answer differently at all.
 */
function hasNewCharacters(text: string): boolean {
	if (text.includes('==') || /\di(?![\p{L}\p{N}_])/u.test(text) || hasUnitTokens(text) || hasNotationTokens(text) || hasOneLanguageTokens(text)) return true
	let rest = text
	for (let before = ''; before !== rest; ) {
		before = rest
		rest = rest.replace(/\{\{[^{}]*\}\}/g, '')
	}
	return /[{}]/.test(rest.replace(/\{\{|\}\}/g, ''))
}

/** A difference the new notation explains: the old parser refused text that now holds an array or equation. */
function explained(text: string, before: Reading, after: Reading, parse: (text: string) => Node | null = parseStrict): boolean {
	const node = parse(text)
	if (before.parsed && oneLanguageChange(text, before, after, node)) return true
	if (before.parsed) {
		// An ISO date the old parser read as subtractions (`2026-12-24 - 1` as 2026 - 12 - 24 - 1): a wrong old
		// answer the dates notation changes, as the task note says (Math Q10).
		// Only where the rest of the tree is the old one: the date takes the place of the old subtractions.
		if (node !== null && holdsDateLiteral(node) && sameBesideDates(before.tree, after.tree)) return true
		// The same tree, with a `D(…)` in an ODE's or DSOLVE's equations: notation now, where the old copy took it
		// for an unknown function, so the text calculates (and its value differs).
		if (node !== null && Bun.deepEquals(before.tree, after.tree, true) && holdsDerivativeNotation(node)) return true
		// The same text, read alike: only its value may differ, and only where an arithmetic operator meets a
		// list or array and no text, which now works element by element (`$list * 2`) instead of failing or
		// joining text.
		const sameReading = before.maths === after.maths && Bun.deepEquals(before.tree, after.tree, true) && Bun.deepEquals(before.facts, after.facts, true)
		return sameReading && node !== null && (operatesOnList(node, resolver) || callsDialectFunction(node) || onlyDatesForSerials(text, node))
	}
	if (node) return holdsNewNotation(node, text)
	// Not maths either way, but its pieces now read: only the new pieces (`{`, `}`, `==`) can make that so. Or
	// they no longer read: a `\"` that no longer escapes its quote (rule 10) leaves the rest of the string open.
	if (before.maths) return !after.maths && /\\["']/.test(text)
	return hasNewCharacters(text)
}

/**
 * Whether a tree applies a sign or an arithmetic operator to a list or array with no text on the other
 * side: exactly where `expression.ts` now works element by element. With text on a side (`"Scores: " +
 * $list`) or a comparison the old answer stands, so a difference there is never explained.
 */
function operatesOnList(node: Node, values: Resolver): boolean {
	const valueOf = (part: Node) => {
		const result = evaluate(part, values)
		return 'value' in result ? result.value : undefined
	}
	if (node.type === 'unary' && Array.isArray(valueOf(node.operand))) return true
	if (node.type === 'binary' && !['<', '<=', '>', '>=', '<>'].includes(node.op)) {
		const [left, right] = [valueOf(node.left), valueOf(node.right)]
		const text = typeof left === 'string' || typeof right === 'string'
		if (!text && (Array.isArray(left) || Array.isArray(right))) return true
	}
	return childNodes(node).some((child) => operatesOnList(child, values))
}

/**
 * Whether a tree calls a function the old copy can't call as note maths does: one with a Sheets form of its
 * answer (`sheetsForm`, the IM functions), which the copy's Sheets-dialect call gets, or one that reads its
 * argument trees (EXACTLY), which the copy hands placeholders. Both answer differently there by
 * construction, never because the parser changed.
 */
function callsDialectFunction(node: Node): boolean {
	if (node.type === 'call') {
		const definition = functionDefinitions.get(node.name)
		if (definition && (definition.call === 'nodes' || /^(COMPLEX|IM)/.test(node.name))) return true
	}
	return childNodes(node).some(callsDialectFunction)
}

/**
 * Whether a tree calls a function that reads its argument trees (`call: 'nodes'`: EXACTLY, SIMPLIFY…),
 * where an unassigned `$x` is an unknown rather than "not assigned", as the old copy had it.
 */
function callsTreeReader(node: Node): boolean {
	if (node.type === 'call' && functionDefinitions.get(node.name)?.call === 'nodes') return true
	return childNodes(node).some(callsTreeReader)
}

/**
 * Whether text is a `=` formula (Sheets' rules) whose `==` equation reads a cell or a bare word, which a note
 * can't have: new notation the old copy's prose check doesn't look inside.
 */
function formulaHidesProseInEquation(text: string): boolean {
	const readsProse = (node: Node): boolean => node.type === 'name' || (node.type === 'reference' && !node.ref.start.absCol) || childNodes(node).some(readsProse)
	const hides = (node: Node): boolean => (node.type === 'equation' ? readsProse(node) : childNodes(node).some(hides))
	const formula = text.startsWith('=') ? parseFormula(text) : null
	return formula?.ok === true && hides(formula.node)
}

/** Whether text parses as note maths holding the new notation. */
function holdsNewText(text: string | undefined): boolean {
	const node = text === undefined ? null : parseStrict(text)
	return node !== null && text !== undefined && holdsNewNotation(node, text)
}

/** Whether `=` text is a formula only in a spreadsheet's grammar: one reading a cell or a `$…$` maths operand. */
function readsOnlyInSheet(text: string): boolean {
	return text.trimStart().startsWith('=') && parseStrict(text.replace(/^\s*=/, '')) === null && parseFormula(text.trim()).ok
}

/** Whether a calculation or formula's text (a leading `=` allowed) reads as a lone value, which asks nothing (rule 24). */
function asksNothing(text: string): boolean {
	const node = parseStrict(text.replace(/^\s*=/, ''))
	return node !== null && !isCalculation(node)
}

/**
 * Whether a power's error is Sheets' `#DIV/0!` where the old copy's was "Not a finite number": zero to a negative
 * power (`0^-1`), which divides by zero. Both are errors; the one evaluator gives Sheets' (rule 23).
 */
function zeroToNegativePower(node: Node, before: Reading, after: Reading): boolean {
	const holdsPower = (part: Node): boolean => (part.type === 'binary' && part.op === '^') || childNodes(part).some(holdsPower)
	return before.value === 'error Not a finite number' && after.value === 'error Division by zero' && holdsPower(node)
}

/** Whether a calculation or formula's text (a leading `=` allowed) is a remainder the one language refuses, naming MOD (rule 3). */
function refusesRemainder(text: string): boolean {
	return mistakeRefusal(text.replace(/^\s*=/, ''), { place: 'note' }) !== null
}

/**
 * Whether an old error is a refusal the one language words otherwise, and still refuses: `$Q1` is a variable in
 * a note now (rule 14), not "a cell", and a `=` formula reading a cell, which a note has none of, may be refused
 * by the grammar first (`{{=A1&"}}`, its string open).
 */
function changedRefusal(old: string): boolean {
	return / is a cell; write \{\{\$/.test(old) || old === 'A note has no cells to refer to.'
}

/** A `$variable` and the spaces after it, ending a text: what the variable-then-number refusal covers (`query.ts`). */
const variableThenSpace = new RegExp(String.raw`\\?\$(?:${variableNameSource})[ \t]+$`, 'u')

/**
 * Whether a calculation the one language refuses (`now`, rules 3 and 16) replaces only what the refusal is
 * for: the old parser answered nothing, or a remainder (`10 % 3`), or the stretch straight after a number's
 * comma (`5 + 1` of `1,5 + 1`), or after a `$variable` and a space (`2 + 1` of `$a 2 + 1`, which answered
 * without the variable), which the refusal now covers to the same end.
 */
function refusalReplaces(old: Item | null | undefined, now: Item & { refused?: string }): boolean {
	if (!old) return true
	const [oldExpression, nowExpression] = [old.expression ?? '', now.expression ?? '']
	if (refusedRemainder(oldExpression)) return true
	const lead = nowExpression.slice(0, old.start - now.start)
	const afterVariable = variableThenSpace.test(lead) && /^A number after /.test(now.refused ?? '')
	return old.start > now.start && (/\d,$/.test(lead) || afterVariable) && nowExpression.endsWith(oldExpression)
}

/**
 * Whether the old copy's calculation started inside a time, straight after a digit and `:` (`12:30 + 1 =` answered
 * `30 + 1`), where no calculation starts now: the same idea as rule 16's `1,5 + 1`.
 * @param start - where the old calculation started in `text`, if there was one
 */
function startedInsideTime(text: string, start: number | undefined): boolean {
	return start !== undefined && text[start - 1] === ':' && /\d/.test(text[start - 2] ?? '')
}

/** `refusalReplaces` for a line's calculation found, old and new (`findQuery`'s matches); false when the new one isn't refused. */
function refusalExplains(old: ReturnType<typeof oldFindQuery>, now: ReturnType<typeof findQuery>): boolean {
	if (!now?.refused) return false
	const asItem = (match: { expression: string; expressionStart: number; refused?: string }) => ({ start: match.expressionStart, expression: match.expression, refused: match.refused })
	return refusalReplaces(old && asItem(old), asItem(now))
}

/**
 * Whether an assignment's value is refused for `==` written to compare (`equations.ts`), so it is that refusal now,
 * as a refused remainder is, where the old copy kept the whole text: the value's own reason, nothing else's.
 */
function refusesEquationSign(text: string): boolean {
	return refusedValue(text) === equationRefused
}

/** Whether text the old parser read held a remainder (`10 % 3`) that the one language refuses (rule 3). */
function refusedRemainder(text: string | undefined): boolean {
	const node = text === undefined ? null : old.parseStrict(text)
	return node !== null && text !== undefined && holdsRemainder(fromOld(node)) && mistakeRefusal(text, { place: 'note' }) !== null
}

/** How many inputs differed in a way the new notation explains, for the summary. */
let explainedCount = 0

/** The inputs whose readings differ in a way the new notation doesn't explain. */
function unexplainedDifferences(inputs: readonly string[], parse?: (text: string) => Node | null): { text: string; before: Reading; after: Reading }[] {
	const found: { text: string; before: Reading; after: Reading }[] = []
	for (const text of inputs) {
		const before = readOld(text)
		const after = readNew(text, parse)
		if (Bun.deepEquals(before, after, true)) continue
		if (explained(text, before, after, parse)) {
			explainedCount++
			continue
		}
		found.push({ text, before, after })
		if (found.length >= 20) break
	}
	return found
}

/*
	──────────────────────────────
	      Comparing whole notes
	──────────────────────────────
	Each statement, calculation and reference is compared with the one at the same place. One that is
	new or changed must hold the new notation; a value that changed must hold it too, or apply arithmetic
	to a list with no text (now element by element), or read a variable whose value changed at that place.
*/

/** What a note reads from outside: a property is 5, any other note's value missing. */
const noteContext = {
	external: (target: ReferenceTarget): Result => (target.kind === 'property' ? { value: 5, from: target.note } : { error: 'No such note' }),
	isThisNote: (note: string) => note === 'This'
}

/** One side's scan and evaluation of a note. */
interface NoteRun {
	scan: ReturnType<typeof scan>
	/** (The old copy has no `resolverAt`, which no comparison reads.) */
	evaluation: Omit<ReturnType<typeof evaluateNote>, 'resolverAt'>
}

/** A statement, calculation or reference of a scan, as far as these checks read it. */
type Item = { start: number } & Partial<Record<'expression' | 'left' | 'right' | 'raw', string>>

/** Whether a new item holding the new notation covers an old item's whole span, as a longer calculation does. */
function grownOver(old: Item, items: Iterable<Item>): boolean {
	const end = (item: Item) => (item as { end?: number }).end ?? item.start
	return [...items].some((item) => item.start < old.start && end(item) >= end(old) && itemText(item).some(holdsNewText))
}

/**
 * What the scanner's own change of 2026-12-16 explains between two runs of one note: a plain assignment line's
 * `$` pairs only within its line now, as Live Preview reads it (Arthur: any `$a = 2` line declares;
 * `blocks.test.ts` "two assignment lines in a row"). So what the old copy read as maths across a line break from
 * or to such a line's `$` (`pairedWithAssignmentLine`) is now that assignment and whatever its other line holds,
 * and an equation after a name declared there has one unknown fewer.
 * → NOTE: kept to itself (one call in `noteDifferences`, two questions) so other allowances merge around it.
 */
function assignmentLinesApart(note: string, before: NoteRun, after: NoteRun) {
	const stretches = pairedWithAssignmentLine(note, after)
	const inStretch = (item: Item | undefined) => !!item && stretches.some(([from, to]) => item.start >= from && item.start < to)
	const oldStarts = new Set(before.scan.assignments.map((a) => a.start))
	// Each name such a line now declares, and the first place it does.
	const declared = new Map<string, number>()
	for (const a of after.scan.assignments) {
		if (inStretch(a) && !oldStarts.has(a.start) && !declared.has(a.name)) declared.set(a.name, a.start)
	}
	return {
		/** Whether a statement, calculation or reference found or gone at one place is one of that maths' (never one that changed). */
		foundOrGone: (was: Item | undefined, is: Item | undefined) => (!was || !is) && (inStretch(was) || inStretch(is)),
		/** Whether an equation reads a name such a line declares above it, so what it solves for changed. */
		solvesWithDeclared: (equation: Item) =>
			itemText(equation).some((text) =>
				[...text.matchAll(/\\?\$([\p{L}_][\p{L}\p{N}_]*)/gu)].some((m) => (declared.get(m[1]) ?? Infinity) < equation.start)
			)
	}
}

/**
 * The stretches of a note the old copy read as maths across a line break, from or to the `$` of a line the new
 * scan reads as a plain assignment (`$a = 2⏎$a^2+2=$`; see `assignmentLinesApart`). Read as the old copy reads
 * them: each paragraph's lines joined (`readBlocks`), its `$` paired by `inlineSpans`.
 * → NOTE: maps joined positions back to the note as `scan.ts` `CoverBuilder.add` does, written apart on purpose
 *   (an oracle shares no code with what it grades); the two must agree.
 * @returns each stretch as [from, to) in the note
 */
function pairedWithAssignmentLine(note: string, after: NoteRun): [number, number][] {
	const dollars = new Set(after.scan.assignments.filter((a) => a.source === 'plain' && note[a.start] === '$').map((a) => a.start))
	if (!dollars.size) return []
	const stretches: [number, number][] = []
	for (const segments of readBlocks(note).paragraphs) {
		const joined = segments.map((s) => note.slice(s.from, s.to)).join('\n')
		// Each joined position back to the note: segment k starts at starts[k] in `joined`.
		const starts: number[] = []
		let offset = 0
		for (const s of segments) {
			starts.push(offset)
			offset += s.to - s.from + 1
		}
		const toNote = (i: number) => {
			let k = starts.length - 1
			while (starts[k] > i) k--
			return segments[k].from + (i - starts[k])
		}
		for (const { from, to } of inlineSpans(joined)) {
			if (joined[from] !== '$' || !joined.slice(from, to).includes('\n')) continue
			const [start, end] = [toNote(from), toNote(to - 1)]
			if (dollars.has(start) || dollars.has(end)) stretches.push([start, end + 1])
		}
	}
	return stretches
}

/** The text a statement or calculation is written as, for the new-notation check. */
function itemText(item: Item): string[] {
	return [item.expression, item.left, item.right, item.raw].filter((text): text is string => text !== undefined)
}

/**
 * Every difference between two runs of one note that the new notation doesn't explain, described.
 * @param note - the note's text, for a difference only its characters explain (a calculation inside a time); without
 *   it none is explained so
 */
function noteDifferences(before: NoteRun, after: NoteRun, note = ''): string[] {
	const problems: string[] = []
	const apart = assignmentLinesApart(note, before, after)
	const kinds = ['assignments', 'equations', 'queries', 'references'] as const
	for (const kind of kinds) {
		// The new scan marks a bold equation that follows another (`followsEquation`), so a run of them can be one
		// system; the old copy has no such mark. That is what the equation is next to, not how it reads, and
		// `systems.test.ts` grades it, so it is left out here. Likewise an assignment's link to the formula asking
		// for its answer that is its value (`asking`): its value is graded below, as that answer.
		const comparable = ({ followsEquation: _mark, asking: _asking, ...item }: Item & { followsEquation?: boolean; asking?: unknown }): Item => item
		const byPlace = (items: readonly Item[]) => new Map(items.map((item) => [`${item.start}`, comparable(item)]))
		const old = byPlace(before.scan[kind])
		const now = byPlace(after.scan[kind])
		for (const place of new Set([...old.keys(), ...now.keys()])) {
			const was = old.get(place)
			const is = now.get(place)
			if (Bun.deepEquals(was, is, true)) continue
			if (is && itemText(is).some(holdsNewText)) continue
			// Found or gone where the old copy read maths across lines from or to a plain assignment line's `$`.
			if (apart.foundOrGone(was, is)) continue
			// An assignment's value the one language refuses as a remainder (`**$r = 10 % 3**`, rule 3).
			if (kind !== 'queries' && is && itemText(is).some(refusesRemainder)) continue
			// A maths region asking for its answer (`$\frac12$ =`) is a new kind of calculation ([[Calculate LaTeX
			// formulas]]), where the old scanner found none. One taking a calculation's place stays a difference.
			if (kind === 'queries' && !was && is && 'latex' in is && is.latex) continue
			// So is a calculation holding maths as values (`$\frac12$ + 1 =`), which takes the `=` of what asked there
			// before: the maths by itself (`3 + $x$ =`), or the calculation after it (`1/6` in `$\frac13$ + 1/6 =`).
			if (kind === 'queries' && !was && is && 'maths' in is && is.maths) continue
			const end = (item: Item) => (item as { end?: number }).end
			if (kind === 'queries' && was && !is && [...now.values()].some((q) => 'maths' in q && q.maths && end(q) === end(was))) continue
			// A calculation the one language refuses (rules 3 and 16) where the old parser answered only what the
			// refusal is for: its place taken, and the old one gone from a later start.
			const refused = (item: Item) => (item as { refused?: string }).refused !== undefined
			if (kind === 'queries' && is && refused(is) && refusalReplaces([...old.values()].find((q) => end(q) === end(is)), is)) continue
			if (kind === 'queries' && was && !is && [...now.values()].some((q) => refused(q) && end(q) === end(was) && refusalReplaces(was, q))) continue
			// A calculation is the longest stretch of maths before its `=` (Math Q10): new notation before it
			// (`(2 + 3i) * $z =`) makes it start earlier, so the old one is gone from its place but covered.
			if (was && !is && grownOver(was, now.values())) continue
			// The old copy's prose check (`readsProse`) doesn't look inside an `==` equation, so it took
			// `=DSOLVE(D($y, $t) == B1 * $y, …)` for a formula; a note has no cells, and now it is prose.
			if (was && !is && itemText(was).some(formulaHidesProseInEquation)) continue
			// No calculation starts inside a time now (`12:30 + 1 =` answered `30 + 1`): one going on from a time or a
			// ratio is refused from its start, saying how to write it.
			if (kind === 'queries' && was && startedInsideTime(note, was.start)) continue
			const fromTime = (item: Item) => refused(item) && /^\d+(?::\d+)+/.test(item.expression ?? '')
			if (kind === 'queries' && !was && is && fromTime(is)) continue
			// A lone value asks nothing now, with a `=` before it or ` =` after (`={1, 2}`, `=#N/A`: rule 24).
			if (kind === 'queries' && was && !is && itemText(was).some(asksNothing)) continue
			// An `=` line only a spreadsheet's grammar reads (`=$A$1`, `=$1+1$`): the old copy's `isFormula` asks the live
			// spreadsheet parser, which has cells and `$…$` maths operands (`formula-maths.ts`); a note reads neither.
			if (kind === 'queries' && was && !is && itemText(was).some(readsOnlyInSheet)) continue
			problems.push(`${kind} at ${place}: ${JSON.stringify(was)} became ${JSON.stringify(is)}`)
		}
	}
	const valued = [
		...after.scan.assignments.map((item) => ({ item, key: `assignment ${item.name} ${item.start}`, value: (run: NoteRun) => run.evaluation.assignments.find((a) => a.name === item.name && a.start === item.start)?.result })),
		...after.scan.equations.map((item) => ({ item, key: `equation ${item.start}`, value: (run: NoteRun) => run.evaluation.assignments.find((a) => a.equation && a.start === item.start)?.result })),
		...after.scan.queries.map((item) => ({ item, key: `answer ${item.start}`, value: (run: NoteRun) => run.evaluation.answers.find((a) => a.query.start === item.start)?.result })),
		...after.scan.references.map((item) => ({ item, key: `reference ${item.start}`, value: (run: NoteRun) => run.evaluation.resolve(item.target, item.start) }))
	]
	for (const { item, key, value } of valued) {
		const was = value(before)
		const is = value(after)
		// An equation that is solved on one side only is a difference too: what it solves for changed. A run of
		// them solved now as one system (`fromSystem`) is that feature's, graded by `systems.test.ts`.
		const solvedOnOneSide = key.startsWith('equation') && Boolean(was) !== Boolean(is)
		const fromSystem = after.evaluation.assignments.some((a) => a.equation && a.start === item.start && a.fromSystem)
		// Leaving bound names out can only let an equation be solved that wasn't, never the reverse.
		const gainedByBoundNames = !was && Boolean(is) && leavesOutBoundNames(item)
		if (solvedOnOneSide && !fromSystem && !gainedByBoundNames && !apart.solvesWithDeclared(item)) {
			problems.push(`${key}: ${was ? resultKey(was) : 'unsolved'} became ${is ? resultKey(is) : 'unsolved'}`)
			continue
		}
		if (!was || !is || resultKey(was) === resultKey(is)) continue
		if (valueChangeExplained(item, before, after, was, is)) continue
		// An assignment whose value is a formula asking for its answer (`**$r = $\frac12$ =**`), or with it written
		// after it (`$\frac12$ = 0.5`), takes that answer now, where it held its text: exactly that formula's answer.
		// (Its text is checked on its own too, so a link the scan made wrongly is no explanation.)
		const { asking, expression } = item as { asking?: Query; expression?: string }
		const asks = asking && expression !== undefined && asksForFormulaAnswer(expression)
		if (key.startsWith('assignment') && asks && resultKey(askedAnswer(asking, after, item.start)) === resultKey(is)) continue
		problems.push(`${key}: ${resultKey(was)} became ${resultKey(is)}`)
	}
	return problems
}

/** The answer of the formula an assignment asked for (`Assignment.asking`), with the note's values at the assignment. */
function askedAnswer(query: Query, run: NoteRun, at: number): Result {
	const values: Resolver = {
		variable: (name) => run.evaluation.valueAt(name, at),
		reference: (target) => run.evaluation.resolve(target, at)
	}
	return calculateQuery(query, values)
}

/**
 * Whether an equation's unknowns changed only by leaving out names a function binds of its own (`freeVariablesOf`,
 * ODE's $t, INTEGRAL's unknown), which the old copy counted as unknowns: then what it solves for changed.
 */
function leavesOutBoundNames(item: Item): boolean {
	const [left, right] = [item.left, item.right].map((side) => (side === undefined ? null : parseStrict(side)))
	if (!left || !right) return false
	const difference: Node = { type: 'binary', op: '-', left, right, start: 0, end: 0 }
	const all = variablesOf(difference, () => true)
	const free = freeVariablesOf(difference, () => true)
	return free.size < all.size && [...free].every((name) => all.has(name))
}

/**
 * Whether an item's changed value comes from the new notation, from list arithmetic, from a function the old
 * copy calls in another dialect (`callsDialectFunction`), from a date function's answer now being a date with
 * the same serial, or from a variable that changed.
 */
function valueChangeExplained(item: Item, before: NoteRun, after: NoteRun, was: Result, is: Result): boolean {
	const texts = itemText(item)
	if (texts.some((text) => holdsNewText(text) || refusesRemainder(text))) return true
	if ('error' in was && 'error' in is && changedRefusal(was.error)) return true
	// A date function's answer is a date now: the same serial, shown as a date.
	const callsDates = texts.some((text) => {
		const node = parseStrict(text)
		return node !== null && callsDateFunction(node)
	})
	if (callsDates && 'value' in was && 'value' in is && Bun.deepEquals(asSerials(was.value), asSerials(is.value), true)) return true
	const at = item.start
	const values: Resolver = {
		variable: (name) => after.evaluation.valueAt(name, at),
		reference: (target) => after.evaluation.resolve(target, at),
		calculation: (target) => after.evaluation.resolve(target, at)
	}
	if (texts.some((text) => {
		// A `=` formula follows Sheets' rules on both sides, so only a function that reads trees can explain its
		// change (`=SIMPLIFY($x)` reads `$x` as an unknown, where the old copy said it isn't assigned).
		if (text.startsWith('=')) {
			const formula = parseFormula(text)
			return formula.ok && callsTreeReader(formula.node)
		}
		const node = parseStrict(text)
		const oneLanguage = node !== null && (readsErrorCode(node) || operatesOnText(node, values) || comparesAsSheets(node, values))
		return node !== null && (operatesOnList(node, values) || callsDialectFunction(node) || oneLanguage)
	})) return true
	const names = texts.flatMap((text) => [...text.matchAll(/\\?\$([\p{L}_][\p{L}\p{N}_]*)/gu)].map((m) => m[1]))
	return names.some((name) => resultKey(before.evaluation.valueAt(name, at)) !== resultKey(after.evaluation.valueAt(name, at)))
}

/*
	──────────────────────────────
	           The tests
	──────────────────────────────
*/

let inputs: string[] = []
let notes: string[] = []
let harvestedCount = 0

beforeAll(async () => {
	setSystemTime(new Date('2026-12-11T12:00:00Z'))
	;({ inputs, notes, harvested: harvestedCount } = await corpus())
})

afterAll(() => {
	setSystemTime()
})

describe('the old note parser against the new one', () => {
	test('the corpus is large, and much of it is maths', () => {
		const parsed = inputs.filter((text) => old.parseStrict(text) !== null).length
		if (Bun.env.NOTE_SYNTAX_SUMMARY) console.log(`differential: ${harvestedCount} literals, ${inputs.length} inputs (${parsed} maths), ${notes.length} notes`)
		expect(harvestedCount).toBeGreaterThan(10000)
		expect(inputs.length).toBeGreaterThan(50000)
		expect(parsed).toBeGreaterThan(25000)
		expect(notes.length).toBeGreaterThan(1000)
	})

	test('the oracle notices: a parser that reads `-` as `+` differs, and so do ones that refuse a power or a string', () => {
		const swapped = (text: string) => {
			const node = parseStrict(text)
			return node?.type === 'binary' && node.op === '-' ? { ...node, op: '+' as const } : node
		}
		const noPower = (text: string) => (text.includes('^') ? null : parseStrict(text))
		const noStrings = (text: string) => (text.includes('"') ? null : parseStrict(text))
		// `10 % 3` is refused by every parser here, as the one language refuses it (rule 3): that explains itself.
		const sample = ['1 - 2', '$a - $b', '2 ^ 3', '10 % 3', '2 + 2']
		expect(unexplainedDifferences(sample, swapped).map((d) => d.text)).toEqual(['1 - 2', '$a - $b'])
		expect(unexplainedDifferences(sample, noPower).map((d) => d.text)).toEqual(['2 ^ 3'])
		// Only a `\"` the old parser read as an escaped quote explains a string refused now (rule 10).
		expect(unexplainedDifferences(['"a" + 1', '"a\\"b"'], noStrings).map((d) => d.text)).toEqual(['"a" + 1'])
		// A refusal explains only what it is for: the stretch after a number's comma, or a remainder, never a
		// sentence's own calculation it would take the place of (`$total` in `Scores 3,4,5 $total =`).
		expect(refusalReplaces({ start: 2, expression: '5 + 1' }, { start: 0, expression: '1,5 + 1' })).toBe(true)
		expect(refusalReplaces({ start: 0, expression: '10 % 3' }, { start: 0, expression: '10 % 3' })).toBe(true)
		expect(refusalReplaces({ start: 13, expression: '$total' }, { start: 11, expression: '5 $total' })).toBe(false)
		expect(refusalReplaces({ start: 0, expression: '2 + 2' }, { start: 0, expression: '2 + 2' })).toBe(false)
		const besideRefused = "A number after $a isn't multiplied by it: write $a * 2"
		expect(refusalReplaces({ start: 3, expression: '2 + 1' }, { start: 0, expression: '$a 2 + 1', refused: besideRefused })).toBe(true)
		expect(refusalReplaces({ start: 5, expression: '2 + 1' }, { start: 0, expression: '2 $a 2 + 1', refused: besideRefused })).toBe(true)
		expect(refusalReplaces({ start: 5, expression: '2 + 1' }, { start: 0, expression: '$a + 2 + 1', refused: besideRefused })).toBe(false)
		// Only that refusal: another at the same place explains nothing.
		expect(refusalReplaces({ start: 3, expression: '2 + 1' }, { start: 0, expression: '$a 2 + 1', refused: 'Some other reason' })).toBe(false)
		// A date explains a changed tree only where it stands in for the old subtractions; `5 * 2026-12-24`
		// regrouped the 5 too (it was (5 * 2026) - 12 - 24), so it must be looked at, not waved through. A sign on a
		// date stands in for them too (`- 2026-12-01` was (-2026) - 12 - 1), but not past an operator before it.
		expect(unexplainedDifferences(['2026-12-24 - 1', '5 * 2026-12-24', '- 2026-12-01', '3 * - 2026-12-01']).map((d) => d.text)).toEqual([
			'5 * 2026-12-24',
			'3 * - 2026-12-01'
		])
		// Only the units notation's own pieces explain text that now reads: not words, numbers or operators.
		expect(['5 km +', '$5 +', '2026-12-24 -', '5 km in mi'].map(hasNewCharacters)).toEqual([true, true, true, true])
		expect(['5 +', '$a + (', 'SUM(1,', '5 apples'].map(hasNewCharacters)).toEqual([false, false, false, false])
		// The paper notation, percentages and words are told from old notation by how a node was written: every
		// one of them counts as new, and no tree the old parser could make does (a call in any case, brackets,
		// signs, the remainder).
		const paper = ['2 $x', '3($a)', '5!', '√4', '3²', 'π', 'e + 1', '20% of 5', '1 + 2%', 'half of 4', '3 × 2', '6 ÷ 2', '−1', '1 ≥ 2', '1 ± 2']
		expect(paper.filter((text) => !holdsNewText(text))).toEqual([])
		const plain = ['2 * $x', '5', '1 - 2', '(1)+(2)', '10 % 3', 'sum(1)', 'Sum(1, 2)', '-1', '+1', '2^3', '$a >= 2', '$a<>1', '"a" + "b"', '{{$a}} * 2', '(-1)^2', '( -$x)', '(SUM(1))', '((+2))']
		expect(plain.filter((text) => holdsNewText(text))).toEqual([])
		expect(['5!', '√', 'π π', '3² 3', 'half of 4 4', 'e +'].map(hasNewCharacters)).toEqual([true, true, true, true, true, true])
		expect(['5 +', '$a + (', 'the e', 'e', '5 ²'].map(hasNewCharacters)).toEqual([false, false, false, false, false])
	})

	test('every input reads, parses and evaluates as it did, but for the new notation', () => {
		explainedCount = 0
		expect(unexplainedDifferences(inputs)).toEqual([])
		if (Bun.env.NOTE_SYNTAX_SUMMARY) console.log(`differential: ${explainedCount} inputs differ only where the new notation explains it`)
	}, 120_000)

	test('no text the old parser read holds the paper notation, percentages or words, unless one of their tokens is in it', () => {
		// The premise of waving a difference through as new notation: a tree of old notation is never taken for
		// it. Measured over the whole corpus, so a detector too lax for some written form is caught.
		const taken = inputs.filter((text) => {
			const node = old.parseStrict(text) === null ? null : parseStrict(text)
			return node !== null && !hasNotationTokens(text) && holdsPaperNotation(node, text)
		})
		expect(taken.slice(0, 20)).toEqual([])
	}, 120_000)

	test('the new notation is all that new text reads as', () => {
		const accepted = inputs.filter((text) => old.parseStrict(text) === null && parseStrict(text) !== null)
		expect(accepted.length).toBeGreaterThan(100)
		expect(accepted.filter((text) => !holdsNewNotation(parseStrict(text)!, text))).toEqual([])
	}, 120_000)

	test("every tree's positions nest inside its parent's and cover the text", () => {
		const broken = inputs.filter((text) => {
			const node = parseStrict(text)
			if (!node) return false
			const trimmed = { start: text.length - text.trimStart().length, end: text.trimEnd().length }
			return node.start !== trimmed.start || node.end !== trimmed.end || !spansNest(node, text)
		})
		expect(broken.slice(0, 20)).toEqual([])
	}, 120_000)

	test('every line asks for the same calculation, and every assignment keeps the same expression', () => {
		const lines = inputs.filter((text) => !text.includes('\n'))
		const differ: unknown[] = []
		for (const line of lines) {
			const before = [oldFindQuery(line), oldAssignedExpression(line), oldParseEquation(line)] as const
			const query = findQuery(line)
			const assigned = assignedExpression(line)
			const equation = parseEquation(line)
			const after = [query, assigned, equation] as const
			if (Bun.deepEquals(before, after, true)) continue
			// Each part that differs must now hold the new notation: the calculation found, the assigned
			// expression, or a side of the equation. Or the one language refuses it, saying why (`10 % 3`,
			// `1,5 + 1`: rules 3 and 16): a calculation found and refused, an old expression a remainder.
			const explainedParts = [
				Bun.deepEquals(before[0], query, true) || holdsNewText(query?.expression) || refusalExplains(before[0], query) || startedInsideTime(line, before[0]?.expressionStart),
				Bun.deepEquals(before[1], assigned, true) || holdsNewText(assigned) || refusedRemainder(before[1]) || refusesEquationSign(assigned),
				Bun.deepEquals(before[2], equation, true) || holdsNewText(equation?.left) || holdsNewText(equation?.right)
			]
			if (explainedParts.every(Boolean)) continue
			differ.push({ line, before, after })
			if (differ.length >= 20) break
		}
		expect(differ).toEqual([])
	}, 120_000)

	test('the note comparison notices a change, and lets only the new notation explain one', () => {
		const oldRun = (note: string): NoteRun => {
			const found = oldScan(note)
			return { scan: found, evaluation: oldEvaluateNote(found, noteContext) }
		}
		const newRun = (note: string): NoteRun => {
			const found = scan(note)
			return { scan: found, evaluation: evaluateNote(found, noteContext) }
		}
		// An array assigned, a function of it, and arithmetic on it: all three answers change, all explained.
		const arrays = '**$m = {1, 2}**\nTotal SUM($m) =\nTwice $m * 2 ='
		expect(Bun.deepEquals(oldRun(arrays).evaluation.answers.map((a) => a.result), newRun(arrays).evaluation.answers.map((a) => a.result))).toBe(false)
		expect(noteDifferences(oldRun(arrays), newRun(arrays))).toEqual([])
		// A different calculation at the same place, and a changed value, without the new notation: both caught.
		expect(noteDifferences(oldRun('**$a = 2**\nThen $a + 1 ='), newRun('**$a = 2**\nThen $a + 2 ='))).toHaveLength(2)
		// A changed assignment is caught (its text and its value); the answer reading it is put down to it.
		expect(noteDifferences(oldRun('**$a = 2**\nThen $a + 1 ='), newRun('**$a = 3**\nThen $a + 1 ='))).toHaveLength(2)
		// Plain assignment lines the old copy read as one formula across lines declare now, and the maths on the
		// next line asks (2026-12-16): explained, with the answers reading them. A changed calculation after them,
		// or a changed assignment in them, is still caught.
		for (const pair of ['$a = 1\n$b = 2\nThen $a + $b =', '$a = 2\n$a^2+2=$']) {
			expect(oldRun(pair).scan.assignments).toEqual([])
			expect(newRun(pair).scan.assignments).toHaveLength(pair.startsWith('$a = 1') ? 2 : 1)
			expect(noteDifferences(oldRun(pair), newRun(pair), pair)).toEqual([])
		}
		const pair = '$a = 1\n$b = 2\nThen $a + 1 ='
		expect(noteDifferences(oldRun(pair), newRun(pair.replace('+ 1', '+ 2')), pair)).toHaveLength(1)
		expect(noteDifferences(newRun(pair), newRun(pair.replace('$b = 2', '$b = 3')), pair)).toHaveLength(2)
		// Only an equation below such a declaration solves for something else because of it.
		const around = '**$a + $c = 10**\n\n$a = 1\n$b = 2\n\n**$a + $d = 5**'
		const apart = assignmentLinesApart(around, oldRun(around), newRun(around))
		expect(newRun(around).scan.equations.map((e) => apart.solvesWithDeclared(e))).toEqual([false, true])
		// A calculation that now starts earlier, over an imaginary number, is explained (Math Q10)…
		const grown = '**$z = 2**\n(2 + 3i) * $z ='
		expect(oldRun(grown).scan.queries[0]?.expression).toBe('$z')
		expect(noteDifferences(oldRun(grown), newRun(grown))).toEqual([])
		// …but one that starts earlier with no new notation is caught (both the one gone and the one new), and so
		// is one that is simply gone.
		expect(noteDifferences(oldRun('Then x 1 + 2 ='), newRun('Then 0 + 1 + 2 ='))).toHaveLength(2)
		expect(noteDifferences(oldRun('Then 1 + 2 ='), newRun('Then 1 + 2'))).toHaveLength(1)
		// A run of bold equations is now one system: its mark and the answers it gives are explained, but a changed
		// equation in it is still caught.
		const system = '**$a + $b = 10**\n**$a - $b = 2**\nThen $a ='
		expect(newRun(system).scan.equations[1]).toMatchObject({ followsEquation: true })
		expect(noteDifferences(oldRun(system), newRun(system))).toEqual([])
		expect(noteDifferences(oldRun(system), newRun(system.replace('2**', '4**')))).not.toEqual([])
		// An equation reading ODE's own $y and $t is now solved for $e alone: explained. One solved now with no
		// bound name to leave out, or no longer solved, is caught.
		const bound = '**INDEX(ODE(-$y, $y, $t, 0, 1, $e, 1), 3, 2) = 0.5**\nThen $e ='
		expect([Boolean(oldRun(bound).evaluation.assignments[0]), Boolean(newRun(bound).evaluation.assignments[0])]).toEqual([false, true])
		expect(noteDifferences(oldRun(bound), newRun(bound))).toEqual([])
		expect(noteDifferences(newRun(bound), oldRun(bound)).some((problem) => problem.startsWith('equation 0: value'))).toBe(true)
		const nowSolved = noteDifferences(oldRun('**$s = 1**\n**$q + $r = 3**'), newRun('**$r = 1**\n**$q + $r = 3**'))
		expect(nowSolved).toContain('equation 11: unsolved became value 2  ')
		// A formula gone because the cell it reads sits inside an equation is explained; one gone without one
		// isn't, nor is one with an equation that reads no cell.
		const hidden = '=DSOLVE(D($y, $t) == B1 * $y, $y, $t)'
		expect([oldRun(hidden).scan.queries.length, newRun(hidden).scan.queries.length]).toEqual([1, 0])
		expect(noteDifferences(oldRun(hidden), newRun(hidden))).toEqual([])
		expect(noteDifferences(oldRun('=SUM(1, 2)'), newRun('=SUM(1, B2)'))).toHaveLength(1)
		expect(noteDifferences(oldRun('=FINDROOT($x == 2, $x)'), newRun('Then'))).toHaveLength(1)
		// D(…) is notation only in the equations of ODE and DSOLVE, not in their other arguments or anywhere else.
		const derivatives = (text: string) => holdsDerivativeNotation(parseStrict(text)!)
		expect(['ODE(D($y, $t) + 1, $y, $t, 0, 0, 1, 1)', '2 * DSOLVE(D($y, $t) == $y, $y, $t)'].map(derivatives)).toEqual([true, true])
		expect(['ODE(-$y, $y, $t, 0, D(1), 1)', 'D($y, $t) + 1', 'SUM(D($y, $t))'].map(derivatives)).toEqual([false, false, false])
	})

	test('whole notes scan and evaluate as they did, but where the new notation explains a difference', () => {
		const context = noteContext
		const differ: unknown[] = []
		let explainedNotes = 0
		for (const note of notes) {
			const [oldFound, oldValues] = sameRandom(() => {
				const found = oldScan(note)
				return [found, oldEvaluateNote(found, context)] as const
			})
			const [found, values] = sameRandom(() => {
				const found = scan(note)
				return [found, evaluateNote(found, context)] as const
			})
			const problems = noteDifferences({ scan: oldFound, evaluation: oldValues }, { scan: found, evaluation: values }, note)
			if (problems.length) differ.push({ note: note.slice(0, 300), problems: problems.slice(0, 3) })
			else if (!Bun.deepEquals(oldFound, found, true)) explainedNotes++
			if (differ.length >= 5) break
		}
		if (Bun.env.NOTE_SYNTAX_SUMMARY) console.log(`differential: ${explainedNotes} notes differ only where the new notation explains it`)
		expect(differ).toEqual([])
	}, 120_000)
})
