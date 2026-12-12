/*
	──────────────────────────────
	   Initial value problems
	──────────────────────────────
	Solves y' = f(t, y) for a vector y from y(t0) = y0, by the Dormand–Prince 5(4) Runge–Kutta pair with
	adaptive steps (the method of MATLAB's ode45 and SciPy's RK45): each step is taken with the fifth-order
	solution, and the difference from the fourth-order one estimates its error, which sets the next step.
	Pure: `functions/differential.ts` (ODE) wraps it around a formula.

	→ KEY: the solver steps to each output point exactly (the last step before one is cut short to land on
	  it), so a table's values are the method's own, not interpolated, and an output that falls on a
	  discontinuity of f isn't smeared across it.
	→ KEY: a solution that can't be followed is a FAILURE, never a number: f has no value at a point the
	  method needs (`undefined`), or the step has shrunk to nothing against t (`stalled`: the solution
	  blows up, as y' = y² from y(0) = 1 does at t = 1, or the equation is too stiff for an explicit method).
	  Either says the t it reached.
	→ NOTE: the tolerance is relative 1E-11 with an absolute floor of 1E-13 per component. Measured on
	  y' = sin t − y and on ten turns of y'' = −y, the error at the outputs was 0.2 to 7 times the
	  tolerance; each tenfold tighter costs about 1.6 times the evaluations (48,000 for the ten turns at
	  1E-13), so ODE shows ten significant digits rather than chase a note's twelve.
	→ NOTE: work is bounded by the caller: f is the caller's function, which counts its evaluations and
	  throws past its limits (`functions/formula-of.ts` `Search`), as every numerical search here does.
*/

/** The right-hand side of y' = f(t, y): y's derivative at t, as many components as y (NaN where it has none). */
export type OdeFunction = (t: number, y: readonly number[]) => number[]

/** How finely to solve. */
export interface OdeOptions {
	/** The error allowed per step, relative to each component's size (default 1E-11). */
	relative?: number
	/** The error allowed per step where a component is near 0 (default 1E-13). */
	absolute?: number
}

/** Where a solution couldn't be followed, and why (see the header). */
export interface OdeFailure {
	failure: 'undefined' | 'stalled'
	/** The t the solution was followed to. */
	at: number
}

