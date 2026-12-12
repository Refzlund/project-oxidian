/*
	──────────────────────────────
	         Integrals
	──────────────────────────────
	What INTEGRAL works out in the maths worker: an antiderivative (nerdamer's `integrate`), and a definite
	integral exactly (the antiderivative at the bounds) and numerically (`quadrature.ts`).

	→ KEY: an antiderivative is given only once differentiating it numerically gives back the integrand at
	  sample points (`derivativeVerdict`); otherwise it is refused.
	→ KEY: a definite integral with numbers for bounds is ALWAYS worked out numerically too, and the exact
	  answer is given only when the two agree. When they don't, the numbers are worked out again more
	  finely: if the exact one now agrees it is given; if the antiderivative jumps inside the interval by
	  just the difference (nerdamer's `2/√3 atan(tan(x/2)/√3)` for 1/(2 + cos x) jumps at π: `jumps.ts`),
	  the exact one is wrong and the decimal is given; else neither is, as the quadrature may as well have
	  missed a narrow peak (`e^(-(x - 1000)²)` over ℝ reads as 0 to it).
	→ KEY: with no exact answer to compare with, a quadrature that saw only zeros, or came out too small to
	  tell from 0, is refused (`missedPeakReason`): that is what a missed peak looks like.
	→ KEY: a multiple integral worked out numerically is refused when an integral inside it runs to ±∞
	  (`innerRunsToInfinity`). There a peak that moves with the outer unknown (`e^(-(x - 1000 y)²)`) is seen
	  by the inner quadrature at some y and missed at others, exactly as the tails of `e^(-x² - y²)` are 0
	  far out, and nothing tells the two apart, so ∫∫ e^(-x² - y²) over the plane is refused with it. Over
	  finite inner ranges the inner quadrature is trusted, as a single one is.
	→ KEY: with an unknown in the integrand or a bound (`INTEGRAL($x, $x, 0, $a)`) the answer can only be the
	  exact one; it is checked against quadrature at sample values of the unknowns and refused if it can't
	  be confirmed at any.
	→ NOTE: a multiple integral keeps its inner definite integrals as calls (`functions/calculus.ts`). Each is
	  worked out exactly where it can be (inside out); one that can't stays, and the whole is integrated
	  numerically, the inner integral at every point the outer one asks for (`real-function.ts`).
	→ NOTE: nerdamer writes some real antiderivatives with i (`∫ 1/(x² - 1)` is `-i atan(-i x)`); `atan(i z)`
	  is `i atanh(z)`, which turns them real (`-atanh(x)`).
*/

import { arrange, answerOf } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { complex, type Expression, type Scalar } from '../value'
import { agree, derivativeVerdict, matches, parameterSets, realOrNull } from './checks'
import { valueAt } from './derivatives'
import { jumpTotal } from './jumps'
import { approachingPoints, confirmsLimit, type Approach } from './limit-check'
import {
	NerdamerFailed,
	Refused,
	constantNumber,
	freeUnknowns,
	holdsImaginary,
	holdsKeptIntegral,
	isKeptIntegral,
	mathsFailure,
	namesOf,
	nerdamerForPeople,
	nerdamerName,
	readAnswer,
	textOf,
	trustedDigits,
	valueAnswer,
	type CalculusAnswer,
	type NerdamerPort
} from './port'
import { integrate, missedPeakReason, standardTolerance, type Quadrature, type Tolerance } from './quadrature'
import { compileReal, type InnerIntegrals } from './real-function'

/*
	──────────────────────────────
	       Antiderivatives
	──────────────────────────────
*/

/**
 * @description An antiderivative as a tree, checked.
 * @param names - the job's names; `variable` among them
 * @throws Refused when nerdamer finds none Oxidian can write, or the one found doesn't check out
 */
export function antiderivativeTree(port: NerdamerPort, tree: SymNode, variable: string, names: readonly string[]): SymNode {
	const text = port.run(`integrate(${textOf(tree, names)},${nerdamerName(variable, names)})`)
	let found = readAnswer(text, names, 'integrate')
	if (!found) throw new Refused(`Oxidian found no antiderivative of this that it can write (nerdamer answered ${nerdamerForPeople(text, names)}).`)
	if (holdsImaginary(found) && !holdsImaginary(tree)) found = arrange(realAtan(found))
	if (holdsImaginary(found) && !holdsImaginary(tree)) throw new Refused('The antiderivative found has i in it, which a real integrand’s shouldn’t.')
	const verdict = derivativeVerdict(found, tree, names, variable)
	if (verdict === 'disagrees') throw new Refused('The antiderivative nerdamer found didn’t give back the integrand when checked, so it isn’t shown.')
	if (verdict === 'unknown') throw new Refused('The antiderivative found couldn’t be checked at any point, so it isn’t shown.')
	return found
}

