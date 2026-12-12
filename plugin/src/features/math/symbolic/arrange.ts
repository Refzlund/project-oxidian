/*
	──────────────────────────────
	   Arranging a symbolic answer
	──────────────────────────────
	nerdamer's answers come in its own order and shape (`8+12*x+6*x^2+x^3`, `(-3+x)*(-2+x)`,
	`(y*x)^-1*(x+y)`, `(5/6)*x`). `arrange` turns one into the tree a person writes:

	- a sum's terms from the highest power down, constants last (`$x^3 + 6 $x^2 + 12 $x + 8`); with
	  several unknowns, by total degree and then by name (`$x^2 + 2 $x $y + $y^2`);
	- a term as coefficient, then unknowns by name, then functions, then brackets; a fraction's coefficient
	  split round the term (`5 $x / 6`, not `5/6 * $x`); a negative power in the denominator
	  (`($x + $y) / ($x $y)`); `x^(1/2)` as `SQRT(x)`, `e^x` as `EXP(x)`;
	- a sign written as a subtraction (`$x - 3`), or on a leading term's first part (`-$x^2 + 1`).

	→ KEY: the tree is the one the note parser reads back from its own printed text (`symbolic/read.ts`):
	  a negative constant is a negative value, a fraction with no unknown is one exact value (`5/6`), a
	  whole number past 2^53 is exact, and a sign sits on a product's first part (`-$x $y` is
	  `(-$x) $y` to the parser). The round-trip tests hold it to that.
	→ NOTE: `factored` keeps the shape FACTOR asked for: a minus before a bracket stays there
	  (`-($x - 1)`) and powers of whole numbers stay powers (`2^2 * 3`), where a sum would distribute
	  and work them out.
	→ NOTE: no library: the worker's jobs call this, and the tests call it on the main thread.
*/

import { complex, exact, expression, gcd, type Expression, type Scalar } from '../value'
import type { SymNode } from './node'
import { noteSyntax } from './print'

/*
	──────────────────────────────
	          Numbers
	──────────────────────────────
*/

/** A real coefficient: an exact rational, or a float once a decimal was involved. */
type Real = { kind: 'rational'; num: bigint; den: bigint } | { kind: 'float'; value: number }

/** A term's number: a real, or a real times the imaginary unit. */
interface Coefficient {
	real: Real
	/** The coefficient is `real` × i. */
	imaginary: boolean
}

const rational = (num: bigint, den = 1n): Real => {
	const reduced = exact(num, den)
	return { kind: 'rational', num: reduced.num, den: reduced.den }
}

const one: Real = rational(1n)

/** A real's value as a float (for ordering and floats' arithmetic). */
const asFloat = (real: Real): number => (real.kind === 'float' ? real.value : Number(real.num) / Number(real.den))

function times(a: Real, b: Real): Real {
	if (a.kind === 'rational' && b.kind === 'rational') return rational(a.num * b.num, a.den * b.den)
	return { kind: 'float', value: asFloat(a) * asFloat(b) }
}

function plus(a: Real, b: Real): Real {
	if (a.kind === 'rational' && b.kind === 'rational') return rational(a.num * b.den + b.num * a.den, a.den * b.den)
	return { kind: 'float', value: asFloat(a) + asFloat(b) }
}

/**
 * 1 over a real.
 * @throws Error for 0 (nerdamer refuses to divide by zero itself, so its answers never hold one)
 */
function inverse(a: Real): Real {
	if (a.kind === 'float') return { kind: 'float', value: 1 / a.value }
	if (a.num === 0n) throw new Error('Division by zero.')
	return rational(a.den, a.num)
}

const negated = (a: Real): Real => (a.kind === 'float' ? { kind: 'float', value: -a.value } : { kind: 'rational', num: -a.num, den: a.den })

const sign = (a: Real): number => (a.kind === 'float' ? Math.sign(a.value) : a.num < 0n ? -1 : a.num > 0n ? 1 : 0)

const isOne = (a: Real): boolean => (a.kind === 'float' ? a.value === 1 : a.num === 1n && a.den === 1n)

const isInteger = (a: Real): boolean => (a.kind === 'float' ? Number.isInteger(a.value) : a.den === 1n)

/** A real to a whole power, exactly for a rational. */
function toPower(base: Real, power: number): Real {
	if (base.kind === 'float' || !Number.isSafeInteger(power) || Math.abs(power) > 4096) return { kind: 'float', value: asFloat(base) ** power }
	const raised = rational(base.num ** BigInt(Math.abs(power)), base.den ** BigInt(Math.abs(power)))
	return power < 0 ? inverse(raised) : raised
}

