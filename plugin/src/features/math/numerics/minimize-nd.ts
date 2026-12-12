/*
	──────────────────────────────
	   Minimising in several variables
	──────────────────────────────
	The lowest point of f(x₁, …, xₙ) within a box (each variable between two bounds, either infinite):
	Nelder–Mead from several starts finds the valleys, restarting where its simplex collapsed early, and
	quasi-Newton steps (BFGS, central-difference gradients) sharpen the lowest. Pure; f is a plain function
	with NaN where it has no value.

	→ KEY: no derivative is needed: Nelder–Mead uses only f's values, so a kink (ABS) or a domain edge
	  (SQRT) doesn't stop it. BFGS only sharpens; a step it can't make better is not taken.
	→ KEY: a point outside the box is moved onto its face before f is asked (`clamp`), so bounds hold
	  exactly and f is never asked outside them.
	→ KEY: the starts are fixed (0, then points of a Halton sequence in [−10, 10] within the box), so the same
	  input gives the same answer on every device. Equally low minima (within 1E-12) go to the one nearest 0.
	→ NOTE: like any numerical search, this finds the lowest valley its starts lead to, not a proof that
	  none is lower.
*/

import { comparable, noHigher, roundingApart } from './minimize-1d'
import { solveLinear } from './solve-linear'

/** A function of a point; NaN where it has no value. */
export type VectorFunction = (x: readonly number[]) => number

/** Each variable's bounds; ±∞ where it has none. */
export interface Box {
	lo: readonly number[]
	hi: readonly number[]
}

/** A minimum found: where, and how low. */
export interface MinimumND {
	x: number[]
	fx: number
}

/** Why there is no minimum: f falls without end, or has no value at any start. */
export type NoMinimumND = { failure: 'unbounded' } | { failure: 'undefined' }

/** Past this |xᵢ|, or below −1E300, a still-falling f has no minimum. */
const farthest = 1e15

/** How many starts. */
const startCount = 6

/** The most variables `sharpenND` takes on. */
const maxSharpened = 8

/** The box with no bounds, for n variables. */
export function unbounded(n: number): Box {
	return { lo: new Array(n).fill(Number.NEGATIVE_INFINITY), hi: new Array(n).fill(Number.POSITIVE_INFINITY) }
}

/** A point moved onto the box. */
export function clamp(x: readonly number[], box: Box): number[] {
	return x.map((v, i) => Math.min(box.hi[i], Math.max(box.lo[i], v)))
}

/**
 * @description Whether a is a better minimum than b: lower, or equally low (within 1E-12) and nearer 0.
 */
export function lowerND(a: MinimumND, b: MinimumND): boolean {
	const near = 1e-12 * Math.max(1, Math.abs(a.fx), Math.abs(b.fx))
	if (Math.abs(a.fx - b.fx) <= near) return length(a.x) < length(b.x)
	return a.fx < b.fx
}

/** The Euclidean length of a point. */
const length = (x: readonly number[]) => Math.hypot(...x)

/** Whether a search ran off: a coordinate past ±1E15 or a value below −1E300. */
function ranOff(found: MinimumND): boolean {
	return found.fx < -1e300 || found.x.some((v) => Math.abs(v) > farthest)
}

/**
 * @description The k-th point (from 1) of the Halton sequence in n dimensions, in [0, 1)ⁿ: evenly spread,
 * and the same on every run.
 */
export function halton(k: number, n: number): number[] {
	const primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71]
	return Array.from({ length: n }, (_, d) => {
		const base = primes[d % primes.length]
		let f = 1
		let r = 0
		for (let i = k; i > 0; i = Math.floor(i / base)) {
			f /= base
			r += f * (i % base)
		}
		return r
	})
}