/** INTEGRAL's antiderivative: arranged, without a constant. */
export function antiderivative(port: NerdamerPort, tree: SymNode, variable: string): Scalar | Expression {
	return answerOf(arrange(antiderivativeTree(port, tree, variable, namesOf([tree], variable))))
}

/** A tree with each `atan(i·z)` written as `i·atanh(z)` (see the header). */
function realAtan(node: SymNode): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: realAtan(node.operand) }
		case 'binary':
			return { ...node, left: realAtan(node.left), right: realAtan(node.right) }
		case 'call': {
			const args = node.args.map(realAtan)
			if (node.name !== 'ATAN' || args.length !== 1 || !holdsImaginary(args[0])) return { ...node, args }
			const i: SymNode = { type: 'value', value: complex(0, 1) }
			const minusI: SymNode = { type: 'value', value: complex(0, -1) }
			return { type: 'binary', op: '*', left: i, right: { type: 'call', name: 'ATANH', args: [arrange({ type: 'binary', op: '*', left: minusI, right: args[0] })] } }
		}
	}
}

/*
	──────────────────────────────
	      Definite integrals
	──────────────────────────────
*/

/** A bound: a tree, or ±∞ as a `value` node holding ±Infinity. */
type Bound = SymNode

/** The finer quadrature a disagreement is settled with. */
const fineTolerance: Tolerance = { relative: 1e-12, absolute: 1e-15, maxIntervals: 4000, presplit: 128 }

/** The tolerance of a multiple integral's outer integral: its integrand carries the inner one's error. */
const outerTolerance: Tolerance = { relative: 1e-10, absolute: 1e-13, maxIntervals: 400, presplit: 4 }

/**
 * @description INTEGRAL's definite answer (see the header).
 * @param from - the lower bound (may be -∞, as a value node holding -Infinity)
 * @param to - the upper bound
 * @param exactly - the call is inside EXACTLY (`valueAnswer`)
 */
export function definiteIntegral(port: NerdamerPort, tree: SymNode, variable: string, from: Bound, to: Bound, exactly: boolean): CalculusAnswer {
	const resolved = resolveKept(port, tree)
	const names = namesOf([resolved, from, to], variable)
	const numeric = names.length === 1
	return numeric ? numericBounds(port, resolved, variable, from, to, exactly) : withUnknowns(port, resolved, variable, from, to, names, exactly)
}

/** The answer when the bounds are numbers and nothing but the variable is unknown. */
function numericBounds(port: NerdamerPort, tree: SymNode, variable: string, from: Bound, to: Bound, exactly: boolean): CalculusAnswer {
	const a = boundNumber(from)
	const b = boundNumber(to)
	if (innerRunsToInfinity(tree)) {
		throw new Refused('An integral inside this one runs to ∞ and can only be worked out numerically, where a narrow peak that moves with the outer unknown can be missed, so it isn’t worked out.')
	}
	const inner: InnerIntegrals = []
	const f = compileReal(tree, [variable], inner)
	const along = (x: number) => f([x])
	const nested = holdsKeptIntegral(tree)
	const first = integrate(along, a, b, nested ? outerTolerance : standardTolerance)
	if (inner.some((integral) => !integral.sawValue)) throw new Refused('An integral inside it was 0 at every point the numbers looked at, so a narrow peak can’t be ruled out.')

	const exact = nested ? null : exactOrNull(port, tree, variable, from, to, [variable])
	if (exact && !('failure' in exact) && first.ok) {
		const claimed = constantNumber(port, exact.value)
		if (matches(claimed, first.value, first.error)) return valueAnswer(exact.value, port, exactly)
		return settled(port, exact, claimed, variable, along, a, b, exactly)
	}
	const missed = missedPeakReason(first, nested ? outerTolerance : standardTolerance)
	if (missed) throw new Refused(missed)
	if (first.ok) return trustedDigits(first.value, nested ? Math.max(first.error, 1e-10 * Math.abs(first.value)) : first.error)
	return quadratureFailure(first, variable)
}

