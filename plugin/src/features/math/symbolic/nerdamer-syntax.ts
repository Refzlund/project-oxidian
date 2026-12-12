/*
	──────────────────────────────
	   nerdamer's syntax, both ways
	──────────────────────────────
	The one place an expression tree (`SymNode`) is written as nerdamer's text and nerdamer's answer is
	read back into a tree. It imports no library, so the main thread can check a tree before posting a job
	(`writeProblem`) and the tests run it without a worker; the jobs (`engines/jobs/nerdamer.ts`) call it.

	→ KEY: unknowns travel as `v0`, `v1`… in the order of their names. A note's names (`x²`, `rate`, `θ`,
	  `e`, `pi`, `i`) are not all names nerdamer can read, and some are nerdamer's own constants.
	→ KEY: only the functions in `toNerdamer` cross, each with the same meaning on both sides (radians for
	  the trigonometry; LN is nerdamer's `log`; Sheets' LOG has base 10 unless given one). Anything else
	  can't be written: the main thread works a call without unknowns out to its value first
	  (`functions/symbolic.ts`), so only a call around an unknown is refused.
	→ KEY: the text written is bracketed everywhere, so nerdamer's precedence never has to agree with ours.
	→ NOTE: the reader takes only what nerdamer 2.1.0 writes for these jobs (numbers, `v0`, `e`, `pi`, `i`,
	  the functions back from `fromNerdamer`, `+ - * / ^` and brackets). Anything else (a vector, a
	  function Oxidian has no name for) fails the job with a reason rather than guessing.
*/

import { complex, exact, type Scalar } from '../value'
import type { SymNode } from './node'

/*
	──────────────────────────────
	          Writing
	──────────────────────────────
*/

/** The functions that cross, by their note name: nerdamer's name for each. LOG, LOG10, POWER and PI are written by hand. */
const toNerdamer: Readonly<Record<string, string>> = {
	SIN: 'sin',
	COS: 'cos',
	TAN: 'tan',
	COT: 'cot',
	SEC: 'sec',
	CSC: 'csc',
	ASIN: 'asin',
	ACOS: 'acos',
	ATAN: 'atan',
	ACOT: 'acot',
	SINH: 'sinh',
	COSH: 'cosh',
	TANH: 'tanh',
	COTH: 'coth',
	SECH: 'sech',
	CSCH: 'csch',
	ASINH: 'asinh',
	ACOSH: 'acosh',
	ATANH: 'atanh',
	ACOTH: 'acoth',
	LN: 'log',
	EXP: 'exp',
	SQRT: 'sqrt',
	ABS: 'abs',
	// The calculus functions' answers hold these (D(ABS($x)) is SIGN($x), ∫ e^(-x²) has ERF), and must cross
	// again when an answer is worked with. One argument each: Sheets' two-argument ERF stays out.
	SIGN: 'sign',
	ERF: 'erf'
}

/** How many arguments each function written by hand takes: LOG's base is optional. */
const handWritten: Readonly<Record<string, readonly [number, number]>> = { LOG: [1, 2], LOG10: [1, 1], POWER: [2, 2], PI: [0, 0] }

/**
 * Whether a function can be part of a tree sent to nerdamer (with the argument count it is given).
 * @param name - the function's upper-case name
 */
export function crossesToNerdamer(name: string, argCount: number): boolean {
	if (name in toNerdamer) return argCount === 1
	const counts = handWritten[name]
	return counts !== undefined && argCount >= counts[0] && argCount <= counts[1]
}

/** The names of the functions that cross, for messages. */
export const crossingNames: readonly string[] = [...Object.keys(toNerdamer), ...Object.keys(handWritten)].sort()

/** A tree written as nerdamer's text, with the unknowns' names in the order `v0`, `v1`… stand for them. */
export interface NerdamerText {
	/** nerdamer's syntax, fully bracketed. */
	text: string
	/** The note names (without `$`) of `v0`, `v1`…, sorted. */
	names: string[]
}

