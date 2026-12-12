/*
	──────────────────────────────
	        Steps for factoring
	──────────────────────────────
	FACTOR's working, also used to factor a fraction's top and bottom. First the expression is multiplied
	out (when it isn't yet), then:

	1. the common factor is taken out (a number, the lowest power of each unknown, a minus sign when the
	   leading term is negative);
	2. each bracket is split by the first rule that fits: a difference of two squares, a perfect square,
	   a quadratic's two rational roots, or (degree 3 and up, one unknown) a rational root found by trying
	   the fractions the rational root theorem allows, then dividing by its factor;
	3. the factors are put in the order FACTOR writes them.

	→ KEY: the working counts only if it ends exactly at nerdamer's answer (`checked`). A polynomial these
	  rules can't split further (`$x^2 + 1`, a cubic with no rational root) simply stops; if nerdamer
	  split it further, the working isn't shown.
	→ NOTE: a whole number is factored into primes by trial division (`12 = 2 · 6 = 2 · 2 · 3 = 2^2 · 3`).
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { exact, gcd, type Exact } from '../value'
import { isSum, multipliedOut, newSteps } from './expand'
import {
	combined,
	constantNode,
	isNegative,
	isOne,
	isZero,
	keyOf,
	negative,
	one,
	plus,
	powersKey,
	reciprocal,
	sumNode,
	termNode,
	termsOf,
	termTimes,
	times,
	zero,
	type Power,
	type Term
} from './terms'
import type { Steps } from './working'

/*
	──────────────────────────────
	        Products of factors
	──────────────────────────────
*/

/** A product being built: a constant (or monomial) in front, then brackets, each a list of terms. */
export interface Product {
	/** What stands in front: a single term, 1 when nothing does. */
	front: Term
	/** The brackets, each a sum of terms as written so far. */
	brackets: Term[][]
}

/**
 * A product as a tree: the front (left out when it is 1, a minus on the first bracket when it is -1), then
 * each bracket, a bracket that comes again raised to a power instead (`($x + 1)^2`).
 */
export function productNode(product: Product): SymNode {
	const front = product.front
	if (product.brackets.length === 0) return termNode(front)
	const counted: { node: SymNode; key: string; count: number }[] = []
	for (const terms of product.brackets) {
		const node = sumNode(terms)
		const key = keyOf(node)
		const known = counted.find((bracket) => bracket.key === key)
		if (known) known.count++
		else counted.push({ node, key, count: 1 })
	}
	const factors: SymNode[] = counted.map(({ node, count }) =>
		count === 1 ? node : { type: 'binary', op: '^', left: node, right: { type: 'value', value: count } }
	)
	const plainFront = front.powers.length === 0
	if (plainFront && isOne(negative(front.coefficient))) factors[0] = { type: 'unary', op: '-', operand: factors[0] }
	else if (!(plainFront && isOne(front.coefficient))) factors.unshift(termNode(front))
	return factors.reduce((left, right) => ({ type: 'binary', op: '*', left, right }))
}

/*
	──────────────────────────────
	       The common factor
	──────────────────────────────
*/

/** The least common multiple of two positive bigints. */
const lcm = (a: bigint, b: bigint): bigint => (a / gcd(a, b)) * b

/**
 * The common factor of terms: the gcd of the numerators over the lcm of the denominators, negative when
 * the leading term is (so the bracket starts with a plus), times each part's lowest power where every term
 * has that part with a positive power.
 */
function commonFactor(terms: readonly Term[]): Term {
	let num = 0n
	let den = 1n
	for (const term of terms) {
		num = gcd(num, term.coefficient.num)
		den = lcm(den, term.coefficient.den)
	}
	const sign = isNegative(terms[0].coefficient) ? -1n : 1n
	const powers: Power[] = []
	for (const power of terms[0].powers) {
		if (power.exponent <= 0) continue
		let lowest = power.exponent
		for (const term of terms.slice(1)) {
			const match = term.powers.find((p) => p.key === power.key)
			lowest = Math.min(lowest, match && match.exponent > 0 ? match.exponent : 0)
		}
		if (lowest > 0) powers.push({ ...power, exponent: lowest })
	}
	return { coefficient: exact(sign * num, den), powers }
}