/** The fixed starts: the box's point nearest 0, then Halton points of [−10, 10]ⁿ (or of the box, where it is smaller). */
export function startsIn(box: Box, n: number, count = startCount): number[][] {
	const starts = [clamp(new Array(n).fill(0), box)]
	for (let k = 1; starts.length < count; k++) {
		const unit = halton(k, n)
		starts.push(
			unit.map((u, i) => {
				const lo = Number.isFinite(box.lo[i]) ? box.lo[i] : Math.min(-10, box.hi[i] - 20)
				const hi = Number.isFinite(box.hi[i]) ? box.hi[i] : Math.max(10, lo + 20)
				return lo + u * (hi - lo)
			})
		)
	}
	return starts
}

/** How a search is run. */
export interface SearchOptions {
	/** Where to start; the fixed set (`startsIn`) by default. */
	starts?: readonly number[][]
	/** The first simplex's size relative to the start (`nelderMead`'s `scale`); 0.1 by default. */
	step?: number
	/** Whether to end with Newton steps on the gradient (`sharpenND`); true by default. */
	sharpen?: boolean
}

/** How many of the coarse searches' lowest valleys are searched to the bottom. */
const refined = 2

/**
 * @description The lowest point of f within a box, from several starts (see the header). Each start gets a
 * coarse Nelder–Mead (to about 1E-6), and only the two lowest valleys are searched to the bottom: restarts
 * where the simplex collapsed early, BFGS, and Newton steps on the gradient.
 * @param f - the function
 * @param n - how many variables
 * @param box - their bounds
 * @returns the minimum, or why there is none
 */
export function minimizeND(f: VectorFunction, n: number, box: Box, options: SearchOptions = {}): MinimumND | NoMinimumND {
	const { starts = startsIn(box, n), step = 0.1, sharpen = true } = options
	const g: VectorFunction = (x) => comparable(f(clamp(x, box)))
	const valleys: MinimumND[] = []
	for (const start of starts) {
		const found = nelderMead(g, clamp(start, box), box, step, 'coarse')
		if (ranOff(found)) return { failure: 'unbounded' }
		if (found.fx < Number.POSITIVE_INFINITY) valleys.push(found)
	}
	if (valleys.length === 0) return { failure: 'undefined' }
	valleys.sort((a, b) => (lowerND(a, b) ? -1 : lowerND(b, a) ? 1 : 0))

	let best: MinimumND | null = null
	for (const valley of valleys.slice(0, refined)) {
		let found = nelderMead(g, valley.x, box, step / 10, 'fine')
		if (found.fx > valley.fx) found = valley
		// A simplex can collapse before the bottom; start again from where it stopped, smaller, until that
		// stops helping.
		for (let restart = 0; restart < 3; restart++) {
			const again = nelderMead(g, found.x, box, step / 10, 'fine')
			if (ranOff(again)) return { failure: 'unbounded' }
			const better = again.fx < found.fx
			if (again.fx <= found.fx) found = again
			if (!better) break
		}
		found = bfgs(g, found, box)
		if (ranOff(found)) return { failure: 'unbounded' }
		if (!best || lowerND(found, best)) best = found
	}
	const sharp = sharpen ? sharpenND(g, best!, box) : best!
	return ranOff(sharp) || approached(g, sharp, box) ? { failure: 'unbounded' } : sharp
}

/**
 * @description Whether a minimum is only where rounding stopped a fall: EXP(−x − y) underflows to exactly 0 past
 * x + y ≈ 745, and a search ends somewhere on that flat stretch, though EXP never reaches 0. Looked at along
 * the line from the start nearest 0 through the minimum: f no higher twice as far out, and the step into the
 * flat stretch along that line a rounding step (`minimize-1d.ts` `roundingApart`). A true flat stretch (MAX(x +
 * y, 0)) is entered by a real step, or reaches the start; a true minimum rises again beyond it.
 */
