/*
	──────────────────────────────
	      Steps for multiplying out
	──────────────────────────────
	EXPAND's working, also the first half of SIMPLIFY's and COLLECT's: the innermost brackets first, a
	power of a bracket by its formula (`(a + b)^2 = a^2 + 2ab + b^2`, the binomial theorem) or written as a
	product, then each product of brackets multiplied out, each time followed by "work out each term"; at
	the end like terms are collected and put in order.

	→ KEY: each step rewrites the brackets innermost in the tree, all of them at once, keeping every other
	  part as written, so a person can follow which part changed.
	→ NOTE: a power past `largestPower` (12) of a bracket, or of a bracket of three or more terms past 4,
	  is not multiplied out step by step: the working is then not shown (`multipliedOut` returns null).
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { combined, constantNode, isNegative, keyOf, largestPower, negative, sumNode, termNode, termsOf, exactOf } from './terms'
import { Steps, type Rule } from './working'

/*
	──────────────────────────────
	            Shapes
	──────────────────────────────
*/

/** A term of a sum and whether it is subtracted. */
export interface Signed {
	negative: boolean
	node: SymNode
}

/** Whether a node is a sum or difference. */
export const isSum = (node: SymNode): boolean => node.type === 'binary' && (node.op === '+' || node.op === '-')

/** A sum's terms with their signs, nested sums flattened: `a - (b - c)` is `+a, -b, +c`. */
export function signedTerms(node: SymNode, negativeSign = false): Signed[] {
	if (node.type === 'binary' && (node.op === '+' || node.op === '-')) {
		return [...signedTerms(node.left, negativeSign), ...signedTerms(node.right, node.op === '-' ? !negativeSign : negativeSign)]
	}
	return [{ negative: negativeSign, node }]
}

/** Signed terms as a sum: `a - b + c`; none is 0. */
export function signedSum(terms: readonly Signed[]): SymNode {
	if (terms.length === 0) return { type: 'value', value: 0 }
	const [first, ...rest] = terms
	let result: SymNode = first.negative ? { type: 'unary', op: '-', operand: first.node } : first.node
	for (const term of rest) result = { type: 'binary', op: term.negative ? '-' : '+', left: result, right: term.node }
	return result
}

/** A product's factors, nested products flattened, in order. */
function factorsOf(node: SymNode): SymNode[] {
	return node.type === 'binary' && node.op === '*' ? [...factorsOf(node.left), ...factorsOf(node.right)] : [node]
}

/** Factors joined into one product, left to right. */
const productOf = (factors: readonly SymNode[]): SymNode => factors.reduce((left, right) => ({ type: 'binary', op: '*', left, right }))

const number = (value: number): SymNode => ({ type: 'value', value })
const power = (base: SymNode, exponent: number): SymNode => ({ type: 'binary', op: '^', left: base, right: number(exponent) })

/** The whole exponent of a power node, or null. */
function wholeExponent(node: SymNode): number | null {
	if (node.type !== 'binary' || node.op !== '^' || node.right.type !== 'value') return null
	const value = exactOf(node.right.value)
	return value && value.den === 1n ? Number(value.num) : null
}

/** What a bracket innermost in the tree is, and so which rule multiplies it out. */
type Bracket = 'power' | 'product'

/** Whether a node is a bracket to multiply out here (ignoring what is inside it). */
function bracketKind(node: SymNode): Bracket | null {
	const n = wholeExponent(node)
	if (n !== null && node.type === 'binary' && isSum(node.left) && n >= 2) return 'power'
	if (node.type === 'binary' && node.op === '*' && factorsOf(node).some(isSum)) return 'product'
	if (node.type === 'unary' && isSum(node.operand)) return 'product'
	if (node.type === 'binary' && node.op === '/' && isSum(node.left)) return 'product'
	return null
}

/** Whether a node holds a bracket to multiply out, itself included. */
function holdsBracket(node: SymNode): boolean {
	if (bracketKind(node)) return true
	switch (node.type) {
		case 'unary':
			return holdsBracket(node.operand)
		case 'binary':
			return holdsBracket(node.left) || holdsBracket(node.right)
		default:
			// A function's argument is left as written: EXPAND doesn't multiply out inside SIN(…).
			return false
	}
}

/** Whether a node's children hold no bracket to multiply out. */
function innermost(node: SymNode): boolean {
	switch (node.type) {
		case 'unary':
			return !holdsBracket(node.operand)
		case 'binary':
			return !holdsBracket(node.left) && !holdsBracket(node.right)
		default:
			return true
	}
}

/*
	──────────────────────────────
	   Multiplying out one bracket
	──────────────────────────────
*/