function coefficientTimes(a: Coefficient, b: Coefficient): Coefficient {
	const real = times(a.real, b.real)
	// i × i = -1
	return a.imaginary && b.imaginary ? { real: negated(real), imaginary: false } : { real, imaginary: a.imaginary !== b.imaginary }
}

/*
	──────────────────────────────
	       Terms and factors
	──────────────────────────────
*/

/** One factor of a term: a base to a power. A negative power puts it in the denominator. */
interface Factor {
	/** Already arranged: an unknown, a call, a bracketed sum, a number (only in factored mode or under a root). */
	base: SymNode
	/** A number, or an arranged expression (`2^$x`). */
	exponent: Real | SymNode
}

/** A product: its number times its factors. */
interface Term {
	coefficient: Coefficient
	factors: Factor[]
}

/** How `arrange` reads a tree. */
export interface ArrangeOptions {
	/** FACTOR's answer: keep a sign before a bracket and powers of whole numbers (see the header). */
	factored?: boolean
	/** A series' answer (TAYLOR): terms by degree from the lowest up (`1 + $x + $x^2 / 2`), as a series is written. */
	ascending?: boolean
}

const isReal = (exponent: Real | SymNode): exponent is Real => 'kind' in exponent && (exponent.kind === 'rational' || exponent.kind === 'float')

const isSum = (node: SymNode): boolean => node.type === 'binary' && (node.op === '+' || node.op === '-')

/** The term of a constant: a number, an exact fraction, a multiple of i; null for anything else. */
function constantTerm(value: Scalar): Term | null {
	if (value === null) return { coefficient: { real: rational(0n), imaginary: false }, factors: [] }
	if (typeof value === 'number') {
		const real: Real = Number.isSafeInteger(value) ? rational(BigInt(value)) : { kind: 'float', value }
		return { coefficient: { real, imaginary: false }, factors: [] }
	}
	if (typeof value === 'object' && 'kind' in value) {
		if (value.kind === 'exact') return { coefficient: { real: rational(value.num, value.den), imaginary: false }, factors: [] }
		if (value.kind === 'complex' && value.re === 0) return { coefficient: { real: realOf(value.im), imaginary: true }, factors: [] }
	}
	return null
}

/** A float as a real: whole numbers exactly. */
const realOf = (value: number): Real => (Number.isSafeInteger(value) ? rational(BigInt(value)) : { kind: 'float', value })

/** A sum's terms, signs carried by their coefficients. */
function termsOf(node: SymNode, options: ArrangeOptions): Term[] {
	if (node.type === 'binary' && node.op === '+') return [...termsOf(node.left, options), ...termsOf(node.right, options)]
	if (node.type === 'binary' && node.op === '-') return [...termsOf(node.left, options), ...termsOf(node.right, options).map(negatedTerm)]
	// A minus before a bracket: distributed into the sum, except where FACTOR keeps it (`-($x - 1)`).
	if (node.type === 'unary' && !(options.factored && isSum(node.operand))) return termsOf(node.operand, options).map(negatedTerm)
	if (node.type === 'value' && typeof node.value === 'object' && node.value !== null && 'kind' in node.value && node.value.kind === 'complex' && node.value.re !== 0) {
		// `5 + 2i` is two terms, so each part sorts and prints as a term of its own.
		return [constantTerm(node.value.re)!, constantTerm(complex(0, node.value.im))!]
	}
	const term = termOf(node, options)
	// A bracket alone (`1 * ($x + 1)`) is its terms, so the sum it sits in reads the same once printed.
	const [only] = term.factors
	const alone = term.factors.length === 1 && isSum(only.base) && isReal(only.exponent) && isOne(only.exponent) && !term.coefficient.imaginary
	if (alone && isOne(term.coefficient.real)) return termsOf(only.base, options)
	if (alone && !options.factored && isOne(negated(term.coefficient.real))) return termsOf(only.base, options).map(negatedTerm)
	return [term]
}

const negatedTerm = (term: Term): Term => ({ ...term, coefficient: { ...term.coefficient, real: negated(term.coefficient.real) } })

