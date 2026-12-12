/*
	──────────────────────────────
	   Polynomials and their roots
	──────────────────────────────
	Every root of a polynomial, found numerically: the count SOLVE holds nerdamer's exact roots to, so an
	answer is never missing a root nerdamer didn't find (`engines/jobs/nerdamer-solve.ts`).

	→ KEY: the roots come from the Aberth–Ehrlich method (all n at once, cubically convergent for simple
	  roots), started on a circle that holds them all, then each is polished with Newton's method. A
	  repeated root converges slowly and only to about √ε, so SOLVE hands this the square-free part of its
	  polynomial (each root once), which nerdamer works out exactly.
	→ NOTE: a polynomial is recognised from a multiplied-out tree (`expand`, then `arrange`): a sum of terms,
	  each a constant times a whole, non-negative power of the unknown. Anything else (another unknown, a
	  function, a root of the unknown) is no polynomial here.
*/

import { exactToNumber } from '../kinds/exact'
import { isRich } from '../value'
import type { SymNode } from './node'
import type { Parts } from './numeric'

/** A polynomial's coefficients from the constant term up: `[c0, c1, …, cn]` is c0 + c1·x + … + cn·xⁿ. */
export type Coefficients = Parts[]

/** The largest degree solved: past it, the roots are too many to be useful and too slow to find while typing. */
export const largestDegree = 60

/**
 * @description The coefficients of a multiplied-out tree as a polynomial in `name`, or null when it isn't one.
 * @param node - a sum of terms as `arrange` writes them after nerdamer's `expand`
 * @param name - the unknown, without `$`
 * @returns `[c0, …, cn]` with the leading coefficient non-zero (an empty list for 0), or null
 * @example coefficientsIn(tree of `$x^2 - 3 $x + 2`, 'x') // [{re: 2, im: 0}, {re: -3, im: 0}, {re: 1, im: 0}]
 */
export function coefficientsIn(node: SymNode, name: string): Coefficients | null {
	const coefficients: { re: number; im: number }[] = []
	const add = (power: number, value: Parts, sign: number) => {
		while (coefficients.length <= power) coefficients.push({ re: 0, im: 0 })
		coefficients[power].re += sign * value.re
		coefficients[power].im += sign * value.im
	}
	const terms = termsWithSigns(node, 1)
	for (const { term, sign } of terms) {
		const monomial = monomialOf(term, name)
		if (!monomial || monomial.power > largestDegree) return null
		add(monomial.power, monomial.coefficient, sign)
	}
	while (coefficients.length > 0 && coefficients[coefficients.length - 1].re === 0 && coefficients[coefficients.length - 1].im === 0) coefficients.pop()
	return coefficients
}

/** A sum's terms with the sign each carries (`a - b` is a, then b with -1). */
function termsWithSigns(node: SymNode, sign: number): { term: SymNode; sign: number }[] {
	if (node.type === 'binary' && (node.op === '+' || node.op === '-')) {
		return [...termsWithSigns(node.left, sign), ...termsWithSigns(node.right, node.op === '-' ? -sign : sign)]
	}
	return [{ term: node, sign }]
}

/** One term as a constant times `name` to a whole power, or null when it is something else. */
function monomialOf(node: SymNode, name: string): { coefficient: Parts; power: number } | null {
	switch (node.type) {
		case 'value': {
			const value = constantParts(node.value)
			return value && { coefficient: value, power: 0 }
		}
		case 'symbol':
			return node.name === name ? { coefficient: { re: 1, im: 0 }, power: 1 } : null
		case 'unary': {
			const operand = monomialOf(node.operand, name)
			return operand && { coefficient: { re: -operand.coefficient.re, im: -operand.coefficient.im }, power: operand.power }
		}
		case 'binary': {
			if (node.op === '^') {
				const exponent = node.right.type === 'value' ? node.right.value : null
				const isWhole = typeof exponent === 'number' && Number.isInteger(exponent) && exponent >= 0
				if (!isWhole || node.left.type !== 'symbol' || node.left.name !== name) return null
				return { coefficient: { re: 1, im: 0 }, power: exponent }
			}
			if (node.op !== '*' && node.op !== '/') return null
			const left = monomialOf(node.left, name)
			const right = left && monomialOf(node.right, name)
			if (!left || !right) return null
			if (node.op === '*') return { coefficient: times(left.coefficient, right.coefficient), power: left.power + right.power }
			// Only a constant divides a term of a polynomial (`5 $x / 6`).
			if (right.power !== 0 || size(right.coefficient) === 0) return null
			return { coefficient: divide(left.coefficient, right.coefficient), power: left.power }
		}
		case 'call':
			return null
	}
}

/** A constant as complex parts; null for one that is no number. */
function constantParts(value: unknown): Parts | null {
	if (typeof value === 'number') return { re: value, im: 0 }
	if (!isRich(value)) return null
	if (value.kind === 'exact') return { re: exactToNumber(value), im: 0 }
	if (value.kind === 'complex') return { re: value.re, im: value.im }
	return null
}

/*
	──────────────────────────────
	        Every root
	──────────────────────────────
*/

