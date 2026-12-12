/*
	──────────────────────────────
	   Terms: a sum multiplied out
	──────────────────────────────
	The arithmetic the step rules share: a tree read as a sum of terms, each an exact coefficient times
	powers of its parts (`6 $x^2 $y`), and the way back to a tree. A part is an unknown or anything the rules
	don't look inside (a function call, a root, a bracket in a denominator), compared by its text.

	→ KEY: coefficients are exact (`Exact`). A float constant (a variable's decimal value) or a complex one
	  makes the tree unreadable here, and the working is then not shown: its steps couldn't be stated
	  exactly. The symbolic functions read every written decimal exactly, so this is only a value a variable
	  holds as a float.
	→ NOTE: `termsOf` multiplies everything out and combines nothing; `combined` combines like terms. The
	  two are kept apart because "collect like terms" is a step of its own.
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { noteSyntax } from '../symbolic/print'
import type { TextStyle } from '../text-style'
import { exact, isRich, type Exact, type Scalar } from '../value'

/*
	──────────────────────────────
	       Exact arithmetic
	──────────────────────────────
*/

export const zero = exact(0n)
export const one = exact(1n)

/** a + b */
export const plus = (a: Exact, b: Exact): Exact => exact(a.num * b.den + b.num * a.den, a.den * b.den)
/** a × b */
export const times = (a: Exact, b: Exact): Exact => exact(a.num * b.num, a.den * b.den)
/** −a */
export const negative = (a: Exact): Exact => exact(-a.num, a.den)
/** 1 / a; the caller makes sure a isn't 0 */
export const reciprocal = (a: Exact): Exact => exact(a.den, a.num)
/** a^n for a whole n (negative n inverts); the caller makes sure a isn't 0 when n < 0 */
export function toPower(a: Exact, n: number): Exact {
	const base = n < 0 ? reciprocal(a) : a
	const k = BigInt(Math.abs(n))
	return exact(base.num ** k, base.den ** k)
}
/** Whether a is 0, 1 or negative. */
export const isZero = (a: Exact): boolean => a.num === 0n
export const isOne = (a: Exact): boolean => a.num === 1n && a.den === 1n
export const isNegative = (a: Exact): boolean => a.num < 0n

/** A constant as an exact number, or null for one that isn't a real rational (a float, a complex number). */
export function exactOf(value: Scalar): Exact | null {
	if (typeof value === 'number') return Number.isSafeInteger(value) ? exact(BigInt(value)) : null
	if (isRich(value) && value.kind === 'exact') return value
	return null
}

/*
	──────────────────────────────
	            Terms
	──────────────────────────────
*/

/** One part of a term raised to a whole, non-zero power: `$x^2`, `SIN($x)`, `($x - 1)^-1`. */
export interface Power {
	/** The part: an unknown, or a tree the rules don't look inside. */
	base: SymNode
	/** The part's text, which tells two parts apart. */
	key: string
	/** A whole number, never 0; negative for a part in the denominator. */
	exponent: number
}

/** A term: its coefficient times its powers, which are sorted by key with no key twice. */
export interface Term {
	coefficient: Exact
	powers: Power[]
}

/** How parts are written for telling them apart: every digit, plain `$` names. */
export const keyStyle: TextStyle = {
	number: (value: number) => String(value),
	scalar: (value: Scalar) => (isRich(value) && value.kind === 'exact' ? (value.den === 1n ? `${value.num}` : `${value.num}/${value.den}`) : String(value)),
	symbol: (name: string) => `$${name}`,
	spaced: false
}

/** A tree's text for telling it apart from others. */
export const keyOf = (node: SymNode): string => noteSyntax(node, keyStyle)

/** The highest power `termsOf` multiplies out (`($x + 1)^12`); a higher one stays a part. */
export const largestPower = 12

/** The most terms `termsOf` multiplies out to; past it the tree is too big to show steps for. */
const mostTerms = 400

