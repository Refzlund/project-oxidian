/*
	──────────────────────────────
	   Checking a step with numbers
	──────────────────────────────
	Every step a working shows must be a true equality: a wrong step is worse than none. Rules are written
	to be right, and this is the check that they are: both sides are worked out at the same sample points
	and must agree at every one.

	→ KEY: strict. A point where one side has a value and the other hasn't is a disagreement, so a step that
	  is true only on part of the line (`SQRT($x)^2` to `$x`) fails.
	→ KEY: a tree of only numbers, unknowns, + − × ÷ and whole powers (every polynomial and fraction the
	  rules write) is worked out EXACTLY, in fractions, at rational sample points: no tolerance, so an
	  off-by-one constant in a huge expansion is still a disagreement. Anything else (a function, a root) is
	  worked out in floats and must agree within 1E-9 of the larger value.
	→ NOTE: a step true everywhere except at isolated points (where a cancelled factor is 0) passes unless a
	  sample lands on such a point. The rules never write one unannounced: multiplying out refuses a tree it
	  would do that to (`terms.ts`), and cancelling says "where it isn't 0".
	→ KEY: a node this can't work out (a function it doesn't know, a complex constant) makes the check
	  `unknown`, and an unknown check counts as a failure: no step is shown that wasn't checked.
	→ NOTE: the points are fixed, not random, so a working is the same on every device and in every test
	  run. Each unknown gets its own values (shifted per name), so `$x` and `$y` never take the same value.
	→ KEY: calculus steps can't be worked out by plain evaluation, so:
	  - a derivative `D(f, $x)` inside a step is worked out numerically (Ridders' central difference,
	    `calculus/numeric-derivative.ts`), and a tree holding one must agree within 1E-7 rather than 1E-9;
	  - an antiderivative `∫(f, $x)` has no single value (it is only fixed up to a constant), so a step holding
	    one is checked by its slope: d/dx of each side must agree, `∫(f, $x)` counting as f (`sameSlope`).
	→ KEY: solving steps are equations, checked as equivalences rather than equalities (`proportional`):
	  each side's difference, multiplied together over the equations an `or` joins, must be a non-zero
	  constant times the step before's, so the two have the same roots.
*/

import { exactToNumber } from '../kinds/exact'
import { exact, isRich, type Exact } from '../value'
import type { SymNode } from '../symbolic/node'
import { numericDerivative } from '../calculus/numeric-derivative'
import { holds, isCall, statementNames } from './statements'
import { exactOf, isZero, plus, times, toPower } from './terms'

/** The values the first unknown takes at the sample points; the others shift along this list. */
const samples = [0.7316, 1.6181, -0.5773, 2.4142, -1.3027, 0.3183, 3.1291, -2.6893, 1.2599]

/** How many sample points both sides are worked out at. */
const pointCount = 6

/** The fewest points at which both sides must have a value for the check to count. */
const fewestDefined = 3

/** Functions the check knows, by their upper-case names; anything else can't be checked. */
const functions: Record<string, (args: number[]) => number> = {
	SQRT: ([x]) => Math.sqrt(x),
	EXP: ([x]) => Math.exp(x),
	LN: ([x]) => Math.log(x),
	LOG10: ([x]) => Math.log10(x),
	LOG: ([x, base = 10]) => Math.log(x) / Math.log(base),
	ABS: ([x]) => Math.abs(x),
	SIN: ([x]) => Math.sin(x),
	COS: ([x]) => Math.cos(x),
	TAN: ([x]) => Math.tan(x),
	ASIN: ([x]) => Math.asin(x),
	ACOS: ([x]) => Math.acos(x),
	ATAN: ([x]) => Math.atan(x),
	SINH: ([x]) => Math.sinh(x),
	COSH: ([x]) => Math.cosh(x),
	TANH: ([x]) => Math.tanh(x),
	SEC: ([x]) => 1 / Math.cos(x),
	CSC: ([x]) => 1 / Math.sin(x),
	COT: ([x]) => 1 / Math.tan(x)
}

/** The relative tolerance of a tree holding a numeric derivative, whose value is good to about 10 digits. */
const derivativeTolerance = 1e-7

/** The relative tolerance of any other tree worked out in floats. */
const floatTolerance = 1e-9