/**
 * @description The answer when the exact integral and the quadrature disagree (see the header): the exact
 * one when a finer quadrature agrees with it; the numbers when the antiderivative jumps inside the interval
 * by just the difference; else neither, as either may be the wrong one.
 * @param claimed - the exact answer's number
 * @param along - the integrand as a function of the variable
 */
function settled(port: NerdamerPort, exact: Definite, claimed: number, variable: string, along: (x: number) => number, a: number, b: number, exactly: boolean): CalculusAnswer {
	const fine = integrate(along, a, b, fineTolerance)
	if (fine.ok && matches(claimed, fine.value, fine.error)) return valueAnswer(exact.value, port, exactly)
	const antiderivative = compileReal(exact.antiderivative, [variable])
	const jumps = fine.ok ? jumpTotal((x) => antiderivative([x]), along, a, b) : null
	if (jumps) {
		const corrected = claimed - jumps
		if (agree(corrected, fine.value, 10 * fine.error)) return trustedDigits(fine.value, Math.max(fine.error, Math.abs(corrected - fine.value)))
	}
	throw new Refused('The exact answer and the numeric one disagree, so neither is shown.')
}

/** Why a numeric integral has no answer: it diverges (`#NUM!`), or the integrand has no value inside. */
function quadratureFailure(result: Quadrature, variable: string): CalculusAnswer {
	if (result.problem === 'no value') {
		const at = result.at !== undefined && Number.isFinite(result.at) ? ` (at $${variable} = ${Number(result.at.toPrecision(6))})` : ''
		throw new Refused(`The integrand has no value at a point between the bounds${at}.`)
	}
	return mathsFailure('The integral doesn’t converge, or converges too slowly to work out.')
}

/** A bound's number: ±Infinity, or a constant tree's value. @throws Refused when it has none */
function boundNumber(bound: Bound): number {
	if (isInfinite(bound)) return bound.value
	const value = compileReal(bound, [])([])
	if (Number.isNaN(value)) throw new Refused('A bound of the integral has no real value.')
	return value
}

/** Whether a bound is ±∞, as the function layer writes it (`withInfiniteBounds` in `functions/calculus.ts`). */
const isInfinite = (bound: Bound): bound is Bound & { type: 'value'; value: number } => bound.type === 'value' && typeof bound.value === 'number' && !Number.isFinite(bound.value)

/**
 * @description Whether an integral kept inside the tree to be worked out numerically (left by `resolveKept`),
 * at any depth, has a bound at ±∞ (see the header).
 */
function innerRunsToInfinity(node: SymNode): boolean {
	if (node.type === 'call' && isKeptIntegral(node)) {
		const [integrand, , from, to] = node.args
		return isInfinite(from) || isInfinite(to) || [integrand, from, to].some(innerRunsToInfinity)
	}
	if (node.type === 'unary') return innerRunsToInfinity(node.operand)
	if (node.type === 'binary') return innerRunsToInfinity(node.left) || innerRunsToInfinity(node.right)
	if (node.type === 'call') return node.args.some(innerRunsToInfinity)
	return false
}

/** An exact definite integral, with the antiderivative it was worked out from. */
interface Definite {
	/** The integral: the antiderivative at the upper bound minus at the lower. */
	value: SymNode
	/** The checked antiderivative, which may still jump inside the interval (`jumps.ts`). */
	antiderivative: SymNode
}

/** The exact definite integral, a `failure` when it diverges, or null when there is none to compare with. */
function exactOrNull(port: NerdamerPort, tree: SymNode, variable: string, from: Bound, to: Bound, names: readonly string[]): Definite | { failure: true } | null {
	try {
		return exactDefinite(port, tree, variable, from, to, names)
	} catch (error) {
		if (error instanceof Refused) return null
		throw error
	}
}

/**
 * @description The exact definite integral: the antiderivative's value (or limit, at ∞ or where it has no
 * value) at the upper bound minus at the lower.
 * @returns the integral and its antiderivative, or `{ failure }` when the antiderivative is infinite at a
 *   bound (the integral diverges)
 * @throws Refused when there is no antiderivative, or its value at a bound can't be found or confirmed
 */