/** A term's powers multiplied together: sorted by key, like keys added, zero exponents dropped. */
function merged(powers: Power[]): Power[] {
	const byKey = new Map<string, Power>()
	for (const power of powers) {
		const known = byKey.get(power.key)
		byKey.set(power.key, known ? { ...known, exponent: known.exponent + power.exponent } : power)
	}
	return [...byKey.values()].filter((power) => power.exponent !== 0).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** Two terms multiplied. */
export function termTimes(a: Term, b: Term): Term {
	return { coefficient: times(a.coefficient, b.coefficient), powers: merged([...a.powers, ...b.powers]) }
}

/** A part as a term on its own. */
const partTerm = (base: SymNode, exponent = 1): Term => ({ coefficient: one, powers: [{ base, key: keyOf(base), exponent }] })

/** Every term of a times every term of b, in order. */
function sumTimes(a: Term[], b: Term[]): Term[] | null {
	if (a.length * b.length > mostTerms) return null
	return a.flatMap((x) => b.map((y) => termTimes(x, y)))
}

/**
 * @description A tree multiplied out into its terms, like terms not combined, in the order the tree has
 * them. A division by anything with an unknown keeps that part in the denominator, unexpanded.
 * @returns the terms, or null when the tree holds a constant that isn't exact or is too big to multiply out
 * @example termsOf(readTree('($x + 1)($x - 1)')) // $x^2, -$x, $x, -1
 */
export function termsOf(node: SymNode): Term[] | null {
	switch (node.type) {
		case 'value': {
			const value = exactOf(node.value)
			return value ? (isZero(value) ? [] : [{ coefficient: value, powers: [] }]) : null
		}
		case 'symbol':
			return [partTerm(node)]
		case 'unary': {
			const inner = termsOf(node.operand)
			return inner && inner.map((term) => ({ ...term, coefficient: negative(term.coefficient) }))
		}
		case 'call':
			return [partTerm(node)]
		case 'binary': {
			const left = termsOf(node.left)
			if (!left) return null
			if (node.op === '^') return powerTerms(node, left)
			if (node.op === '/') return quotientTerms(left, node.right)
			const right = termsOf(node.right)
			if (!right) return null
			if (node.op === '+') return [...left, ...right]
			if (node.op === '-') return [...left, ...right.map((term) => ({ ...term, coefficient: negative(term.coefficient) }))]
			return sumTimes(left, right)
		}
	}
}

/** `left / right`: a constant or a single term divides each term; any other denominator is a part. */
function quotientTerms(left: Term[], right: SymNode): Term[] | null {
	const bottom = termsOf(right)
	if (!bottom) return null
	if (bottom.length === 1) {
		const [only] = bottom
		const inverse: Term = { coefficient: reciprocal(only.coefficient), powers: only.powers.map((power) => ({ ...power, exponent: -power.exponent })) }
		return left.map((term) => termTimes(term, inverse))
	}
	if (bottom.length === 0) return null
	return sumTimes(left, [partTerm(right, -1)])
}

/** `base^exponent`: a whole power multiplies out; any other power is a part. */
function powerTerms(node: Extract<SymNode, { type: 'binary' }>, base: Term[]): Term[] | null {
	const exponent = node.right.type === 'value' ? exactOf(node.right.value) : null
	const n = exponent && exponent.den === 1n ? Number(exponent.num) : null
	if (n === null) return [partTerm(node)]
	if (n === 0) return [{ coefficient: one, powers: [] }]
	if (base.length === 1) {
		const [only] = base
		if (n < 0 && isZero(only.coefficient)) return null
		return [{ coefficient: toPower(only.coefficient, n), powers: merged(only.powers.map((power) => ({ ...power, exponent: power.exponent * n }))) }]
	}
	if (n < 0 || n > largestPower) return [partTerm(node.left, n)]
	let result: Term[] | null = [{ coefficient: one, powers: [] }]
	for (let k = 0; k < n && result; k++) result = sumTimes(result, base)
	return result
}

/** Like terms (the same powers) added together, in the order each first appears; terms that add to 0 dropped. */
export function combined(terms: readonly Term[]): Term[] {
	const byPowers = new Map<string, Term>()
	for (const term of terms) {
		const key = powersKey(term)
		const known = byPowers.get(key)
		byPowers.set(key, known ? { ...known, coefficient: plus(known.coefficient, term.coefficient) } : term)
	}
	return [...byPowers.values()].filter((term) => !isZero(term.coefficient))
}

/** The text that tells a term's powers apart from another's. */
export const powersKey = (term: Term): string => term.powers.map((power) => `${power.key}^${power.exponent}`).join('*')

/*
	──────────────────────────────
	        Back to a tree
	──────────────────────────────
*/

/** A constant's tree: a whole number as a number while it is safe, else an exact value. */
export function constantNode(value: Exact): SymNode {
	if (value.den === 1n && value.num >= BigInt(Number.MIN_SAFE_INTEGER) && value.num <= BigInt(Number.MAX_SAFE_INTEGER)) {
		return { type: 'value', value: Number(value.num) }
	}
	return { type: 'value', value }
}

/**
 * @description A term as a person writes it (`6 $x^2`, `-$x $y`, `$x / 2`): `arrange` of the term alone.
 */
export function termNode(term: Term): SymNode {
	const parts: SymNode[] = [constantNode(term.coefficient)]
	for (const power of term.powers) {
		parts.push(power.exponent === 1 ? power.base : { type: 'binary', op: '^', left: power.base, right: { type: 'value', value: power.exponent } })
	}
	return arrange(parts.reduce((left, right) => ({ type: 'binary', op: '*', left, right })))
}

/**
 * @description Terms as a sum in the order given, each written by `termNode`, a negative one subtracted:
 * `$x^2 - $x + $x - 1`. No terms is 0.
 */
export function sumNode(terms: readonly Term[]): SymNode {
	if (terms.length === 0) return { type: 'value', value: 0 }
	let result = termNode(terms[0])
	for (const term of terms.slice(1)) {
		const negativeTerm = isNegative(term.coefficient)
		const written = termNode(negativeTerm ? { ...term, coefficient: negative(term.coefficient) } : term)
		result = { type: 'binary', op: negativeTerm ? '-' : '+', left: result, right: written }
	}
	return result
}