/** A product's term: its numbers multiplied into the coefficient, everything else a factor. */
function termOf(node: SymNode, options: ArrangeOptions): Term {
	switch (node.type) {
		case 'value': {
			const constant = constantTerm(node.value)
			return constant ?? { coefficient: { real: one, imaginary: false }, factors: [{ base: node, exponent: one }] }
		}
		case 'unary':
			return negatedTerm(termOf(node.operand, options))
		case 'binary':
			switch (node.op) {
				case '*':
					return product(termOf(node.left, options), termOf(node.right, options))
				case '/':
					return product(termOf(node.left, options), invertedTerm(termOf(node.right, options)))
				case '^':
					return powerTerm(node.left, node.right, options)
				default:
					return sumTerm(node)
			}
		case 'symbol':
			return single(node)
		case 'call':
			// The powers `arrange` writes as calls read as the powers they are, so arranging again keeps them.
			if (node.name === 'SQRT' && node.args.length === 1) return powerTerm(node.args[0], { type: 'value', value: exact(1n, 2n) }, options)
			if (node.name === 'EXP' && node.args.length === 1 && !isE(node)) return powerTerm(eNode, node.args[0], options)
			return single({ type: 'call', name: node.name, args: node.args.map((arg) => arrange(arg)) })
	}
}

/** Euler's number as `readNerdamer` reads nerdamer's `e`: `EXP(1)`. */
const eNode: SymNode = { type: 'call', name: 'EXP', args: [{ type: 'value', value: 1 }] }

/** Whether a tree is `EXP(1)`, Euler's number. */
const isE = (node: SymNode): boolean => node.type === 'call' && node.name === 'EXP' && node.args.length === 1 && node.args[0].type === 'value' && node.args[0].value === 1

/** Whether a call is a power written as a function (`SQRT(x)`, `EXP(x)` but e itself), which `termOf` reads as that power. */
const isPowerCall = (node: SymNode): boolean => node.type === 'call' && node.args.length === 1 && (node.name === 'SQRT' || (node.name === 'EXP' && !isE(node)))

/** A term that is one factor to the first power. */
const single = (base: SymNode): Term => ({ coefficient: { real: one, imaginary: false }, factors: [{ base, exponent: one }] })

/**
 * A sum inside a product, as a term: one bracketed factor, unless its terms come to one term (`0 - $x` is
 * `-$x`, a factor of the product, never a bracket with a sign in it) or none (0).
 */
function sumTerm(node: SymNode): Term {
	const terms = combined(termsOf(node, {}))
	if (!terms.length) return { coefficient: { real: rational(0n), imaginary: false }, factors: [] }
	return terms.length === 1 ? terms[0] : single(sumNode(terms.sort(compareTerms)))
}

/**
 * A sum's terms with like terms added up (`$x - $x` is gone, `1 + 2` is 3) and the zero ones dropped. nerdamer
 * answers with like terms already added; this makes arranging what `arrange` itself wrote change nothing.
 */
function combined(terms: Term[]): Term[] {
	const byMonomial = new Map<string, Term>()
	for (const term of terms) {
		const key = keyOf(monomial(term))
		const same = byMonomial.get(key)
		byMonomial.set(key, same ? { ...same, coefficient: { ...same.coefficient, real: plus(same.coefficient.real, term.coefficient.real) } } : term)
	}
	return [...byMonomial.values()].filter((term) => !isZero(term))
}

const product = (a: Term, b: Term): Term => ({ coefficient: coefficientTimes(a.coefficient, b.coefficient), factors: [...a.factors, ...b.factors] })

/** 1 over a term: the coefficient inverted (1/i is -i) and every power negated. */
function invertedTerm(term: Term): Term {
	const { real, imaginary } = term.coefficient
	const coefficient = { real: imaginary ? negated(inverse(real)) : inverse(real), imaginary }
	return { coefficient, factors: term.factors.map((factor) => ({ base: factor.base, exponent: negatedExponent(factor.exponent) })) }
}

/** An exponent's negative, arranged as any exponent is (`-($x - 1)` is `-$x + 1`). */
const negatedExponent = (exponent: Real | SymNode): Real | SymNode => (isReal(exponent) ? negated(exponent) : arrange({ type: 'unary', op: '-', operand: exponent }))

/**
 * `base ^ exponent` as a term. A whole power goes into each part (`((1+x)*(2+x))^-1` puts each bracket in
 * the denominator, `(e^y)^-1` is `e^-y`, `(2i)^2` is -4), and a number's whole power is worked out unless
 * FACTOR's answer shows it (`2^2 * 3`). Any other power stays on the whole base: `(x^2)^(1/2)` is |x|, not x.
 */
