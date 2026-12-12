/*
	──────────────────────────────
	        Steps for SOLVE
	──────────────────────────────
	SOLVE's working for an equation in one unknown, and for a system of linear equations.

	One unknown:
	1. a fraction's denominators cleared: both sides multiplied by them, "where it isn't 0";
	2. both sides multiplied out;
	3. degree 1: the unknown's terms moved left and the rest right, then both sides divided by its factor;
	4. degree 2 and up: everything moved left, then factored, and each factor set to 0 ("a product is 0
	   where one of its factors is") and solved; a quadratic that doesn't factor over the fractions by the
	   quadratic formula (real roots only);
	5. a root where a cleared denominator is 0 dropped, by a step that says so;
	6. the roots written as SOLVE writes them.

	A system: each equation written as its unknowns' terms = a number, the unknowns eliminated one by one
	(an equation less a multiple of another), then solved from the last equation up, putting in each value
	found.

	→ KEY: no root is added or lost silently. Each step is checked to have exactly the roots of the step
	  before (`working.ts` `equivalent`): the product of its equations' differences must be a non-zero
	  constant times the step before's. Multiplying by a denominator is the one step that may add roots; it
	  names the denominator, and the roots where it is 0 are dropped by a step checked to drop only those. A
	  system's steps are checked exactly to have the same solutions (`linear-systems.ts`).
	→ NOTE: no steps for: another unknown in the equation, complex roots, a polynomial that doesn't factor
	  into linear factors (past degree 2), inequalities, or a system that isn't linear or square with one
	  solution.
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { exact, isRich, type Exact, type Scalar } from '../value'
import { newSteps } from './expand'
import { factorization, productNode } from './factor'
import { linearRow } from './linear-systems'
import { unknownsOf, vanishesAt } from './numeric'
import { all, either, equation, equationsOf } from './statements'
import {
	combined,
	constantNode,
	isNegative,
	isOne,
	isZero,
	keyOf,
	negative,
	plus,
	reciprocal,
	sumNode,
	termNode,
	termsOf,
	times,
	zero,
	type Term
} from './terms'
import type { Steps } from './working'

const zeroNode: SymNode = { type: 'value', value: 0 }

/** A tree multiplied out and collected, in order, or null when it can't be. */
function expanded(node: SymNode, terms: Term[] | null = termsOf(node)): SymNode | null {
	const collected = terms && combined(terms)
	return collected ? arrange(sumNode(collected)) : null
}

/** An answer's item as a tree: a number, an exact fraction, an expression; null for anything else (a complex root). */
function itemTree(item: Scalar): SymNode | null {
	if (typeof item === 'number') return Number.isFinite(item) ? { type: 'value', value: item } : null
	if (isRich(item) && item.kind === 'exact') return { type: 'value', value: item }
	if (isRich(item) && item.kind === 'expression') return item.node
	return null
}

/** The roots statement `$x = r₁ or $x = r₂ …`. */
const rootsOf = (name: string, roots: readonly SymNode[]): SymNode => either(roots.map((root) => equation({ type: 'symbol', name }, root)))

/*
	──────────────────────────────
	          One unknown
	──────────────────────────────
*/

/** The denominators of terms: each part with a negative power, raised to its largest such power. */
function denominatorParts(terms: readonly Term[]): Term['powers'] {
	const parts = new Map<string, Term['powers'][number]>()
	for (const term of terms) {
		for (const power of term.powers) {
			if (power.exponent >= 0) continue
			const known = parts.get(power.key)
			parts.set(power.key, { ...power, exponent: Math.max(known?.exponent ?? 0, -power.exponent) })
		}
	}
	return [...parts.values()]
}

/** The parts multiplied together as a tree. */
function partsNode(parts: Term['powers']): SymNode {
	const factors = parts.map(
		({ base, exponent }): SymNode => (exponent === 1 ? base : { type: 'binary', op: '^', left: base, right: { type: 'value', value: exponent } })
	)
	return factors.reduce((left, right) => ({ type: 'binary', op: '*', left, right }))
}

/**
 * A side multiplied by the denominators and multiplied out: each term's denominator parts cancel against
 * them (as the step says, where they aren't 0), and what is left is multiplied out.
 */