/** Each term divided by a term. */
function dividedBy(terms: readonly Term[], divisor: Term): Term[] {
	const inverse: Term = { coefficient: reciprocal(divisor.coefficient), powers: divisor.powers.map((p) => ({ ...p, exponent: -p.exponent })) }
	return terms.map((term) => {
		const powers = new Map(term.powers.map((p) => [p.key, p]))
		for (const p of inverse.powers) {
			const known = powers.get(p.key)
			powers.set(p.key, { ...p, exponent: (known?.exponent ?? 0) + p.exponent })
		}
		return {
			coefficient: times(term.coefficient, inverse.coefficient),
			powers: [...powers.values()].filter((p) => p.exponent !== 0).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
		}
	})
}

/*
	──────────────────────────────
	         Splitting a bracket
	──────────────────────────────
*/

/** A bracket split in two or more, and the rule that split it. */
interface Split {
	/** A constant the split leaves in front (a quadratic's leading coefficient), 1 when none. */
	front: Exact
	brackets: Term[][]
	rule: (string | SymNode)[]
}

/** The exact square root of a non-negative rational, or null when it isn't a square. */
function exactRoot(value: Exact): Exact | null {
	if (isNegative(value)) return null
	const num = integerRoot(value.num)
	const den = integerRoot(value.den)
	return num !== null && den !== null ? exact(num, den) : null
}

/** The square root of a bigint that is a perfect square, else null. */
function integerRoot(value: bigint): bigint | null {
	if (value < 0n) return null
	if (value < 2n) return value
	let x = BigInt(Math.floor(Math.sqrt(Number(value))))
	// Newton's method from the float estimate: the float is off for large values.
	for (let i = 0; i < 200; i++) {
		const next = (x + value / x) / 2n
		if (next >= x && x * x <= value) break
		x = next
	}
	while (x * x > value) x--
	while ((x + 1n) * (x + 1n) <= value) x++
	return x * x === value ? x : null
}

/** The square root of a term with a positive coefficient and even powers (`4 $x^2` → `2 $x`), or null. */
function termRoot(term: Term): Term | null {
	const coefficient = exactRoot(term.coefficient)
	if (!coefficient || term.powers.some((p) => p.exponent % 2 !== 0 || p.exponent < 0)) return null
	return { coefficient, powers: term.powers.map((p) => ({ ...p, exponent: p.exponent / 2 })) }
}

/** `a² − b² = (a − b)(a + b)` for two terms, one positive and one negative, both squares. */
function differenceOfSquares(terms: readonly Term[]): Split | null {
	if (terms.length !== 2) return null
	const [first, second] = terms
	// (A negative first term, or a positive second, has no root here: `termRoot` takes positive terms only.)
	const a = termRoot(first)
	const b = termRoot({ ...second, coefficient: negative(second.coefficient) })
	if (!a || !b) return null
	return {
		front: one,
		brackets: [
			[a, { ...b, coefficient: negative(b.coefficient) }],
			[a, b]
		],
		rule: ['Difference of two squares: a² - b² = (a - b)(a + b)']
	}
}

/** `a² ± 2ab + b² = (a ± b)²` for three terms: the first and last squares, the middle twice their product. */
function perfectSquare(terms: readonly Term[]): Split | null {
	if (terms.length !== 3) return null
	const [first, middle, last] = terms
	const a = termRoot(first)
	const b = termRoot(last)
	if (!a || !b) return null
	const twice = termTimes({ coefficient: exact(2n), powers: [] }, termTimes(a, b))
	if (powersKey(twice) !== powersKey(middle)) return null
	const size = isNegative(middle.coefficient) ? negative(middle.coefficient) : middle.coefficient
	if (size.num !== twice.coefficient.num || size.den !== twice.coefficient.den) return null
	const minus = isNegative(middle.coefficient)
	const bracket = [a, minus ? { ...b, coefficient: negative(b.coefficient) } : b]
	return {
		front: one,
		brackets: [bracket, bracket],
		rule: [minus ? 'Perfect square: a² - 2ab + b² = (a - b)²' : 'Perfect square: a² + 2ab + b² = (a + b)²']
	}
}