function exactDefinite(port: NerdamerPort, tree: SymNode, variable: string, from: Bound, to: Bound, names: readonly string[]): Definite | { failure: true } {
	const antiderivative = antiderivativeTree(port, tree, variable, names)
	// Each end is approached from inside the interval; with an unknown in a bound, the bounds are taken in order.
	const reversed = freeUnknowns(from).size === 0 && freeUnknowns(to).size === 0 && boundNumber(from) > boundNumber(to)
	const upper = endValue(port, antiderivative, variable, to, reversed ? 'right' : 'left', names)
	const lower = endValue(port, antiderivative, variable, from, reversed ? 'left' : 'right', names)
	if (upper === 'infinite' || lower === 'infinite') return { failure: true }
	const text = port.run(`(${textOf(upper, names)})-(${textOf(lower, names)})`)
	const difference = readAnswer(text, names, 'limit')
	if (!difference) throw new Refused(`Oxidian can't write this integral's value (nerdamer answered ${nerdamerForPeople(text, names)}).`)
	return { value: difference, antiderivative }
}

/** A bound's infinity (±Infinity), or null for a finite one. */
const infinityOfBound = (bound: Bound): number | null => (bound.type === 'value' && typeof bound.value === 'number' && !Number.isFinite(bound.value) ? bound.value : null)

/**
 * The antiderivative at a bound: its value there; else (at ±∞, or where it has no value, as x ln x at 0) its
 * limit from inside the interval, confirmed numerically; 'infinite' when that limit is ±∞.
 * @param side - the side the interval lies on, seen from the bound
 */
function endValue(port: NerdamerPort, antiderivative: SymNode, variable: string, bound: Bound, side: Approach, names: readonly string[]): SymNode | 'infinite' {
	const infinite = infinityOfBound(bound)
	if (infinite === null) {
		try {
			return valueAt(port, antiderivative, variable, bound, names)
		} catch (error) {
			// No value there (x ln x at 0), or one that didn't check out: the limit below may still give one.
			if (!(error instanceof Refused)) throw error
		}
	}
	const written = textOf(antiderivative, names)
	const v = nerdamerName(variable, names)
	const point = infinite === null ? `(${textOf(bound, names)})` : infinite > 0 ? 'Infinity' : '-Infinity'
	// At ∞, nerdamer's value with ∞ put in comes first: it knows `erf(Infinity)` is 1, where its `limit` of
	// `erf(x)` at ∞ stays undone. Either candidate must still be confirmed by the numbers.
	const tries = [`limit(${written},${v},${point},${infinite === null ? side : 'both'})`]
	if (infinite !== null) tries.unshift(written.replace(new RegExp(`\\b${v}\\b`, 'g'), `(${point})`))
	const confirmed = confirmedLimit(antiderivative, variable, bound, side, names)
	for (const attempt of tries) {
		let text: string
		try {
			text = port.run(attempt)
		} catch (error) {
			// This way of finding the value failed in nerdamer; the next one may not.
			if (error instanceof NerdamerFailed) continue
			throw error
		}
		if (text === 'Inf' || text === '-Inf') {
			if (confirmed(text === 'Inf' ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY)) return 'infinite'
			continue
		}
		const limit = readAnswer(text, names, 'limit')
		if (limit && !freeUnknowns(limit).has(variable) && confirmed(limit)) return limit
	}
	throw new Refused('The antiderivative’s value at a bound couldn’t be found and confirmed.')
}

/**
 * A check that the antiderivative approaches a value at a bound from inside the interval, at every round of
 * sample values of the other unknowns where it has values there (`SQRT($y)` has none with $y at -5.2); at
 * least one round must confirm it.
 */
function confirmedLimit(antiderivative: SymNode, variable: string, bound: Bound, side: Approach, names: readonly string[]) {
	const f = realOrNull(antiderivative, names)
	const at = boundFunction(bound, names)
	const slot = names.indexOf(variable)
	return (claimed: SymNode | number): boolean => {
		const target = typeof claimed === 'number' ? () => claimed : realOrNull(claimed, names)
		if (!f || !target) return false
		let confirmed = 0
		for (const values of parameterSets(names, variable)) {
			const point = [...values]
			const along = (x: number) => {
				point[slot] = x
				return f(point)
			}
			const where = at(values)
			if (!approachingPoints(where, side).some((x) => !Number.isNaN(along(x)))) continue
			if (!confirmsLimit(along, where, side, target(values))) return false
			confirmed++
		}
		return confirmed > 0
	}
}