/** C(n, k). */
function binomial(n: number, k: number): number {
	let result = 1
	for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i
	return result
}

/** The formula a power of a two-term bracket is written by, for the rule's text. */
function powerRule(n: number, minus: boolean): Rule {
	const sign = minus ? '-' : '+'
	if (n === 2) return [`Square of a ${minus ? 'difference' : 'sum'}: (a ${sign} b)² = a² ${sign} 2ab + b²`]
	if (n === 3) return [`Cube of a ${minus ? 'difference' : 'sum'}: (a ${sign} b)³ = a³ ${sign} 3a²b + 3ab² ${sign} b³`]
	return [`Binomial theorem: (a ${sign} b)ⁿ is the sum of C(n, k) aⁿ⁻ᵏ ${minus ? '(-b)' : 'b'}ᵏ`]
}

/** The most terms a bracket raised to a power may have and still be written as a product of brackets. */
const productPowerTerms = 4

/**
 * A power of a bracket multiplied out: two terms by the formula (`a^2 + 2 a b + b^2`, every part as
 * written), more terms as the bracket written that many times.
 * @returns the new tree and its rule, or null for a power too high to show
 */
function poweredOut(node: SymNode): { node: SymNode; rule: Rule } | null {
	if (node.type !== 'binary') return null
	const n = wholeExponent(node)!
	const terms = signedTerms(node.left)
	if (terms.length === 2 && n <= largestPower && !terms[0].negative) {
		const [a, b] = [terms[0].node, terms[1].node]
		const minus = terms[1].negative
		const parts: Signed[] = []
		for (let k = 0; k <= n; k++) {
			const factors: SymNode[] = []
			const coefficient = binomial(n, k)
			if (coefficient !== 1) factors.push(number(coefficient))
			if (n - k > 0) factors.push(n - k === 1 ? a : power(a, n - k))
			if (k > 0) factors.push(k === 1 ? b : power(b, k))
			parts.push({ negative: minus && k % 2 === 1, node: productOf(factors) })
		}
		return { node: signedSum(parts), rule: powerRule(n, minus) }
	}
	if (terms.length > productPowerTerms || n > productPowerTerms) return null
	return { node: productOf(Array.from({ length: n }, () => node.left)), rule: ['Write the power as a product'] }
}

/** A product with brackets (or a minus before one, or a bracket divided by something) multiplied out. */
function productOut(node: SymNode): SymNode {
	if (node.type === 'unary') return signedSum(signedTerms(node.operand).map((term) => ({ ...term, negative: !term.negative })))
	if (node.type === 'binary' && node.op === '/') {
		return signedSum(signedTerms(node.left).map((term) => ({ ...term, node: { type: 'binary', op: '/', left: term.node, right: node.right } })))
	}
	let choices: Signed[][] = [[]]
	for (const factor of factorsOf(node)) {
		const options = isSum(factor) ? signedTerms(factor) : [{ negative: false, node: factor }]
		choices = choices.flatMap((picked) => options.map((option) => [...picked, option]))
	}
	return signedSum(
		choices.map((picked) => ({
			negative: picked.filter((part) => part.negative).length % 2 === 1,
			node: productOf(picked.map((part) => part.node))
		}))
	)
}

/** The tree with every innermost bracket of one kind multiplied out, or null when one can't be. */
function innermostPass(node: SymNode, kind: Bracket, rules: Rule[]): SymNode | null {
	if (bracketKind(node) === kind && innermost(node)) {
		if (kind === 'product') return productOut(node)
		const out = poweredOut(node)
		if (!out) return null
		rules.push(out.rule)
		return out.node
	}
	switch (node.type) {
		case 'unary': {
			const operand = innermostPass(node.operand, kind, rules)
			return operand && { ...node, operand }
		}
		case 'binary': {
			const left = innermostPass(node.left, kind, rules)
			const right = left && innermostPass(node.right, kind, rules)
			return right && { ...node, left, right }
		}
		default:
			return node
	}
}

/** The kinds of innermost brackets in a tree. */
function innermostKinds(node: SymNode, found = new Set<Bracket>()): Set<Bracket> {
	const kind = bracketKind(node)
	if (kind && innermost(node)) found.add(kind)
	else if (node.type === 'unary') innermostKinds(node.operand, found)
	else if (node.type === 'binary') {
		innermostKinds(node.left, found)
		innermostKinds(node.right, found)
	}
	return found
}

/*
	──────────────────────────────
	        Tidying the terms
	──────────────────────────────
*/

/**
 * Every term that holds no bracket written as a single term (`3 $x * $x` as `3 $x^2`, `2 $x * 2` as
 * `4 $x`), like terms left apart. A term that is 0 drops out.
 */
