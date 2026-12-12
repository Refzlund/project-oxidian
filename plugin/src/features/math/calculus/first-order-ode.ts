/*
	──────────────────────────────
	  First-order ODEs, solved exactly
	──────────────────────────────
	What DSOLVE works out in the maths worker for a first-order equation its constant-coefficient rules
	(`symbolic/linear-ode.ts`, on the main thread) don't cover: a LINEAR one, y' = a(t) y + q(t), by an
	integrating factor, and a SEPARABLE one, y' = g(t) h(y), by ∫ dy / h(y) = ∫ g(t) dt + C. The
	antiderivatives are nerdamer's, checked (`integrals.ts` `antiderivativeTree`).

	→ KEY: the equation arrives as written, F(t, y, y') = 0 with y' a slot of its own, or y' = f(t, y) when
	  it was written solved. Unsolved, it must be linear in y' (checked at sample points); then
	  f = −F(y' = 0) / (F(y' = 1) − F(y' = 0)).
	→ KEY: linear is tried first, so y' = t·y is C e^(t²/2), not the separable route's ln|y| = t²/2 + C.
	→ KEY: a separable one is solved for y where nerdamer can and exactly one solution passes the check;
	  otherwise the answer is the IMPLICIT one, H(y) == G(t) + C, as text that says so ("Implicit: …"), as
	  no value kind holds an equation.
	→ KEY: every answer is checked numerically before it is given, never trusted: an explicit y(t) must
	  satisfy y' = f(t, y) at sample points (its derivative by Ridders' extrapolation) with its constant at
	  several values, and the initial value; an implicit one H(y) − G(t) = C must have
	  ∂/∂t + f ∂/∂y = 0 along the equation. One that fails is a `#NUM!`, never shown.
	→ NOTE: the logarithms of both antiderivatives are taken of absolute values (∫ dy / y is ln|y|), so a
	  start below 0 has a value; nerdamer writes ln y.
	→ NOTE: separating y' = g(t) h(y) divides by h, so the constant solutions where h(y) = 0 aren't in the
	  general answer (y' = y² has y = 0 as well as −1 / (t + C)); from a start where h is 0 the answer is
	  that constant.
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import type { Expression, Scalar } from '../value'
import { agree, realOrNull, samplePoints } from './checks'
import { antiderivativeTree } from './integrals'
import { numericDerivative } from './numeric-derivative'
import { freeUnknowns, mathsFailure, messageText, NerdamerFailed, nerdamerName, readAnswer, Refused, substitute, textOf, valueAnswer, type MathsFailure, type NerdamerPort } from './port'

/** A first-order equation for DSOLVE, as the job receives it. */
export interface FirstOrderRequest {
	/** The equation: F(t, y, y'), 0 where it holds; or f(t, y) when `solved`. */
	tree: SymNode
	/** Whether `tree` is y' itself, the equation written solved for it. */
	solved: boolean
	/** The variable's name (`t`), the unknown's (`y`) and the slot y' stands in (`slope`). */
	variable: string
	unknown: string
	slope: string
	/** The free constant's name in a general solution (`C`). */
	constant: string
	/** The start and y there, or null for the general solution. */
	initial: { t0: number; y0: number } | null
}

/** The constant's values a general solution is checked with. */
const constantSamples = [0.7, -1.3, 2.1]

/** Why an equation is outside the forms here. */
const outsideForms = 'DSOLVE solves first-order equations that are linear (D($y, $t) == a($t) $y + b($t)) or separable (D($y, $t) == g($t) h($y)); ODE solves this one numerically.'

/** Why an answer isn't shown. */
const unchecked = "DSOLVE couldn't check its answer against the equation, so it gives none; ODE solves it numerically."

/**
 * @description The solution of a first-order equation (see the header).
 * @returns an expression (a constant for a solution that is one), the implicit solution as text, or a
 *   `#NUM!` saying why there is none it can give
 * @throws Refused when the equation isn't linear in y' as written
 */
export function solveFirstOrder(port: NerdamerPort, request: FirstOrderRequest): Scalar | Expression | MathsFailure {
	const names = [request.variable, request.unknown, request.slope, request.constant]
	const f = slopeOf(port, request, names)
	try {
		return linearSolution(port, f, request, names) ?? separableSolution(port, f, request, names) ?? mathsFailure(outsideForms)
	} catch (error) {
		// No antiderivative nerdamer can give, or none that checks out: no answer, saying so.
		if (error instanceof Refused) return mathsFailure(`DSOLVE needs an antiderivative here and found none it could check: ${error.message} ODE solves it numerically.`)
		throw error
	}
}

