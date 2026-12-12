/*
	──────────────────────────────
	  Linear ODEs, solved exactly
	──────────────────────────────
	DSOLVE's rules: the equations a y' + b y = c and a y'' + b y' + c y = d with numbers for a, b, c, d,
	solved as a textbook does, into an expression tree: e^(k t) for the first order; for the second, the
	roots of the characteristic equation r² + b r + c = 0 give e^(r₁ t) and e^(r₂ t), t e^(r t) for a repeated
	root, e^(α t) cos(β t) and e^(α t) sin(β t) for complex ones; a constant right side adds its constant (or
	linear, or quadratic) particular solution. Pure; `functions/differential.ts` wraps it.

	→ KEY: the form is recognised NUMERICALLY from the equation as written (`linearForm`): F(t, y, y', y'')
	  is worked out at a few points, and must be the same affine function of y, y', y'' at every t. So
	  `D($y, $t) == 2 * $y`, `D($y, $t) - 2 $y == 0` and `2 D($y, $t) == 4 $y` are one equation, and a
	  coefficient may be a note's variable or a cell, but every coefficient must be a number.
	→ KEY: every answer is CHECKED by putting it back into the equation numerically (`satisfies`): the
	  residual at several t must be ~0, and the initial values must hold. One that fails is refused, never
	  shown.
	→ NOTE: a coefficient that is a fraction with a denominator up to 1000 stays exact (`1/3`, not
	  0.333333333333); a root of the characteristic equation that is a square root stays one (`SQRT(3) / 2`).
	  Constants fitted to initial values are exact where these allow, decimals otherwise.
*/

import { exact, isRich } from '../value'
import { arrange } from './arrange'
import type { SymNode } from './node'

/** F(t, y, y', y''): the equation's left side minus its right, at a point (NaN where it has no value). */
export type EquationFunction = (t: number, y: readonly number[]) => number

/** A linear equation with constant coefficients: Σ a[j]·y⁽ʲ⁾ + g = 0. */
export interface LinearForm {
	/** The coefficients of y, y', y'' (as many as the order + 1). */
	a: number[]
	/** The constant term. */
	g: number
}

/**
 * The t's the form is probed at, and the y's (with derivatives) it is checked at: fixed, so answers repeat, and
 * off any round grid, so a term such as SIN(100 PI() $t) isn't 0 at all of them. (DSOLVE refuses an equation
 * reading its variable before this, so the t's are a second line of defence.)
 */
const probeTs = [-1.6180339887, -0.2928932188, 0.5772156649, 2.2360679775]
const probeYs = [
	[0.7, -1.1, 0.4],
	[-1.9, 0.3, 1.6],
	[1.3, 1.7, -0.8]
]

/**
 * @description Whether F is Σ a[j]·y⁽ʲ⁾ + g with the same numbers at every t, and those numbers (see the
 * header); null when it isn't (a coefficient that changes with t, a nonlinear term, no value somewhere).
 * @param order - the highest derivative (1 or 2)
 */
export function linearForm(F: EquationFunction, order: number): LinearForm | null {
	const size = order + 1
	const unit = (j: number) => Array.from({ length: size }, (_, i) => (i === j ? 1 : 0))
	const zero = new Array<number>(size).fill(0)
	const near = (x: number, y: number, scale: number) => Math.abs(x - y) <= 1e-9 * Math.max(1, scale)
	let found: LinearForm | null = null
	for (const t of probeTs) {
		const g = F(t, zero)
		const a = Array.from({ length: size }, (_, j) => F(t, unit(j)) - g)
		if (![g, ...a].every(Number.isFinite)) return null
		const scale = Math.max(Math.abs(g), ...a.map(Math.abs))
		if (found && (!near(found.g, g, scale) || found.a.some((v, j) => !near(v, a[j], scale)))) return null
		for (const y of probeYs) {
			const ys = y.slice(0, size)
			const expected = g + a.reduce((sum, v, j) => sum + v * ys[j], 0)
			if (!near(F(t, ys), expected, scale * 3)) return null
		}
		found ??= { a, g }
	}
	return found
}

