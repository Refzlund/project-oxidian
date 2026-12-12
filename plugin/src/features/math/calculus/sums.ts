/*
	──────────────────────────────
	      Sums and products
	──────────────────────────────
	What SUMOF and PRODUCTOF work out in the maths worker: nerdamer's `sum` and `product` (exact, and a
	closed form for a bound that is an unknown: Σ k from 1 to n is n(n + 1)/2), checked against adding or
	multiplying the terms; and the terms added or multiplied numerically where no exact answer is found.

	→ KEY: every exact answer is checked: a finite one against the terms added in floats, an infinite one
	  against the numeric series (`series.ts`), a closed form in an unknown bound at several whole values
	  of it. "Diverges" (`#NUM!`) from the numbers or from nerdamer (∞) stands only where the other doesn't
	  disagree: a value from one and "diverges" from the other is refused.
	→ KEY: Σ c/k^(2m) from k ≥ 1 to ∞ is written exactly, c·ζ(2m) from Bernoulli numbers (π²/6 for m = 1):
	  nerdamer 2.1.0 leaves every p-series undone. Odd powers have no such form; they are decimals.
	→ NOTE: a finite range is given to nerdamer only when it is short (2,000 terms) or the term is a
	  polynomial in the counter, whose sum it writes in closed form at once; otherwise nerdamer adds term by
	  term (`sum(sin(k), k, 1, 2000)` takes 0.2 s), so the terms are added here in floats instead (up to 10⁷).
*/

import type { SymNode } from '../symbolic/node'
import { exact } from '../value'
import { agree, matches, parameterSets, realOrNull } from './checks'
import {
	NerdamerFailed,
	Refused,
	constantNumber,
	freeUnknowns,
	kindOf,
	mathsFailure,
	namesOf,
	nerdamerName,
	readAnswer,
	textOf,
	trustedDigits,
	valueAnswer,
	type CalculusAnswer,
	type NerdamerPort
} from './port'
import { compileReal, type RealFunction } from './real-function'
import { productToInfinity, sumToInfinity, type SeriesValue } from './series'

/** Which of the two a job works out. */
export type Accumulation = 'sum' | 'product'

/** The most terms added in floats where no exact answer is found. */
const maxNumericTerms = 10_000_000

/** The most terms nerdamer is asked to add one by one. */
const maxNerdamerTerms = 2000

/** The most terms an exact finite answer is checked against, one by one. */
const maxCheckedTerms = 1_000_000

/**
 * @description SUMOF's or PRODUCTOF's answer.
 * @param from - the first value of the counter: a whole number, or a tree with unknowns
 * @param to - the last: a whole number, a tree with unknowns, or ∞ as a value node holding Infinity
 * @param exactly - the call is inside EXACTLY (`valueAnswer`)
 */
export function accumulate(port: NerdamerPort, kind: Accumulation, tree: SymNode, variable: string, from: SymNode, to: SymNode, exactly: boolean): CalculusAnswer {
	const names = namesOf([tree, from, to], variable)
	if (names.length > 1) return withUnknowns(port, kind, tree, variable, from, to, names, exactly)
	const first = wholeNumber(from, 'first')
	if (isInfinity(to)) return toInfinity(port, kind, tree, variable, first, exactly)
	const last = wholeNumber(to, 'last')
	const count = last - first + 1
	if (count <= 0) return kind === 'sum' ? 0 : 1
	return finite(port, kind, tree, variable, first, last, exactly)
}

/** Whether a bound is ∞. */
const isInfinity = (node: SymNode): boolean => node.type === 'value' && node.value === Number.POSITIVE_INFINITY

/** A bound's whole number. @throws Refused for one that isn't a whole number */
function wholeNumber(node: SymNode, which: 'first' | 'last'): number {
	const value = compileReal(node, [])([])
	if (!Number.isSafeInteger(value)) throw new Refused(`The ${which} value of the counter must be a whole number.`)
	return value
}

/** nerdamer's sum or product over a range, as a tree; null when it left it undone or answered ∞. */
function nerdamerAccumulation(port: NerdamerPort, kind: Accumulation, tree: SymNode, variable: string, from: string, to: string, names: readonly string[]): SymNode | 'infinite' | null {
	let text: string
	try {
		text = port.run(`${kind}(${textOf(tree, names)},${nerdamerName(variable, names)},${from},${to})`)
	} catch (error) {
		// nerdamer fails on some sums (a term it can't expand): it found none, and the numbers are left.
		if (error instanceof NerdamerFailed) return null
		throw error
	}
	if (text === 'Inf' || text === '-Inf') return 'infinite'
	return readAnswer(text, names, kind)
}