// The Dormand–Prince tableau: the nodes c, the stages' weights a, the fifth-order weights b5 (also the
// last stage's row: the method is "first same as last") and the fourth-order weights b4.
const c = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1]
const a: number[][] = [
	[],
	[1 / 5],
	[3 / 40, 9 / 40],
	[44 / 45, -56 / 15, 32 / 9],
	[19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
	[9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
	[35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84]
]
const b5 = [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84, 0]
const b4 = [5179 / 57600, 0, 7571 / 16695, 393 / 640, -92097 / 339200, 187 / 2100, 1 / 40]

/** How many tiny steps in a row stall a solution (see the stall test in `solveInitialValue`). */
const tinyRun = 60

/** Whether every component is a finite number. */
const finite = (v: readonly number[]) => v.every(Number.isFinite)

/**
 * @description Solves y' = f(t, y) from y(t0) = y0, and gives y at each of `outputs` (see the header).
 * @param outputs - the t's to give y at, in order from `t0` (all ≥ t0, or all ≤ t0 to solve backwards); `t0`
 *   itself may be among them
 * @returns y at each output, in order, or where and why the solution couldn't be followed
 * @example solveInitialValue((t, y) => [y[0]], 0, [1], [1])  // [[2.718281828…]]
 */
export function solveInitialValue(f: OdeFunction, t0: number, y0: readonly number[], outputs: readonly number[], options: OdeOptions = {}): number[][] | OdeFailure {
	const relative = options.relative ?? 1e-11
	const absolute = options.absolute ?? 1e-13
	const n = y0.length
	const end = outputs.length ? outputs[outputs.length - 1] : t0
	const direction = end < t0 ? -1 : 1
	const span = Math.abs(end - t0)

	let t = t0
	let y = [...y0]
	let k1 = f(t, y)
	if (!finite(k1)) return { failure: 'undefined', at: t }
	// A first step from the size of y and its slope (Hairer, Nørsett and Wanner's simple guess).
	const scale = y.map((v) => absolute + relative * Math.abs(v))
	const d0 = Math.hypot(...y.map((v, i) => v / scale[i])) / Math.sqrt(n)
	const d1 = Math.hypot(...k1.map((v, i) => v / scale[i])) / Math.sqrt(n)
	let h = d0 < 1e-5 || d1 < 1e-5 ? 1e-6 : (0.01 * d0) / d1
	h = Math.min(Math.max(h, span * 1e-12), span || 1)

	const results: number[][] = []
	// How many steps in a row have been tiny (see the stall test below).
	let tinySteps = 0
	for (const target of outputs) {
		while ((target - t) * direction > Math.abs(target) * 4e-16) {
			// (The last step before an output lands on it.)
			const step = Math.min(h, Math.abs(target - t))
			const dt = direction * step
			const stages: number[][] = [k1]
			let undefinedAt = false
			let broken = false
			for (let s = 1; s < 7; s++) {
				const point = y.map((v, i) => v + dt * a[s].reduce((sum, w, j) => sum + w * stages[j][i], 0))
				// (A point or slope that ran off to infinity is a solution blowing up, not f lacking a value.)
				const k = finite(point) ? f(t + c[s] * dt, point) : point
				if (!finite(k)) {
					undefinedAt = finite(point) && k.some(Number.isNaN)
					broken = true
					break
				}
				stages.push(k)
			}
			const next = broken ? null : y.map((v, i) => v + dt * b5.reduce((sum, w, j) => sum + w * stages[j][i], 0))
			let error = Number.POSITIVE_INFINITY
			if (next && finite(next)) {
				const sum = next.reduce((acc, v, i) => {
					const estimate = dt * b5.reduce((s5, w, j) => s5 + (w - b4[j]) * stages[j][i], 0)
					const allowed = absolute + relative * Math.max(Math.abs(y[i]), Math.abs(v))
					return acc + (estimate / allowed) ** 2
				}, 0)
				error = Math.sqrt(sum / n)
			}
			if (error <= 1) {
				t = Math.abs(target - (t + dt)) <= Math.abs(target) * 4e-16 ? target : t + dt
				y = next!
				k1 = stages[6]
			}
			// The next step: grown or shrunk by how the error compares with the tolerance, within limits. A step
			// cut short to land on an output says nothing about the step the solution needs: it doesn't shrink h.
			const factor = error === 0 ? 5 : Number.isFinite(error) ? Math.min(5, Math.max(0.2, 0.9 * error ** -0.2)) : 0.2
			const landed = error <= 1 && step < h
			h = landed ? Math.max(h, step * factor) : step * factor
			// Steps that stay below a ten-billionth of the span: the solution runs off (a blow-up, as y' = y² at t = 1,
			// takes steps ever shorter in proportion to the way left) or is too stiff for this method. A jump in f
			// needs a few such steps and then grows them again, so only a long run of them stalls, or one below
			// what a float can tell from t. Measured: y' = y² stalls just short of t = 1 after about 8,000
			// evaluations; with the float floor alone it took 144,000.
			const scale = Math.max(Math.abs(t), span, 1e-300)
			tinySteps = h <= scale * 1e-10 ? tinySteps + 1 : 0
			if (tinySteps > tinyRun || h <= scale * 1e-14) return { failure: undefinedAt ? 'undefined' : 'stalled', at: t }
		}
		results.push([...y])
	}
	return results
}

/**
 * @description The t's of a table from `start` to `end` in `intervals` equal steps (both ends included), each
 * as the nearest float to start + i·(end − start)/intervals, so 0 to 1 in 10 gives 0.3, not 0.30000000000000004.
 */
export function tableSteps(start: number, end: number, intervals: number): number[] {
	return Array.from({ length: intervals + 1 }, (_, i) => (i === intervals ? end : Number((start + ((end - start) * i) / intervals).toPrecision(15))))
}
