/*
	──────────────────────────────
	   What the calculus jobs share
	──────────────────────────────
	The calculus jobs (`engines/jobs/calculus.ts`) work in nerdamer's text, through a port this module
	defines, so everything in `math/calculus/` stays free of the library and runs in tests with the real
	one handed in. Here: the port, how a tree and its unknowns become nerdamer's text, how nerdamer's
	answers come back, and how a finished answer is given (`valueAnswer`).

	→ KEY: an unknown travels as `v0`, `v1`… (`symbolic/nerdamer-syntax.ts`); every text of one job is
	  written with the same names, so a part sent back to nerdamer (a derivative, a bound) means the same.
	→ KEY: a job that can't give a trustworthy answer throws (the job fails, and the cell shows `#VALUE!`
	  with the message) or answers a `#NUM!` (`mathsFailure`) when the maths itself has no answer: a sum
	  that diverges, a limit that doesn't exist.
*/

import { answerOf, arrange } from '../symbolic/arrange'
import { readNerdamer, UnreadableAnswer, writeWithNames } from '../symbolic/nerdamer-syntax'
import type { SymNode } from '../symbolic/node'
import { noteSyntax } from '../symbolic/print'
import type { TextStyle } from '../text-style'
import type { Expression, Scalar } from '../value'
import { realOrNull } from './checks'
import { compileReal, exactFloat } from './real-function'

/** nerdamer, as the calculus jobs use it. */
export interface NerdamerPort {
	/** nerdamer's text for its answer to `text`. @throws NerdamerFailed when nerdamer fails (a division by zero) */
	run(text: string): string
	/** A constant expression's value to about 20 digits, as a float (NaN when it isn't real). @throws NerdamerFailed */
	decimal(text: string): number
}

/**
 * nerdamer failed on a command: a port wraps whatever nerdamer throws in this (its message, the original
 * as `cause`), so the calculus code can take "nerdamer has no answer" as an answer while an error of its
 * own (a TypeError) still propagates.
 */
export class NerdamerFailed extends Error {}

/** An answer a job gives: a number, an exact fraction, an expression, a matrix of them, or a `#NUM!` with its reason. */
export type CalculusAnswer = Scalar | Expression | Scalar[][] | MathsFailure

/** The maths has no answer here (`#NUM!`): a series or integral that diverges, a limit that doesn't exist. */
export interface MathsFailure {
	error: '#NUM!'
	message: string
}

/** A `#NUM!` answer with its reason. */
export const mathsFailure = (message: string): MathsFailure => ({ error: '#NUM!', message })

/** Thrown when Oxidian can't give a trustworthy answer: the job fails with the message (`#VALUE!`). */
export class Refused extends Error {}

/*
	──────────────────────────────
	     Unknowns and texts
	──────────────────────────────
*/

/**
 * @description The unknowns a tree reads, a kept nested INTEGRAL's own unknown left out inside its integrand
 * (it is bound there), but not in its bounds.
 */
export function freeUnknowns(node: SymNode, into = new Set<string>()): Set<string> {
	switch (node.type) {
		case 'symbol':
			into.add(node.name)
			break
		case 'unary':
			freeUnknowns(node.operand, into)
			break
		case 'binary':
			freeUnknowns(node.left, into)
			freeUnknowns(node.right, into)
			break
		case 'call':
			if (isKeptIntegral(node)) {
				const [integrand, variable, from, to] = node.args
				const inner = freeUnknowns(integrand)
				inner.delete((variable as { name: string }).name)
				for (const name of inner) into.add(name)
				freeUnknowns(from, into)
				freeUnknowns(to, into)
			} else for (const arg of node.args) freeUnknowns(arg, into)
	}
	return into
}

/**
 * Whether a call is a definite integral kept inside another for a multiple integral (`INTEGRAL(f, $x, a, b)`).
 * (A plain boolean, not a type guard: a guard would narrow every other `call` to `never`.)
 */
