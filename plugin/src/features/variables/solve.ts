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

/**
 * How close to zero every equation must come, beside the size of its terms at the point, for the point to
 * solve the system.
 */
const systemTolerance = 1e-9

/** A step this small (beside 1, or the unknown's size past 1) ends the search: the point has settled. */
const settledStep = 1e-15

/**
 * `systemTolerance` for a point given as a solution (`placed`): about 4500 float precisions. Newton's method
 * stops within `systemTolerance`, where a point beside a contact, or beside equations that just miss each
 * other, can solve them too (y = 1 against y = 0.9999999999 leaves 1e-10).
 */
const closeTolerance = 1e-12

/** The equations where they have a value at a finite point, one per unknown; null elsewhere. */
function defined(f: (x: number[]) => number[] | null, size: number): (x: number[]) => number[] | null {
	return (x) => {
		if (x.some((value) => !Number.isFinite(value))) return null
		const y = f(x)
		return y && y.length === size && y.every(Number.isFinite) ? y : null
	}
}

/**
 * Whether x solves the equations: each within `tolerance` of the size of its terms at the point, read as
 * Σ |∂fᵢ/∂xⱼ · xⱼ| (`x² + y² = 25e6` can't come within 1e-9 of 0 in floats, but within 1e-9 of 5e7), plus
 * what a step of `floor` in each unknown moves it, as the search stops there (so a solution at 0, where the
 * terms vanish, is reachable). Never the size where the search started: from a far start that let two
 * circles that don't meet pass. `floor` 0 is the strict form: whether 0 itself, rather than a value near it,
 * solves the system.
 */
function solvedAt(g: (x: number[]) => number[] | null, x: number[], floor: number, tolerance: number): boolean {
	const y = g(x)
	const jacobian = y && jacobianAt(g, x, y)
	if (!y || !jacobian) return false
	const allowed = (row: number[]) => row.reduce((total, slope, j) => total + Math.abs(slope) * (tolerance * Math.abs(x[j]) + floor), 0)
	return y.every((value, i) => Math.abs(value) <= allowed(jacobian[i]))
}

/**
 * @description Whether a point solves n equations in n unknowns as closely as a solution `solveSystem` gives
 * must (`closeTolerance`). SOLVE asks it of the point between two rows found apart: where it does, they are
 * one solution placed twice, not two.
 * @param f - the equations' values at a point, as for `solveSystem`
 */
export function solvesWithinRounding(f: (x: number[]) => number[] | null, size: number, x: readonly number[]): boolean {
	return solvedAt(defined(f, size), [...x], settledStep, closeTolerance)
}

/** Where one run of Newton's method ended. */
interface Run {
	/** The point, which solves the system (`systemTolerance`). */
	readonly x: number[]
	/** Whether it touched rather than crossed (`touches`): undefined where too few steps tell. */
	readonly touching: boolean | undefined
}

/**
 * @description One solution of n equations in n unknowns: Newton's method with a numerical Jacobian and a
 * halved step whenever a full one doesn't bring the equations closer to 0, from several starting points.
 * Each equation is `f(x)[i] = 0`; `f` returns null where the equations aren't defined.
 * @param f - the equations' values at a point (one per equation, as many as unknowns)
 * @param size - how many unknowns
 * @param starts - where to start, in turn; by default fixed points spread apart (`defaultStarts`). One start
 *   near a solution refines it.
 * @returns the unknowns' values, each with float noise rounded off where the rounded point fits as well;
 *   `unplaced` when a start found a solution but floats can't place it (an irrational point where the
 *   equations touch, `placed`) and no other start found one that can be; null when no start leads to a point
 *   where every equation is 0 within float rounding (`closeTolerance`)
 * @example solveSystem(([a, b]) => [a + b - 10, a * b - 21], 2) // [3, 7] or [7, 3]
 */
