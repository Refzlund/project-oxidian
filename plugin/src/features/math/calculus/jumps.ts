/*
	──────────────────────────────
	   Where an antiderivative jumps
	──────────────────────────────
	An antiderivative nerdamer writes can be one only piece by piece: `2/√3 atan(tan(x/2)/√3)` for
	1/(2 + cos x) has the right derivative wherever it has one, but jumps by -2π/√3 at π, so F(2π) − F(0)
	is 0 where the integral is 2π/√3. This finds the jumps inside an interval, so a definite integral can
	tell that case (the numbers are right) from a peak the quadrature missed (the exact answer is right).

	→ KEY: a piece where F's rise differs from the integrand's integral is halved, and every half still
	  holding a difference is halved again. A jump keeps its difference however small the stretch, down to
	  two neighbouring floats, where it is counted; a difference the quadrature made (a peak it missed) goes
	  away once a stretch is small enough for the peak to be seen, so it is never counted as a jump.
*/

import { integrate, type Tolerance } from './quadrature'

/** A real function of one number; NaN where it has no value. */
type Real = (x: number) => number

/** How many equal pieces the interval is looked at in first. */
const pieceCount = 64

/** How closely each piece's own integral is worked out. */
const pieceTolerance: Tolerance = { relative: 1e-12, absolute: 1e-15, maxIntervals: 200, presplit: 1 }

/**
 * @description The total of the jumps `antiderivative` makes inside [a, b]: what F(b) − F(a) counts on top
 * of the integral of `integrand` (see the header).
 * @param a - one bound, finite
 * @param b - the other, finite; either order (b < a counts the jumps negatively, as F(b) − F(a) does)
 * @returns the sum of the jumps, 0 when there are none; null when it can't be told: a bound is infinite,
 *   or F or the integrand's integral has no value on a piece
 * @example jumpTotal((x) => Math.floor(x), () => 0, 0, 2.5) // 2
 */
export function jumpTotal(antiderivative: Real, integrand: Real, a: number, b: number): number | null {
	if (!Number.isFinite(a) || !Number.isFinite(b)) return null
	const low = Math.min(a, b)
	const high = Math.max(a, b)
	let total = 0
	for (let i = 0; i < pieceCount; i++) {
		const left = low + ((high - low) * i) / pieceCount
		const right = i === pieceCount - 1 ? high : low + ((high - low) * (i + 1)) / pieceCount
		const jump = jumpIn(antiderivative, integrand, left, right)
		if (jump === null) return null
		total += jump
	}
	return a <= b ? total : -total
}

/** The most stretches followed at once inside one piece before giving up: a jump needs one or two. */
const maxStretches = 16

/**
 * How far F's rise over [left, right] is from the integrand's integral there: 0 when they agree to the
 * quadrature's own accuracy and the rounding of F's values; null when either has no value. Not to 7
 * digits: a jump of 3.6 inside a rise of 10^9 (x^20 + 1/(2 + cos x) near π) must still show.
 */
function mismatch(antiderivative: Real, integrand: Real, left: number, right: number): number | null {
	const start = antiderivative(left)
	const end = antiderivative(right)
	const integral = integrate(integrand, left, right, pieceTolerance)
	if (!Number.isFinite(start) || !Number.isFinite(end) || !integral.ok) return null
	const rounding = 64 * Number.EPSILON * Math.max(Math.abs(start), Math.abs(end))
	const tolerance = 100 * integral.error + rounding + 1e-12 * Math.abs(integral.value)
	return Math.abs(end - start - integral.value) <= tolerance ? 0 : end - start - integral.value
}

/** A stretch of a piece still holding a difference, and that difference. */
interface Stretch {
	low: number
	high: number
	difference: number
}

/**
 * The jumps F makes inside one piece, 0 for none (see the header); null when it can't be told. Every half
 * still holding a difference is followed: a jump at a float where F takes a value between its two sides
 * (sign(x − 1) is 0 at 1) is two half-jumps, one in each half.
 */
function jumpIn(antiderivative: Real, integrand: Real, left: number, right: number): number | null {
	const difference = mismatch(antiderivative, integrand, left, right)
	if (difference === null || difference === 0) return difference
	let stretches: Stretch[] = [{ low: left, high: right, difference }]
	let total = 0
	while (stretches.length > 0) {
		if (stretches.length > maxStretches) return null
		const halves: Stretch[] = []
		for (const { low, high, difference } of stretches) {
			const middle = (low + high) / 2
			// Two neighbouring floats, and the difference is still there: a jump between them.
			if (!(middle > low && middle < high)) {
				total += difference
				continue
			}
			for (const [start, end] of [
				[low, middle],
				[middle, high]
			]) {
				const half = mismatch(antiderivative, integrand, start, end)
				if (half === null) return null
				if (half !== 0) halves.push({ low: start, high: end, difference: half })
			}
		}
		stretches = halves
	}
	return total
}
