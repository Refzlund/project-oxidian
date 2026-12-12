/*
	──────────────────────────────
	    Roots in one variable
	──────────────────────────────
	Where f(x) = 0, by a chosen method: Brent's or bisection inside a bracket whose ends differ in sign,
	Newton's or the secant method from a start, or, with nothing given, a search outward from 0. Pure; f is
	a plain function with NaN where it has no value.

	→ KEY: a sign change is a root only where f is continuous. 1/x changes sign at 0 without a root there: a
	  bracket shrunk to neighbouring floats whose |f| is still not tiny next to its ends' is a pole or a jump
	  (`continuous`), never reported as a root. The plots' marks use the same rule (`plots/marks.ts`).
	→ KEY: Newton's and the secant method end with the bracket check too: if f changes sign within a hair of
	  their answer, Brent pins it to the last float, so every method answers to full precision.
	→ NOTE: Newton's derivative is a central difference: no formula is differentiated symbolically here.
*/

import { brentMin, brentRoot, comparable, type RealFunction } from './minimize-1d'

/** The ways a root is sought, as FINDROOT's method argument names them. */
export const rootMethods = ['newton', 'secant', 'bisection', 'brent'] as const
/** One way a root is sought. */
export type RootMethod = (typeof rootMethods)[number]

/** A root, or why none was found. */
export type RootOutcome =
	| { root: number }
	/** f has the same sign at both ends of the bracket. */
	| { failure: 'same-sign' }
	/** The sign changes, but at a pole or a jump, not a root. */
	| { failure: 'discontinuous' }
	/** The method didn't reach a root from its start. */
	| { failure: 'no-root' }

/** At most this many Newton or secant steps. */
const maxSteps = 100

/** The search without a start looks out to here, widening ten times per step from [−10, 10]. */
const searchReach = 1e10

/** Samples per side of each widening of the search. */
const searchSteps = 400

/**
 * @description Whether a bracket shrunk around a sign change holds a root rather than a pole or a jump: the
 * smaller |f| at its ends is tiny next to |f| at the bracket's original ends.
 * @param near - |f| at the final, tiny bracket
 * @param far - the larger |f| at the original ends
 */
function continuous(near: number, far: number): boolean {
	return near <= 1e-6 * far
}

/**
 * @description A root inside [a, b] by Brent's method or bisection.
 * @param f - the function
 * @param a - one end
 * @param b - the other end
 * @returns the root; `same-sign` when f(a) and f(b) don't differ in sign; `discontinuous` at a pole
 */
export function rootInBracket(f: RealFunction, a: number, b: number, method: 'brent' | 'bisection'): RootOutcome {
	const fa = f(a)
	const fb = f(b)
	if (fa === 0) return { root: a }
	if (fb === 0) return { root: b }
	if (!(Math.sign(fa) * Math.sign(fb) < 0)) return { failure: 'same-sign' }
	const root = method === 'brent' ? brentRoot(f, a, b, fa, fb) : bisect(f, a, b, fa)
	const near = Math.abs(f(root))
	// The far side is the ends' finite values: an infinite end (1/x at 0) would make anything look tiny next to it.
	const far = Math.max(...[fa, fb].filter(Number.isFinite).map(Math.abs))
	return continuous(near, far) ? { root } : { failure: 'discontinuous' }
}

/** Bisection down to neighbouring floats; f(a) and f(b) differ in sign. Returns the end with the smaller |f|. */
function bisect(f: RealFunction, a: number, b: number, fa: number): number {
	let lo = a
	let hi = b
	let flo = fa
	let fhi = f(b)
	for (let iteration = 0; iteration < 2200; iteration++) {
		const mid = lo + (hi - lo) / 2
		if (mid === lo || mid === hi) break
		const fm = f(mid)
		if (fm === 0) return mid
		if (Number.isNaN(fm)) break
		if (Math.sign(fm) === Math.sign(flo)) {
			lo = mid
			flo = fm
		} else {
			hi = mid
			fhi = fm
		}
	}
	return Math.abs(flo) <= Math.abs(fhi) ? lo : hi
}

/**
 * @description Newton's method from a start, the derivative by central differences, each step halved while
 * it doesn't make |f| smaller (so it can't run off where f grows).
 * @returns the root, or `no-root` when the steps stall short of f = 0
 */
export function newtonRoot(f: RealFunction, start: number): RootOutcome {
	let x = start
	let fx = f(x)
	if (Number.isNaN(fx)) return { failure: 'no-root' }
	const scale = Math.max(Math.abs(fx), Number.MIN_VALUE)
	// Whether the steps came to rest; running out of steps while still moving (EXP's endless slide towards
	// its asymptote) is no root, however small f has become.
	let rested = fx === 0
	for (let step = 0; step < maxSteps && !rested; step++) {
		const h = Math.cbrt(Number.EPSILON) * Math.max(1, Math.abs(x))
		const derivative = (f(x + h) - f(x - h)) / (2 * h)
		if (!Number.isFinite(derivative) || derivative === 0) break
		const moved = damped(f, x, fx, -fx / derivative)
		if (!moved) {
			rested = true
			break
		}
		rested = moved.fx === 0 || Math.abs(moved.x - x) <= 4 * Number.EPSILON * Math.max(1, Math.abs(x))
		x = moved.x
		fx = moved.fx
	}
	return rested ? settled(f, x, fx, scale) : { failure: 'no-root' }
}

/**
 * @description The secant method from two starts (or a start and a point a hair away), each step halved
 * while it doesn't make |f| smaller.
 * @returns the root, or `no-root` when the steps stall short of f = 0
 */