/** A polynomial in one part: its coefficients from the constant up, or null when the terms aren't one. */
function polynomialIn(terms: readonly Term[]): { part: Power; coefficients: Exact[] } | null {
	let part: Power | null = null
	for (const term of terms) {
		if (term.powers.length > 1) return null
		const [power] = term.powers
		if (!power) continue
		if (power.exponent < 0 || (part && part.key !== power.key)) return null
		part ??= power
	}
	if (!part) return null
	const degree = Math.max(...terms.map((term) => term.powers[0]?.exponent ?? 0))
	if (degree > 60) return null
	const coefficients: Exact[] = Array.from({ length: degree + 1 }, () => zero)
	for (const term of terms) {
		const k = term.powers[0]?.exponent ?? 0
		coefficients[k] = plus(coefficients[k], term.coefficient)
	}
	return { part: { ...part, exponent: 1 }, coefficients }
}

/** A polynomial's coefficients back as terms, highest power first. */
function polynomialTerms(part: Power, coefficients: readonly Exact[]): Term[] {
	const terms: Term[] = []
	for (let k = coefficients.length - 1; k >= 0; k--) {
		if (isZero(coefficients[k])) continue
		terms.push({ coefficient: coefficients[k], powers: k === 0 ? [] : [{ ...part, exponent: k }] })
	}
	return terms
}

/** The bracket `q x − p` for the root p/q of a polynomial in `part`. */
const rootBracket = (part: Power, root: Exact): Term[] => [
	{ coefficient: exact(root.den), powers: [part] },
	...(isZero(root) ? [] : [{ coefficient: exact(-root.num), powers: [] }])
]

/** The value of a polynomial at a point. */
function valueAtPoint(coefficients: readonly Exact[], at: Exact): Exact {
	let value = zero
	for (let k = coefficients.length - 1; k >= 0; k--) value = plus(times(value, at), coefficients[k])
	return value
}

/** The most rational roots tried for one polynomial. */
const mostCandidates = 2000