export function solveSystem(f: (x: number[]) => number[] | null, size: number, starts: readonly (readonly number[])[] = defaultStarts(size)): number[] | 'unplaced' | null {
	const g = defined(f, size)
	const norm = (y: number[]) => Math.hypot(...y)
	const solves = (x: number[], floor = settledStep, tolerance = systemTolerance) => solvedAt(g, x, floor, tolerance)
	// What a point given as a solution must meet (`closeTolerance`).
	const solvesClosely = (x: number[], floor = settledStep) => solves(x, floor, closeTolerance)

	// Where it ends, and whether it ended where the equations touch (`touches`; undefined when too few steps tell).
	const newton = (start: number[]): Run | null => {
		let x = start
		let y = g(x)
		if (!y) return null
		const steps: number[] = []
		const ended = (singular: boolean): Run | null => (solves(x) ? { x, touching: singular || touches(steps) } : null)
		for (let iteration = 0; iteration < 100; iteration++) {
			// Exactly 0 can be a point beside a contact too, where the equations are flatter than floats.
			if (norm(y) === 0) return { x, touching: touches(steps) }
			const jacobian = jacobianAt(g, x, y)
			const step = jacobian && linearSolve(jacobian, y.map((value) => -value))
			// No step from a singular Jacobian, which is where a solution where the equations touch is reached
			// (sin x + y = 1, x + y = 1 at 0, 1): the point stands if it already solves them.
			if (!step) return ended(true)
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
			if (!next || !nextY) return ended(false)
			const settled = next.every((value, i) => Math.abs(value - x[i]) <= settledStep * Math.max(1, Math.abs(value)))
			steps.push(Math.hypot(...next.map((value, i) => value - x[i])))
			x = next
			y = nextY
			if (settled) break
		}
		return ended(false)
	}

	/** A solution with its float noise taken off: noise beside the others made 0 together (strictly), then 12 digits. */
	const cleaned = (x: number[]): number[] => {
		const largest = Math.max(1, ...x.map(Math.abs))
		const zeroed = x.map((value) => (Math.abs(value) <= 1e-12 * largest ? 0 : value))
		const base = solves(zeroed, 0) ? zeroed : x
		// Rounded to 12 digits, as a note shows it, where it still solves the system to `systemTolerance`.
		return base.map((_, i) => cleanAt(base, i, solves))
	}

	/**
	 * A solution, placed where floats can place it; `unplaced` where they can't, and null where Newton's method
	 * stopped short of one (equations that just miss each other leave more than float rounding,
	 * `solvesClosely`). It is run again from either side of the point. Where the equations cross, a run ends at
	 * this point (within what their angle allows, far inside 7 digits) or at another solution, the way to which
	 * leaves the system (two close crossings); then the point stands with its noise taken off (`cleaned`). Where
	 * they touch — this run's last steps say so (`touches`), a run ending at this point touched, or a run ends
	 * more than 7 digits away along a stretch that still solves the system — each run ends somewhere else on that
	 * flat stretch, so the solution is given at its plainest (`plainest`), only when every end on the stretch
	 * (this one and at least one other) rounds to the same point. Unplaced when they don't, as at an irrational
	 * point of contact, whose digits past the stretch aren't known, and when no other run ends anywhere.
	 * → GOTCHA: neither the steps alone (damped steps at a contact can end as unevenly as at a crossing, or on an
	 *   exact 0 beside it) nor the spread of the ends alone (from beside two close crossings the runs end at
	 *   both) tells a contact.
	 */
	const placed = (found: Run): number[] | 'unplaced' | null => {
		const { x } = found
		if (!solvesClosely(x)) return null
		const others = [1, -1].map((side) => newton(x.map((value) => value + side * 1e-4 * Math.max(1, Math.abs(value))))).filter((run): run is Run => run !== null)
		// With no other end there is nothing to place it by: on a flat stretch a point can solve the system without
		// being its solution (sin x + y = 1, x + y = 1 at 0.000005, 0.999995, where Newton's method takes no step).
		if (others.length === 0) return 'unplaced'
		const apart = (end: number[]) => end.some((value, i) => Math.abs(value - x[i]) > 1e-7 * Math.max(1, Math.abs(x[i])))
		const onStretch = (end: number[]) => solvesClosely(end.map((value, i) => (value + x[i]) / 2))
		const here = others.filter((run) => !apart(run.x))
		const along = others.filter((run) => apart(run.x) && onStretch(run.x))
		const touching = found.touching === true || here.some((run) => run.touching === true) || along.length > 0
		if (!touching) return cleaned(x)
		// At a contact a run from beside it can stall (the Jacobian is nearly singular there); one other end is enough.
		const ends = [x, ...here.map((run) => run.x), ...along.map((run) => run.x)]
		if (ends.length < 2) return 'unplaced'
		const plains = ends.map((end) => plainest(end, solvesClosely))
		// Each plain point solves the system closely, or is its end unrounded; x's does, as x does.
		return plains.every((plain) => plain.every((value, i) => value === plains[0][i])) ? plains[0] : 'unplaced'
	}

	let unplaced = false
	for (const start of starts) {
		const found = newton([...start])
		if (!found) continue
		// One that can't be placed is no answer; another start may find a solution that can.
		const solution = placed(found)
		if (Array.isArray(solution)) return solution
		if (solution === 'unplaced') unplaced = true
	}
	// Said apart from none found: the caller must not report a solution it found as none existing.
	return unplaced ? 'unplaced' : null
}