function powerTerm(baseNode: SymNode, exponentNode: SymNode, options: ArrangeOptions): Term {
	const arrangedExponent = arrange(exponentNode)
	const exponent = numericValue(arrangedExponent) ?? arrangedExponent
	const base = termOf(baseNode, options)
	if (!isReal(exponent) || !isInteger(exponent)) return { coefficient: { real: one, imaginary: false }, factors: [{ base: arrange(baseNode), exponent }] }

	const power = asFloat(exponent)
	if (options.factored && power >= 2 && base.factors.length === 0 && !base.coefficient.imaginary) {
		return { coefficient: { real: one, imaginary: false }, factors: [{ base: realLeaf(base.coefficient.real), exponent }] }
	}
	const factors = base.factors.map((factor) => ({ base: factor.base, exponent: exponentTimes(factor.exponent, exponent) }))
	return settled({ coefficient: coefficientToPower(base.coefficient, power), factors }, options)
}

/** A factor's power raised to a whole power: multiplied, an unknown power arranged (`(e^$y)^-1` is `e^-$y`). */
function exponentTimes(inner: Real | SymNode, outer: Real): Real | SymNode {
	if (isReal(inner)) return times(inner, outer)
	if (isOne(outer)) return inner
	return isOne(negated(outer)) ? negatedExponent(inner) : arrange({ type: 'binary', op: '*', left: realLeaf(outer), right: inner })
}

/** A coefficient to a whole power, i's power by its remainder over 4. */
function coefficientToPower(coefficient: Coefficient, power: number): Coefficient {
	const real = toPower(coefficient.real, power)
	if (!coefficient.imaginary) return { real, imaginary: false }
	const turn = ((power % 4) + 4) % 4
	return { real: turn >= 2 ? negated(real) : real, imaginary: turn % 2 === 1 }
}

/**
 * A term once a whole power has reached its factors: a power of 0 dropped; a number to a whole power worked
 * into the coefficient (FACTOR keeps powers of 2 and up); a product, quotient or power to a whole power split
 * into its own factors (`(√x)^2` is x, `(1 / e^2.25)^-1` is e^2.25), so no factor's base is one.
 */
function settled(term: Term, options: ArrangeOptions): Term {
	let result: Term = { coefficient: term.coefficient, factors: [] }
	for (const factor of term.factors) {
		const whole = isReal(factor.exponent) && isInteger(factor.exponent) ? factor.exponent : null
		if (whole && sign(whole) === 0) continue
		const number = factor.base.type === 'value' ? constantTerm(factor.base.value) : null
		if (number && whole && !(options.factored && asFloat(whole) >= 2)) {
			result = { ...result, coefficient: coefficientTimes(result.coefficient, coefficientToPower(number.coefficient, asFloat(whole))) }
			continue
		}
		const compound = factor.base.type === 'unary' || (factor.base.type === 'binary' && !isSum(factor.base)) || isPowerCall(factor.base)
		if (compound && whole) result = product(result, powerTerm(factor.base, realLeaf(whole), options))
		else result = { ...result, factors: [...result.factors, factor] }
	}
	return result
}

/** A constant exponent's value (`2`, `-1`, `(1/2)`, `2.5`), or null for one with an unknown or a function in it. */
function numericValue(node: SymNode): Real | null {
	const terms = combined(termsOf(node, {}))
	if (!terms.length) return rational(0n)
	if (terms.length !== 1 || terms[0].factors.length || terms[0].coefficient.imaginary) return null
	return terms[0].coefficient.real
}

/*
	──────────────────────────────
	          Ordering
	──────────────────────────────
*/

/** How a term's parts are written for comparing: every digit, plain `$` names. */
const keyStyle = {
	number: (value: number) => String(value),
	scalar: (value: Scalar) => {
		if (typeof value === 'object' && value !== null && 'kind' in value) {
			if (value.kind === 'exact') return value.den === 1n ? `${value.num}` : `${value.num}/${value.den}`
			if (value.kind === 'complex') return `${value.re}+${value.im}i`
		}
		return String(value)
	},
	symbol: (name: string) => `$${name}`,
	spaced: false
}

/** A tree's text for comparing. */
const keyOf = (node: SymNode): string => noteSyntax(node, keyStyle)

