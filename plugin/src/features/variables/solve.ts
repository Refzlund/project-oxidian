/** Solutions further out than this are treated as "no solution" (they are almost always runaway estimates). */
const maxMagnitude = 1e12

/**
 * Slope of `h` at x (where h(x) = y), by central difference. The step shrinks with |y|, so close to a
 * root (where y is tiny) it stays smaller than the distance to the root.
 */
function derivative(h: (x: number) => number | null, x: number, y: number): number | null {
	const scale = Math.max(1, Math.abs(x))
	const step = Math.min(1e-7 * scale, Math.max(1e-13 * scale, Math.sqrt(Math.abs(y))))
	const left = h(x - step)
	const right = h(x + step)
	return left === null || right === null ? null : (right - left) / (2 * step)
}

/**
 * Finds an x where f(x) = 0. `f` returns null where it isn't defined (e.g. division by zero).
 * Linear equations are solved exactly; anything else numerically (Newton's method from several
 * starting points, then a sign-change search with bisection). Returns one solution, or null.
 *
 * A candidate only counts if f really crosses or touches zero there: f is exactly 0, changes sign
 * around it, or has a near-zero minimum there (a repeated root like (x - 3)^2). Values where f merely
 * gets very small, like 1/x far out, are rejected.
 */
export function solve(f: (x: number) => number | null): number | null {
	const g = (x: number) => {
		if (!Number.isFinite(x)) return null
		const y = f(x)
		return y !== null && Number.isFinite(y) ? y : null
	}

	const isRoot = (x: number, { limitSize = true } = {}) => {
		if (!Number.isFinite(x) || (limitSize && Math.abs(x) > maxMagnitude)) return false
		const y = g(x)
		if (y === null) return false
		const h = 1e-7 * Math.max(1, Math.abs(x))
		const left = g(x - h)
		const right = g(x + h)
		if (left === null || right === null) return false
		// Exactly 0 counts when f is non-zero on both sides (a crossing or a touch), not where it merely
		// underflows to 0 (e.g. 2^-x far out).
		if (y === 0) return left !== 0 && right !== 0
		if (Math.sign(left) !== Math.sign(right)) return true
		const scale = Math.max(1, Math.abs(left), Math.abs(right))
		return Math.abs(left) > Math.abs(y) && Math.abs(right) > Math.abs(y) && Math.abs(y) <= 1e-9 * scale
	}

	/** Rounds away floating-point noise (2.9999999999999996 → 3) when the rounded value fits at least as well. */
	const clean = (x: number) => {
		const rounded = Number(x.toPrecision(12))
		const yr = g(rounded)
		const yx = g(x)
		if (yr === null || yx === null) return x
		return Math.abs(yr) <= Math.max(Math.abs(yx), 1e-12 * Math.max(1, Math.abs(x))) ? rounded : x
	}

	// Linear: f(x) = a + s·x.
	const a = g(0)
	const b = g(1)
	const c = g(2)
	if (a !== null && b !== null && c !== null) {
		const slope = b - a
		const isLinear = Math.abs(c - (a + 2 * slope)) <= 1e-9 * Math.max(1, Math.abs(c))
		if (isLinear) {
			if (slope === 0) return a === 0 ? 0 : null
			// The slope from f(0) and f(1) loses precision when x is far from 0 (x / 12 = 5000);
			// a few Newton steps with the slope measured near the estimate fix that.
			let x = -a / slope
			for (let i = 0; i < 3; i++) {
				const y = g(x)
				if (y === null || y === 0) break
				const local = derivative(g, x, y)
				if (local === null || local === 0 || !Number.isFinite(local)) break
				x -= y / local
			}
			// An exact straight-line solution is trusted at any size.
			if (isRoot(x, { limitSize: false })) return clean(x)
		}
	}

	/** Newton's method on `h`, with a numerical derivative. */
	const newton = (h: (x: number) => number | null, start: number) => {
		let x = start
		for (let i = 0; i < 200; i++) {
			const y = h(x)
			if (y === null) return null
			if (y === 0) return x
			const slope = derivative(h, x, y)
			if (slope === null || slope === 0 || !Number.isFinite(slope)) return null
			const next = x - y / slope
			if (!Number.isFinite(next) || Math.abs(next) > maxMagnitude * 10) return null
			const settled = Math.abs(next - x) <= 1e-15 * Math.max(1, Math.abs(x))
			x = next
			if (settled) break
		}
		return x
	}

	// For repeated roots, f/f' has a simple root at the same place, so Newton converges properly on it.
	const ratio = (x: number) => {
		const y = g(x)
		if (y === null) return null
		if (y === 0) return 0
		const slope = derivative(g, x, y)
		return slope === null || slope === 0 ? null : y / slope
	}

	for (const start of [0, 1, -1, 2, -2, 10, -10, 100, -100, 0.5, -0.5]) {
		const x = newton(g, start)
		if (x === null) continue
		if (isRoot(x)) {
			const refined = newton(ratio, x)
			return clean(refined !== null && isRoot(refined) && Math.abs(g(refined)!) <= Math.abs(g(x)!) ? refined : x)
		}
	}

	// Look for a sign change, then bisect.
	const samples = [0]
	for (let k = -3; k <= 6; k++) samples.push(10 ** k, -(10 ** k))
	samples.sort((p, q) => p - q)
	for (let i = 0; i < samples.length - 1; i++) {
		let lo = samples[i]
		let hi = samples[i + 1]
		let ylo = g(lo)
		const yhi = g(hi)
		if (ylo === null || yhi === null || Math.sign(ylo) === Math.sign(yhi)) continue
		for (let j = 0; j < 200; j++) {
			const mid = (lo + hi) / 2
			const ymid = g(mid)
			if (ymid === null) break
			if (Math.sign(ymid) === Math.sign(ylo)) {
				lo = mid
				ylo = ymid
			} else {
				hi = mid
			}
		}
		const x = (lo + hi) / 2
		if (isRoot(x)) return clean(x)
	}

	return null
}