function approached(f: VectorFunction, found: MinimumND, box: Box): boolean {
	const start = clamp(new Array(found.x.length).fill(0), box)
	const along = (t: number) =>
		clamp(
			start.map((s, i) => s + t * (found.x[i] - s)),
			box
		)
	if (found.x.every((v, i) => v === start[i])) return false
	const beyond = f(along(2))
	if (beyond > found.fx || (beyond < found.fx && !roundingApart(beyond, found.fx))) return false
	if (f(start) === found.fx) return false
	// The last point on the line before f equals the minimum's value.
	let before = 0
	let at = 1
	for (let step = 0; step < 80; step++) {
		const mid = (before + at) / 2
		if (f(along(mid)) === found.fx) at = mid
		else before = mid
	}
	return roundingApart(f(along(before)), found.fx)
}

/**
 * @description Nelder–Mead with the adaptive coefficients of Gao and Han (2012), which keep it working past
 * two or three variables, on f already made comparable (NaN as +∞) and clamped to the box.
 * @param x0 - the start
 * @param scale - the first simplex's size, relative to each |x₀ᵢ| (at least `scale` absolute)
 * @param precision - `coarse` stops once the simplex is within about 1E-6 (to compare valleys), `fine` at
 *   rounding
 */
export function nelderMead(f: VectorFunction, x0: readonly number[], box: Box, scale = 0.1, precision: 'coarse' | 'fine' = 'fine'): MinimumND {
	const n = x0.length
	const reflect = 1
	const expand = 1 + 2 / n
	const contract = 0.75 - 1 / (2 * n)
	const shrink = 1 - 1 / n

	const simplex: number[][] = [clamp(x0, box)]
	for (let i = 0; i < n; i++) {
		const vertex = [...simplex[0]]
		const step = Math.max(scale, scale * Math.abs(vertex[i])) * (scale >= 0.1 ? 5 : 1)
		vertex[i] += step
		// At an upper bound, step down instead, so the simplex isn't flat.
		if (vertex[i] > box.hi[i]) vertex[i] = simplex[0][i] - step
		simplex.push(clamp(vertex, box))
	}
	let values = simplex.map(f)

	const coarse = precision === 'coarse'
	const maxEvaluations = coarse ? 200 * n + 200 : 400 * n + 400
	// The simplex's size is what is asked of it: a value tolerance can't serve, since near a minimum of 0
	// (a sum of squares) no relative spread of the values is ever small.
	const sizeTolerance = coarse ? 1e-6 : 1e-11
	let evaluations = n + 1
	while (evaluations < maxEvaluations) {
		const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b])
		const sorted = order.map((i) => simplex[i])
		const sortedValues = order.map((i) => values[i])
		simplex.splice(0, simplex.length, ...sorted)
		values = sortedValues

		// Stop when the simplex has shrunk to the tolerance, next to its position.
		const spread = values[n] - values[0]
		const size = Math.max(...simplex.slice(1).map((v) => Math.max(...v.map((c, i) => Math.abs(c - simplex[0][i])))))
		const reach = Math.max(1, ...simplex[0].map(Math.abs))
		if (size <= sizeTolerance * reach) break
		// All vertices equally high: a flat stretch, where shrinking further finds nothing.
		if (spread === 0 && size <= 1e3 * sizeTolerance * reach) break
		if (values[0] < -1e300 || simplex[0].some((v) => Math.abs(v) > farthest)) break

		const centroid = new Array<number>(n).fill(0)
		for (let v = 0; v < n; v++) for (let i = 0; i < n; i++) centroid[i] += simplex[v][i] / n
		const toward = (from: readonly number[], t: number) =>
			clamp(
				centroid.map((c, i) => c + t * (from[i] - c)),
				box
			)

		const reflected = toward(simplex[n], -reflect)
		const fr = f(reflected)
		evaluations++
		if (fr < values[0]) {
			const expanded = toward(simplex[n], -reflect * expand)
			const fe = f(expanded)
			evaluations++
			if (fe < fr) {
				simplex[n] = expanded
				values[n] = fe
			} else {
				simplex[n] = reflected
				values[n] = fr
			}
			continue
		}
		if (fr < values[n - 1]) {
			simplex[n] = reflected
			values[n] = fr
			continue
		}
		// Contract: outside when the reflection beat the worst, inside otherwise.
		const outside = fr < values[n]
		const contracted = outside ? toward(simplex[n], -reflect * contract) : toward(simplex[n], contract)
		const fc = f(contracted)
		evaluations++
		if (fc < (outside ? fr : values[n])) {
			simplex[n] = contracted
			values[n] = fc
			continue
		}
		for (let v = 1; v <= n; v++) {
			simplex[v] = clamp(
				simplex[v].map((c, i) => simplex[0][i] + shrink * (c - simplex[0][i])),
				box
			)
			values[v] = f(simplex[v])
		}
		evaluations += n
	}
	const bestIndex = values.indexOf(Math.min(...values))
	return { x: [...simplex[bestIndex]], fx: values[bestIndex] }
}