/** Plain string order, the same on every device (no locale). */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** How many unknowns' powers a tree holds: `$x^2 $y` is 3; a number is 0, `1/$x` is -1. */
function degreeOf(node: SymNode): number {
	switch (node.type) {
		case 'symbol':
			return 1
		case 'value':
			return 0
		case 'unary':
			return degreeOf(node.operand)
		case 'call':
			// A square root is the half power it stands for; any other function of an unknown counts as one.
			if (node.name === 'SQRT' && node.args.length === 1) return degreeOf(node.args[0]) / 2
			return node.args.some(hasUnknown) ? 1 : 0
		case 'binary':
			switch (node.op) {
				case '+':
				case '-':
					return Math.max(degreeOf(node.left), degreeOf(node.right))
				case '*':
					return degreeOf(node.left) + degreeOf(node.right)
				case '/':
					return degreeOf(node.left) - degreeOf(node.right)
				case '^': {
					const power = numericValue(node.right)
					if (power) return degreeOf(node.left) * asFloat(power)
					// An unknown power (`2^$x`) counts as one, as `EXP($x)` does.
					return hasUnknown(node) ? 1 : 0
				}
			}
	}
}

const hasUnknown = (node: SymNode): boolean =>
	node.type === 'symbol' ||
	(node.type === 'unary' && hasUnknown(node.operand)) ||
	(node.type === 'binary' && (hasUnknown(node.left) || hasUnknown(node.right))) ||
	(node.type === 'call' && node.args.some(hasUnknown))

/** A factor's share of its term's degree. */
const factorDegree = (factor: Factor): number => (isReal(factor.exponent) ? asFloat(factor.exponent) * degreeOf(factor.base) : degreeOf(factorNode(factor.base, factor.exponent)))

const termDegree = (term: Term): number => term.factors.reduce((total, factor) => total + factorDegree(factor), 0)

/** The power of each unknown standing alone as a factor (`$x^2 $y` → x 2, y 1). */
function unknownPowers(term: Term): Map<string, number> {
	const powers = new Map<string, number>()
	for (const factor of term.factors) {
		if (factor.base.type === 'symbol' && isReal(factor.exponent)) powers.set(factor.base.name, (powers.get(factor.base.name) ?? 0) + asFloat(factor.exponent))
	}
	return powers
}

/**
 * The order of a sum's terms: highest degree first (lowest first when `ascending`), then by each unknown's
 * power in name order, then by text.
 */
function compareTerms(a: Term, b: Term, ascending = false): number {
	const degrees = ascending ? termDegree(a) - termDegree(b) : termDegree(b) - termDegree(a)
	if (degrees !== 0) return degrees
	const powersA = unknownPowers(a)
	const powersB = unknownPowers(b)
	for (const name of [...new Set([...powersA.keys(), ...powersB.keys()])].sort(byText)) {
		const difference = (powersB.get(name) ?? 0) - (powersA.get(name) ?? 0)
		if (difference !== 0) return difference
	}
	return byText(keyOf(monomial(a)), keyOf(monomial(b))) || asFloat(a.coefficient.real) - asFloat(b.coefficient.real)
}

/** A term's unknown part: the term with coefficient 1 (or i), as a tree. */
const monomial = (term: Term): SymNode => termNode({ coefficient: { real: one, imaginary: term.coefficient.imaginary }, factors: term.factors })

/** Where a factor goes in its term: numbers, unknowns, functions, then anything bracketed. */
function factorRank(base: SymNode): number {
	if (base.type === 'value') return 0
	if (base.type === 'symbol') return 1
	if (base.type === 'call') return 2
	return 3
}

/** The order of a term's factors (see `factorRank`); brackets by degree, then term by term (`($x - 2)($x - 3)`). */
function compareFactors(a: Factor, b: Factor): number {
	const ranks = factorRank(a.base) - factorRank(b.base)
	if (ranks !== 0) return ranks
	if (a.base.type === 'value' && b.base.type === 'value') {
		const left = constantTerm(a.base.value)
		const right = constantTerm(b.base.value)
		// A complex number with both parts is no single term, so two such bases go by their text below.
		if (left && right) return asFloat(left.coefficient.real) - asFloat(right.coefficient.real)
	}
	if (factorRank(a.base) === 3) {
		const degrees = degreeOf(a.base) - degreeOf(b.base)
		if (degrees !== 0) return degrees
		return compareBrackets(a.base, b.base)
	}
	return byText(keyOf(a.base), keyOf(b.base))
}