/**
 * @description Why a tree can't be written for nerdamer, or null when it can: a constant that isn't a number
 * (text, TRUE, a quantity, a date…), a number that isn't finite, or a function that doesn't cross.
 * @returns the reason, worded for the person who wrote the calculation
 */
export function writeProblem(node: SymNode): string | null {
	switch (node.type) {
		case 'value':
			return constantProblem(node.value)
		case 'symbol':
			return null
		case 'unary':
			return writeProblem(node.operand)
		case 'binary':
			return writeProblem(node.left) ?? writeProblem(node.right)
		case 'call':
			if (!crossesToNerdamer(node.name, node.args.length)) {
				return `${node.name} can't be worked with symbolically around an unknown. These can: ${crossingNames.join(', ')}.`
			}
			for (const arg of node.args) {
				const problem = writeProblem(arg)
				if (problem) return problem
			}
			return null
	}
}

/** Why a constant can't be written, or null: only finite numbers, exact numbers and complex numbers can. */
function constantProblem(value: Scalar): string | null {
	if (typeof value === 'number') return Number.isFinite(value) ? null : `${value} isn't a number an expression can hold.`
	if (typeof value === 'object' && value !== null && 'kind' in value && (value.kind === 'exact' || value.kind === 'complex')) {
		return value.kind === 'complex' && !(Number.isFinite(value.re) && Number.isFinite(value.im)) ? 'That complex number isn’t finite.' : null
	}
	if (typeof value === 'string') return `"${value}" is text, which can't be part of an expression.`
	if (typeof value === 'boolean') return `${value ? 'TRUE' : 'FALSE'} can't be part of an expression.`
	if (value === null) return null
	if (typeof value === 'object' && 'error' in value) return value.message ? `${value.error} ${value.message}` : value.error
	return `A ${(value as { kind: string }).kind} can't be part of an expression.`
}

/**
 * @description A tree as nerdamer's text.
 * @returns the text and the names its `v0`, `v1`… stand for
 * @throws Error with `writeProblem`'s reason when the tree can't be written (the main thread checks first)
 * @example writeNerdamer(tree of `$x^2 + 1/3`) // { text: '((v0)^(2))+((1/3))', names: ['x'] }
 */
export function writeNerdamer(node: SymNode): NerdamerText {
	const problem = writeProblem(node)
	if (problem) throw new Error(problem)
	const names = [...unknownsOf(node)].sort()
	const index = new Map(names.map((name, i) => [name, i]))
	return { text: written(node, index), names }
}

/**
 * @description A tree as nerdamer's text with names already given (`writeNerdamer`'s), for a job that sends
 * nerdamer a part of its answer back (CANCEL's top and bottom).
 * @param names - the names `v0`, `v1`… stand for; every unknown in the tree must be among them
 * @throws Error for an unknown not among them, or a tree that can't be written
 */
export function writeWithNames(node: SymNode, names: readonly string[]): string {
	const problem = writeProblem(node)
	if (problem) throw new Error(problem)
	return written(node, new Map(names.map((name, i) => [name, i])))
}

/** The names of a tree's unknowns. */
export function unknownsOf(node: SymNode, into = new Set<string>()): Set<string> {
	if (node.type === 'symbol') into.add(node.name)
	else if (node.type === 'unary') unknownsOf(node.operand, into)
	else if (node.type === 'binary') {
		unknownsOf(node.left, into)
		unknownsOf(node.right, into)
	} else if (node.type === 'call') for (const arg of node.args) unknownsOf(arg, into)
	return into
}