/*
	──────────────────────────────
	        Finite ranges
	──────────────────────────────
*/

/** A finite range of whole numbers: exact where nerdamer finds it (checked), the terms in floats otherwise. */
function finite(port: NerdamerPort, kind: Accumulation, tree: SymNode, variable: string, first: number, last: number, exactly: boolean): CalculusAnswer {
	const count = last - first + 1
	const term = compileReal(tree, [variable])
	const asksNerdamer = count <= maxNerdamerTerms || isPolynomialIn(tree, variable)
	const found = asksNerdamer ? nerdamerAccumulation(port, kind, tree, variable, String(first), String(last), [variable]) : null
	if (found && found !== 'infinite') {
		if (count <= maxCheckedTerms) {
			const direct = floatAccumulation(kind, term, first, last)
			const claimed = constantNumber(port, found)
			if (!Number.isFinite(direct.value)) throw new Refused(`A term has no value at $${variable} = ${direct.missing}.`)
			if (!matches(claimed, direct.value, direct.slack)) throw new Refused(`The exact ${kind} didn’t match adding the terms, so it isn’t shown.`)
		}
		return valueAnswer(found, port, exactly)
	}
	if (count > maxNumericTerms) throw new Refused(`That is ${count.toLocaleString('en')} terms: too many to work out one by one.`)
	const direct = floatAccumulation(kind, term, first, last)
	if (!Number.isFinite(direct.value)) {
		if (direct.missing !== undefined) throw new Refused(`A term has no value at $${variable} = ${direct.missing}.`)
		return mathsFailure(`The ${kind} is too large to work out.`)
	}
	return direct.value
}

/** The terms added (Neumaier's compensated sum) or multiplied in floats, with how far rounding may have moved the result. */
function floatAccumulation(kind: Accumulation, term: RealFunction, first: number, last: number): { value: number; slack: number; missing?: number } {
	let total = kind === 'sum' ? 0 : 1
	let compensation = 0
	let size = 0
	for (let k = first; k <= last; k++) {
		const value = term([k])
		if (Number.isNaN(value)) return { value: Number.NaN, slack: 0, missing: k }
		if (kind === 'product') {
			total *= value
			continue
		}
		const next = total + value
		compensation += Math.abs(total) >= Math.abs(value) ? total - next + value : value - next + total
		total = next
		size += Math.abs(value)
	}
	const value = total + compensation
	return { value, slack: kind === 'sum' ? 1e-12 * size : 1e-12 * Math.abs(value) * (last - first + 1) }
}

/** Whether a tree is a polynomial in the variable: only + - * and whole powers of it, no call or division by it. */
function isPolynomialIn(node: SymNode, variable: string): boolean {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return true
		case 'unary':
			return isPolynomialIn(node.operand, variable)
		case 'binary':
			if (node.op === '/') return isPolynomialIn(node.left, variable) && !freeUnknowns(node.right).has(variable)
			if (node.op === '^') return isPolynomialIn(node.left, variable) && isWholePower(node.right)
			return isPolynomialIn(node.left, variable) && isPolynomialIn(node.right, variable)
		case 'call':
			return !freeUnknowns(node).has(variable)
	}
}

/** Whether an exponent is a whole number of at least 0, written as a float or an exact value (`$k^2` inside these functions is exact). */
function isWholePower(node: SymNode): boolean {
	if (node.type !== 'value') return false
	const { value } = node
	if (typeof value === 'number') return Number.isInteger(value) && value >= 0
	if (kindOf(value) !== 'exact') return false
	const { num, den } = value as { num: bigint; den: bigint }
	return den === 1n && num >= 0n
}

/*
	──────────────────────────────
	          To infinity
	──────────────────────────────
*/