/**
 * Two bracketed sums, term by term: where the unknown parts differ, by the sum order; where only the
 * numbers do, the smaller size first and then the negative one, so `$x - 1` comes before `$x + 1` and
 * `$x - 2` before `$x - 3`.
 */
function compareBrackets(a: SymNode, b: SymNode): number {
	const termsA = termsOf(a, {})
	const termsB = termsOf(b, {})
	for (let i = 0; i < Math.min(termsA.length, termsB.length); i++) {
		const unknownParts = byText(keyOf(monomial(termsA[i])), keyOf(monomial(termsB[i])))
		if (unknownParts !== 0) return compareTerms(termsA[i], termsB[i]) || unknownParts
		const [x, y] = [asFloat(termsA[i].coefficient.real), asFloat(termsB[i].coefficient.real)]
		if (Math.abs(x) !== Math.abs(y)) return Math.abs(x) - Math.abs(y)
		if (x !== y) return x - y
	}
	return termsA.length - termsB.length || byText(keyOf(a), keyOf(b))
}

/*
	──────────────────────────────
	          Building
	──────────────────────────────
*/

/** A whole number as the parser reads it back: a float to 2^53, exact past it. */
function integerLeaf(value: bigint): SymNode {
	const fits = value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= -BigInt(Number.MAX_SAFE_INTEGER)
	return { type: 'value', value: fits ? Number(value) : exact(value) }
}

/** A real's size, as the numerator's leaf and the denominator's whole number. */
function magnitudeParts(real: Real): { top: SymNode; bottom: bigint } {
	if (real.kind === 'float') return { top: floatLeaf(Math.abs(real.value)), bottom: 1n }
	return { top: integerLeaf(real.num < 0n ? -real.num : real.num), bottom: real.den }
}

/**
 * A float as a leaf the parser reads back as the same value: a whole one past 2^53 as its exact integer,
 * since bare digits there read back exact (it is the same number).
 * @throws Error for a float that isn't finite, which no note can write (a float overflowing on its way here)
 */
function floatLeaf(value: number): SymNode {
	if (!Number.isFinite(value)) throw new Error('A number in the answer is too large to write.')
	return Number.isInteger(value) && !Number.isSafeInteger(value) ? integerLeaf(BigInt(value)) : { type: 'value', value }
}

/** A part with a minus pushed onto it, as the parser reads `-` before it: a number's own sign, else a minus sign. */
function withMinus(part: SymNode): SymNode {
	if (part.type === 'value' && typeof part.value === 'number' && !/e/i.test(String(part.value))) return { type: 'value', value: -part.value }
	if (part.type === 'value' && typeof part.value === 'object' && part.value !== null && 'kind' in part.value && part.value.kind === 'exact') {
		return { type: 'value', value: exact(-part.value.num, part.value.den) }
	}
	return { type: 'unary', op: '-', operand: part }
}

/** Parts joined by `op`, left to right. */
const joined = (parts: SymNode[], op: '*'): SymNode => parts.reduce((left, right) => ({ type: 'binary', op, left, right }))

/** A factor with a positive power as a tree: `SQRT` for a half power, `EXP` for a power of e. */
function factorNode(base: SymNode, exponent: Real | SymNode): SymNode {
	if (isE(base)) return { type: 'call', name: 'EXP', args: [isReal(exponent) ? realLeaf(exponent) : exponent] }
	if (!isReal(exponent)) return { type: 'binary', op: '^', left: base, right: exponent }
	if (isOne(exponent)) return base
	if (exponent.kind === 'rational' && exponent.num === 1n && exponent.den === 2n) return { type: 'call', name: 'SQRT', args: [base] }
	return { type: 'binary', op: '^', left: base, right: realLeaf(exponent) }
}

/** A positive or negative real as one leaf the parser reads back: `2`, `1/3`, `2.5`. */
function realLeaf(real: Real): SymNode {
	if (real.kind === 'float') return sign(real) < 0 ? withMinus(floatLeaf(-real.value)) : floatLeaf(real.value)
	return real.den === 1n ? integerLeaf(real.num) : { type: 'value', value: exact(real.num, real.den) }
}

