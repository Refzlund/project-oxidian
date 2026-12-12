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
	  ∂/∂t + f ∂/∂y = 0 along the equation. An equation written unsolved is also checked AS WRITTEN,
	  F(t, y, y') = 0 with that y', so a slip in solving it for y' can't pass. Values are compared relative
	  to their own size, with no absolute floor, so a solution near 0 (a start at 1E-6) is checked too. One
	  that fails is a `#NUM!`, never shown.
	→ NOTE: the logarithms of both antiderivatives are taken of absolute values (∫ dy / y is ln|y|), so a
	  start below 0 has a value; nerdamer writes ln y. From a start, each |u| is then written u or −u by u's
	  sign there, so the answer is the one curve through the start (and nerdamer can solve it for y).
	→ NOTE: separating y' = g(t) h(y) divides by h, so the constant solutions where h(y) = 0 aren't in the
	  general answer (y' = y² has y = 0 as well as −1 / (t + C)); from a start where h is 0 the answer is
	  that constant.
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import type { Expression, Scalar } from '../value'
import { agree, realOrNull, samplePoints } from './checks'
import { antiderivativeTree } from './integrals'
import type { RealFunction } from './real-function'
import { numericDerivative } from './numeric-derivative'
import { freeUnknowns, mathsFailure, messageText, NerdamerFailed, nerdamerName, readAnswer, Refused, substitute, textOf, valueAnswer, type MathsFailure, type NerdamerPort } from './port'

/** A first-order equation for DSOLVE, as the job receives it. */
export interface FirstOrderRequest {
	/** The equation: F(t, y, y'), 0 where it holds; or f(t, y) when `solved`. */
	tree: SymNode
	/** Whether `tree` is y' itself, the equation written solved for it. */
	solved: boolean
	/** The variable's name, without `$` (`t`). */
	variable: string
	/** The unknown's name (`y`). */
	unknown: string
	/** The name of the slot y' stands in, in `tree`. */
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
export function solveFirstOrder(port: NerdamerPort, request: FirstOrderRequest): Scalar | Expression | string | MathsFailure {
	const names = [request.variable, request.unknown, request.slope, request.constant]
	const f = slopeOf(port, request, names)
	const checks: Checks = {
		f: realOrNull(f, names),
		equation: request.solved ? null : realOrNull(request.tree, names),
		request
	}
	try {
		return linearSolution(port, f, checks, names) ?? separableSolution(port, f, checks, names) ?? mathsFailure(outsideForms)
	} catch (error) {
		if (error instanceof NoAntiderivative) return mathsFailure(`DSOLVE needs an antiderivative here and found none it could check: ${error.message} ODE solves it numerically.`)
		throw error
	}
}

/** nerdamer found no antiderivative DSOLVE needs, or none that checks out (`antiderivativeTree`'s refusal). */
class NoAntiderivative extends Error {}

/** `antiderivativeTree`, its refusal a `NoAntiderivative`. */
function antiderivative(port: NerdamerPort, tree: SymNode, variable: string, names: readonly string[]): SymNode {
	try {
		return antiderivativeTree(port, tree, variable, names)
	} catch (error) {
		if (error instanceof Refused) throw new NoAntiderivative(error.message, { cause: error })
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
	const derivative = `D($${request.unknown}, $${request.variable})`
	const F = realOrNull(request.tree, names)
	// Linear in y': F at y' off any grid is F(0) + y' (F(1) − F(0)) (a term y'(y' − 1)(y' − 2) is 0 at 0, 1, 2).
	const linear = F !== null && agreesAtSamples((t, y, p) => {
		const [F0, F1] = [F([t, y, 0, 0]), F([t, y, 1, 0])]
		return [F([t, y, p, 0]), F0 + p * (F1 - F0)]
	})
	if (!linear) throw new Refused(`DSOLVE: write the equation solved for ${derivative}, as D(…) == …: as written it can't be solved for it.`)
	const holdsDerivative = !agreesAtSamples((t, y) => [F([t, y, 1, 0]) - F([t, y, 0, 0]), 0])
	if (!holdsDerivative) throw new Refused(`DSOLVE: as written the equation doesn't hold ${derivative}, so it is no differential equation.`)
	return simplified(port, divide(negate(at(0)), minus(at(1), at(0))), names)
}

/*
	──────────────────────────────
	           Linear
	──────────────────────────────
*/

/** y' = a(t) y + q(t), by the integrating factor e^(−∫a); null when f isn't linear in y. */
function linearSolution(port: NerdamerPort, f: SymNode, checks: Checks, names: readonly string[]): Scalar | Expression | MathsFailure | null {
	const { request } = checks
	const { variable: t, unknown: y } = request
	const slope = checks.f
	if (!slope) return null
	const isLinear = agreesAtSamples((time, value) => {
		const [f0, f1, fy] = [0, 1, value].map((v) => slope([time, v, 0, 0]))
		return [fy, f0 + value * (f1 - f0)]
	})
	if (!isLinear) return null

	const q = simplified(port, substitute(f, y, num(0)), names)
	const a = simplified(port, minus(substitute(f, y, num(1)), substitute(f, y, num(0))), names)
	const A = antiderivative(port, a, t, names)
	// e^A, with e^(ln u) as u: ∫ 1/t is ln t, and C e^(ln t) is C t. From a start where that has no value
	// (√t below 0), e^(ln|u|): |u| has one.
	let growth = simplified(port, tidy(exp(A)), names)
	if (request.initial && !Number.isFinite(valueAt(growth, names, request.initial.t0))) growth = simplified(port, tidy(exp(absoluteLogs(A))), names)
	// y = e^A (∫ e^(−A) q dt + C); with no q the particular part is 0.
	const integrand = simplified(port, divide(q, growth), names)
	const particular = isZero(q, names) ? num(0) : expanded(port, times(growth, antiderivative(port, integrand, t, names)), names)

	let solution: SymNode
	if (request.initial) {
		const { t0, y0 } = request.initial
		const start = (tree: SymNode) => substitute(tree, t, num(t0))
		// y = P(t) + (y0 − P(t0)) e^A / e^A(t0).
		const scale = simplified(port, divide(minus(num(y0), start(particular)), start(growth)), names)
		solution = expanded(port, plus(times(scale, growth), particular), names)
	} else solution = arrange(plus(times(symbol(request.constant), growth), particular))
	solution = tidy(solution)
	return solves(solution, checks, names) ? valueAnswer(solution, port, false) : mathsFailure(unchecked)
}

/*
	──────────────────────────────
	          Separable
	──────────────────────────────
*/

/** y' = g(t) h(y), by ∫ dy / h = ∫ g dt + C; null when f doesn't split so. */
function separableSolution(port: NerdamerPort, f: SymNode, checks: Checks, names: readonly string[]): Scalar | Expression | string | MathsFailure | null {
	const { request } = checks
	const { variable: t, unknown: y } = request
	const parts = separated(port, f, t, y, names)
	if (!parts) return null
	const { g, h } = parts

	// From a start where h is 0, y stays there: the constant solution. (0 next to h's size a step away, so a
	// start merely near a zero, y' = y² from 1E-6, is solved, not taken for one.)
	if (request.initial) {
		const { t0, y0 } = request.initial
		const hOf = (value: number) => Math.abs(valueAt(substitute(h, y, num(value)), names, t0))
		const step = 1e-3 * Math.max(1, Math.abs(y0))
		if (hOf(y0) <= 1e-12 * Math.max(hOf(y0 - step), hOf(y0 + step))) {
			return solves(num(y0), checks, names) ? y0 : mathsFailure(unchecked)
		}
	}

	let H = absoluteLogs(antiderivative(port, simplified(port, divide(num(1), h), names), y, names))
	let G = absoluteLogs(antiderivative(port, g, t, names))
	// The constant: C, or fitted to the start, with each |u| written by u's sign there.
	const C = symbol(request.constant)
	let fitted: SymNode | null = null
	if (request.initial) {
		const { t0, y0 } = request.initial
		H = signedAt(H, y, y0, names)
		G = signedAt(G, t, t0, names)
		fitted = simplified(port, minus(substitute(H, y, num(y0)), substitute(G, t, num(t0))), names)
		if (!Number.isFinite(valueAt(fitted, names, 0))) return mathsFailure(`DSOLVE's solution has no value at the start, ${messageText(num(t0))}.`)
	}
	const general = minus(minus(H, G), C)

	// Explicit where exactly one of nerdamer's solutions for y checks out: solved with C, then C fitted (nerdamer
	// solves `… − C` where it can't `… − LN(2)`); a general one must hold C.
	const passing = solutionsFor(port, general, y, names)
		.map((candidate) => tidy(simplified(port, fitted ? substitute(candidate, request.constant, fitted) : candidate, names)))
		.filter((candidate) => !freeUnknowns(candidate).has(y) && (fitted !== null || freeUnknowns(candidate).has(request.constant)) && solves(candidate, checks, names))
	if (passing.length === 1) return valueAnswer(passing[0], port, false)

	const relation = fitted ? substitute(general, request.constant, fitted) : general
	if (!implicitSolves(relation, checks, names, fitted ? Math.abs(valueAt(fitted, names, 0)) : 0)) return mathsFailure(unchecked)
	return `Implicit: ${messageText(arrange(H))} == ${messageText(arrange(plus(G, fitted ?? C)))}`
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
		case 'binary': {
			const [left, right] = [rewritten(node.left), rewritten(node.right)]
			// nerdamer's e^x reads back as EXP(1)^x.
			const isE = left.type === 'call' && left.name === 'EXP' && left.args.length === 1 && left.args[0].type === 'value' && left.args[0].value === 1
			return node.op === '^' && isE ? expOfSum(right) : { ...node, left, right }
		}
		case 'call': {
			const args = node.args.map(rewritten)
			const [arg] = args
			if (args.length !== 1) return { ...node, args }
			if (node.name === 'EXP') return expOfSum(arg)
			if (oddFunctions.has(node.name) && messageText(arrange(arg)).startsWith('-')) return negate({ ...node, args: [arrange(negate(arg))] })
			return { ...node, args }
		}
	}
}

/** e^(a + k ln u + …) as e^a · u^k · …: each term that is a number times a logarithm comes out as a power. */
function expOfSum(arg: SymNode): SymNode {
	const terms: SymNode[] = []
	const collect = (node: SymNode, sign: 1 | -1) => {
		if (node.type === 'binary' && (node.op === '+' || node.op === '-')) {
			collect(node.left, sign)
			collect(node.right, node.op === '+' ? sign : (-sign as 1 | -1))
		} else terms.push(sign === 1 ? node : negate(node))
	}
	collect(arg, 1)
	const powers: SymNode[] = []
	const rest: SymNode[] = []
	for (const term of terms) {
		const log = logPower(term)
		if (log) powers.push(power(log.of, log.power))
		else rest.push(term)
	}
	if (powers.length === 0) return exp(arg)
	const factors = rest.length ? [exp(rest.reduce(plus)), ...powers] : powers
	return factors.reduce(times)
}

/** k and u where a tree is k·ln u or ln u / k (k reading no unknown), else null. */
function logPower(node: SymNode): { of: SymNode; power: SymNode } | null {
	if (node.type === 'call' && node.name === 'LN' && node.args.length === 1) return { of: node.args[0], power: num(1) }
	if (node.type === 'unary') {
		const inner = logPower(node.operand)
		return inner && { of: inner.of, power: negate(inner.power) }
	}
	const isConstant = (part: SymNode) => freeUnknowns(part).size === 0
	if (node.type === 'binary' && node.op === '/' && isConstant(node.right)) {
		const inner = logPower(node.left)
		return inner && { of: inner.of, power: divide(inner.power, node.right) }
	}
	if (node.type === 'binary' && node.op === '*') {
		const [k, log] = isConstant(node.left) ? [node.left, node.right] : [node.right, node.left]
		const inner = isConstant(k) ? logPower(log) : null
		return inner && { of: inner.of, power: times(k, inner.power) }
	}
	return null
}

/** A tree with each ABS(u) of `name` alone as u or −u, by u's sign where `name` is `at` (kept where u is 0 there). */
function signedAt(node: SymNode, name: string, at: number, names: readonly string[]): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: signedAt(node.operand, name, at, names) }
		case 'binary':
			return { ...node, left: signedAt(node.left, name, at, names), right: signedAt(node.right, name, at, names) }
		case 'call': {
			const args = node.args.map((arg) => signedAt(arg, name, at, names))
			if (node.name !== 'ABS' || args.length !== 1) return { ...node, args }
			const sign = Math.sign(valueAt(substitute(args[0], name, num(at)), names, 0))
			return sign > 0 ? args[0] : sign < 0 ? negate(args[0]) : { ...node, args }
		}
	}
}