/** A checked tree's text; `index` gives each unknown's number. */
function written(node: SymNode, index: ReadonlyMap<string, number>): string {
	switch (node.type) {
		case 'value':
			return constantText(node.value)
		case 'symbol': {
			const at = index.get(node.name)
			if (at === undefined) throw new Error(`The unknown $${node.name} has no name for nerdamer.`)
			return `v${at}`
		}
		case 'unary':
			return `(-${written(node.operand, index)})`
		case 'binary':
			return `(${written(node.left, index)}${node.op}${written(node.right, index)})`
		case 'call': {
			const args = node.args.map((arg) => written(arg, index))
			switch (node.name) {
				case 'PI':
					return 'pi'
				case 'POWER':
					return `(${args[0]}^${args[1]})`
				case 'LOG':
					return `log(${args[0]},${args[1] ?? '10'})`
				case 'LOG10':
					return `log(${args[0]},10)`
				default:
					return `${toNerdamer[node.name]}(${args.join(',')})`
			}
		}
	}
}

/** A constant's text: a float as JavaScript writes it (nerdamer reads `1e+21`), a fraction `(1/3)`, a complex number `(re+(im)*i)`. */
function constantText(value: Scalar): string {
	if (value === null) return '0'
	// (`String(-0)` is `0`.)
	if (typeof value === 'number') return value < 0 ? `(${value})` : String(value)
	const rich = value as { kind: string; num?: bigint; den?: bigint; re?: number; im?: number }
	if (rich.kind === 'exact') return rich.den === 1n ? `(${rich.num})` : `(${rich.num}/${rich.den})`
	return `((${rich.re})+(${rich.im})*i)`
}

/*
	──────────────────────────────
	          Reading
	──────────────────────────────
*/

/** nerdamer answered something Oxidian can't read back (`Si(x)`, a list): a caller may take it as no answer. */
export class UnreadableAnswer extends Error {}

/** nerdamer's names for the functions that come back, and the note name each is read as. */
const fromNerdamer: Readonly<Record<string, string>> = {
	...Object.fromEntries(Object.entries(toNerdamer).map(([note, nerd]) => [nerd, note])),
	// nerdamer writes Euler's number as a power of `e` (read below), but `exp` can come back too.
	exp: 'EXP',
	// PRODUCTOF($k, $k, 1, $n) is FACT($n). Read back only: FACT doesn't cross, as nerdamer's `fact` of a
	// fraction is Γ(x + 1) where Sheets' FACT truncates.
	fact: 'FACT'
}

/** One token of nerdamer's answer. */
type Token = { kind: 'number'; text: string } | { kind: 'name'; text: string } | { kind: 'symbol'; text: string }