/**
 * The answer when an unknown is in the integrand or a bound: the exact integral, confirmed by quadrature at
 * sample values of the unknowns.
 */
function withUnknowns(port: NerdamerPort, tree: SymNode, variable: string, from: Bound, to: Bound, names: readonly string[], exactly: boolean): CalculusAnswer {
	if (holdsKeptIntegral(tree)) throw new Refused('This multiple integral can only be worked out numerically, so every bound and value in it needs a number.')
	const exact = checkedExact(port, tree, variable, from, to, names)
	return 'failure' in exact ? mathsFailure('The integral doesn’t converge.') : valueAnswer(exact, port, exactly)
}

/**
 * @description The exact definite integral, confirmed by quadrature at sample values of the other unknowns.
 * @throws Refused when it can't be found, disagrees at a sample, or can't be confirmed at any
 */
function checkedExact(port: NerdamerPort, tree: SymNode, variable: string, from: Bound, to: Bound, names: readonly string[]): SymNode | { failure: true } {
	const definite = exactDefinite(port, tree, variable, from, to, names)
	if ('failure' in definite) return definite
	const exact = definite.value
	const f = compileReal(tree, names)
	const claimed = realOrNull(exact, names)
	const antiderivative = realOrNull(definite.antiderivative, names)
	const lower = boundFunction(from, names)
	const upper = boundFunction(to, names)
	const slot = names.indexOf(variable)
	let confirmed = 0
	for (const values of parameterSets(names, variable)) {
		const at = (fn: (values: readonly number[]) => number) => (x: number) => fn(values.map((each, i) => (i === slot ? x : each)))
		const [a, b] = [lower(values), upper(values)]
		const result = integrate(at(f), a, b)
		const value = claimed ? claimed(values) : Number.NaN
		if (!result.ok || !Number.isFinite(value)) continue
		if (!matches(value, result.value, result.error)) throw new Refused('The exact answer didn’t match the numbers when checked, so it isn’t shown.')
		// A jump too small beside the rest to show in the match (3.6 in x^20's 10^12) still makes the closed
		// form wrong at these values: one found refuses it. An infinite bound has nothing to look across; a
		// round where the jumps can't be told (no value on a piece) confirms nothing.
		const finite = Number.isFinite(a) && Number.isFinite(b)
		const jumps = !finite ? 0 : antiderivative ? jumpTotal(at(antiderivative), at(f), a, b) : null
		if (jumps) throw new Refused('The antiderivative jumps between the bounds at some values of the unknowns, so its closed form isn’t shown.')
		if (jumps === 0) confirmed++
	}
	if (!confirmed) throw new Refused('The exact answer couldn’t be checked at any value of the unknowns, so it isn’t shown.')
	return exact
}

/** A bound as a function of the unknowns' values. */
function boundFunction(bound: Bound, names: readonly string[]): (values: readonly number[]) => number {
	if (bound.type === 'value' && typeof bound.value === 'number' && !Number.isFinite(bound.value)) {
		const value = bound.value
		return () => value
	}
	return compileReal(bound, names)
}

/**
 * @description A tree with each kept inner definite integral (a multiple integral's) worked out exactly
 * where that can be done and checked, inside out; one that can't stays, for quadrature.
 */
export function resolveKept(port: NerdamerPort, node: SymNode): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: resolveKept(port, node.operand) }
		case 'binary':
			return { ...node, left: resolveKept(port, node.left), right: resolveKept(port, node.right) }
		case 'call': {
			const args = node.args.map((arg) => resolveKept(port, arg))
			const call = { ...node, args }
			if (!isKeptIntegral(call) || holdsKeptIntegral(args[0])) return call
			const variable = (args[1] as { name: string }).name
			const names = namesOf([args[0], args[2], args[3]], variable)
			try {
				const exact = checkedExact(port, args[0], variable, args[2], args[3], names)
				return 'failure' in exact ? call : exact
			} catch (error) {
				if (error instanceof Refused) return call
				throw error
			}
		}
	}
}