/*
	──────────────────────────────
	      Systems of equations
	──────────────────────────────
	What the engine can't solve exactly: n equations in n unknowns, numerically.
*/

/** How close to zero every equation must come, beside how far from 0 it started, for a point to solve the system. */
const systemTolerance = 1e-9

/**
 * @description One solution of n equations in n unknowns: Newton's method with a numerical Jacobian and a
 * halved step whenever a full one doesn't bring the equations closer to 0, from several starting points.
 * Each equation is `f(x)[i] = 0`; `f` returns null where the equations aren't defined.
 * @param f - the equations' values at a point (one per equation, as many as unknowns)
 * @param size - how many unknowns
 * @returns the unknowns' values, each with float noise rounded off where the rounded point fits as well;
 *   null when no start leads to a point where every equation is 0
 * @example solveSystem(([a, b]) => [a + b - 10, a * b - 21], 2) // [3, 7] or [7, 3]
 */
export function solveSystem(f: (x: number[]) => number[] | null, size: number): number[] | null {
	const g = (x: number[]): number[] | null => {
		if (x.some((value) => !Number.isFinite(value))) return null
		const y = f(x)
		return y && y.length === size && y.every(Number.isFinite) ? y : null
	}
	const norm = (y: number[]) => Math.hypot(...y)
	// An equation's size where the search starts stands for the size of its terms (`x² + y² = 25e6` can't come
	// within 1e-9 of 0 in floats, but within 1e-9 of where it started).
	const solves = (x: number[], scales: readonly number[]) => {
		const y = g(x)
		return y !== null && y.every((value, i) => Math.abs(value) <= systemTolerance * Math.max(1, scales[i]))
	}

	const newton = (start: number[]): { x: number[]; scales: number[] } | null => {
		let x = start
		let y = g(x)
		if (!y) return null
		const scales = y.map(Math.abs)
		for (let iteration = 0; iteration < 100; iteration++) {
			if (norm(y) === 0) return { x, scales }
			const jacobian = jacobianAt(g, x, y)
			const step = jacobian && linearSolve(jacobian, y.map((value) => -value))
			if (!step) return null
			// A full step, halved until it brings the equations closer to 0 (a damped Newton step).
			let factor = 1
			let next: number[] | null = null
			let nextY: number[] | null = null
			for (let halving = 0; halving < 30; halving++) {
				const candidate = x.map((value, i) => value + factor * step[i])
				const candidateY = g(candidate)
				if (candidateY && norm(candidateY) < norm(y)) {
					next = candidate
					nextY = candidateY
					break
				}
				factor /= 2
			}
			if (!next || !nextY) return solves(x, scales) ? { x, scales } : null
			const settled = next.every((value, i) => Math.abs(value - x[i]) <= 1e-15 * Math.max(1, Math.abs(value)))
			x = next
			y = nextY
			if (settled) break
		}
		return solves(x, scales) ? { x, scales } : null
	}

	const starts = [0.5, 1, -1, 2, -2, 0.1, 10, -10, 100]
	for (const start of starts) {
		// Spread the unknowns apart, so a symmetric system (`$a + $b = …`) doesn't start on its own fold.
		const point = Array.from({ length: size }, (_, i) => start * (1 + 0.37 * i))
		const found = newton(point)
		if (found) return found.x.map((_, i) => cleanAt(found.x, i, (point) => solves(point, found.scales)))
	}
	return null
}