/** nerdamer's answer cut into tokens. */
function tokens(text: string): Token[] {
	const found: Token[] = []
	const pattern = /\s*(?:(\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|([-+*/^(),]))/y
	let at = 0
	while (at < text.length) {
		pattern.lastIndex = at
		const match = pattern.exec(text)
		if (!match) {
			if (/^\s*$/.test(text.slice(at))) break
			throw new UnreadableAnswer(`nerdamer answered ${text}, which Oxidian can't read.`)
		}
		if (match[1] !== undefined) found.push({ kind: 'number', text: match[1] })
		else if (match[2] !== undefined) found.push({ kind: 'name', text: match[2] })
		else found.push({ kind: 'symbol', text: match[3] })
		at = pattern.lastIndex
	}
	return found
}

/**
 * @description nerdamer's answer read back as an expression tree: `v0` as the unknown it stands for, `e` as
 * `EXP(1)`, `pi` as `PI()`, `i` as the imaginary unit, nerdamer's functions under their note names. Whole
 * numbers stay exact past 2^53; a decimal is a float; `5/6` stays a division (`arrange.ts` folds it).
 * @param names - the names `writeNerdamer` gave for `v0`, `v1`…
 * @throws UnreadableAnswer when the answer holds something Oxidian can't read (a vector, an unknown function, `Infinity`)
 * @example readNerdamer('(-3+v0)*(-2+v0)', ['x']) // the tree of ($x - 3)($x - 2), as nerdamer orders it
 */
export function readNerdamer(text: string, names: readonly string[]): SymNode {
	const list = tokens(text)
	let at = 0
	const peek = () => list[at]
	const isSymbol = (symbol: string) => peek()?.kind === 'symbol' && peek()!.text === symbol
	const expect = (symbol: string) => {
		if (!isSymbol(symbol)) throw new UnreadableAnswer(`nerdamer answered ${text}, which Oxidian can't read.`)
		at++
	}

	// sum := product (('+' | '-') product)*
	const sum = (): SymNode => {
		let node = product()
		while (isSymbol('+') || isSymbol('-')) {
			const op = list[at++].text as '+' | '-'
			node = { type: 'binary', op, left: node, right: product() }
		}
		return node
	}
	// product := signed (('*' | '/') signed)*
	const product = (): SymNode => {
		let node = signed()
		while (isSymbol('*') || isSymbol('/')) {
			const op = list[at++].text as '*' | '/'
			node = { type: 'binary', op, left: node, right: signed() }
		}
		return node
	}
	// signed := ('-' | '+') signed | power; a sign binds less tightly than `^` (`-x^2` is -(x^2)).
	const signed = (): SymNode => {
		if (isSymbol('-')) {
			at++
			return { type: 'unary', op: '-', operand: signed() }
		}
		if (isSymbol('+')) {
			at++
			return signed()
		}
		return power()
	}
	// power := atom ('^' signed)?: right to left, and an exponent may carry its own sign (`x^-1`).
	const power = (): SymNode => {
		const base = atom()
		if (!isSymbol('^')) return base
		at++
		return { type: 'binary', op: '^', left: base, right: signed() }
	}
	const atom = (): SymNode => {
		const token = list[at++]
		if (!token) throw new UnreadableAnswer(`nerdamer answered ${text}, which Oxidian can't read.`)
		if (token.kind === 'number') return { type: 'value', value: numberValue(token.text) }
		if (token.kind === 'symbol') {
			if (token.text !== '(') throw new UnreadableAnswer(`nerdamer answered ${text}, which Oxidian can't read.`)
			const inner = sum()
			expect(')')
			return inner
		}
		if (isSymbol('(')) {
			at++
			const args: SymNode[] = []
			if (!isSymbol(')')) {
				args.push(sum())
				while (isSymbol(',')) {
					at++
					args.push(sum())
				}
			}
			expect(')')
			const name = fromNerdamer[token.text]
			if (!name) throw new UnreadableAnswer(`nerdamer answered with ${token.text}(…), which Oxidian has no function for.`)
			return { type: 'call', name, args }
		}
		return nameValue(token.text, names, text)
	}

	const tree = sum()
	if (at !== list.length) throw new UnreadableAnswer(`nerdamer answered ${text}, which Oxidian can't read.`)
	return tree
}

/** A number nerdamer wrote: digits as an integer (exact past 2^53), anything with a point or exponent as a float. */
function numberValue(written: string): Scalar {
	if (!/^\d+$/.test(written)) return Number(written)
	const whole = BigInt(written)
	return whole <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(whole) : exact(whole)
}

/** A name nerdamer wrote on its own: an unknown, or one of its constants. */
function nameValue(name: string, names: readonly string[], text: string): SymNode {
	const unknown = /^v(\d+)$/.exec(name)
	if (unknown && Number(unknown[1]) < names.length) return { type: 'symbol', name: names[Number(unknown[1])] }
	switch (name) {
		case 'e':
			return { type: 'call', name: 'EXP', args: [{ type: 'value', value: 1 }] }
		case 'pi':
			return { type: 'call', name: 'PI', args: [] }
		case 'i':
			return { type: 'value', value: complex(0, 1) }
		default:
			throw new UnreadableAnswer(`nerdamer answered ${text}, with ${name}, which Oxidian can't read.`)
	}
}
