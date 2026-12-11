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
	  holds an array literal (`{1, 2}`) or an equation (`==` in an argument). Each one is checked to be
	  exactly that; anything else is a regression and fails with the inputs listed.
	→ NOTE: the comparators are first run against a deliberately broken parser, so a comparator that could
	  only ever pass is caught (see "the oracle notices").
*/

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test'
import { join } from 'node:path'
import { complex, exact } from '../../math/value'
import { valueKey } from '../../math/value-key'
import { childNodes, type Node } from '../../sheets/engine/parse'
import type { BraceTarget } from '../brace'
import { evaluateNote } from '../evaluate'
import { callsUnknownFunction, evaluate, hasComparison, isCalculation, parseStrict, readsAsNoteMaths, variablesOf, type Resolver, type Result } from '../expression'
import { findQuery } from '../query'
import type { ReferenceTarget } from '../reference'
import { assignedExpression, parseEquation, scan } from '../scan'
import { evaluateNote as oldEvaluateNote } from './base/evaluate'
import * as old from './base/expression'
import { findQuery as oldFindQuery } from './base/query'
import { assignedExpression as oldAssignedExpression, parseEquation as oldParseEquation, scan as oldScan } from './base/scan'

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

/** A result as comparable text. */
function resultKey(result: Result): string {
	return 'error' in result ? `error ${result.error}` : `value ${valueKey(result.value)} ${result.from ?? ''} ${result.property ?? ''}`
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

/** A new tree without its positions. */
function withoutSpans(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(withoutSpans)
	if (typeof node !== 'object' || node === null || !('type' in node)) return node
	const { start: _start, end: _end, ...rest } = node as Node
	return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, key === 'target' ? value : withoutSpans(value)]))
}

/** Whether a tree holds notation the old parser didn't have: an array literal or an equation. */
function holdsNewNotation(node: Node): boolean {
	return node.type === 'array' || node.type === 'equation' || childNodes(node).some(holdsNewNotation)
}

/** Whether a tree's positions are sane: each part inside its parent, the root covering the text. */
function spansNest(node: Node, text: string, outer = { start: 0, end: text.length }): boolean {
	if (node.start < outer.start || node.end > outer.end || node.start >= node.end) return false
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
 * Whether text has the new notation's characters: `==`, or a `{` or `}` that isn't part of a `{{…}}`.
 * Only such text may answer differently at all.
 */
function hasNewCharacters(text: string): boolean {
	if (text.includes('==')) return true
	let rest = text
	for (let before = ''; before !== rest; ) {
		before = rest
		rest = rest.replace(/\{\{[^{}]*\}\}/g, '')
	}
	return /[{}]/.test(rest.replace(/\{\{|\}\}/g, ''))
}

/** A difference the new notation explains: the old parser refused text that now holds an array or equation. */
function explained(text: string, before: Reading, parse: (text: string) => Node | null = parseStrict): boolean {
	if (before.parsed) return false
	const node = parse(text)
	if (node) return holdsNewNotation(node)
	// Not maths either way, but its pieces now read: only the new pieces (`{`, `}`, `==`) can make that so.
	return !before.maths && hasNewCharacters(text)
}

/** The inputs whose readings differ in a way the new notation doesn't explain. */
function unexplainedDifferences(inputs: readonly string[], parse?: (text: string) => Node | null): { text: string; before: Reading; after: Reading }[] {
	const found: { text: string; before: Reading; after: Reading }[] = []
	for (const text of inputs) {
		const before = readOld(text)
		const after = readNew(text, parse)
		if (Bun.deepEquals(before, after, true) || explained(text, before, parse)) continue
		found.push({ text, before, after })
		if (found.length >= 20) break
	}
	return found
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

	test('the oracle notices: a parser that reads `-` as `+` differs, and so does one that refuses `%`', () => {
		const swapped = (text: string) => {
			const node = parseStrict(text)
			return node?.type === 'binary' && node.op === '-' ? { ...node, op: '+' as const } : node
		}
		const noRemainder = (text: string) => (text.includes('%') ? null : parseStrict(text))
		const sample = ['1 - 2', '$a - $b', '10 % 3', '2 + 2']
		expect(unexplainedDifferences(sample, swapped).map((d) => d.text)).toEqual(['1 - 2', '$a - $b'])
		expect(unexplainedDifferences(sample, noRemainder).map((d) => d.text)).toEqual(['10 % 3'])
	})

	test('every input reads, parses and evaluates as it did, but for the new notation', () => {
		expect(unexplainedDifferences(inputs)).toEqual([])
	}, 120_000)

	test('the new notation is all that new text reads as', () => {
		const accepted = inputs.filter((text) => old.parseStrict(text) === null && parseStrict(text) !== null)
		expect(accepted.length).toBeGreaterThan(100)
		expect(accepted.filter((text) => !holdsNewNotation(parseStrict(text)!))).toEqual([])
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
			const before = [oldFindQuery(line), oldAssignedExpression(line), oldParseEquation(line)]
			const after = [findQuery(line), assignedExpression(line), parseEquation(line)]
			if (Bun.deepEquals(before, after, true)) continue
			// An equation in an argument, or an array, may now be the calculation or the assigned value.
			if (hasNewCharacters(line)) continue
			differ.push({ line, before, after })
			if (differ.length >= 20) break
		}
		expect(differ).toEqual([])
	}, 120_000)

	test('whole notes scan and evaluate as they did', () => {
		const context = {
			external: (target: ReferenceTarget): Result => (target.kind === 'property' ? { value: 5, from: target.note } : { error: 'No such note' }),
			isThisNote: (note: string) => note === 'This'
		}
		/** A note's scan and every value in it, as comparable data. */
		const summary = (s: ReturnType<typeof scan>, e: ReturnType<typeof evaluateNote>) => ({
			scan: s,
			assignments: e.assignments.map((a) => [a.name, a.start, resultKey(a.result)]),
			answers: e.answers.map((a) => [a.query.start, resultKey(a.result)]),
			references: s.references.map((r) => resultKey(e.resolve(r.target, r.start)))
		})
		const differ: unknown[] = []
		for (const note of notes) {
			const before = sameRandom(() => {
				const s = oldScan(note)
				return summary(s, oldEvaluateNote(s, context))
			})
			const after = sameRandom(() => {
				const s = scan(note)
				return summary(s, evaluateNote(s, context))
			})
			if (Bun.deepEquals(before, after, true) || hasNewCharacters(note)) continue
			differ.push({ note, before, after })
			if (differ.length >= 5) break
		}
		expect(differ).toEqual([])
	}, 120_000)
})