/** A series or infinite product: exact where found and confirmed by the numbers, the numbers' decimal otherwise. */
function toInfinity(port: NerdamerPort, kind: Accumulation, tree: SymNode, variable: string, first: number, exactly: boolean): CalculusAnswer {
	const term = compileReal(tree, [variable])
	const along = (k: number) => term([k])
	const numeric: SeriesValue = kind === 'sum' ? sumToInfinity(along, first) : productToInfinity(along, first)
	let found = nerdamerAccumulation(port, kind, tree, variable, String(first), 'Infinity', [variable])
	if (found === null && kind === 'sum') found = evenZeta(port, tree, variable, first)
	// "Diverges" from either side stands only where the other side doesn't say otherwise.
	if (found === 'infinite' && numeric.ok) throw new Refused(`nerdamer found that the ${kind} diverges, but the numbers settle on a value, so neither is shown.`)
	if (found && found !== 'infinite' && numeric.problem === 'diverges') throw new Refused(`nerdamer found a value for the ${kind}, but the numbers say it diverges, so neither is shown.`)
	if (found === 'infinite' || numeric.problem === 'diverges') return mathsFailure(kind === 'sum' ? 'The series diverges.' : 'The product diverges.')
	if (numeric.problem === 'no value') throw new Refused(`A term has no value at $${variable} = ${numeric.at}.`)
	if (!numeric.ok) throw new Refused(`The ${kind === 'sum' ? 'series' : 'product'} couldn’t be worked out: it converges too slowly, or not at all.`)
	if (found) {
		const claimed = constantNumber(port, found)
		if (matches(claimed, numeric.value, numeric.error)) return valueAnswer(found, port, exactly)
		// Within 7 digits but not the numbers' 11: the exact form's own decimal lost digits (ζ(6) less the
		// terms before k = 100 cancels 11 of nerdamer's 20), and the numbers, checked on their own, are given.
		if (!agree(claimed, numeric.value, 10 * numeric.error)) throw new Refused(`The exact ${kind} nerdamer found didn’t match the numbers, so it isn’t shown.`)
	}
	return trustedDigits(numeric.value, numeric.error)
}

/** The largest start `evenZeta` writes exactly. */
const maxZetaStart = 100

/**
 * Σ c/k^(2m) for k from `first` (1 to `maxZetaStart`) to ∞, exactly: c·ζ(2m) less the terms before `first`; null for
 * any other series. c is found by multiplying the term by k^(2m) until the counter is gone.
 */
function evenZeta(port: NerdamerPort, tree: SymNode, variable: string, first: number): SymNode | null {
	// Past 100 the terms left out make a fraction of thousands of digits, slow to build (from 100,000 it
	// never finishes), for a value the numbers give as well.
	if (first < 1 || first > maxZetaStart) return null
	const names = [variable]
	const v = nerdamerName(variable, names)
	for (let power = 2; power <= 40; power += 2) {
		const coefficient = readAnswer(port.run(`(${textOf(tree, names)})*(${v})^${power}`), names, 'sum')
		if (!coefficient || freeUnknowns(coefficient).has(variable)) continue
		const m = power / 2
		let head = rational(0n)
		for (let k = 1; k < first; k++) head = add(head, rational(1n, BigInt(k) ** BigInt(power)))
		const zeta: SymNode = {
			type: 'binary',
			op: '*',
			left: { type: 'value', value: exactOf(zetaFactor(m)) },
			right: { type: 'binary', op: '^', left: { type: 'call', name: 'PI', args: [] }, right: { type: 'value', value: power } }
		}
		return { type: 'binary', op: '*', left: coefficient, right: { type: 'binary', op: '-', left: zeta, right: { type: 'value', value: exactOf(head) } } }
	}
	return null
}

/*
	──────────────────────────────
	   ζ(2m), from Bernoulli numbers
	──────────────────────────────
*/

/** An exact rational, reduced, with a positive denominator. */
interface Rational {
	n: bigint
	d: bigint
}

const gcd = (a: bigint, b: bigint): bigint => {
	let [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b]
	while (y) [x, y] = [y, x % y]
	return x
}

/** n/d reduced. */
function rational(n: bigint, d = 1n): Rational {
	const divisor = gcd(n, d) || 1n
	const sign = d < 0n ? -1n : 1n
	return { n: (sign * n) / divisor, d: (sign * d) / divisor }
}

const add = (a: Rational, b: Rational): Rational => rational(a.n * b.d + b.n * a.d, a.d * b.d)
const times = (a: Rational, b: Rational): Rational => rational(a.n * b.n, a.d * b.d)
const exactOf = (a: Rational) => exact(a.n, a.d)