/*
	──────────────────────────────
	     Numbers and their trees
	──────────────────────────────
*/

/** A number with the tree that writes it exactly (a fraction, a square root), or as a decimal. */
interface Num {
	value: number
	tree: SymNode
}

/** A fraction p/q with q up to 1000 equal to x (to 1E-12 of its size), by continued fractions; null if none. */
export function asFraction(x: number): [bigint, bigint] | null {
	if (!Number.isFinite(x)) return null
	// (From 1E12 the tolerance below is a whole unit or more: only a number that is whole is one.)
	if (Math.abs(x) >= 1e12) return Number.isInteger(x) ? [BigInt(x), 1n] : null
	let [h0, h1, k0, k1] = [0, 1, 1, 0]
	let rest = x
	for (let i = 0; i < 20; i++) {
		const whole = Math.floor(rest)
		;[h0, h1] = [h1, whole * h1 + h0]
		;[k0, k1] = [k1, whole * k1 + k0]
		if (k1 > 1000) return null
		if (Math.abs(h1 / k1 - x) <= 1e-12 * Math.max(1, Math.abs(x))) return [BigInt(h1), BigInt(k1)]
		const frac = rest - whole
		if (frac < 1e-15) return null
		rest = 1 / frac
	}
	return null
}

/** A number as exactly as it can be written: a whole number or fraction when it is one, else a decimal. */
function num(x: number): Num {
	const fraction = asFraction(x)
	if (!fraction) return { value: x, tree: { type: 'value', value: x } }
	const [p, q] = fraction
	return { value: Number(p) / Number(q), tree: { type: 'value', value: q === 1n ? Number(p) : exact(p, q) } }
}

/** √x for x ≥ 0: a fraction when x is a square of one, `k SQRT(r) / q` when x is a fraction, else a decimal. */
function root(x: number): Num {
	const fraction = asFraction(x)
	if (!fraction) return { value: Math.sqrt(x), tree: { type: 'value', value: Math.sqrt(x) } }
	const [p, q] = fraction
	// (Taking squares out costs up to √(p·q) divisions: past 1E12 the root stays a decimal, as it can't freeze typing.)
	if (p * q > maxRootFactoring) return { value: Math.sqrt(x), tree: { type: 'value', value: Math.sqrt(x) } }
	// √(p/q) = √(p·q) / q, with the largest square taken out of p·q.
	let inside = p * q
	let outside = 1n
	for (let f = 2n; f * f <= inside; f++) {
		while (inside % (f * f) === 0n) {
			inside /= f * f
			outside *= f
		}
	}
	const coefficient = num(Number(outside) / Number(q))
	const value = Math.sqrt(x)
	if (inside === 1n) return { value, tree: coefficient.tree }
	return { value, tree: product(coefficient.tree, { type: 'call', name: 'SQRT', args: [{ type: 'value', value: Number(inside) }] }) }
}

/** The largest p·q whose square factors `root` takes out (a million trial divisions at most). */
const maxRootFactoring = 10n ** 12n

/** Tree builders for the solutions: a sum, a product, a call of one argument, a constant's symbol. */
const sum = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '+', left, right })
const product = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '*', left, right })
const call = (name: string, arg: SymNode): SymNode => ({ type: 'call', name, args: [arg] })
const symbol = (name: string): SymNode => ({ type: 'symbol', name })

/*
	──────────────────────────────
	         The solutions
	──────────────────────────────
*/

/** What DSOLVE asks for: the variable's name, the constants' names, and initial values if any. */
export interface SolveRequest {
	/** The variable, without `$` (`t`). */
	variable: string
	/** The names the free constants get: `C` for a first-order equation, `C1`, `C2` for a second. */
	constants: string[]
	/** The start and the values there: y(t0), and y'(t0) for a second-order equation; null for the general solution. */
	initial: { t0: number; values: number[] } | null
}