/**
 * f's gradient at x: the five-point central difference (as `minimize-1d.ts` `slope`, so an h² error doesn't
 * move the gradient's root off the minimum), or, for a coordinate within two steps of a bound, the one-sided
 * difference inward.
 */
export function gradient(f: VectorFunction, x: readonly number[], box: Box): number[] {
	return x.map((xi, i) => {
		const at = (t: number) => {
			const point = [...x]
			point[i] = t
			return f(point)
		}
		const h = Number.EPSILON ** 0.2 * Math.max(1, Math.abs(xi))
		if (xi - 2 * h >= box.lo[i] && xi + 2 * h <= box.hi[i]) return (8 * (at(xi + h) - at(xi - h)) - (at(xi + 2 * h) - at(xi - 2 * h))) / (12 * h)
		const near = Math.cbrt(Number.EPSILON) * Math.max(1, Math.abs(xi))
		const up = Math.min(box.hi[i], xi + near)
		const down = Math.max(box.lo[i], xi - near)
		return (at(up) - at(down)) / (up - down)
	})
}

/**
 * @description BFGS steps from a minimum Nelder–Mead found, to sharpen it: the gradient by central
 * differences, a backtracking line search, and variables pressed against a bound by the gradient held
 * there. Only steps that lower f are taken, so it never makes the answer worse.
 */
export function bfgs(f: VectorFunction, from: MinimumND, box: Box): MinimumND {
	const n = from.x.length
	let x = [...from.x]
	let fx = from.fx
	if (!Number.isFinite(fx)) return from
	let g = gradient(f, x, box)
	// The inverse Hessian's estimate, starting as the identity.
	let h: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))

	for (let iteration = 0; iteration < 100; iteration++) {
		if (g.some((gi) => !Number.isFinite(gi))) break
		// Variables held at a bound: those the gradient pushes outward.
		const held = x.map((xi, i) => (xi <= box.lo[i] && g[i] > 0) || (xi >= box.hi[i] && g[i] < 0))
		const free = (v: number[]) => v.map((vi, i) => (held[i] ? 0 : vi))
		const gFree = free(g)
		if (gFree.every((gi) => gi === 0)) break
		let direction = free(h.map((row) => -row.reduce((sum, hij, j) => sum + hij * gFree[j], 0)))
		let descent = direction.reduce((sum, d, i) => sum + d * gFree[i], 0)
		if (!(descent < 0)) {
			// Not downhill: reset to steepest descent.
			h = h.map((row, i) => row.map((_, j) => (i === j ? 1 : 0)))
			direction = gFree.map((gi) => -gi)
			descent = direction.reduce((sum, d, i) => sum + d * gFree[i], 0)
		}

		let step = 1
		let next: number[] | null = null
		let fn = fx
		for (let halving = 0; halving < 60; halving++, step /= 2) {
			const trial = clamp(
				x.map((xi, i) => xi + step * direction[i]),
				box
			)
			const ft = f(trial)
			if (ft <= fx + 1e-4 * step * descent && ft < fx) {
				next = trial
				fn = ft
				break
			}
		}
		if (!next) break
		const gn = gradient(f, next, box)
		const s = next.map((v, i) => v - x[i])
		const y = gn.map((v, i) => v - g[i])
		const sy = s.reduce((sum, si, i) => sum + si * y[i], 0)
		x = next
		const improvement = fx - fn
		fx = fn
		g = gn
		if (sy > 0) {
			// H ← (I − ρsyᵀ) H (I − ρysᵀ) + ρssᵀ.
			const rho = 1 / sy
			const hy = h.map((row) => row.reduce((sum, hij, j) => sum + hij * y[j], 0))
			const yhy = y.reduce((sum, yi, i) => sum + yi * hy[i], 0)
			h = h.map((row, i) => row.map((hij, j) => hij - rho * (s[i] * hy[j] + hy[i] * s[j]) + (rho * rho * yhy + rho) * s[i] * s[j]))
		}
		if (improvement <= 1e-16 * Math.max(1, Math.abs(fx))) break
	}
	return { x, fx }
}