function clearedSide(side: SymNode, parts: Term['powers']): SymNode | null {
	const terms = termsOf(side)
	if (!terms) return null
	const multiplied = terms.map((term) => {
		const powers = new Map(term.powers.map((power) => [power.key, power]))
		for (const part of parts) {
			const known = powers.get(part.key)
			powers.set(part.key, { ...part, exponent: (known?.exponent ?? 0) + part.exponent })
		}
		return { coefficient: term.coefficient, powers: [...powers.values()].filter((power) => power.exponent !== 0) }
	})
	if (multiplied.some((term) => term.powers.some((power) => power.exponent < 0))) return null
	return expanded(sumNode(multiplied))
}

/** A polynomial's coefficients in one unknown (constant first), or null when the terms aren't one. */
function coefficientsIn(terms: readonly Term[], name: string): Exact[] | null {
	const coefficients: Exact[] = [zero]
	for (const term of terms) {
		if (term.powers.length > 1) return null
		const [power] = term.powers
		if (power && (power.base.type !== 'symbol' || power.base.name !== name || power.exponent < 0)) return null
		const k = power?.exponent ?? 0
		while (coefficients.length <= k) coefficients.push(zero)
		coefficients[k] = plus(coefficients[k], term.coefficient)
	}
	while (coefficients.length > 1 && isZero(coefficients[coefficients.length - 1])) coefficients.pop()
	return coefficients
}

/** The exact square root of a non-negative fraction, or null. */
function rationalRoot(value: Exact): Exact | null {
	if (isNegative(value)) return null
	const root = (n: bigint): bigint | null => {
		let x = BigInt(Math.floor(Math.sqrt(Number(n))))
		while (x * x > n) x--
		while ((x + 1n) * (x + 1n) <= n) x++
		return x * x === n ? x : null
	}
	const num = root(value.num)
	const den = root(value.den)
	return num !== null && den !== null ? exact(num, den) : null
}

/**
 * The factoring route for a polynomial = 0: factored, each distinct factor set to 0 (with how often it
 * comes), then each solved. Adds its steps; returns the exact roots, or null when a factor isn't linear.
 */
function byFactoring(steps: Steps, polynomial: SymNode, name: string): Exact[] | null {
	const product = factorization(newSteps(polynomial))?.product
	if (!product || product.brackets.length === 0) return null
	const distinct: { bracket: Term[]; count: number }[] = []
	// A power of the unknown in front (`$x^2 ($x - 1)`) is the factor $x, as often as its exponent.
	for (const power of product.front.powers) {
		if (power.base.type !== 'symbol' || power.base.name !== name || power.exponent < 1) return null
		distinct.push({ bracket: [{ coefficient: exact(1n), powers: [{ ...power, exponent: 1 }] }], count: power.exponent })
	}
	for (const bracket of product.brackets) {
		const known = distinct.find((one) => keyOf(sumNode(one.bracket)) === keyOf(sumNode(bracket)))
		if (known) known.count++
		else distinct.push({ bracket, count: 1 })
	}
	const roots: Exact[] = []
	for (const { bracket } of distinct) {
		const coefficients = coefficientsIn(bracket, name)
		if (!coefficients || coefficients.length !== 2) return null
		roots.push(times(negative(coefficients[0]), reciprocal(coefficients[1])))
	}
	steps.add(['Factor the left side'], equation(productNode(product), zeroNode), { kind: 'equivalent' })
	steps.add(['A product is 0 where one of its factors is'], either(distinct.map(({ bracket }) => equation(sumNode(bracket), zeroNode))), {
		kind: 'equivalent',
		powers: distinct.map(({ count }) => count)
	})
	steps.add(['Solve each'], rootsOf(name, roots.map(constantNode)), { kind: 'equivalent' })
	return roots
}

/**
 * @description SOLVE's working for one equation in one unknown (see the header).
 * @param answer - SOLVE's answer (its list of roots), which the working ends at
 * @returns the steps, or null when the rules don't reach it
 */