/** Bernoulli numbers B₀ … B_max (B₁ = -1/2), from Σ_{j≤n} C(n+1, j) B_j = 0. */
function bernoulli(max: number): Rational[] {
	const numbers: Rational[] = [rational(1n)]
	for (let n = 1; n <= max; n++) {
		let total = rational(0n)
		let choose = 1n
		for (let j = 0; j < n; j++) {
			total = add(total, times(rational(choose), numbers[j]))
			choose = (choose * BigInt(n + 1 - j)) / BigInt(j + 1)
		}
		numbers.push(times(total, rational(-1n, BigInt(n + 1))))
	}
	return numbers
}

/** The rational r with ζ(2m) = r·π^(2m): |B₂ₘ|·2^(2m−1)/(2m)!. */
export function zetaFactor(m: number): Rational {
	const b = bernoulli(2 * m)[2 * m]
	let factorial = 1n
	for (let k = 2n; k <= BigInt(2 * m); k++) factorial *= k
	return rational((b.n < 0n ? -b.n : b.n) * 2n ** BigInt(2 * m - 1), b.d * factorial)
}

/*
	──────────────────────────────
	   With unknowns: closed forms
	──────────────────────────────
*/

/** Whole values an unknown in a bound takes while a closed form is checked. */
const boundSamples = [1, 2, 3, 5, 8]

/**
 * A sum or product with an unknown in its term or a bound: nerdamer's closed form, checked against adding
 * the terms at whole values of the bounds' unknowns and sample values of the rest.
 */
function withUnknowns(port: NerdamerPort, kind: Accumulation, tree: SymNode, variable: string, from: SymNode, to: SymNode, names: readonly string[], exactly: boolean): CalculusAnswer {
	const infinite = isInfinity(to)
	const found = nerdamerAccumulation(port, kind, tree, variable, `(${textOf(from, names)})`, infinite ? 'Infinity' : `(${textOf(to, names)})`, names)
	if (!found) throw new Refused(`Oxidian found no closed form for this ${kind}.`)
	const term = compileReal(tree, names)
	const claimed = found === 'infinite' ? null : realOrNull(found, names)
	const lower = compileReal(from, names)
	const upper = infinite ? () => Number.POSITIVE_INFINITY : compileReal(to, names)
	const inBounds = new Set([...freeUnknowns(from), ...(infinite ? [] : freeUnknowns(to))])
	const slot = names.indexOf(variable)
	let checked = 0
	for (const [round, values] of parameterSets(names, variable).entries()) {
		for (const sample of boundSamples) {
			const point = names.map((name, i) => (inBounds.has(name) ? sample + round : values[i]))
			const first = lower(point)
			const last = upper(point)
			if (!Number.isSafeInteger(first) || !(Number.isSafeInteger(last) || last === Number.POSITIVE_INFINITY)) continue
			const along = (k: number) => {
				const at = [...point]
				at[slot] = k
				return term(at)
			}
			const expected = last === Number.POSITIVE_INFINITY ? (kind === 'sum' ? sumToInfinity(along, first) : productToInfinity(along, first)) : directSeries(kind, along, first, last)
			// "It diverges" must hold at every value of the unknowns: one where the terms settle refutes it.
			if (found === 'infinite' && expected.ok) throw new Refused(`nerdamer found that the ${kind} diverges, but the terms settle on a value at some values of the unknowns, so it isn’t shown.`)
			if (found === 'infinite') continue
			const value = claimed ? claimed(point) : Number.NaN
			if (!expected.ok || !Number.isFinite(value)) continue
			if (!agree(value, expected.value, 10 * expected.error)) throw new Refused(`The closed form nerdamer found didn’t match the terms when checked, so it isn’t shown.`)
			checked++
		}
	}
	if (found === 'infinite') return mathsFailure(kind === 'sum' ? 'The series diverges.' : 'The product diverges.')
	if (!checked) throw new Refused('The closed form found couldn’t be checked at any value of the unknowns, so it isn’t shown.')
	return valueAnswer(found, port, exactly)
}

/** A finite sum or product of a few terms, as a series value. */
function directSeries(kind: Accumulation, along: (k: number) => number, first: number, last: number): SeriesValue {
	if (last - first > 10_000) return { value: Number.NaN, error: Number.POSITIVE_INFINITY, ok: false, problem: 'unknown' }
	const term: RealFunction = ([k]) => along(k)
	const { value, slack } = floatAccumulation(kind, term, first, last)
	return Number.isFinite(value) ? { value, error: slack / 10, ok: true } : { value, error: Number.POSITIVE_INFINITY, ok: false, problem: 'no value' }
}
