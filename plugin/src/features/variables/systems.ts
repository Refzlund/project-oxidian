/*
	──────────────────────────────
	   Systems of bold equations
	──────────────────────────────
	Bold equations that each have two or more unknowns, solved together (`evaluate.ts` groups them): a
	linear system exactly, any other numerically. Each unknown gets one number, as a bold equation's does.

	→ KEY: linear means each equation's difference is a + Σ cⱼ·xⱼ, which is checked, not assumed
	  (`math/linear/probed-system.ts`, which SOLVE's list unknowns share). The equations are worked out
	  exactly (as EXACTLY does, `0.1` is 1/10), so `$a + $b = 0.3` and `$a - $b = 0.1` give 0.2 and 0.1,
	  not a float's neighbours; the values are then plain numbers, as every bold equation's are (Math Q5).
	→ NOTE: a linear system without a single solution (its equations dependent or contradicting) solves
	  nothing; a non-linear one gives the first solution Newton's method finds that floats can place (`solve.ts`
	  `solveSystem`). Each message says only what is known: none, none single, none found, or one not placed.
*/

import { exactToNumber } from '../math/kinds/exact'
import { entryOf, type Entry } from '../math/linear/field'
import { probedLinearSolution } from '../math/linear/probed-system'
import { isRich, type Scalar } from '../math/value'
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
	if (values === 'unplaced') return { kind: 'none', problem: `Can't place the solution for ${listed(names)} precisely: the equations only touch there` }
	if (values) return { kind: 'solved', values }
	// Newton's method not finding one doesn't prove there is none, so this says only what was found.
	return { kind: 'none', problem: problem ?? `No solution found for ${listed(names)}` }
}

/** The unknowns as a message names them: `$a and $b`, `$a, $b and $c`. */
const listed = (names: readonly string[]): string => {
	const named = names.map((name) => `$${name}`)
	return named.length < 2 ? named.join('') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
}

/** The linear system's single solution, `not linear` when the equations aren't linear (or can't be read so). */
function linearSolution(differences: readonly Node[], names: readonly string[], evaluateAt: EvaluateAt): SystemOutcome | { kind: 'not linear' } {
	const outcome = probedLinearSolution<Result>(names.length, (point) => {
		const values = new Map(names.map((name, k) => [name, point[k]] as const))
		const entries: Entry[] = []
		for (const difference of differences) {
			const result = evaluateAt({ type: 'call', name: 'EXACTLY', args: [difference], start: 0, end: 0 }, values)
			if ('error' in result) return result.job ? { stop: result } : null
			// A complex value is no bold equation's answer (Math Q5), so the system is left to Newton's method.
			const entry = entryOf(result.value as Scalar, 'SOLVE', 1)
			if (isCellError(entry) || (isRich(entry) && entry.kind === 'complex')) return null
			entries.push(entry)
		}
		return entries
	})
	switch (outcome.kind) {
		case 'solved':
			return { kind: 'solved', values: outcome.values.map(plainNumber) }
		case 'stopped':
			return { kind: 'pending', result: outcome.stop }
		case 'none':
			return { kind: 'none', problem: `No solution for ${listed(names)}` }
		case 'many':
			return { kind: 'none', problem: `No single solution for ${listed(names)}: they have many` }
		default:
			return { kind: 'not linear' }
	}
}

/** A solution's value as the plain number a bold equation gives (Math Q5). */
function plainNumber(value: Scalar): number {
	if (typeof value === 'number') return value
	return isRich(value) && value.kind === 'exact' ? exactToNumber(value) : Number.NaN
}