/** A term as a tree, its sign on its first part (see `withMinus`). */
function termNode(term: Term): SymNode {
	const { real, imaginary } = term.coefficient
	const negative = sign(real) < 0
	const { top, bottom } = magnitudeParts(real)
	const sorted = [...term.factors].sort(compareFactors)
	const up = sorted.filter((factor) => !isReal(factor.exponent) || sign(factor.exponent) > 0)
	const down = sorted.filter((factor) => isReal(factor.exponent) && sign(factor.exponent) < 0)

	// A fraction alone is one exact value (`5/6`), as the parser reads `5/6` back.
	if (!up.length && !down.length && !imaginary) return realLeaf(real)

	const upper: SymNode[] = []
	// i's multiple is always written (`1i`), as the note reads `i` only straight after a number.
	if (imaginary) upper.push({ type: 'value', value: complex(0, Math.abs(real.kind === 'float' ? real.value : Number(real.num))) })
	else if (!isOneLeaf(top) || !up.length) upper.push(top)
	for (const factor of up) upper.push(factorNode(factor.base, factor.exponent))
	if (negative) upper[0] = withMinus(upper[0])

	const lower: SymNode[] = bottom === 1n ? [] : [integerLeaf(bottom)]
	for (const factor of down) lower.push(factorNode(factor.base, negated(factor.exponent as Real)))
	const numerator = joined(upper, '*')
	return lower.length ? { type: 'binary', op: '/', left: numerator, right: joined(lower, '*') } : numerator
}

const isOneLeaf = (leaf: SymNode): boolean => leaf.type === 'value' && leaf.value === 1

/** Terms as a sum, in order: the first with its own sign, the rest added or taken away. */
function sumNode(terms: Term[]): SymNode {
	if (!terms.length) return { type: 'value', value: 0 }
	let node = termNode(terms[0])
	for (const term of terms.slice(1)) {
		const negative = sign(term.coefficient.real) < 0
		node = { type: 'binary', op: negative ? '-' : '+', left: node, right: termNode(negative ? negatedTerm(term) : term) }
	}
	return node
}

const isZero = (term: Term): boolean => sign(term.coefficient.real) === 0

/**
 * @description An answer's tree as a person writes it (see the header).
 * @param node - a tree as `readNerdamer` reads nerdamer's answer, or any tree of the same node types
 * @example arrange(readNerdamer('8+12*v0+6*v0^2+v0^3', ['x'])) // $x^3 + 6 $x^2 + 12 $x + 8
 */
export function arrange(node: SymNode, options: ArrangeOptions = {}): SymNode {
	const terms = combined(termsOf(node, options))
	return sumNode((options.factored ? terms.map(numberAsFactor) : terms).sort((a, b) => compareTerms(a, b, options.ascending)))
}

/**
 * In FACTOR's answer, a whole coefficient beside powers of whole numbers is one more factor, so the primes
 * line up (`2^2 * 3`, not `3 * 2^2`).
 */
function numberAsFactor(term: Term): Term {
	const { real, imaginary } = term.coefficient
	if (imaginary || real.kind !== 'rational' || real.den !== 1n || !term.factors.some((factor) => factor.base.type === 'value')) return term
	const size = real.num < 0n ? -real.num : real.num
	if (size === 1n) return term
	return { coefficient: { real: rational(real.num < 0n ? -1n : 1n), imaginary: false }, factors: [...term.factors, { base: integerLeaf(size), exponent: one }] }
}

/**
 * @description The smallest whole number that clears every fraction among a sum's coefficients (`$x / 2 + 1/3`
 * gives 6), so CANCEL can work with whole coefficients; 1 when there is none (or a coefficient is a float).
 */
export function fractionsCleared(node: SymNode): bigint {
	let lcm = 1n
	for (const { coefficient } of termsOf(node, {})) {
		if (coefficient.real.kind !== 'rational') return 1n
		lcm = (lcm * coefficient.real.den) / gcd(lcm, coefficient.real.den)
	}
	return lcm
}

/** Whether an arranged tree's leading term is negative (CANCEL keeps a denominator's leading term positive). */
export function leadsNegative(node: SymNode): boolean {
	const terms = combined(termsOf(node, {})).sort(compareTerms)
	return terms.length > 0 && sign(terms[0].coefficient.real) < 0
}

/**
 * @description COLLECT's answer: an expanded tree's terms grouped by their power of one unknown, highest
 * first, each power's coefficients summed in brackets: `($a + $b) $x^2 + 3 $x + $c`. Terms without that
 * unknown standing alone (`$c`, `SIN($x)`) stay terms of their own, where a power of 0 would go.
 * @param name - the unknown's name, without `$`
 */