export function isKeptIntegral(node: SymNode): boolean {
	return node.type === 'call' && node.name === 'INTEGRAL' && node.args.length === 4 && node.args[1].type === 'symbol'
}

/** Whether a tree holds a kept nested integral anywhere. */
export function holdsKeptIntegral(node: SymNode): boolean {
	if (isKeptIntegral(node)) return true
	if (node.type === 'unary') return holdsKeptIntegral(node.operand)
	if (node.type === 'binary') return holdsKeptIntegral(node.left) || holdsKeptIntegral(node.right)
	if (node.type === 'call') return node.args.some(holdsKeptIntegral)
	return false
}

/** The sorted names of every free unknown in some trees, plus the ones given. */
export function namesOf(trees: readonly SymNode[], ...more: string[]): string[] {
	const names = new Set(more)
	for (const tree of trees) freeUnknowns(tree, names)
	return [...names].sort()
}

/** The nerdamer name (`v0`) of an unknown among `names`. */
export const nerdamerName = (name: string, names: readonly string[]): string => `v${names.indexOf(name)}`

/** A tree as nerdamer's text with the job's names. */
export const textOf = (tree: SymNode, names: readonly string[]): string => writeWithNames(tree, names)

/**
 * @description nerdamer's answer back as a tree, or null when nerdamer left the work undone (it answers its
 * own call back, `integrate(…)`) or answered something Oxidian can't read (`Si(x)`, `Inf`).
 * @param undone - nerdamer's function name that marks the work as left undone (`integrate`)
 */
export function readAnswer(text: string, names: readonly string[], undone: string): SymNode | null {
	if (text.includes(`${undone}(`)) return null
	try {
		return readNerdamer(text, names)
	} catch (error) {
		// An answer Oxidian has no function for (Si, Ci, Ei, a Fresnel integral): no answer it can write.
		if (error instanceof UnreadableAnswer) return null
		throw error
	}
}

/**
 * @description nerdamer's text as a message quotes it: `v0` back as the `$x` it stands for, so a reason
 * never shows nerdamer's private names (`Si(v0)` is `Si($x)`).
 */
export function nerdamerForPeople(text: string, names: readonly string[]): string {
	return text.replace(/\bv(\d+)\b/g, (written, index: string) => (Number(index) < names.length ? `$${names[Number(index)]}` : written))
}

/** A tree with each occurrence of the unknown `name` replaced by `by`. */
export function substitute(node: SymNode, name: string, by: SymNode): SymNode {
	switch (node.type) {
		case 'symbol':
			return node.name === name ? by : node
		case 'value':
			return node
		case 'unary':
			return { ...node, operand: substitute(node.operand, name, by) }
		case 'binary':
			return { ...node, left: substitute(node.left, name, by), right: substitute(node.right, name, by) }
		case 'call':
			return { ...node, args: node.args.map((arg) => substitute(arg, name, by)) }
	}
}

/**
 * @description A rich value as its kind (`exact`, `complex`, `expression`), or null for a plain value.
 * → GOTCHA: not `isRich`: a tree's constants reach the worker through a structured clone, which drops the
 *   mark `isRich` looks for (`value.ts`), so a cloned 1/2 is no rich value to it. The kind survives.
 */
export function kindOf(value: unknown): string | null {
	return typeof value === 'object' && value !== null && 'kind' in value ? String((value as { kind: unknown }).kind) : null
}

/** Whether a tree holds a complex constant with an imaginary part. */
export function holdsImaginary(node: SymNode): boolean {
	if (node.type === 'value') return kindOf(node.value) === 'complex' && (node.value as { im: number }).im !== 0
	if (node.type === 'unary') return holdsImaginary(node.operand)
	if (node.type === 'binary') return holdsImaginary(node.left) || holdsImaginary(node.right)
	if (node.type === 'call') return node.args.some(holdsImaginary)
	return false
}