/*
	──────────────────────────────
	        The slope f(t, y)
	──────────────────────────────
*/

/** f(t, y), y' as the equation gives it (see the header). */
function slopeOf(port: NerdamerPort, request: FirstOrderRequest, names: readonly string[]): SymNode {
	if (request.solved) return request.tree
	const at = (p: number) => substitute(request.tree, request.slope, num(p))
	const F = realOrNull(request.tree, names)
	const linear = F !== null && agreesAtSamples((t, y) => {
		const [F0, F1, F2] = [0, 1, 2].map((p) => F([t, y, p, 0]))
		return [F2 - F1, F1 - F0]
	})
	if (!linear) throw new Refused(`DSOLVE: write the equation solved for D($${request.unknown}, $${request.variable}), as D(…) == …: as written it can't be solved for it.`)
	return simplified(port, divide(negate(at(0)), minus(at(1), at(0))), names)
}

/*
	──────────────────────────────
	           Linear
	──────────────────────────────
*/

/** y' = a(t) y + q(t), by the integrating factor e^(−∫a); null when f isn't linear in y. */
function linearSolution(port: NerdamerPort, f: SymNode, request: FirstOrderRequest, names: readonly string[]): Scalar | Expression | MathsFailure | null {
	const { variable: t, unknown: y } = request
	const slope = realOrNull(f, names)
	if (!slope) return null
	const isLinear = agreesAtSamples((time, value) => {
		const [f0, f1, fy] = [0, 1, value].map((v) => slope([time, v, 0, 0]))
		return [fy, f0 + value * (f1 - f0)]
	})
	if (!isLinear) return null

	const q = simplified(port, substitute(f, y, num(0)), names)
	const a = simplified(port, minus(substitute(f, y, num(1)), substitute(f, y, num(0))), names)
	const A = antiderivativeTree(port, a, t, names)
	// e^A, with e^(ln u) as u: ∫ 1/t is ln t, and C e^(ln t) is C t (a sign goes into C).
	const growth = simplified(port, tidy(exp(A)), names)
	// y = e^A (∫ e^(−A) q dt + C); with no q the particular part is 0.
	const integrand = simplified(port, divide(q, growth), names)
	const particular = isZero(q, names) ? num(0) : expanded(port, times(growth, antiderivativeTree(port, integrand, t, names)), names)

	let solution: SymNode
	if (request.initial) {
		const { t0, y0 } = request.initial
		const start = (tree: SymNode) => substitute(tree, t, num(t0))
		// y = P(t) + (y0 − P(t0)) e^A / e^A(t0).
		const scale = simplified(port, divide(minus(num(y0), start(particular)), start(growth)), names)
		solution = expanded(port, plus(times(scale, growth), particular), names)
	} else solution = arrange(plus(times(symbol(request.constant), growth), particular))
	solution = tidy(solution)
	return solves(solution, f, request, names) ? valueAnswer(solution, port, false) : mathsFailure(unchecked)
}

/*
	──────────────────────────────
	          Separable
	──────────────────────────────
*/

/** y' = g(t) h(y), by ∫ dy / h = ∫ g dt + C; null when f doesn't split so. */
function separableSolution(port: NerdamerPort, f: SymNode, request: FirstOrderRequest, names: readonly string[]): Scalar | Expression | string | MathsFailure | null {
	const { variable: t, unknown: y } = request
	const parts = separated(port, f, t, y, names)
	if (!parts) return null
	const { g, h } = parts

	// From a start where h is 0, y stays there: the constant solution.
	if (request.initial) {
		const { t0, y0 } = request.initial
		const hAt = realOrNull(h, names)?.([t0, y0, 0, 0])
		if (hAt !== undefined && Math.abs(hAt) <= 1e-12) {
			const constant = num(y0)
			return solves(constant, f, request, names) ? y0 : mathsFailure(unchecked)
		}
	}

	const H = absoluteLogs(antiderivativeTree(port, simplified(port, divide(num(1), h), names), y, names))
	const G = absoluteLogs(antiderivativeTree(port, g, t, names))
	// The constant: C, or fitted to the start.
	let constant: SymNode = symbol(request.constant)
	if (request.initial) {
		const { t0, y0 } = request.initial
		constant = simplified(port, minus(substitute(H, y, num(y0)), substitute(G, t, num(t0))), names)
		if (!Number.isFinite(realOrNull(constant, names)?.([0, 0, 0, 0]) ?? Number.NaN)) return mathsFailure(`DSOLVE's solution has no value at the start, ${messageText(num(t0))}.`)
	}
	const relation = minus(minus(H, G), constant)

	// Explicit where exactly one of nerdamer's solutions for y checks out. nerdamer solves few equations with
	// ABS in them, so each sign of the absolute values is tried too (the check keeps only true ones).
	const passing = [relation, withoutAbs(relation, 1), withoutAbs(relation, -1)]
		.flatMap((variant) => solutionsFor(port, variant, y, names))
		.map((candidate) => tidy(simplified(port, candidate, names)))
		.filter((candidate, i, all) => all.findIndex((other) => Bun.deepEquals(other, candidate)) === i)
		.filter((candidate) => !freeUnknowns(candidate).has(y) && solves(candidate, f, request, names))
	if (passing.length === 1) return valueAnswer(passing[0], port, false)

	if (!implicitSolves(relation, f, request, names)) return mathsFailure(unchecked)
	return `Implicit: ${messageText(arrange(H))} == ${messageText(arrange(plus(G, constant)))}`
}