export function solveSteps(left: SymNode, right: SymNode, name: string, answer: unknown): Steps | null {
	if (!isRich(answer) || answer.kind !== 'solutions') return null
	const finalRoots = answer.items.map(itemTree)
	if (finalRoots.some((root) => root === null)) return null
	if (unknownsOf(left, right).some((other) => other !== name)) return null

	const steps = newSteps(equation(left, right))
	const difference: SymNode = { type: 'binary', op: '-', left, right }
	const first = termsOf(difference)
	if (!first) return null

	// 1. Denominators cleared.
	const parts = denominatorParts(first)
	const multiplier = parts.length > 0 ? partsNode(parts) : null
	let sides = { left, right }
	if (multiplier) {
		const cleared = { left: clearedSide(left, parts), right: clearedSide(right, parts) }
		if (!cleared.left || !cleared.right) return null
		steps.add(['Multiply both sides by ', multiplier, ', where it isn’t 0'], equation(cleared.left, cleared.right), { kind: 'equivalent', multiplier })
		sides = { left: cleared.left, right: cleared.right }
	}

	// 2. Both sides multiplied out.
	const leftOut = expanded(sides.left)
	const rightOut = expanded(sides.right)
	if (!leftOut || !rightOut) return null
	steps.add(['Multiply out both sides'], equation(leftOut, rightOut), { kind: 'equivalent' })

	const terms = combined(termsOf({ type: 'binary', op: '-', left: leftOut, right: rightOut }) ?? [])
	const coefficients = terms && coefficientsIn(terms, name)
	if (!coefficients || coefficients.length < 2) return null
	const degree = coefficients.length - 1

	let roots: Exact[] | null
	if (degree === 1) {
		const [c, a] = coefficients
		const x: SymNode = { type: 'symbol', name }
		steps.add(
			['Move the terms with ', x, ' to the left and the rest to the right'],
			equation(termNode({ coefficient: a, powers: [{ base: x, key: keyOf(x), exponent: 1 }] }), constantNode(negative(c))),
			{ kind: 'equivalent' }
		)
		const root = times(negative(c), reciprocal(a))
		// Dividing by 1/k reads better as multiplying by k.
		const unitFraction = a.num === 1n && a.den > 1n
		if (!isOne(a)) {
			steps.add(
				unitFraction ? ['Multiply both sides by ', constantNode(exact(a.den))] : ['Divide both sides by ', constantNode(a)],
				rootsOf(name, [constantNode(root)]),
				{
					kind: 'equivalent'
				}
			)
		}
		roots = [root]
	} else {
		const polynomial = arrange(sumNode(terms))
		steps.add(['Move everything to the left'], equation(polynomial, zeroNode), { kind: 'equivalent' })
		roots = byFactoring(steps, polynomial, name)
		if (!roots) {
			if (degree !== 2) return null
			if (!byFormula(steps, coefficients, name)) return null
		}
	}

	// 5. Roots a cleared denominator is 0 at.
	if (multiplier) {
		if (!roots) return null
		const excluded = roots.filter((root) => vanishesAt(multiplier, name, root))
		if (excluded.length > 0) {
			const rule: (string | SymNode)[] = []
			excluded.forEach((root, index) => {
				if (index > 0) rule.push(' and ')
				rule.push({ type: 'symbol', name }, ' = ', constantNode(root))
			})
			rule.push(excluded.length > 1 ? ' make' : ' makes', ' a denominator 0, so ', excluded.length > 1 ? 'they are' : 'it is', ' no solution')
			const kept = roots.filter((root) => !excluded.includes(root))
			steps.add(rule, rootsOf(name, kept.map(constantNode)), { kind: 'excludes' })
		}
	}

	steps.add(['Write the roots as SOLVE gives them'], rootsOf(name, finalRoots as SymNode[]), { kind: 'equivalent' })
	return steps
}

/** The quadratic formula for real roots, with the numbers put in; false when the roots aren't real. */
function byFormula(steps: Steps, [c, b, a]: readonly Exact[], name: string): boolean {
	const discriminant = plus(times(b, b), negative(times(exact(4n), times(a, c))))
	if (isNegative(discriminant)) return false
	const exactRoot = rationalRoot(discriminant)
	const root: SymNode = exactRoot ? constantNode(exactRoot) : { type: 'call', name: 'SQRT', args: [constantNode(discriminant)] }
	const twiceA = constantNode(times(exact(2n), a))
	const minusB = constantNode(negative(b))
	const branch = (op: '+' | '-'): SymNode => ({ type: 'binary', op: '/', left: { type: 'binary', op, left: minusB, right: root }, right: twiceA })
	const x: SymNode = { type: 'symbol', name }
	steps.add(
		['Quadratic formula, ', x, ' = (-b ± √(b² - 4ac)) / 2a, with a = ', constantNode(a), ', b = ', constantNode(b), ', c = ', constantNode(c)],
		rootsOf(name, isZero(discriminant) ? [branch('+')] : [branch('-'), branch('+')]),
		{ kind: 'equivalent', powers: isZero(discriminant) ? [2] : undefined }
	)
	return true
}