/** Raised when a tree holds something the check can't work out. */
class Uncheckable extends Error {}

/**
 * Raised when one sample point can't be used: a numeric derivative there is too uncertain (the function
 * changes too fast near it, `TAN` near π/2). That point doesn't count; the others still decide.
 */
class SkipPoint extends Error {}

/**
 * @description A tree's value at a point.
 * @param point - each unknown's value, by name without `$`
 * @returns the value (NaN or ±Infinity where the tree has none there)
 * @throws Uncheckable for a node the check can't work out
 */
function valueAt(node: SymNode, point: ReadonlyMap<string, number>): number {
	switch (node.type) {
		case 'value':
			return constantValue(node.value)
		case 'symbol': {
			const value = point.get(node.name)
			if (value === undefined) throw new Uncheckable(`No value for $${node.name}.`)
			return value
		}
		case 'unary':
			return -valueAt(node.operand, point)
		case 'binary': {
			const left = valueAt(node.left, point)
			const right = valueAt(node.right, point)
			switch (node.op) {
				case '+':
					return left + right
				case '-':
					return left - right
				case '*':
					return left * right
				case '/':
					return left / right
				case '^':
					// A negative base to a fractional power is NaN here, as in JavaScript: such a point isn't used.
					return left ** right
			}
			break
		}
		case 'call': {
			if (node.name === statementNames.derivative) return derivativeAt(node, point)
			if (node.name === statementNames.integral) throw new Uncheckable('An antiderivative has no single value.')
			const implementation = functions[node.name]
			if (!implementation) throw new Uncheckable(`${node.name} can't be checked.`)
			return implementation(node.args.map((arg) => valueAt(arg, point)))
		}
	}
	throw new Uncheckable('Unknown node.')
}

/** A point with one unknown's value changed. */
const moved = (point: ReadonlyMap<string, number>, name: string, value: number): Map<string, number> => new Map(point).set(name, value)

/**
 * @description `D(f, $x)` at a point, worked out numerically.
 * @returns the derivative, or NaN where f has no value near the point
 * @throws Uncheckable when the variable has no value at the point, or the numeric derivative is too
 *   uncertain to check anything with (its estimated error past 1E-8 of its size)
 */
function derivativeAt(node: Extract<SymNode, { type: 'call' }>, point: ReadonlyMap<string, number>): number {
	const [inner, variable] = node.args
	const at = variable?.type === 'symbol' ? point.get(variable.name) : undefined
	if (!inner || variable?.type !== 'symbol' || at === undefined) throw new Uncheckable('A derivative without its variable.')
	const found = numericDerivative((t) => valueAt(inner, moved(point, variable.name, t)), at)
	if (!Number.isFinite(found.value)) return Number.NaN
	if (!(found.error <= 1e-8 * Math.max(1, Math.abs(found.value)))) throw new SkipPoint()
	return found.value
}

/** A constant's value: a number or an exact fraction. */
function constantValue(value: unknown): number {
	if (typeof value === 'number') return value
	if (isRich(value) && value.kind === 'exact') return exactToNumber(value)
	throw new Uncheckable('A constant that is not a real number.')
}

/** The unknowns in a tree, by name, sorted. */
export function unknownsOf(...nodes: SymNode[]): string[] {
	const names = new Set<string>()
	const visit = (node: SymNode) => {
		if (node.type === 'symbol') names.add(node.name)
		else if (node.type === 'unary') visit(node.operand)
		else if (node.type === 'binary') {
			visit(node.left)
			visit(node.right)
		} else if (node.type === 'call') node.args.forEach(visit)
	}
	nodes.forEach(visit)
	return [...names].sort()
}

/** A sample as an exact fraction of 10,000ths. */
const sampleAt = (value: number): Exact => exact(BigInt(Math.round(value * 10_000)), 10_000n)

/** The sample points for a set of unknowns, as exact fractions: each unknown starts at its own place in `samples`. */
function samplePoints(names: readonly string[]): Map<string, Exact>[] {
	return Array.from(
		{ length: pointCount },
		(_, point) => new Map(names.map((name, index) => [name, sampleAt(samples[(point + 2 * index) % samples.length] + 0.1 * index)]))
	)
}