/**
 * @description f as g(t)·h(y), each part reading one of them (a constant goes with g); tried as written,
 * then as nerdamer factors it. Null when it doesn't split, or the parts' product isn't f at sample points.
 */
function separated(port: NerdamerPort, f: SymNode, t: string, y: string, names: readonly string[]): { g: SymNode; h: SymNode } | null {
	let parts = split(f, t, y)
	if (!parts) {
		const factored = attempt(() => readAnswer(port.run(`factor(${textOf(f, names)})`), names, 'factor'))
		parts = factored ? split(factored, t, y) : null
	}
	if (!parts || !freeUnknowns(parts.h).has(y)) return null
	const [slope, g, h] = [realOrNull(f, names), realOrNull(parts.g, names), realOrNull(parts.h, names)]
	if (!slope || !g || !h) return null
	const product = agreesAtSamples((time, value) => {
		const point = [time, value, 0, 0]
		return [slope(point), g(point) * h(point)]
	})
	return product ? parts : null
}

/** A tree as a product g(t)·h(y) by its own products, quotients, signs and constant powers; null when it isn't one. */
function split(node: SymNode, t: string, y: string): { g: SymNode; h: SymNode } | null {
	const free = freeUnknowns(node)
	if (!free.has(y)) return { g: node, h: num(1) }
	if (!free.has(t)) return { g: num(1), h: node }
	if (node.type === 'unary') {
		const inner = split(node.operand, t, y)
		return inner && { g: negate(inner.g), h: inner.h }
	}
	if (node.type !== 'binary') return null
	if (node.op === '^') {
		const base = freeUnknowns(node.right).size === 0 ? split(node.left, t, y) : null
		return base && { g: power(base.g, node.right), h: power(base.h, node.right) }
	}
	if (node.op !== '*' && node.op !== '/') return null
	const [left, right] = [split(node.left, t, y), split(node.right, t, y)]
	if (!left || !right) return null
	const join = node.op === '*' ? times : divide
	return { g: join(left.g, right.g), h: join(left.h, right.h) }
}

/** nerdamer's solutions of `tree` = 0 for `name`, each read back; none when it finds none it can write. */
function solutionsFor(port: NerdamerPort, tree: SymNode, name: string, names: readonly string[]): SymNode[] {
	const text = attempt(() => port.run(`solve(${textOf(tree, names)},${nerdamerName(name, names)})`))
	if (!text) return []
	const inside = text.trim().replace(/^[{[]/, '').replace(/[}\]]$/, '')
	return topLevelParts(inside)
		.map((part) => attempt(() => readAnswer(part, names, 'solve')))
		.filter((part): part is SymNode => part !== null)
}

/** A list's text split at its top-level commas (`a, f(b, c)` is `a` and `f(b, c)`). */
function topLevelParts(text: string): string[] {
	const parts: string[] = []
	let depth = 0
	let from = 0
	for (let i = 0; i < text.length; i++) {
		const char = text[i]
		if (char === '(' || char === '[' || char === '{') depth++
		else if (char === ')' || char === ']' || char === '}') depth--
		else if (char === ',' && depth === 0) {
			parts.push(text.slice(from, i))
			from = i + 1
		}
	}
	parts.push(text.slice(from))
	return parts.map((part) => part.trim()).filter((part) => part !== '')
}