/*
	──────────────────────────────
	          Answers
	──────────────────────────────
*/

/** The most digits a numerator or denominator of an answer may have before the answer is given as a decimal. */
const maxExactDigits = 15

/**
 * @description The answer of a function that gives a VALUE (a definite integral, a limit, a sum or
 * product, a derivative at a point): the expression where unknowns remain; else a number: exact while it
 * is a fraction of at most 15 digits each side (`1/3`, `120`), a decimal otherwise (`√π` is 1.7724538509),
 * as everywhere outside EXACTLY (Math Q5). Inside EXACTLY the exact form stays (`SQRT(PI())`).
 * @param exactly - the call is inside EXACTLY
 */
export function valueAnswer(tree: SymNode, port: NerdamerPort, exactly: boolean): Scalar | Expression {
	const arranged = arrange(tree)
	const answer = answerOf(arranged)
	if (exactly) return answer
	if (kindOf(answer) === 'expression') {
		if (freeUnknowns(arranged).size > 0) return answer
		const value = port.decimal(textOf(arranged, []))
		if (!Number.isFinite(value)) throw new Refused('That answer has no real value.')
		// nerdamer evaluates with its own meaning of a function where it differs from Sheets' (ACOT): its digits
		// are given only where they are the tree's own, worked out in floats.
		const own = realOrNull(arranged, [])?.([]) ?? Number.NaN
		if (!(Math.abs(value - own) <= 1e-9 * Math.max(1, Math.abs(value)))) throw new Refused('nerdamer’s value of the answer didn’t match the numbers, so it isn’t shown.')
		return value
	}
	if (kindOf(answer) === 'exact') {
		const { num, den } = answer as { num: bigint; den: bigint }
		const digits = (n: bigint) => (n < 0n ? -n : n).toString().length
		if (digits(num) > maxExactDigits || digits(den) > maxExactDigits) return exactFloat(num, den)
	}
	return answer
}

/** How a tree is written in a message: note syntax, numbers to 12 digits, ∞ as `∞`, an exact fraction `1/3`. */
const messageStyle: TextStyle = {
	number: (value) => (Number.isFinite(value) ? String(Number(value.toPrecision(12))) : value > 0 ? '∞' : '-∞'),
	scalar: (value) => {
		if (typeof value === 'number') return messageStyle.number(value)
		if (kindOf(value) !== 'exact') return String(value)
		const { num, den } = value as { num: bigint; den: bigint }
		return den === 1n ? `${num}` : `${num}/${den}`
	},
	symbol: (name) => `$${name}`,
	spaced: true
}

/** @description A tree as a message writes it, for the person: `$x - 1`, `PI() / 2`, `∞`. */
export const messageText = (tree: SymNode): string => noteSyntax(tree, messageStyle)

/**
 * @description A constant tree's value: nerdamer's to 20 digits, or floats where nerdamer gives none. The
 * tree is arranged first, so a fraction read back as `num / den` of two huge integers is one exact value.
 */
export function constantNumber(port: NerdamerPort, tree: SymNode): number {
	const arranged = arrange(tree)
	try {
		const value = port.decimal(textOf(arranged, []))
		if (Number.isFinite(value)) return value
	} catch (error) {
		// nerdamer can't evaluate it (a function it keeps symbolic): floats below.
		if (!(error instanceof NerdamerFailed)) throw error
	}
	return compileReal(arranged, [])([])
}

/**
 * @description A numeric answer shown only to the digits its error estimate supports (at most 15
 * significant), so a decimal never shows a digit that is noise.
 * @param error - the estimated absolute error
 */
export function trustedDigits(value: number, error: number): number {
	if (value === 0 || !Number.isFinite(value)) return value
	const relative = Math.abs(error / value)
	const digits = relative <= 0 ? 15 : Math.min(15, Math.max(1, Math.floor(-Math.log10(relative))))
	return Number(value.toPrecision(digits))
}