/** The highest whole power worked out exactly; a higher one is worked out in floats. */
const largestExactPower = 200

/**
 * @description A tree's exact value at a rational point.
 * @returns the value, or undefined where the tree has none (a division by 0, 0 to a power that isn't positive)
 * @throws Uncheckable for anything that isn't a whole-power rational expression (a function, a root, a float)
 */
function exactValueAt(node: SymNode, point: ReadonlyMap<string, Exact>): Exact | undefined {
	switch (node.type) {
		case 'value': {
			const value = exactOf(node.value)
			if (!value) throw new Uncheckable('Not an exact constant.')
			return value
		}
		case 'symbol': {
			const value = point.get(node.name)
			if (!value) throw new Uncheckable(`No value for $${node.name}.`)
			return value
		}
		case 'unary': {
			const value = exactValueAt(node.operand, point)
			return value && exact(-value.num, value.den)
		}
		case 'call':
			throw new Uncheckable('A function.')
		case 'binary': {
			if (node.op === '^') {
				const exponent = node.right.type === 'value' ? exactOf(node.right.value) : null
				const limit = BigInt(largestExactPower)
				if (!exponent || exponent.den !== 1n || exponent.num > limit || exponent.num < -limit) throw new Uncheckable('Not a whole power.')
				const base = exactValueAt(node.left, point)
				if (!base) return undefined
				const n = Number(exponent.num)
				// 0^0 and 0 to a negative power have no value, as in note maths.
				return isZero(base) && n <= 0 ? undefined : toPower(base, n)
			}
			const left = exactValueAt(node.left, point)
			const right = exactValueAt(node.right, point)
			if (!left || !right) return undefined
			switch (node.op) {
				case '+':
					return plus(left, right)
				case '-':
					return plus(left, exact(-right.num, right.den))
				case '*':
					return times(left, right)
				case '/':
					return isZero(right) ? undefined : times(left, exact(right.den, right.num))
			}
		}
	}
}

/** Both trees compared exactly at the points; null when either isn't a whole-power rational expression. */
function exactVerdict(a: SymNode, b: SymNode, points: readonly Map<string, Exact>[]): Verdict | null {
	let defined = 0
	try {
		for (const point of points) {
			const left = exactValueAt(a, point)
			const right = exactValueAt(b, point)
			if ((left === undefined) !== (right === undefined)) return 'different'
			if (left === undefined || right === undefined) continue
			if (left.num !== right.num || left.den !== right.den) return 'different'
			defined++
		}
	} catch (error) {
		if (error instanceof Uncheckable) return null
		throw error
	}
	return defined >= fewestDefined ? 'equal' : 'unknown'
}

/**
 * Whether two values count as the same: within `tolerance` of the larger (relative past 1). An infinity
 * agrees only with the same infinity, and NaN with nothing (as `calculus/checks.ts` `agree`): measured the
 * plain way, ∞ would agree with every number.
 */
function agree(a: number, b: number, tolerance = floatTolerance): boolean {
	if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b
	return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b))
}

/**
 * What comparing two values at one point says: both have one and they agree (`same`), they don't
 * (`different`), or neither has one there (`none`, the point doesn't count). One with a value and the other
 * without, or ∞ against -∞, is `different`.
 */
function compared(a: number, b: number, tolerance: number): 'same' | 'different' | 'none' {
	if (Number.isFinite(a) !== Number.isFinite(b)) return 'different'
	if (Number.isFinite(a)) return agree(a, b, tolerance) ? 'same' : 'different'
	return Number.isNaN(a) || Number.isNaN(b) ? (Number.isNaN(a) && Number.isNaN(b) ? 'none' : 'different') : a === b ? 'none' : 'different'
}

/** What checking two trees with numbers found. */
export type Verdict = 'equal' | 'different' | 'unknown'

/**
 * @description Whether two trees are equal as functions of their unknowns, checked at fixed sample points.
 * @returns `equal` when they agree at every point and both have a value at enough of them; `different`
 *   when they disagree anywhere (one with a value and the other without counts); `unknown` when either
 *   holds something this can't work out, or too few points give both a value
 * @example sameValue(readTree('($x + 1)^2'), readTree('$x^2 + 2 $x + 1')) // 'equal'
 */