/** A tree's value with the variable at `t` (NaN where it has none, or reads another unknown). */
function valueAt(tree: SymNode, names: readonly string[], t: number): number {
	return realOrNull(tree, names)?.([t, Number.NaN, Number.NaN, Number.NaN]) ?? Number.NaN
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

/** What an answer is checked against: f(t, y) and, for an equation written unsolved, F(t, y, y') as written. */
interface Checks {
	/** y' = f(t, y), over the job's names; null when it can't be compiled (nothing then checks). */
	f: RealFunction | null
	/** F(t, y, y') = 0 as written, or null when the equation was written solved for y'. */
	equation: RealFunction | null
	request: FirstOrderRequest
}

/** The sample offsets the checks use: those within 10 of the start, where a float still tells steps apart. */
const nearSamples = samplePoints.filter((sample) => Math.abs(sample) <= 10)

/**
 * @description Whether a slope at (t, y) is the equation's: f(t, y), and F(t, y, y') = 0 for an equation written
 * unsolved (to F's terms' size).
 * @param error - the slope's error estimate
 */
function slopeHolds(checks: Checks, t: number, y: number, slope: number, constant: number, error: number): boolean {
	const claimed = checks.f!([t, y, 0, constant])
	// (Slack of 1E-14 of y: f's rounding where it is 0, as sin y at y = π, is not a disagreement.)
	if (!Number.isFinite(claimed) || !close(claimed, slope, 10 * error + 1e-14 * Math.abs(y))) return false
	if (!checks.equation) return true
	const [F0, F1] = [checks.equation([t, y, 0, constant]), checks.equation([t, y, 1, constant])]
	const written = checks.equation([t, y, slope, constant])
	const size = Math.abs(F0) + Math.abs(slope * (F1 - F0))
	return Number.isFinite(written) && Math.abs(written) <= 1e-7 * size + 10 * error * Math.abs(F1 - F0)
}

/**
 * @description Whether y(t) satisfies the equation (`slopeHolds`) with its derivative by Ridders'
 * extrapolation, at the sample t's and the constant's sample values (or the one fitted): at least 3 points
 * agreeing and none disagreeing where the derivative is sure of itself; and y(t0) = y0.
 */
function solves(solution: SymNode, checks: Checks, names: readonly string[]): boolean {
	const { request } = checks
	const y = realOrNull(solution, names)
	if (!y || !checks.f) return false
	const constants = request.initial || !freeUnknowns(solution).has(request.constant) ? [0] : constantSamples
	const offset = request.initial?.t0 ?? 0
	let agreeing = 0
	for (const constant of constants) {
		const along = (time: number) => y([time, 0, 0, constant])
		for (const sample of nearSamples) {
			const time = offset + sample
			const value = along(time)
			const numeric = numericDerivative(along, time, 1, 0.01)
			if (!Number.isFinite(value) || !Number.isFinite(numeric.value)) continue
			if (numeric.error > 1e-8 * Math.max(1, Math.abs(numeric.value))) continue
			if (!Number.isFinite(checks.f([time, value, 0, constant]))) continue
			if (!slopeHolds(checks, time, value, numeric.value, constant, numeric.error)) return false
			agreeing++
		}
	}
	if (agreeing < 3) return false
	if (!request.initial) return true
	const start = y([request.initial.t0, 0, 0, 0])
	return Number.isFinite(start) && close(start, request.initial.y0)
}

/** Whether two numbers agree to about 7 digits of the larger, with `slack`: no floor, so 1E-12 and 0 differ. */
const close = (a: number, b: number, slack = 0): boolean => Math.abs(a - b) <= 1e-7 * Math.max(Math.abs(a), Math.abs(b)) + slack

/**
 * @description Whether the relation Φ(t, y) = 0 is the equation's: ∂Φ/∂t + f ∂Φ/∂y = 0 at sample points
 * (partials by Ridders' extrapolation), at least 3 agreeing and none disagreeing, with the constant at its
 * sample values (or fitted); and Φ(t0, y0) = 0.
 * @param startSize - the fitted constant's size, which Φ(t0, y0) is 0 next to (0 for a general solution)
 */
function implicitSolves(relation: SymNode, checks: Checks, names: readonly string[], startSize: number): boolean {
	const { request } = checks
	const phi = realOrNull(relation, names)
	if (!phi || !checks.f) return false
	const constants = request.initial ? [0] : constantSamples
	const [t0, y0] = request.initial ? [request.initial.t0, request.initial.y0] : [0, 0]
	let agreeing = 0
	for (const constant of constants) {
		for (const [i, sample] of nearSamples.entries()) {
			const time = t0 + sample
			const value = y0 + nearSamples[(i + 7) % nearSamples.length]
			const alongT = numericDerivative((x) => phi([x, value, 0, constant]), time, 1, 0.01)
			const alongY = numericDerivative((x) => phi([time, x, 0, constant]), value, 1, 0.01)
			const sure = (d: { value: number; error: number }) => Number.isFinite(d.value) && d.error <= 1e-8 * Math.max(1, Math.abs(d.value))
			if (!sure(alongT) || !sure(alongY) || alongY.value === 0 || !Number.isFinite(checks.f([time, value, 0, constant]))) continue
			// Along the curve Φ = 0 through the point, y' = −Φt / Φy.
			const slope = -alongT.value / alongY.value
			const error = (alongT.error + Math.abs(slope) * alongY.error) / Math.abs(alongY.value)
			if (!slopeHolds(checks, time, value, slope, constant, error)) return false
			agreeing++
		}
	}
	if (agreeing < 3) return false
	const atStart = phi([t0, y0, 0, 0])
	// Φ(t0, y0) is 0 to the size of the constant fitted from it (H(y0) − G(t0)).
	return !request.initial || (Number.isFinite(atStart) && Math.abs(atStart) <= 1e-9 * Math.max(1, startSize))
}

/**
 * @description Whether two numbers worked out at sample points (t, y, and a third value p off any grid) agree
 * wherever both have a value: at least 3 points, none disagreeing.
 * @param pair - the two numbers at a point
 */
function agreesAtSamples(pair: (t: number, y: number, p: number) => [number, number]): boolean {
	let agreeing = 0
	for (const [i, t] of samplePoints.entries()) {
		const [left, right] = pair(t, samplePoints[(i + 5) % samplePoints.length], samplePoints[(i + 11) % samplePoints.length])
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