/** A tree with each ABS(u) as u (sign 1) or −u (sign −1). */
function withoutAbs(node: SymNode, sign: 1 | -1): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: withoutAbs(node.operand, sign) }
		case 'binary':
			return { ...node, left: withoutAbs(node.left, sign), right: withoutAbs(node.right, sign) }
		case 'call': {
			const args = node.args.map((arg) => withoutAbs(arg, sign))
			if (node.name !== 'ABS' || args.length !== 1) return { ...node, args }
			return sign === 1 ? args[0] : negate(args[0])
		}
	}
}

/**
 * @description A tree written as people write it, where nerdamer doesn't: e^(ln u) as u, e^(k ln u) as u^k,
 * and an odd function's minus taken out (`-TAN(-$C - $t)` is `TAN($t + $C)`). Arranged.
 */
function tidy(node: SymNode): SymNode {
	return arrange(rewritten(node))
}

/** The functions with f(−x) = −f(x). */
const oddFunctions = new Set(['SIN', 'TAN', 'ASIN', 'ATAN', 'SINH', 'TANH', 'ASINH', 'ATANH'])

/** `tidy`'s rewriting, before the tree is arranged. */
function rewritten(node: SymNode): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: rewritten(node.operand) }
		case 'binary':
			return { ...node, left: rewritten(node.left), right: rewritten(node.right) }
		case 'call': {
			const args = node.args.map(rewritten)
			const [arg] = args
			if (args.length !== 1) return { ...node, args }
			if (node.name === 'EXP') {
				const log = logPower(arg)
				if (log) return log.power === 1 ? log.of : power(log.of, num(log.power))
			}
			if (oddFunctions.has(node.name) && messageText(arrange(arg)).startsWith('-')) return negate({ ...node, args: [arrange(negate(arg))] })
			return { ...node, args }
		}
	}
}

/** k and u where a tree is k·ln u (k a number), else null. */
function logPower(node: SymNode): { of: SymNode; power: number } | null {
	if (node.type === 'call' && node.name === 'LN' && node.args.length === 1) return { of: node.args[0], power: 1 }
	if (node.type === 'unary') {
		const inner = logPower(node.operand)
		return inner && { of: inner.of, power: -inner.power }
	}
	if (node.type === 'binary' && node.op === '*') {
		const [k, log] = node.left.type === 'value' ? [node.left, node.right] : [node.right, node.left]
		const inner = k.type === 'value' && typeof k.value === 'number' ? logPower(log) : null
		return inner && { of: inner.of, power: (k as { value: number }).value * inner.power }
	}
	return null
}

/** A tree with each LN(u) as LN(ABS(u)): the antiderivative of u'/u on either side of 0. */
function absoluteLogs(node: SymNode): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: absoluteLogs(node.operand) }
		case 'binary':
			return { ...node, left: absoluteLogs(node.left), right: absoluteLogs(node.right) }
		case 'call': {
			const args = node.args.map(absoluteLogs)
			const [arg] = args
			const isAbs = arg?.type === 'call' && arg.name === 'ABS'
			return node.name === 'LN' && args.length === 1 && !isAbs ? { ...node, args: [{ type: 'call', name: 'ABS', args }] } : { ...node, args }
		}
	}
}

/*
	──────────────────────────────
	          The checks
	──────────────────────────────
*/

/**
 * @description Whether y(t) satisfies y' = f(t, y): its derivative (Ridders' extrapolation) against f at the
 * sample t's, for each of the constant's sample values (or the one fitted), at least 3 points agreeing and
 * none disagreeing where the derivative is sure of itself; and y(t0) = y0.
 */
function solves(solution: SymNode, f: SymNode, request: FirstOrderRequest, names: readonly string[]): boolean {
	const y = realOrNull(solution, names)
	const slope = realOrNull(f, names)
	if (!y || !slope) return false
	const constants = request.initial || !freeUnknowns(solution).has(request.constant) ? [0] : constantSamples
	const offset = request.initial?.t0 ?? 0
	let agreeing = 0
	for (const constant of constants) {
		const along = (time: number) => y([time, 0, 0, constant])
		for (const sample of samplePoints) {
			const time = offset + sample
			const value = along(time)
			const claimed = slope([time, value, 0, constant])
			const numeric = numericDerivative(along, time, 1, 0.01)
			if (!Number.isFinite(claimed) || !Number.isFinite(numeric.value)) continue
			if (numeric.error > 1e-8 * Math.max(1, Math.abs(numeric.value))) continue
			if (!agree(claimed, numeric.value, 10 * numeric.error)) return false
			agreeing++
		}
	}
	if (agreeing < 3) return false
	if (!request.initial) return true
	// (Finite first: `agree` takes ∞ as agreeing with anything, as its bound grows with the numbers.)
	const start = y([request.initial.t0, 0, 0, 0])
	return Number.isFinite(start) && agree(start, request.initial.y0)
}

