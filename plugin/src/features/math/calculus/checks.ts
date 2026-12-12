/*
	──────────────────────────────
	  Checking symbolic answers numerically
	──────────────────────────────
	nerdamer answers wrongly now and then (`limit(abs(x)/x, x, 0)` is 0, an antiderivative may jump inside
	an interval), and a wrong integral or limit is the worst thing these functions could show. So every
	symbolic answer is checked against numbers before it is given: a derivative against the numeric
	derivative of what it came from, an antiderivative by differentiating it numerically back to the
	integrand, a definite integral against quadrature, a limit against values approaching the point, a sum
	against adding its terms.

	→ KEY: a check has three outcomes. `agrees` lets the answer through. `disagrees` refuses it. `unknown`
	  means no sample point could decide (none where both sides have a value); each caller says what that
	  means for it (an antiderivative is refused, a derivative from nerdamer's rule-based `diff` is given).
	→ KEY: other unknowns take fixed sample values (`parameterSets`), so `INTEGRAL($a $x, $x)` is checked as
	  `$a` 0.7, then 1.6, then 4.6: a wrong answer can't agree at all by chance. A closed form wrong only
	  outside the values tried (past 11.4, say) can still pass.
*/

import { NotReal, compileReal, type RealFunction } from './real-function'
import { numericDerivative } from './numeric-derivative'
import type { SymNode } from '../symbolic/node'

/** What a numeric check concluded. */
export type Verdict = 'agrees' | 'disagrees' | 'unknown'

/** Points a variable is tried at: both signs, small and large, none of the usual special values (0, ±1, π…). */
export const samplePoints = [0.37, -0.53, 0.81, -1.27, 1.63, -2.19, 2.71, 3.39, -3.83, 4.57, -6.29, 9.41, 0.11, -0.07, 0.0093, -0.0041, 17.3, -31.7, 88.9, 0.61]

/**
 * Values the other unknowns take in each round of a check. Every value of the third round is past π, of
 * either sign, whichever unknown takes it: a closed form true only on part of the line (∫₀^a 1/(2 + cos x)
 * dx through an antiderivative that jumps at ±π) agrees at small positive values and is caught there.
 */
const parameterValues = [
	[0.7, 1.3, 0.45, 1.9, 0.55, 1.15, 2.3, 0.85],
	[1.6, 0.35, 2.2, 0.8, 1.45, 0.6, 1.05, 2.7],
	[4.6, -5.2, 7.9, -3.7, 11.4, -6.4, 9.1, -4.35]
]

/**
 * @description The rounds of a check: in each, a value for every unknown but the variable.
 * @param names - every unknown, in the order a compiled function takes them
 * @param variable - the unknown the check runs over; its slot is left for the sample point
 * @returns per round, the values in `names` order (the variable's slot NaN)
 */
export function parameterSets(names: readonly string[], variable: string | null): number[][] {
	return parameterValues.map((values) => names.map((name, i) => (name === variable ? Number.NaN : values[i % values.length])))
}

/**
 * @description A tree compiled with the job's names, or null when it holds something no real function can
 * be made of (a function the checks don't evaluate): the check is then `unknown`.
 */
export function realOrNull(tree: SymNode, names: readonly string[]): RealFunction | null {
	try {
		return compileReal(tree, names)
	} catch (error) {
		if (error instanceof NotReal) return null
		throw error
	}
}

/**
 * @description Whether two numbers agree to about 7 digits (relative past 1), give or take `slack`.
 * - ∞ agrees only with ∞ of the same sign, and NaN with nothing. The tolerance grows with the larger
 *   number, so measured the plain way ∞ would agree with every number: a side that overflowed at a sample
 *   point would confirm whatever the other side said there.
 * - A caller for whom such a point is "too large to compare" skips it before asking, and counts only the
 *   points left (`derivativeVerdict`, which wants 3).
 * @param slack - an absolute allowance, such as a numeric value's error; one that isn't finite lets nothing
 *   agree, as an error that unknown confirms nothing
 */
export function agree(a: number, b: number, slack = 0): boolean {
	if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b
	if (!Number.isFinite(slack)) return false
	return Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b)) + slack
}

/**
 * @description Whether an exact answer's number is the numbers' own, to their accuracy rather than to 7
 * digits: a VALUE is shown to 12 digits, so an exact answer 1e-8 out (it missed a small jump) must not
 * pass for one the quadrature knows to 13. ∞ and NaN are read as by `agree`.
 * @param error - the numeric value's estimated error; one that isn't finite matches nothing
 */
export function matches(claimed: number, numeric: number, error: number): boolean {
	if (!Number.isFinite(claimed) || !Number.isFinite(numeric)) return claimed === numeric
	if (!Number.isFinite(error)) return false
	return Math.abs(claimed - numeric) <= Math.max(100 * error, 1e-11 * Math.abs(numeric))
}

/**
 * @description Whether `derivative` is the derivative of `original` with respect to `variable`, at the
 * sample points of every round.
 * @param names - the unknowns both trees are compiled with
 * @returns `agrees` when at least 3 points agree and none disagrees; `disagrees` at the first point that
 *   differs where the numeric derivative is sure of itself; `unknown` otherwise
 */
export function derivativeVerdict(original: SymNode, derivative: SymNode, names: readonly string[], variable: string): Verdict {
	const f = realOrNull(original, names)
	const g = realOrNull(derivative, names)
	if (!f || !g) return 'unknown'
	const slot = names.indexOf(variable)
	let agreeing = 0
	for (const values of parameterSets(names, variable)) {
		const point = [...values]
		const along = (x: number) => {
			point[slot] = x
			return f(point)
		}
		for (const x of samplePoints) {
			point[slot] = x
			const claimed = g(point)
			const numeric = numericDerivative(along, x, 1, Math.min(0.1, Math.abs(x) / 4))
			point[slot] = x
			if (!Number.isFinite(claimed) || !Number.isFinite(numeric.value)) continue
			// The numeric derivative unsure of itself (near a pole or a kink): this point decides nothing.
			if (numeric.error > 1e-8 * Math.max(1, Math.abs(numeric.value))) continue
			if (!agree(claimed, numeric.value, 10 * numeric.error)) return 'disagrees'
			agreeing++
		}
	}
	return agreeing >= 3 ? 'agrees' : 'unknown'
}
