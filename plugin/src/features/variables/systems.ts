/*
	──────────────────────────────
	   Systems of bold equations
	──────────────────────────────
	Bold equations that each have two or more unknowns, solved together (`evaluate.ts` groups them): a
	linear system exactly, any other numerically. Each unknown gets one number, as a bold equation's does.

	→ KEY: linear means each equation's difference is a + Σ cⱼ·xⱼ, which is checked, not assumed: the
	  coefficients are read off at 0 and at each unit point, then the equations are worked out at another
	  point and must agree. They are worked out exactly there (as EXACTLY does, `0.1` is 1/10), so `$a + $b
	  = 0.3` and `$a - $b = 0.1` give 0.2 and 0.1, not a float's neighbours; the values are then plain
	  numbers, as every bold equation's are (Math Q5).
	→ NOTE: a linear system without a single solution (its equations dependent or contradicting) solves
	  nothing; a non-linear one gives the first solution Newton's method finds (`solve.ts` `solveSystem`).
*/

import { exactToNumber } from '../math/kinds/exact'
import { factor, solveFactored } from '../math/linear/elimination'
import { entryOf, fieldFor, inField, type Entry, type Field } from '../math/linear/field'
import { exact, isRich, type Scalar } from '../math/value'
import type { Node } from '../sheets/engine/parse'
import { isCellError } from '../sheets/model'
import type { Result } from './expression'
import { solveSystem } from './solve'

/** What solving a system gave: each unknown's number, an answer still being worked out, or why there is none. */
export type SystemOutcome =
	| { readonly kind: 'solved'; readonly values: readonly number[] }
	| { readonly kind: 'pending'; readonly result: Result }
	| { readonly kind: 'none'; readonly problem: string }

/**
 * Works out one tree with the unknowns at the given values, as the note does at the system's place.
 * @param node - an equation's difference (left minus right), or that inside EXACTLY
 */
export type EvaluateAt = (node: Node, values: ReadonlyMap<string, Scalar>) => Result

/**
 * @description The solution of n equations in n unknowns: exactly when they are linear, else numerically.
 * @param differences - each equation as its left side minus its right
 * @param names - the unknowns, without `$`, as many as equations
 * @param evaluateAt - works a tree out with the unknowns at given values
 * @returns each unknown's value, an answer the equations wait for, or why there is no solution
 */
export function solveBoldSystem(differences: readonly Node[], names: readonly string[], evaluateAt: EvaluateAt): SystemOutcome {
	const linear = linearSolution(differences, names, evaluateAt)
	if (linear.kind !== 'not linear') return linear

	let pending: Result | null = null
	let problem: string | null = null
	const values = solveSystem((x) => {
		if (pending) return null
		const point = new Map(names.map((name, k) => [name, x[k]] as const))
		const out: number[] = []
		for (const difference of differences) {
			const result = evaluateAt(difference, point)
			if ('error' in result) {
				if (result.job) pending = result
				problem ??= result.error
				return null
			}
			if (typeof result.value !== 'number') return null
			out.push(result.value)
		}
		return out
	}, names.length)
	if (pending) return { kind: 'pending', result: pending }
	if (values) return { kind: 'solved', values }
	return { kind: 'none', problem: problem ?? noSolution(names) }
}

/** The message for a system with no solution found. */
const noSolution = (names: readonly string[]): string => `No solution for ${names.map((name) => `$${name}`).join(' and ')}`

/** The linear system's single solution, `not linear` when the equations aren't linear (or can't be read so). */
function linearSolution(differences: readonly Node[], names: readonly string[], evaluateAt: EvaluateAt): SystemOutcome | { kind: 'not linear' } {
	const notLinear = { kind: 'not linear' as const }
	// Each equation worked out exactly at a point: its value as a matrix entry, or why it has none.
	const at = (point: readonly bigint[]): Entry[] | SystemOutcome | null => {
		const values = new Map(names.map((name, k) => [name, exact(point[k]) as Scalar] as const))
		const entries: Entry[] = []
		for (const difference of differences) {
			const result = evaluateAt({ type: 'call', name: 'EXACTLY', args: [difference], start: 0, end: 0 }, values)
			if ('error' in result) return result.job ? { kind: 'pending', result } : null
			const entry = entryOf(result.value as Scalar, 'SOLVE', 1)
			if (isCellError(entry) || (isRich(entry) && entry.kind === 'complex')) return null
			entries.push(entry)
		}
		return entries
	}

	const zero = names.map(() => 0n)
	const origin = at(zero)
	if (!Array.isArray(origin)) return origin ?? notLinear
	const columns: Entry[][] = []
	for (let j = 0; j < names.length; j++) {
		const unit = at(zero.map((_, k) => (k === j ? 1n : 0n)))
		if (!Array.isArray(unit)) return unit ?? notLinear
		columns.push(unit)
	}
	// Another point the coefficients must predict, or the equations aren't linear.
	const probe = names.map((_, k) => BigInt(k + 2))
	const atProbe = at(probe)
	if (!Array.isArray(atProbe)) return atProbe ?? notLinear

	const field = fieldFor([[origin], columns, [atProbe]]) as Field<unknown>
	const [originIn, probeIn] = [inField(field, [origin])[0], inField(field, [atProbe])[0]]
	const coefficients = inField(field, columns).map((column) => column.map((value, i) => field.sub(value, originIn[i])))
	for (let i = 0; i < differences.length; i++) {
		let predicted = originIn[i]
		for (let j = 0; j < names.length; j++) predicted = field.add(predicted, field.mul(coefficients[j][i], field.from(exact(probe[j]))))
		if (!agree(field, predicted, probeIn[i])) return notLinear
	}

	// Rows are equations, columns unknowns: A x = -origin.
	const matrix = differences.map((_, i) => names.map((_, j) => coefficients[j][i]))
	const factored = factor(field, matrix)
	if (factored.singular) return { kind: 'none', problem: noSolution(names) }
	const solution = solveFactored(
		field,
		factored,
		originIn.map((value) => [field.neg(value)])
	)
	return { kind: 'solved', values: solution.map(([value]) => plainNumber(field.scalar(value))) }
}

/** Whether two field values agree: exactly in exact arithmetic, to about 9 digits in floats. */
function agree(field: Field<unknown>, a: unknown, b: unknown): boolean {
	const x = plainNumber(field.scalar(a))
	const y = plainNumber(field.scalar(b))
	return Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))
}

/** A solution's value as the plain number a bold equation gives (Math Q5). */
function plainNumber(value: Scalar): number {
	if (typeof value === 'number') return value
	return isRich(value) && value.kind === 'exact' ? exactToNumber(value) : Number.NaN
}