export function sameValue(a: SymNode, b: SymNode, onlyWhereFirst = false): Verdict {
	const points = samplePoints(unknownsOf(a, b))
	const exactly = onlyWhereFirst ? null : exactVerdict(a, b, points)
	if (exactly) return exactly
	const tolerance = holds(a, statementNames.derivative) || holds(b, statementNames.derivative) ? derivativeTolerance : floatTolerance
	return compareAt(points, tolerance, (point) => [valueAt(a, point), valueAt(b, point)], onlyWhereFirst)
}

/**
 * Two sides compared at each sample point (as floats).
 * @param sides - both sides' values at a point
 */
function compareAt(
	points: readonly Map<string, Exact>[],
	tolerance: number,
	sides: (point: Map<string, number>) => [number, number],
	onlyWhereFirst = false
): Verdict {
	let defined = 0
	try {
		for (const exactPoint of points) {
			const point = new Map([...exactPoint].map(([name, value]) => [name, exactToNumber(value)]))
			let left: number
			let right: number
			try {
				;[left, right] = sides(point)
			} catch (error) {
				if (error instanceof SkipPoint) continue
				throw error
			}
			if (onlyWhereFirst && !Number.isFinite(left)) continue
			const verdict = compared(left, right, tolerance)
			if (verdict === 'different') return 'different'
			if (verdict === 'same') defined++
		}
	} catch (error) {
		if (error instanceof Uncheckable) return 'unknown'
		throw error
	}
	return defined >= fewestDefined ? 'equal' : 'unknown'
}

/*
	──────────────────────────────
	    Antiderivatives: by slope
	──────────────────────────────
*/

/**
 * @description The slope d/dx of a tree at a point, where an antiderivative `∫(f, $x)` has slope f.
 * @throws Uncheckable for a tree whose slope this can't work out: an antiderivative only stands in a
 *   sum, times or divided by something that doesn't change with the variable
 */
function slopeAt(node: SymNode, variable: string, point: ReadonlyMap<string, number>): number {
	if (!holds(node, statementNames.integral)) {
		const at = point.get(variable)
		if (at === undefined) throw new Uncheckable('No value for the variable.')
		const found = numericDerivative((t) => valueAt(node, moved(point, variable, t)), at)
		if (!Number.isFinite(found.value)) return Number.NaN
		if (!(found.error <= 1e-8 * Math.max(1, Math.abs(found.value)))) throw new SkipPoint()
		return found.value
	}
	const fixed = (part: SymNode) => !holds(part, statementNames.integral) && !unknownsOf(part).includes(variable)
	switch (node.type) {
		case 'unary':
			return -slopeAt(node.operand, variable, point)
		case 'binary':
			if (node.op === '+') return slopeAt(node.left, variable, point) + slopeAt(node.right, variable, point)
			if (node.op === '-') return slopeAt(node.left, variable, point) - slopeAt(node.right, variable, point)
			if (node.op === '*' && fixed(node.left)) return valueAt(node.left, point) * slopeAt(node.right, variable, point)
			if (node.op === '*' && fixed(node.right)) return slopeAt(node.left, variable, point) * valueAt(node.right, point)
			if (node.op === '/' && fixed(node.right)) return slopeAt(node.left, variable, point) / valueAt(node.right, point)
			break
		case 'call':
			if (isCall(node, statementNames.integral) && node.args[1]?.type === 'symbol' && node.args[1].name === variable) return valueAt(node.args[0], point)
			break
	}
	throw new Uncheckable('An antiderivative where its slope can’t be read.')
}

/**
 * @description Whether two trees have the same slope d/dx everywhere checked: equal up to a constant, which
 * is all two antiderivatives can be.
 * @returns as `sameValue`, within the numeric derivative's tolerance
 */
export function sameSlope(a: SymNode, b: SymNode, variable: string): Verdict {
	const points = samplePoints(unknownsOf(a, b, { type: 'symbol', name: variable }))
	return compareAt(points, derivativeTolerance, (point) => [slopeAt(a, variable, point), slopeAt(b, variable, point)])
}

/*
	──────────────────────────────
	   Equations: the same roots
	──────────────────────────────
*/