/**
 * @description Whether the relation Φ(t, y) = 0 is the equation's: ∂Φ/∂t + f ∂Φ/∂y = 0 at sample points
 * (partials by Ridders' extrapolation), at least 3 agreeing and none disagreeing, with the constant at its
 * sample values (or fitted); and Φ(t0, y0) = 0.
 */
function implicitSolves(relation: SymNode, f: SymNode, request: FirstOrderRequest, names: readonly string[]): boolean {
	const phi = realOrNull(relation, names)
	const slope = realOrNull(f, names)
	if (!phi || !slope) return false
	const constants = request.initial ? [0] : constantSamples
	const [t0, y0] = request.initial ? [request.initial.t0, request.initial.y0] : [0, 0]
	let agreeing = 0
	for (const constant of constants) {
		for (const [i, sample] of samplePoints.entries()) {
			const time = t0 + sample
			const value = y0 + samplePoints[(i + 7) % samplePoints.length]
			const alongT = numericDerivative((x) => phi([x, value, 0, constant]), time, 1, 0.01)
			const alongY = numericDerivative((x) => phi([time, x, 0, constant]), value, 1, 0.01)
			const rate = slope([time, value, 0, constant])
			const sure = (d: { value: number; error: number }) => Number.isFinite(d.value) && d.error <= 1e-8 * Math.max(1, Math.abs(d.value))
			if (!sure(alongT) || !sure(alongY) || !Number.isFinite(rate)) continue
			if (!agree(alongT.value, -rate * alongY.value, 10 * (alongT.error + Math.abs(rate) * alongY.error))) return false
			agreeing++
		}
	}
	if (agreeing < 3) return false
	const atStart = phi([t0, y0, 0, 0])
	return !request.initial || (Number.isFinite(atStart) && agree(atStart, 0))
}

/**
 * @description Whether two numbers worked out at sample points (t, y) agree wherever both have a value:
 * at least 3 points, none disagreeing.
 * @param pair - the two numbers at a point
 */
function agreesAtSamples(pair: (t: number, y: number) => [number, number]): boolean {
	let agreeing = 0
	for (const [i, t] of samplePoints.entries()) {
		const [left, right] = pair(t, samplePoints[(i + 5) % samplePoints.length])
		if (!Number.isFinite(left) || !Number.isFinite(right)) continue
		if (!agree(left, right)) return false
		agreeing++
	}
	return agreeing >= 3
}

/** Whether a tree is 0 at every sample t where it has a value (at least 3 of them). */
function isZero(tree: SymNode, names: readonly string[]): boolean {
	const value = realOrNull(tree, names)
	return value !== null && agreesAtSamples((t) => [value([t, 0, 0, 0]), 0])
}

/*
	──────────────────────────────
	         Tree building
	──────────────────────────────
*/

/** A tree nerdamer has simplified, or the tree itself where it can't (or answers what Oxidian can't read). */
function simplified(port: NerdamerPort, tree: SymNode, names: readonly string[]): SymNode {
	return attempt(() => readAnswer(port.run(`simplify(${textOf(tree, names)})`), names, 'simplify')) ?? arrange(tree)
}

/** A tree nerdamer has multiplied out, or simplified where it can't. */
function expanded(port: NerdamerPort, tree: SymNode, names: readonly string[]): SymNode {
	return attempt(() => readAnswer(port.run(`expand(${textOf(tree, names)})`), names, 'expand')) ?? simplified(port, tree, names)
}

/** `work`'s answer, or null where nerdamer fails on it. */
function attempt<T>(work: () => T | null): T | null {
	try {
		return work()
	} catch (error) {
		if (error instanceof NerdamerFailed) return null
		throw error
	}
}

/** Tree builders: a number, a symbol, the arithmetic of two trees, a negation, e to a power. */
const num = (value: number): SymNode => ({ type: 'value', value })
const symbol = (name: string): SymNode => ({ type: 'symbol', name })
const plus = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '+', left, right })
const minus = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '-', left, right })
const times = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '*', left, right })
const divide = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '/', left, right })
const power = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '^', left, right })
const negate = (operand: SymNode): SymNode => ({ type: 'unary', op: '-', operand })
const exp = (arg: SymNode): SymNode => ({ type: 'call', name: 'EXP', args: [arg] })