export function collected(node: SymNode, name: string): SymNode {
	const groups = new Map<string, { power: Real; terms: Term[] }>()
	const rest: Term[] = []
	for (const term of combined(termsOf(node, {}))) {
		const at = term.factors.findIndex((factor) => factor.base.type === 'symbol' && factor.base.name === name && isReal(factor.exponent))
		if (at === -1) {
			rest.push(term)
			continue
		}
		const power = term.factors[at].exponent as Real
		const key = power.kind === 'float' ? `f${power.value}` : `r${power.num}/${power.den}`
		const group = groups.get(key) ?? { power, terms: [] }
		group.terms.push({ coefficient: term.coefficient, factors: term.factors.filter((_, i) => i !== at) })
		groups.set(key, group)
	}

	// Each piece is one term (signed) or a bracketed group (always added); the rest sort among them as a
	// power of 0 would.
	const pieces: ({ power: number } & ({ term: Term } | { group: SymNode }))[] = []
	for (const { power, terms } of groups.values()) {
		const unknown: Factor = { base: { type: 'symbol', name }, exponent: power }
		if (terms.length === 1) {
			pieces.push({ power: asFloat(power), term: { coefficient: terms[0].coefficient, factors: [...terms[0].factors, unknown] } })
			continue
		}
		const coefficients = sumNode(terms.sort(compareTerms))
		const variable = termNode({ coefficient: { real: one, imaginary: false }, factors: [unknown] })
		pieces.push({ power: asFloat(power), group: { type: 'binary', op: '*', left: coefficients, right: variable } })
	}
	for (const term of rest.sort(compareTerms)) pieces.push({ power: 0, term })
	pieces.sort((a, b) => b.power - a.power)

	if (!pieces.length) return { type: 'value', value: 0 }
	const first = pieces[0]
	let sum = 'term' in first ? termNode(first.term) : first.group
	for (const piece of pieces.slice(1)) {
		if ('group' in piece) {
			sum = { type: 'binary', op: '+', left: sum, right: piece.group }
			continue
		}
		const negative = sign(piece.term.coefficient.real) < 0
		sum = { type: 'binary', op: negative ? '-' : '+', left: sum, right: termNode(negative ? negatedTerm(piece.term) : piece.term) }
	}
	return sum
}

/**
 * @description The tree's numerator and denominator, each a tree, for CANCEL: a sum of fractions is put over
 * the product of its terms' denominators (`1/$x + 1/$y` is `($y + $x) / ($x $y)`; CANCEL then cancels
 * what they share).
 */
export function overOneDenominator(node: SymNode): { numerator: SymNode; denominator: SymNode } {
	const terms = combined(termsOf(node, {}))
	// Each term as top over bottom; a fraction's denominator goes to the bottom too (`(1/2) * $x^-1` is 1 over 2 $x).
	const split = terms.map(({ coefficient, factors }): { up: Term; down: Term } => {
		const { real, imaginary } = coefficient
		const [top, bottom] = real.kind === 'rational' ? [rational(real.num), rational(real.den)] : [real, one]
		return {
			up: { coefficient: { real: top, imaginary }, factors: factors.filter((factor) => !isReal(factor.exponent) || sign(factor.exponent) > 0) },
			down: {
				coefficient: { real: bottom, imaginary: false },
				factors: factors.filter((factor) => isReal(factor.exponent) && sign(factor.exponent) < 0).map((factor) => ({ base: factor.base, exponent: negated(factor.exponent as Real) }))
			}
		}
	})
	const unit: Term = { coefficient: { real: one, imaginary: false }, factors: [] }
	const denominator = split.reduce((all, part) => product(all, part.down), unit)
	const numerators = split.map((part, i) => split.reduce((term, other, j) => (j === i ? term : product(term, other.down)), part.up))
	return { numerator: sumNode(numerators.sort(compareTerms)), denominator: termNode(denominator) }
}

/*
	──────────────────────────────
	          The answer
	──────────────────────────────
*/

/**
 * @description An arranged tree as a symbolic function's answer: a constant as that number (a float to
 * 2^53, an exact fraction or big integer, a multiple of i), anything else as an expression, which still
 * may have no unknown in it (`2 * SQRT(2)`).
 */
export function answerOf(node: SymNode): Scalar | Expression {
	if (node.type === 'value') return node.value
	if (node.type === 'unary' && node.operand.type === 'value' && typeof node.operand.value === 'object' && node.operand.value !== null && 'kind' in node.operand.value) {
		const value = node.operand.value
		if (value.kind === 'complex') return complex(-value.re, -value.im)
	}
	return expression(node)
}