/**
 * @description Newton steps on the gradient, to sharpen a minimum past what f's values can tell apart: near
 * the bottom f is flat to ε, but its gradient still points at the bottom (the n-variable form of
 * `minimize-1d.ts` `sharpen`). The Hessian is the gradient's central differences. A step is taken only when
 * f is no higher and the gradient smaller; variables pressed against a bound stay there.
 * @param from - the minimum to sharpen
 */
export function sharpenND(f: VectorFunction, from: MinimumND, box: Box): MinimumND {
	const n = from.x.length
	let x = [...from.x]
	let fx = from.fx
	// Each step costs 8n² values of f (a Hessian of five-point gradients): past 8 variables that is more
	// than the whole search, and BFGS's answer stands.
	if (!Number.isFinite(fx) || n > maxSharpened) return from
	let g = gradient(f, x, box)
	for (let step = 0; step < 6; step++) {
		const free = x.map((_, i) => i).filter((i) => !((x[i] <= box.lo[i] && g[i] > 0) || (x[i] >= box.hi[i] && g[i] < 0)))
		if (free.length === 0 || free.every((i) => g[i] === 0)) break
		// Columns of the Hessian, over the free variables only: (∇f(x + hⱼeⱼ) − ∇f(x − hⱼeⱼ)) / 2hⱼ.
		const hessian = free.map(() => new Array<number>(free.length).fill(0))
		for (let c = 0; c < free.length; c++) {
			const j = free[c]
			const h = Number.EPSILON ** 0.25 * Math.max(1, Math.abs(x[j]))
			const up = [...x]
			const down = [...x]
			up[j] += h
			down[j] -= h
			const gu = gradient(f, up, unbounded(n))
			const gd = gradient(f, down, unbounded(n))
			for (let r = 0; r < free.length; r++) hessian[r][c] = (gu[free[r]] - gd[free[r]]) / (2 * h)
		}
		// Symmetric by definition; averaging halves the differences' noise.
		const symmetric = hessian.map((row, r) => row.map((v, c) => (v + hessian[c][r]) / 2))
		const move = solveLinear(
			symmetric,
			free.map((i) => -g[i])
		)
		// Only downhill: a Hessian that isn't positive definite here would step towards a saddle.
		if (!move || !(move.reduce((sum, m, k) => sum + m * g[free[k]], 0) < 0)) break
		const next = [...x]
		free.forEach((i, k) => (next[i] += move[k]))
		const trial = clamp(next, box)
		const ft = f(trial)
		if (!noHigher(ft, fx)) break
		const gt = gradient(f, trial, box)
		const size = (v: number[]) => Math.hypot(...free.map((i) => v[i]))
		if (!(size(gt) < size(g))) break
		x = trial
		fx = ft
		g = gt
	}
	return { x, fx }
}
