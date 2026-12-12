/*
	──────────────────────────────
	       The simplest answer
	──────────────────────────────
	A numerical search ends a few ulps (or, where f is flat, a few billionths) from a minimum or a root, so
	MINIMIZE(($x − 2)² + 1, $x) would show 2.00000000003 when the answer is 2. This trades each coordinate
	for the simplest number near it (0, a whole number, then a decimal of at most 7 significant digits) when
	the caller's test says that is no worse: f no higher, |f| no larger, the constraints no further off.

	→ KEY: the test decides, not the distance: (x − 1/3)² is lower at 0.333333333333 than at 0.3333333, so
	  it stays put; (x − 2)² + 1 is exactly 1 at 2 and at 2.00000000003 alike, so it becomes 2.
	→ KEY: a candidate is only tried within 1E-9 of the coordinate's size: where f is flat further than that,
	  the search itself would have found the difference, and a simpler number that far away is another answer.
	→ NOTE: the same idea as the IM functions' exact answers where Sheets shows noise (`math/kinds/complex.ts`).
*/

/** The most significant digits a "simple" decimal has. */
const simpleDigits = 7

/** How near a candidate must be, relative to the coordinate (at least 1 in size). */
const reach = 1e-9

/**
 * @description The simple numbers near x, simplest first: 0, the nearest whole number, then x rounded to
 * 1, 2, … 7 significant digits; each within `reach` of x, and none equal to x itself.
 * @example candidates(2.00000000003) // [2]
 */
export function candidates(x: number): number[] {
	const near = reach * Math.max(1, Math.abs(x))
	const found: number[] = []
	const consider = (c: number) => {
		if (Number.isFinite(c) && c !== x && Math.abs(c - x) <= near && !found.includes(c)) found.push(c)
	}
	consider(0)
	consider(Math.round(x))
	for (let digits = 1; digits <= simpleDigits; digits++) consider(Number(x.toPrecision(digits)))
	return found
}

/**
 * @description A point with each coordinate in turn replaced by its simplest candidate that `noWorse` accepts.
 * @param x - the point
 * @param noWorse - whether a changed point is at least as good as the point it replaces
 * @returns the simpler point (a new array), or x's values where nothing simpler was accepted
 */
export function simplest(x: readonly number[], noWorse: (candidate: readonly number[], current: readonly number[]) => boolean): number[] {
	const point = [...x]
	for (let i = 0; i < point.length; i++) {
		for (const c of candidates(point[i])) {
			const trial = [...point]
			trial[i] = c
			if (noWorse(trial, point)) {
				point[i] = c
				break
			}
		}
	}
	return point
}