/**
 * @description The solution of a linear equation with constant coefficients as an arranged tree, or why there is
 * none in this form (`null`: a highest coefficient of 0).
 */
export function linearSolution(form: LinearForm, request: SolveRequest): SymNode | null {
	const order = form.a.length - 1
	const lead = form.a[order]
	if (lead === 0) return null
	const t = symbol(request.variable)
	// Measured from the start when there is one, so its constants stay simple: e^(k (t − t0)).
	const t0 = request.initial?.t0 ?? 0
	const shifted = t0 === 0 ? t : sum(t, num(-t0).tree)
	const exp = (k: Num, at: SymNode): SymNode => (k.value === 0 ? { type: 'value', value: 1 } : call('EXP', product(k.tree, at)))

	if (order === 1) {
		// y' = k y + m
		const k = num(-form.a[0] / lead)
		const m = num(-form.g / lead)
		if (k.value === 0) {
			const C = request.initial ? num(request.initial.values[0]).tree : symbol(request.constants[0])
			return arrange(sum(product(m.tree, shifted), C))
		}
		const steady = num(-m.value / k.value)
		const C = request.initial ? num(request.initial.values[0] - steady.value).tree : symbol(request.constants[0])
		return arrange(sum(product(C, exp(k, shifted)), steady.tree))
	}

	// y'' + b y' + c y = d
	const [b, c, d] = [form.a[1] / lead, form.a[0] / lead, -form.g / lead]
	const particular: { tree: SymNode; at: (x: number) => number; slope: (x: number) => number } =
		c !== 0
			? { tree: num(d / c).tree, at: () => d / c, slope: () => 0 }
			: b !== 0
				? { tree: product(num(d / b).tree, t), at: (x) => (d / b) * x, slope: () => d / b }
				: { tree: product(num(d / 2).tree, { type: 'binary', op: '^', left: t, right: { type: 'value', value: 2 } }), at: (x) => (d / 2) * x * x, slope: (x) => d * x }
	const disc = b * b - 4 * c
	const half = num(-b / 2)
	let basis: [SymNode, SymNode]
	// The constants that fit y(t0) = Y0 and y'(t0) = Y1 (the basis is in t − t0: its values at 0 are simple).
	let fit: (Y0: number, Y1: number) => [number, number]
	if (Math.abs(disc) <= 1e-12 * Math.max(1, b * b, Math.abs(c))) {
		basis = [exp(half, shifted), product(shifted, exp(half, shifted))]
		fit = (Y0, Y1) => [Y0, Y1 - half.value * Y0]
	} else if (disc > 0) {
		const s = root(disc / 4)
		const r1: Num = { value: half.value + s.value, tree: sum(half.tree, s.tree) }
		const r2: Num = { value: half.value - s.value, tree: sum(half.tree, product({ type: 'value', value: -1 }, s.tree)) }
		basis = [exp(r1, shifted), exp(r2, shifted)]
		fit = (Y0, Y1) => {
			const C1 = (Y1 - r2.value * Y0) / (r1.value - r2.value)
			return [C1, Y0 - C1]
		}
	} else {
		const beta = root(-disc / 4)
		const wave = (name: string) => call(name, product(beta.tree, shifted))
		basis = [product(exp(half, shifted), wave('COS')), product(exp(half, shifted), wave('SIN'))]
		fit = (Y0, Y1) => [Y0, (Y1 - half.value * Y0) / beta.value]
	}
	let constants: [SymNode, SymNode]
	if (request.initial) {
		const [Y0, Y1] = request.initial.values
		const [C1, C2] = fit(Y0 - particular.at(t0), Y1 - particular.slope(t0))
		constants = [num(C1).tree, num(C2).tree]
	} else constants = [symbol(request.constants[0]), symbol(request.constants[1])]
	return arrange(sum(sum(product(constants[0], basis[0]), product(constants[1], basis[1])), particular.tree))
}

/*
	──────────────────────────────
	          The check
	──────────────────────────────
*/