/** The positive divisors of a whole number, or null when it is too big to try them all. */
function divisors(value: bigint): bigint[] | null {
	const size = value < 0n ? -value : value
	if (size > 1_000_000n) return null
	const found: bigint[] = []
	for (let d = 1n; d * d <= size; d++) {
		if (size % d !== 0n) continue
		found.push(d)
		if (d * d !== size) found.push(size / d)
	}
	return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/** The polynomial's coefficients made whole (multiplied by the lcm of their denominators). */
function wholeCoefficients(coefficients: readonly Exact[]): bigint[] {
	const den = coefficients.reduce((d, c) => lcm(d, c.den), 1n)
	return coefficients.map((c) => (c.num * den) / c.den)
}

/**
 * The rational roots the rational root theorem allows, in the order tried (smaller first, positive
 * before negative), or null when the end coefficients are too big to try.
 */
function rootCandidates(coefficients: readonly Exact[]): Exact[] | null {
	const whole = wholeCoefficients(coefficients)
	const tops = divisors(whole[0])
	const bottoms = divisors(whole[whole.length - 1])
	// Each candidate costs an exact evaluation of the whole polynomial, and the steps are built while the
	// answer is drawn: past this many, the search is not shown.
	if (!tops || !bottoms || tops.length * bottoms.length * 2 > mostCandidates) return null
	const seen = new Set<string>()
	const candidates: Exact[] = []
	for (const p of tops) {
		for (const q of bottoms) {
			for (const value of [exact(p, q), exact(-p, q)]) {
				const key = `${value.num}/${value.den}`
				if (seen.has(key)) continue
				seen.add(key)
				candidates.push(value)
			}
		}
	}
	return candidates.sort((a, b) => {
		const size = Number(a.num < 0n ? -a.num : a.num) / Number(a.den) - Number(b.num < 0n ? -b.num : b.num) / Number(b.den)
		return size !== 0 ? size : isNegative(a) ? 1 : -1
	})
}

/** A polynomial divided by `x − root`, by synthetic division; the caller knows the root is one. */
function dividedByRoot(coefficients: readonly Exact[], root: Exact): Exact[] {
	const quotient: Exact[] = Array.from({ length: coefficients.length - 1 }, () => zero)
	let carry = zero
	for (let k = coefficients.length - 1; k >= 1; k--) {
		carry = plus(times(carry, root), coefficients[k])
		quotient[k - 1] = carry
	}
	return quotient
}

/**
 * A quadratic with two rational roots: `x^2 + b x + c` as `(x + p)(x + q)` when the roots are whole and
 * the leading coefficient is 1, else as `a (q₁ x − p₁)(q₂ x − p₂)` with what is left of `a` in front.
 */
function quadraticSplit(part: Power, [c, b, a]: readonly Exact[]): Split | null {
	const discriminant = plus(times(b, b), negative(times(exact(4n), times(a, c))))
	const root = exactRoot(discriminant)
	if (!root || isZero(discriminant)) return null
	const twiceA = times(exact(2n), a)
	const first = times(plus(negative(b), negative(root)), reciprocal(twiceA))
	const second = times(plus(negative(b), root), reciprocal(twiceA))
	const [low, high] = first.num * second.den <= second.num * first.den ? [first, second] : [second, first]
	const front = times(a, reciprocal(exact(low.den * high.den)))
	const brackets = [rootBracket(part, low), rootBracket(part, high)]
	const partNode = part.base
	if (isOne(a) && low.den === 1n && high.den === 1n) {
		return {
			front,
			brackets,
			rule: [
				'Two numbers that multiply to ',
				constantNode(c),
				' and add to ',
				constantNode(b),
				': ',
				constantNode(negative(low)),
				' and ',
				constantNode(negative(high))
			]
		}
	}
	return {
		front,
		brackets,
		rule: ['Its roots are ', partNode, ' = ', constantNode(low), ' and ', constantNode(high), ' (quadratic formula)']
	}
}

/** Degree 3 and up in one part: the first rational root found, and the polynomial divided by its factor. */
function rationalRootSplit(part: Power, coefficients: readonly Exact[]): Split | null {
	const candidates = rootCandidates(coefficients)
	if (!candidates) return null
	for (const root of candidates) {
		if (!isZero(valueAtPoint(coefficients, root))) continue
		const bracket = rootBracket(part, root)
		// Dividing by (x − p/q) and writing the factor as (q x − p) moves a 1/q into the quotient.
		const quotient = dividedByRoot(coefficients, root).map((c) => times(c, reciprocal(exact(root.den))))
		return {
			front: one,
			brackets: [bracket, polynomialTerms(part, quotient)],
			rule: [part.base, ' = ', constantNode(root), ' makes it 0, so ', sumNode(bracket), ' is a factor: divide by it']
		}
	}
	return null
}

/** The first rule that splits a bracket, or null when none does. */
function splitOf(terms: readonly Term[]): Split | null {
	const squares = differenceOfSquares(terms) ?? perfectSquare(terms)
	if (squares) return squares
	const polynomial = polynomialIn(terms)
	if (!polynomial) return null
	const degree = polynomial.coefficients.length - 1
	if (degree === 2) return quadraticSplit(polynomial.part, polynomial.coefficients)
	if (degree >= 3) return rationalRootSplit(polynomial.part, polynomial.coefficients)
	return null
}

/*
	──────────────────────────────
	          The working
	──────────────────────────────
*/

/** The most splits a working takes (a degree-60 polynomial has at most 60 linear factors). */
const mostSplits = 64

/** A finished factoring: its steps, and the product it ends at (null for a whole number's primes). */
export interface Factorization {
	steps: Steps
	product: Product | null
}

/**
 * @description Adds the steps that factor a polynomial to `steps`: multiplied out first if it isn't, the
 * common factor taken out, each bracket split until no rule splits one, the factors put in order.
 * @returns the steps and the product, or null when the expression isn't a polynomial these rules read
 */
export function factorization(steps: Steps): Factorization | null {
	if (!multipliedOut(steps)) return null
	const terms = termsOf(steps.current)
	if (!terms) return null
	const all = combined(terms)
	if (!all || all.length === 0) return null
	if (all.every((term) => term.powers.length === 0)) {
		const primes = primeFactors(steps, all[0].coefficient)
		return primes && { steps: primes, product: null }
	}
	if (all.some((term) => term.powers.some((p) => p.exponent < 0 || isSum(p.base)))) return null

	const ordered = termsOf(arrange(sumNode(all)))!
	const common = all.length > 1 ? commonFactor(ordered) : null
	const product: Product = common
		? { front: common, brackets: [dividedBy(ordered, common)] }
		: ordered.length === 1
			? { front: ordered[0], brackets: [] }
			: { front: { coefficient: one, powers: [] }, brackets: [ordered] }
	if (common && !(common.powers.length === 0 && isOne(common.coefficient))) {
		const minusOnly = common.powers.length === 0 && isOne(negative(common.coefficient))
		steps.add(minusOnly ? ['Take out the minus sign'] : ['Take out the common factor ', termNode(common)], productNode(product))
	}

	// A bracket no rule splits is tried once: it stays the same list of terms until the end.
	const whole = new WeakSet<Term[]>()
	for (let split = 0; split < mostSplits; split++) {
		let index = -1
		let found: Split | null = null
		for (let i = 0; i < product.brackets.length && !found; i++) {
			if (whole.has(product.brackets[i])) continue
			found = splitOf(product.brackets[i])
			if (found) index = i
			else whole.add(product.brackets[i])
		}
		if (!found) break
		product.front = { ...product.front, coefficient: times(product.front.coefficient, found.front) }
		product.brackets.splice(index, 1, ...found.brackets)
		steps.add(found.rule, productNode(product))
	}
	steps.add(['Write the factors in order'], arrange(productNode(product), { factored: true }))
	return { steps, product }
}

/** A whole number split into primes by trial division, each prime divided out one step at a time. */
function primeFactors(steps: Steps, value: Exact): Steps | null {
	if (value.den !== 1n || value.num < 2n || value.num > 10n ** 12n) return null
	const product = (parts: SymNode[]): SymNode => parts.reduce((left, right) => ({ type: 'binary', op: '*', left, right }))
	const primes: bigint[] = []
	let rest = value.num
	for (let p = 2n; p * p <= rest; p++) {
		while (rest % p === 0n) {
			primes.push(p)
			rest /= p
			const parts = [...primes, ...(rest > 1n ? [rest] : [])].map((n) => constantNode(exact(n)))
			steps.add(['Divide by the smallest prime factor, ', constantNode(exact(p))], product(parts))
		}
	}
	if (rest > 1n) primes.push(rest)
	const powers: SymNode[] = []
	for (const prime of new Set(primes)) {
		const count = primes.filter((p) => p === prime).length
		const base = constantNode(exact(prime))
		powers.push(count === 1 ? base : { type: 'binary', op: '^', left: base, right: { type: 'value', value: count } })
	}
	steps.add(['Write repeated factors as powers'], product(powers))
	return steps
}

/** A FACTOR working, ready for `checked`. */
export function factorWorking(start: SymNode): Steps | null {
	return factorization(newSteps(start))?.steps ?? null
}
