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
*/

import { exactToNumber } from '../kinds/exact'
import { exact, isRich, type Exact } from '../value'
import type { SymNode } from '../symbolic/node'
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
	TANH: ([x]) => Math.tanh(x)
}

/** Raised when a tree holds something the check can't work out. */
class Uncheckable extends Error {}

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
			const implementation = functions[node.name]
			if (!implementation) throw new Uncheckable(`${node.name} can't be checked.`)
			return implementation(node.args.map((arg) => valueAt(arg, point)))
		}
	}
	throw new Uncheckable('Unknown node.')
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

/** Whether two values count as the same: both non-finite, or within 1E-9 of the larger. */
function agree(a: number, b: number): boolean {
	return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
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
export function sameValue(a: SymNode, b: SymNode): Verdict {
	const points = samplePoints(unknownsOf(a, b))
	const exactly = exactVerdict(a, b, points)
	if (exactly) return exactly
	let defined = 0
	try {
		for (const exactPoint of points) {
			const point = new Map([...exactPoint].map(([name, value]) => [name, exactToNumber(value)]))
			const left = valueAt(a, point)
			const right = valueAt(b, point)
			const leftDefined = Number.isFinite(left)
			if (leftDefined !== Number.isFinite(right)) return 'different'
			if (!leftDefined) continue
			if (!agree(left, right)) return 'different'
			defined++
		}
	} catch (error) {
		if (error instanceof Uncheckable) return 'unknown'
		throw error
	}
	return defined >= fewestDefined ? 'equal' : 'unknown'
}