/*
	──────────────────────────────
	       A system of equations
	──────────────────────────────
*/

/** A row `[a₁, …, aₙ, c]` written as the equation a₁x₁ + … + aₙxₙ = c. */
function rowEquation(row: readonly Exact[], names: readonly string[]): SymNode {
	const terms: Term[] = []
	names.forEach((name, index) => {
		if (isZero(row[index])) return
		const x: SymNode = { type: 'symbol', name }
		terms.push({ coefficient: row[index], powers: [{ base: x, key: keyOf(x), exponent: 1 }] })
	})
	return equation(sumNode(terms), constantNode(row[names.length]))
}

/** The rows as a system statement. */
const systemOf = (rows: readonly Exact[][], names: readonly string[]): SymNode => all(rows.map((row) => rowEquation(row, names)))

/** `row − factor × other`, element by element. */
const lessTimes = (row: readonly Exact[], factor: Exact, other: readonly Exact[]): Exact[] =>
	row.map((value, k) => plus(value, negative(times(factor, other[k]))))

/**
 * @description SOLVE's working for a system of linear equations with one solution, by elimination.
 * @param answer - SOLVE's answer: one row of the unknowns' values
 * @returns the steps, or null when the system isn't linear, square, or solved by one set of values
 */
export function systemSteps(pairs: readonly [SymNode, SymNode][], names: readonly string[], answer: unknown): Steps | null {
	if (!Array.isArray(answer) || answer.length !== 1 || !Array.isArray(answer[0]) || answer[0].length !== names.length) return null
	const finalValues = (answer[0] as Scalar[]).map(itemTree)
	if (finalValues.some((value) => value === null)) return null
	if (pairs.length !== names.length) return null
	const equations = pairs.map(([left, right]) => ({ left, right }))
	const rows = equations.map((one) => linearRow(one, names))
	if (rows.some((row) => !row)) return null
	const matrix = rows as Exact[][]

	const check = { kind: 'system', names } as const
	const steps = newSteps(all(pairs.map(([left, right]) => equation(left, right))))
	steps.add([`Write each equation as its unknowns' terms = a number`], systemOf(matrix, names), check)

	const n = names.length
	for (let column = 0; column < n; column++) {
		const pivot = matrix.findIndex((row, index) => index >= column && !isZero(row[column]))
		if (pivot < 0) return null
		if (pivot !== column) {
			;[matrix[column], matrix[pivot]] = [matrix[pivot], matrix[column]]
			steps.add([`Swap equations ${column + 1} and ${pivot + 1}`], systemOf(matrix, names), check)
		}
		for (let row = column + 1; row < n; row++) {
			if (isZero(matrix[row][column])) continue
			const factor = times(matrix[row][column], reciprocal(matrix[column][column]))
			matrix[row] = lessTimes(matrix[row], factor, matrix[column])
			const size = isNegative(factor) ? negative(factor) : factor
			const verb = isNegative(factor) ? 'Add ' : 'Subtract '
			const times_ = isOne(size) ? [`equation ${column + 1}`] : [constantNode(size), ` times equation ${column + 1}`]
			steps.add([verb, ...times_, isNegative(factor) ? ` to equation ${row + 1}` : ` from equation ${row + 1}`], systemOf(matrix, names), check)
		}
	}

	// From the last equation up: put in the values found, then divide by the unknown's factor.
	for (let row = n - 1; row >= 0; row--) {
		const known = matrix[row].slice(row + 1, n).some((value) => !isZero(value))
		if (known) {
			let next = [...matrix[row]]
			for (let k = row + 1; k < n; k++) next = lessTimes(next, next[k], matrix[k])
			matrix[row] = next
			steps.add([`Put the values found into equation ${row + 1}`], systemOf(matrix, names), check)
		}
		if (!isOne(matrix[row][row])) {
			matrix[row] = matrix[row].map((value) => times(value, reciprocal(matrix[row][row])))
			steps.add([`Divide equation ${row + 1} by its factor of `, { type: 'symbol', name: names[row] }], systemOf(matrix, names), check)
		}
	}

	steps.add(['Write the values as SOLVE gives them'], all(names.map((name, index) => equation({ type: 'symbol', name }, finalValues[index] as SymNode))), check)
	return equationsOf(steps.current) ? steps : null
}