function tidied(node: SymNode): SymNode {
	if (!holdsBracket(node) && !isSum(node)) {
		const terms = termsOf(node)
		return terms && terms.length === 1 ? termNode(terms[0]) : node
	}
	if (isSum(node)) {
		const parts: Signed[] = []
		for (const term of signedTerms(node)) {
			const tidy = tidied(term.node)
			if (tidy.type === 'value' && tidy.value === 0) continue
			// A term that came out negative is subtracted: `+ -6 $x` reads `- 6 $x`.
			const flipped = negatedLeading(tidy)
			parts.push(flipped ? { negative: !term.negative, node: flipped } : { ...term, node: tidy })
		}
		return signedSum(parts)
	}
	switch (node.type) {
		case 'unary':
			return { ...node, operand: tidied(node.operand) }
		case 'binary':
			return { ...node, left: tidied(node.left), right: tidied(node.right) }
		default:
			return node
	}
}

/** A term written with a leading minus without it (`-6 $x` → `6 $x`), or null when it has none. */
function negatedLeading(node: SymNode): SymNode | null {
	if (node.type === 'unary') return node.operand
	if (node.type === 'value' && typeof node.value === 'number' && node.value < 0) return number(-node.value)
	if (node.type === 'value') {
		const value = exactOf(node.value)
		if (value && isNegative(value)) return constantNode(negative(value))
	}
	if (node.type === 'binary' && (node.op === '*' || node.op === '/')) {
		const left = negatedLeading(node.left)
		if (left) return left.type === 'value' && left.value === 1 && node.op === '*' ? node.right : { ...node, left }
	}
	return null
}

/**
 * Like terms collected inside every bracket still to be multiplied out (`($x^2 + 2 $x + 1 + 1)^2` →
 * `($x^2 + 2 $x + 2)^2`), so the next pass multiplies fewer terms. A sum outside brackets is left for the
 * end.
 */
function collectedInBrackets(node: SymNode): SymNode {
	const inner = (child: SymNode): SymNode => {
		if (!isSum(child) || holdsBracket(child)) return collectedInBrackets(child)
		const terms = termsOf(child)
		if (!terms) return child
		const collected = combined(terms)
		return collected && collected.length < terms.length ? arrange(sumNode(collected)) : child
	}
	const bracket = bracketKind(node) !== null
	switch (node.type) {
		case 'unary':
			return { ...node, operand: bracket ? inner(node.operand) : collectedInBrackets(node.operand) }
		case 'binary':
			return bracket
				? { ...node, left: inner(node.left), right: node.op === '^' ? node.right : inner(node.right) }
				: { ...node, left: collectedInBrackets(node.left), right: collectedInBrackets(node.right) }
		default:
			return node
	}
}

/*
	──────────────────────────────
	          The working
	──────────────────────────────
*/

/** The most passes the steps take before giving up (each pass is one or two lines). */
const mostPasses = 24

/**
 * @description Adds the steps that multiply a tree out to `steps`: brackets innermost first, each pass
 * followed by "Work out each term", then like terms collected and the terms put in order.
 * @returns the steps, or null when a bracket can't be multiplied out step by step (too high a power, a
 *   constant that isn't exact)
 */
export function multipliedOut(steps: Steps): Steps | null {
	for (let pass = 0; pass < mostPasses; pass++) {
		const kinds = innermostKinds(steps.current)
		if (kinds.size === 0) break
		// Powers first: a power's formula is clearer than its brackets multiplied out one by one.
		const kind: Bracket = kinds.has('power') ? 'power' : 'product'
		const rules: Rule[] = []
		const out = innermostPass(steps.current, kind, rules)
		if (!out) return null
		const sameRule = rules.every((rule) => rule.join('') === rules[0]?.join(''))
		steps.add(kind === 'product' ? ['Multiply out the brackets'] : sameRule ? rules[0] : ['Multiply out the powers of brackets'], out)
		steps.add(['Work out each term'], tidied(steps.current))
		steps.add(['Collect like terms in the brackets'], collectedInBrackets(steps.current))
	}
	if (innermostKinds(steps.current).size > 0) return null
	// Also when no bracket was multiplied out: a power of a number put in for a variable (`3^2`) is worked out.
	steps.add(['Work out each term'], tidied(steps.current))

	const terms = termsOf(steps.current)
	if (!terms) return null
	const collected = combined(terms)
	if (!collected) return null
	const ordered = arrange(sumNode(collected))
	steps.add([collected.length < terms.length ? 'Collect like terms' : 'Write the terms in order'], ordered)
	return steps
}

/** A working's steps for a tree, compared by every digit. */
export const newSteps = (start: SymNode): Steps => new Steps(start, keyOf)
