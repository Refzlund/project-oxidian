/*
	──────────────────────────────
	   Checking a limit numerically
	──────────────────────────────
	Whether a function's values really approach a claimed limit, read off values ever closer to the point:
	steps of 10^-1 … 10^-15 (or out to 10^300 towards ∞). nerdamer's limits are often right and sometimes
	confidently wrong (`limit(abs(x)/x, x, 0)` is 0; `limit((1 + a/x)^x, x, ∞)` is ∞), so no limit is shown
	that this doesn't confirm (`checks.ts`).

	→ KEY: it can only CONFIRM. A limit it can't confirm is refused, even a true one that converges too slowly
	  to see in floating point (1/ln x → 0): refusing is the cost of never showing a wrong one.
	→ KEY: a finite limit is confirmed by two successive values within 1e-7 of it (relative past 1), where
	  the values FIRST settle. Not the last values: rounding and overflow take over close to the point or far
	  out (`(1 - cos x)/x²` is 0 at x = 1e-8 in floats; `x/√(x² + 1)` is 0 past x = 1e154, where x²
	  overflows), and settle on a value nerdamer may wrongly have claimed. Values that settle clearly
	  elsewhere first (more than 1e-6 away) refuse the claim; values a step from it are still approaching.
	→ KEY: ±∞ is confirmed by values of its sign that keep growing: past 1e15, or reaching the float's end,
	  or growing per decade at least 0.7 times as fast as the decade before (ln x does; a function settling
	  at -1000 doesn't).
*/

/** Which side of the point the values come from. At ∞ it is ignored: they come from below (from above at -∞). */
export type Approach = 'left' | 'right'

/** The steps, as powers of ten: fine near the point, then coarser to the float's end. */
const exponents = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 40, 80, 160, 300]

/**
 * @description The points approaching `point` from one side, in order, each one a different float.
 * @param point - a finite number or ±Infinity
 */
export function approachingPoints(point: number, side: Approach): number[] {
	if (point === Number.POSITIVE_INFINITY) return exponents.map((e) => 10 ** e)
	if (point === Number.NEGATIVE_INFINITY) return exponents.map((e) => -(10 ** e))
	const direction = side === 'right' ? 1 : -1
	const scale = Math.max(1, Math.abs(point))
	const points: number[] = []
	for (const e of exponents) {
		const x = point + direction * scale * 10 ** -e
		// Past the float's resolution around the point, x would be the point itself.
		if (x === point || points.includes(x)) break
		points.push(x)
	}
	return points
}

/**
 * @description Whether `f` approaches `target` from one side of `point`.
 * @param target - the claimed limit: a finite number or ±Infinity
 * @returns true when its values confirm it; false when they don't or there are none (see the header)
 */
export function confirmsLimit(f: (x: number) => number, point: number, side: Approach, target: number): boolean {
	const values = approachingPoints(point, side)
		.map(f)
		.filter((value) => !Number.isNaN(value))
	if (Number.isFinite(target)) return confirmsFinite(values, target)
	return confirmsInfinite(values, target)
}

/**
 * Two successive values within 1e-7 of a finite target (relative past 1), before the values have settled
 * clearly elsewhere: two successive values within 1e-7 of each other and both more than 1e-6 from the
 * target settle it against the target, whatever comes later (see the header). Values a step from the
 * target (e^x at x = 1e-7 is 1 + 1.00000005e-7) are still on their way to it.
 */
function confirmsFinite(values: readonly number[], target: number): boolean {
	const within = (value: number, to: number, tolerance: number) => Math.abs(value - to) <= tolerance * Math.max(1, Math.abs(to))
	const away = (value: number) => !within(value, target, 1e-6)
	for (let i = 1; i < values.length; i++) {
		if (within(values[i], target, 1e-7) && within(values[i - 1], target, 1e-7)) return true
		if (within(values[i], values[i - 1], 1e-7) && away(values[i]) && away(values[i - 1])) return false
	}
	return false
}

/** Values of the target's sign that keep growing in size (see the header). */
function confirmsInfinite(values: readonly number[], target: number): boolean {
	const tail = values.slice(-5)
	if (tail.length < 5) return false
	const sizes = tail.map((value) => Math.sign(value) * Math.sign(target) * Math.abs(value))
	// Growing at every step; once past the largest float it stays there (`x²` at -1e160 and -1e300 are both ∞).
	const grows = (size: number, i: number) => i === 0 || size > sizes[i - 1] || size === Number.POSITIVE_INFINITY
	if (sizes.some((size, i) => !(size > 0) || !grows(size, i))) return false
	const last = sizes.at(-1)!
	if (last === Number.POSITIVE_INFINITY || last >= 1e15) return true
	// Growth per decade over the last two steps (the coarse steps are 140 and 80 decades long).
	const lastRate = (sizes[4] - sizes[3]) / (exponents.at(-1)! - exponents.at(-2)!)
	const previousRate = (sizes[3] - sizes[2]) / (exponents.at(-2)! - exponents.at(-3)!)
	return values.length === exponents.length && lastRate >= 0.7 * previousRate
}