/**
 * @description Whether `a` is a non-zero constant times `b` (`a = c·b`, c the same at every point): so the
 * two have the same zeros, where both have values. Worked out exactly where both are whole-power rational
 * expressions, else in floats (within 1E-9).
 * @returns `equal` when the ratio is one non-zero constant at enough points, `different` when it changes
 *   (or one is 0 where the other isn't, or has a value where the other hasn't), else `unknown`
 * @example proportional(readTree('2 $x - 4'), readTree('$x - 2')) // 'equal' (c = 2)
 */
export function proportional(a: SymNode, b: SymNode): Verdict {
	const points = samplePoints(unknownsOf(a, b))
	try {
		const ratios: Exact[] = []
		for (const point of points) {
			const left = exactValueAt(a, point)
			const right = exactValueAt(b, point)
			if ((left === undefined) !== (right === undefined)) return 'different'
			if (!left || !right) continue
			if (!isZero(right)) ratios.push(times(left, exact(right.den, right.num)))
		}
		if (ratios.length < fewestDefined) return 'unknown'
		// A ratio of 0 is constant too, but `a` is then 0 wherever `b` isn't: not the same zeros.
		if (isZero(ratios[0])) return 'different'
		return ratios.every((ratio) => ratio.num === ratios[0].num && ratio.den === ratios[0].den) ? 'equal' : 'different'
	} catch (error) {
		if (!(error instanceof Uncheckable)) throw error
	}
	try {
		const ratios: number[] = []
		for (const exactPoint of points) {
			const point = new Map([...exactPoint].map(([name, value]) => [name, exactToNumber(value)]))
			const left = valueAt(a, point)
			const right = valueAt(b, point)
			if (Number.isFinite(left) !== Number.isFinite(right)) return 'different'
			if (!Number.isFinite(left)) continue
			if (right !== 0) ratios.push(left / right)
		}
		if (ratios.length < fewestDefined) return 'unknown'
		if (agree(ratios[0], 0)) return 'different'
		return ratios.every((ratio) => agree(ratio, ratios[0])) ? 'equal' : 'different'
	} catch (error) {
		if (error instanceof Uncheckable) return 'unknown'
		throw error
	}
}

/**
 * @description Whether a tree is 0 (or has no value) where one unknown takes an exact value, worked out
 * exactly: a denominator a solving step multiplied by is 0 at a root it brought in.
 * @returns false as well for a tree that can't be worked out exactly (a function), or holds other unknowns
 */
export function vanishesAt(node: SymNode, name: string, value: Exact): boolean {
	if (unknownsOf(node).some((other) => other !== name)) return false
	try {
		const found = exactValueAt(node, new Map([[name, value]]))
		return found === undefined || isZero(found)
	} catch (error) {
		if (error instanceof Uncheckable) return false
		throw error
	}
}

/**
 * @description Whether a tree has no value where one unknown takes an exact value, worked out exactly: a
 * denominator in it is 0 there.
 * @returns false as well for a tree that can't be worked out exactly (a function), or holds other unknowns
 */
export function hasNoValueAt(node: SymNode, name: string, value: Exact): boolean {
	if (unknownsOf(node).some((other) => other !== name)) return false
	try {
		return exactValueAt(node, new Map([[name, value]])) === undefined
	} catch (error) {
		if (error instanceof Uncheckable) return false
		throw error
	}
}

/**
 * @description The constant `a / b` when it is one, worked out exactly: the factor between an integrand's
 * rest and the derivative of what is substituted.
 * @returns the ratio, or null when it changes from point to point, either side isn't a whole-power rational
 *   expression, or too few points give both a non-zero value
 */
export function exactRatio(a: SymNode, b: SymNode): Exact | null {
	const ratios: Exact[] = []
	try {
		for (const point of samplePoints(unknownsOf(a, b))) {
			const top = exactValueAt(a, point)
			const bottom = exactValueAt(b, point)
			if (!top || !bottom || isZero(bottom)) continue
			ratios.push(times(top, exact(bottom.den, bottom.num)))
		}
	} catch (error) {
		if (error instanceof Uncheckable) return null
		throw error
	}
	if (ratios.length < fewestDefined) return null
	return ratios.every((ratio) => ratio.num === ratios[0].num && ratio.den === ratios[0].den) ? ratios[0] : null
}