/**
 * Whether Newton's method ended where the equations touch rather than cross: its last steps shrank by a steady
 * factor (about ½ where they touch as a square does, ⅔ as a cube does), not each by the square of the last, as
 * at any crossing, however narrow its angle. Undefined with fewer than four steps, which can't tell.
 * → GOTCHA: this, never the Jacobian's condition, decides it: at a crossing of narrow angle the Jacobian is
 *   nearly singular too, and rounding such a point to its plainest can land 0.01 off on a point every start
 *   agrees on, as the residual barely changes along the crossing.
 */
function touches(steps: readonly number[]): boolean | undefined {
	if (steps.length < 4) return undefined
	const last = steps.slice(-4)
	return last.slice(1).every((step, k) => last[k] > 0 && step / last[k] >= 0.25 && step / last[k] <= 0.95)
}

/**
 * A solution reached at a singular Jacobian, where the equations touch (sin x + y = 1 and x + y = 1 at 0, 1):
 * the equations are so flat there that floats place it only to about the cube root of their precision, and
 * each start ends somewhere else in that flat stretch. It is given at the fewest decimals, of its largest
 * coordinate's size, at which it still solves the system (`solves`, which `placed` holds to float rounding):
 * 0, 1 rather than 0.0000434, 0.9999566. Whether that rounding can be trusted is for the caller to find out.
 */
function plainest(x: number[], solves: (x: number[]) => boolean): number[] {
	const unit = 10 ** Math.floor(Math.log10(Math.max(Number.MIN_VALUE, ...x.map(Math.abs))))
	for (let decimals = 0; decimals <= 12; decimals++) {
		const step = unit / 10 ** decimals
		const rounded = x.map((value) => Number((Math.round(value / step) * step).toPrecision(12)))
		if (solves(rounded)) return rounded
	}
	return x
}

/** The fixed starting points: each a value, with the unknowns spread apart so a symmetric system (`$a + $b = …`) doesn't start on its own fold. */
const defaultStarts = (size: number): number[][] => [0.5, 1, -1, 2, -2, 0.1, 10, -10, 100].map((start) => Array.from({ length: size }, (_, i) => start * (1 + 0.37 * i)))

/**
 * One coordinate of a solution with its float noise taken off, where the point still solves the system that
 * way: 0 for a value that is noise beside the others (`-4e-39`), else the value rounded to 12 digits.
 * → GOTCHA: 0 must solve it strictly (`floor` 0), not just within a settled step: with `$x $y = 1e-20`, x is
 *   1e-20, not 0.
 */
function cleanAt(point: number[], i: number, solves: (x: number[], floor?: number) => boolean): number {
	const largest = Math.max(1, ...point.map(Math.abs))
	const moved = (value: number) => point.map((other, k) => (k === i ? value : other))
	if (Math.abs(point[i]) <= 1e-12 * largest && solves(moved(0), 0)) return 0
	const rounded = Number(point[i].toPrecision(12))
	return solves(moved(rounded)) ? rounded : point[i]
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