/**
 * @description Every root of a polynomial (with multiplicity), numerically.
 * @param coefficients - `[c0, …, cn]`, the leading one non-zero
 * @returns n roots for degree n; none for a constant
 */
export function polynomialRoots(coefficients: Coefficients): Parts[] {
	const degree = coefficients.length - 1
	if (degree < 1) return []
	const lead = coefficients[degree]
	// Monic, so the bound and the iteration don't depend on the leading coefficient's size.
	const monic = coefficients.map((c) => divide(c, lead))
	if (degree === 1) return [negate(monic[0])]

	// Every root lies within Fujiwara's bound, 2·max |c_(n-k)|^(1/k) (the constant term halved): start on a
	// circle of that radius, at angles that avoid symmetry. Cauchy's 1 + max |c_k| is far too wide for large
	// coefficients (1e19 for (x - 1)…(x - 20)), and the iteration then crawls in from it.
	const radius = 2 * Math.max(...monic.slice(0, degree).map((c, k) => (size(c) / (k === 0 ? 2 : 1)) ** (1 / (degree - k))))
	let roots: Parts[] = Array.from({ length: degree }, (_, k) => {
		const angle = (2 * Math.PI * k) / degree + 0.4
		return { re: radius * Math.cos(angle), im: radius * Math.sin(angle) }
	})

	for (let iteration = 0; iteration < 500; iteration++) {
		let moved = 0
		roots = roots.map((root, k) => {
			const { value, slope } = withSlope(monic, root)
			if (size(value) === 0) return root
			const newton = divide(value, slope)
			// Aberth: Newton's step corrected for the other roots, w = N / (1 - N Σ 1/(z_k - z_j)).
			let repulsion = { re: 0, im: 0 }
			for (let j = 0; j < roots.length; j++) {
				if (j === k) continue
				const gap = minus(root, roots[j])
				if (size(gap) > 0) repulsion = plus(repulsion, divide({ re: 1, im: 0 }, gap))
			}
			const step = divide(newton, minus({ re: 1, im: 0 }, times(newton, repulsion)))
			if (!Number.isFinite(step.re) || !Number.isFinite(step.im)) return root
			moved = Math.max(moved, size(step) / Math.max(1, size(root)))
			return minus(root, step)
		})
		if (moved < 1e-15) break
	}
	return roots.map((root) => polished(monic, root))
}

/** A root improved by a few Newton steps on the polynomial itself, kept only while they help. */
function polished(coefficients: Coefficients, root: Parts): Parts {
	let best = root
	let bestSize = size(withSlope(coefficients, root).value)
	for (let i = 0; i < 5 && bestSize > 0; i++) {
		const { value, slope } = withSlope(coefficients, best)
		if (size(slope) === 0) break
		const next = minus(best, divide(value, slope))
		const nextSize = size(withSlope(coefficients, next).value)
		if (!(nextSize < bestSize)) break
		best = next
		bestSize = nextSize
	}
	return best
}

/**
 * @description A polynomial's value and the size its terms add up to at `x`: a root is good when the value
 * is small beside that size (the rounding a float evaluation of these terms can't avoid).
 */
export function residual(coefficients: Coefficients, x: Parts): { value: Parts; scale: number } {
	let value = { re: 0, im: 0 }
	let scale = 0
	const r = size(x)
	for (let k = coefficients.length - 1; k >= 0; k--) {
		value = plus(times(value, x), coefficients[k])
		scale = scale * r + size(coefficients[k])
	}
	return { value, scale }
}

/** p(x) and p'(x), by Horner's rule. */
function withSlope(coefficients: Coefficients, x: Parts): { value: Parts; slope: Parts } {
	let value = { re: 0, im: 0 }
	let slope = { re: 0, im: 0 }
	for (let k = coefficients.length - 1; k >= 0; k--) {
		slope = plus(times(slope, x), value)
		value = plus(times(value, x), coefficients[k])
	}
	return { value, slope }
}

/** |z|. */
const size = (z: Parts): number => Math.hypot(z.re, z.im)

/** -z. */
const negate = (z: Parts): Parts => ({ re: -z.re, im: -z.im })

/** a + b. */
const plus = (a: Parts, b: Parts): Parts => ({ re: a.re + b.re, im: a.im + b.im })

/** a - b. */
const minus = (a: Parts, b: Parts): Parts => ({ re: a.re - b.re, im: a.im - b.im })

/** a · b. */
const times = (a: Parts, b: Parts): Parts => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re })

/** a / b (Smith's division, so a large or small b doesn't overflow). */
function divide(a: Parts, b: Parts): Parts {
	if (Math.abs(b.re) >= Math.abs(b.im)) {
		const ratio = b.im / b.re
		const scale = b.re + b.im * ratio
		return { re: (a.re + a.im * ratio) / scale, im: (a.im - a.re * ratio) / scale }
	}
	const ratio = b.re / b.im
	const scale = b.re * ratio + b.im
	return { re: (a.re * ratio + a.im) / scale, im: (a.im * ratio - a.re) / scale }
}