/** A tree's value with its symbols given (NaN for a symbol not given or a call it doesn't know). */
export function treeValue(node: SymNode, values: Readonly<Record<string, number>>): number {
	switch (node.type) {
		case 'value': {
			const v = node.value
			if (typeof v === 'number') return v
			if (isRich(v) && v.kind === 'exact') return Number(v.num) / Number(v.den)
			return Number.NaN
		}
		case 'symbol':
			return values[node.name] ?? Number.NaN
		case 'unary':
			return -treeValue(node.operand, values)
		case 'binary': {
			const [l, r] = [treeValue(node.left, values), treeValue(node.right, values)]
			return node.op === '+' ? l + r : node.op === '-' ? l - r : node.op === '*' ? l * r : node.op === '/' ? l / r : l ** r
		}
		case 'call': {
			const [x] = node.args.map((arg) => treeValue(arg, values))
			const fns: Record<string, (v: number) => number> = { EXP: Math.exp, SIN: Math.sin, COS: Math.cos, SQRT: Math.sqrt }
			return node.args.length === 1 && fns[node.name] ? fns[node.name](x) : Number.NaN
		}
	}
}

/**
 * @description Whether a solution satisfies the equation: with its free constants set to a few test values,
 * F(t, y, y', y'') is ~0 at several t (derivatives by five-point differences), and the initial values hold.
 * The t's and the differences' step are measured in the equation's own time scale (`timeScale`), so
 * y' = 1000 y is checked over thousandths, where its solution still has a value.
 * @param F - the equation as written (see `EquationFunction`)
 * @param form - its coefficients, which size the residual allowed (the terms' sizes, not y's alone)
 */
export function satisfies(solution: SymNode, F: EquationFunction, form: LinearForm, request: SolveRequest): boolean {
	const order = form.a.length - 1
	const constants = Object.fromEntries(request.constants.map((name, i) => [name, [0.7, -1.3][i] ?? 0.5]))
	const y = (t: number) => treeValue(solution, { ...constants, [request.variable]: t })
	const start = request.initial?.t0 ?? 0
	const scale = timeScale(form)
	const derivatives = (t: number): number[] => {
		// (Not grown with |t|: rounding t + h costs at most about 2E-7 of y' even at t = 1E6.)
		const h = 1e-3 * scale
		const [m2, m1, z, p1, p2] = [y(t - 2 * h), y(t - h), y(t), y(t + h), y(t + 2 * h)]
		const first = (-p2 + 8 * p1 - 8 * m1 + m2) / (12 * h)
		const second = (-p2 + 16 * p1 - 30 * z + 16 * m1 - m2) / (12 * h * h)
		return [z, first, second].slice(0, order + 1)
	}
	for (const t of [0, 0.3183098862, 0.9189385332, -0.4342944819].map((step) => start + step * scale)) {
		const ys = derivatives(t)
		if (!ys.every(Number.isFinite)) return false
		const residual = F(t, ys)
		const scale = Math.max(1, Math.abs(form.g) + ys.reduce((total, v, j) => total + Math.abs(form.a[j] * v), 0))
		if (!(Math.abs(residual) <= 1e-6 * scale)) return false
	}
	if (request.initial) {
		const ys = derivatives(request.initial.t0)
		for (const [j, value] of request.initial.values.entries()) if (!(Math.abs(ys[j] - value) <= 1e-6 * Math.max(1, Math.abs(value)))) return false
	}
	return true
}

/**
 * @description How long the equation takes to change its solution much, at most 1: 1 over the largest rate its
 * coefficients set (|k| in y' = k y; |b| and √|c| in y'' + b y' + c y = d).
 */
function timeScale(form: LinearForm): number {
	const order = form.a.length - 1
	const lead = form.a[order]
	const rates = form.a.slice(0, order).map((coefficient, j) => Math.abs(coefficient / lead) ** (1 / (order - j)))
	return 1 / Math.max(1, ...rates)
}