/**
 * One coordinate of a solution with its float noise taken off, where the point still solves the system that
 * way: 0 for a value that is noise beside the others (`-4e-39`), else the value rounded to 12 digits.
 */
function cleanAt(point: number[], i: number, solves: (x: number[]) => boolean): number {
	const largest = Math.max(1, ...point.map(Math.abs))
	const candidates = [...(Math.abs(point[i]) <= 1e-12 * largest ? [0] : []), Number(point[i].toPrecision(12))]
	for (const candidate of candidates) {
		if (solves(point.map((value, k) => (k === i ? candidate : value)))) return candidate
	}
	return point[i]
}

/** The Jacobian of `g` at x (where g(x) = y), by forward differences; null where g isn't defined nearby. */
function jacobianAt(g: (x: number[]) => number[] | null, x: number[], y: number[]): number[][] | null {
	const columns: number[][] = []
	for (let j = 0; j < x.length; j++) {
		const step = 1e-7 * Math.max(1, Math.abs(x[j]))
		const moved = g(x.map((value, k) => (k === j ? value + step : value)))
		if (!moved) return null
		columns.push(moved.map((value, i) => (value - y[i]) / step))
	}
	return y.map((_, i) => columns.map((column) => column[i]))
}

/** The x with Ax = b, by Gaussian elimination with partial pivoting; null for a singular A. */
function linearSolve(matrix: number[][], rhs: number[]): number[] | null {
	const n = rhs.length
	const a = matrix.map((row, i) => [...row, rhs[i]])
	for (let column = 0; column < n; column++) {
		let pivot = column
		for (let row = column + 1; row < n; row++) if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row
		if (a[pivot][column] === 0 || !Number.isFinite(a[pivot][column])) return null
		;[a[column], a[pivot]] = [a[pivot], a[column]]
		for (let row = column + 1; row < n; row++) {
			const factor = a[row][column] / a[column][column]
			for (let k = column; k <= n; k++) a[row][k] -= factor * a[column][k]
		}
	}
	const x = new Array<number>(n).fill(0)
	for (let row = n - 1; row >= 0; row--) {
		let total = a[row][n]
		for (let k = row + 1; k < n; k++) total -= a[row][k] * x[k]
		x[row] = total / a[row][row]
	}
	return x.every(Number.isFinite) ? x : null
}