export function secantRoot(f: RealFunction, start: number, second?: number): RootOutcome {
	let x0 = start
	let x1 = second ?? start + 1e-4 * Math.max(1, Math.abs(start))
	let f0 = f(x0)
	let f1 = f(x1)
	if (Number.isNaN(f0) || Number.isNaN(f1)) return { failure: 'no-root' }
	const scale = Math.max(Math.abs(f0), Math.abs(f1), Number.MIN_VALUE)
	// Start from the better of the two.
	if (Math.abs(f0) < Math.abs(f1)) [x0, x1, f0, f1] = [x1, x0, f1, f0]
	// As in Newton's method: only steps that came to rest can have reached a root.
	let rested = f1 === 0
	for (let step = 0; step < maxSteps && !rested; step++) {
		if (f1 === f0) {
			rested = true
			break
		}
		const moved = damped(f, x1, f1, (-f1 * (x1 - x0)) / (f1 - f0))
		if (!moved) {
			rested = true
			break
		}
		rested = moved.fx === 0 || Math.abs(moved.x - x1) <= 4 * Number.EPSILON * Math.max(1, Math.abs(x1))
		x0 = x1
		f0 = f1
		x1 = moved.x
		f1 = moved.fx
	}
	return rested ? settled(f, x1, f1, scale) : { failure: 'no-root' }
}

/**
 * A step from x, halved up to 40 times until it lowers |f| (or lands on f = 0); null when no halving does.
 */
function damped(f: RealFunction, x: number, fx: number, step: number): { x: number; fx: number } | null {
	if (!Number.isFinite(step)) return null
	for (let halving = 0; halving < 40; halving++, step /= 2) {
		const next = x + step
		const fn = f(next)
		if (!Number.isNaN(fn) && Math.abs(fn) < Math.abs(fx)) return { x: next, fx: fn }
	}
	return null
}

/**
 * Where Newton's or the secant method stopped, as an answer: pinned by Brent when f changes sign within a
 * hair of it; a root when |f| there is tiny next to where it started (a double root never changes sign).
 */
function settled(f: RealFunction, x: number, fx: number, scale: number): RootOutcome {
	if (fx === 0) return { root: x }
	const hair = 1e-7 * Math.max(1, Math.abs(x))
	for (const other of [x - hair, x + hair]) {
		const fo = f(other)
		if (Math.sign(fo) * Math.sign(fx) < 0) {
			const pinned = rootInBracket(f, Math.min(x, other), Math.max(x, other), 'brent')
			if ('root' in pinned) return pinned
		}
	}
	return Math.abs(fx) <= 1e-10 * scale ? { root: x } : { failure: 'no-root' }
}

/**
 * @description A root with nothing given: the sign change nearest 0 on [−10, 10] (the positive one of two as
 * near), widening ten times at a
 * time; without any, a point where |f| dips to (nearly) 0 (a double root, such as x² at 0, never changes
 * sign). Poles and jumps are skipped.
 * @returns the root, or `no-root` when none was seen out to ±1E10
 */
export function searchRoot(f: RealFunction): RootOutcome {
	let inner = 0
	for (let outer = 10; outer <= searchReach; outer *= 10) {
		// The two new strips [−outer, −inner] and [inner, outer] (the first round: all of [−10, 10]).
		const strips: [number, number][] =
			inner === 0
				? [[-outer, outer]]
				: [
						[inner, outer],
						[-inner, -outer]
					]
		const found: number[] = []
		for (const [from, to] of strips) {
			const steps = inner === 0 ? 2 * searchSteps : searchSteps
			const xs = Array.from({ length: steps + 1 }, (_, i) => (i === steps ? to : from + ((to - from) * i) / steps))
			const ys = xs.map(f)
			for (let i = 0; i < xs.length; i++) {
				// An exact 0 counts where f isn't 0 on both sides: EXP(−x) underflows to 0 past x ≈ 745 and has no
				// root there (the note's own solver, `variables/solve.ts`, refuses it the same way).
				if (ys[i] === 0) {
					if (ys[i - 1] !== 0 && ys[i + 1] !== 0) found.push(xs[i])
				} else if (i > 0 && Math.sign(ys[i]) * Math.sign(ys[i - 1]) < 0) {
					const inside = rootInBracket(f, Math.min(xs[i - 1], xs[i]), Math.max(xs[i - 1], xs[i]), 'brent')
					if ('root' in inside) found.push(inside.root)
				}
			}
			if (found.length === 0) found.push(...touching(f, xs, ys))
		}
		// The nearest 0; of two as near (±2 for x² = 4), the positive one, as a square root is.
		if (found.length > 0) return { root: found.reduce((best, x) => (Math.abs(x) < Math.abs(best) || (Math.abs(x) === Math.abs(best) && x > best) ? x : best)) }
		inner = outer
	}
	return { failure: 'no-root' }
}

/**
 * Roots where |f| dips to 0 without changing sign: each sample whose |f| is lower than its neighbours',
 * refined by Brent's minimum, kept when |f| there is tiny next to the neighbours'.
 */
function touching(f: RealFunction, xs: number[], ys: number[]): number[] {
	const roots: number[] = []
	const size = (y: number) => comparable(Math.abs(y))
	for (let i = 1; i < xs.length - 1; i++) {
		const here = size(ys[i])
		const left = size(ys[i - 1])
		const right = size(ys[i + 1])
		// Strictly lower than both neighbours: a stretch where f has underflowed to 0 is no dip.
		if (!(here < left && here < right)) continue
		const dip = brentMin((x) => Math.abs(f(x)), xs[i - 1], xs[i + 1])
		if (dip.fx <= 1e-12 * Math.max(left, right)) roots.push(dip.x)
	}
	return roots
}
