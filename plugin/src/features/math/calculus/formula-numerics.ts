/*
	──────────────────────────────
	   Numeric calculus on the main thread
	──────────────────────────────
	D at a point and a definite INTEGRAL with number bounds, for a formula the maths
	worker can't take: a function no symbolic engine knows stands around the unknown (`GAMMA($x)`,
	`BESSELJ($x, 1)`, `NORM.DIST($x, 0, 1, FALSE)`). The formula is worked out at numbers by the call's own
	binder (`formula-points.ts`, within its budget), and the numeric methods are the worker's own
	(`quadrature.ts`, `numeric-derivative.ts`), so an answer means the same either way.

	→ KEY: only the unknown the function takes may be unknown here; another one has no number to put in, so
	  the answer is the symbolic refusal it came with (`problem`).
	→ KEY: every answer is a decimal shown to the digits its error estimate supports (`trustedDigits`), and an
	  estimate too poor to trust is `#NUM!`, never a number.
*/

import type { Binder } from '../../sheets/engine/functions/definition'
import { childNodes, type Node } from '../../sheets/engine/parse'
import { err, type Value } from '../../sheets/engine/values'
import type { CellError } from '../../sheets/model'
import type { SymNode } from '../symbolic/node'
import { pointFunction, runPoints, workerCallReading } from './formula-points'
import { maxNumericOrder, numericDerivative } from './numeric-derivative'
import { trustedDigits } from './port'
import { integrate, type Tolerance } from './quadrature'
import { compileReal } from './real-function'

/** The quadrature the main thread runs: 12 digits, few enough evaluations for the budget. */
const mainThreadTolerance: Tolerance = { relative: 1e-12, absolute: 1e-15, maxIntervals: 300, presplit: 4 }

/**
 * Why a formula can't be worked out numerically here, or null: another unknown in it, or a function that
 * runs in the worker reading the unknown (it would ask a job at every point).
 */
function refusal(node: Node, name: string, bind: Binder, problem: CellError): CellError | null {
	if (otherUnknown(node, name, bind)) return problem
	const worker = workerCallReading(node, name)
	return worker ? err('#VALUE!', `${worker} around $${name} can't be worked out numerically point by point. ${problem.message ?? ''}`.trim()) : null
}

/** Whether a tree reads a `$name` other than `name` that has no value here. */
function otherUnknown(node: Node, name: string, bind: Binder): boolean {
	if (node.type === 'variable') return node.name !== name && bind.variable(node.name) === undefined
	return childNodes(node).some((child) => otherUnknown(child, name, bind))
}

/** A bound's number: ±Infinity, or the value of a tree without unknowns (NaN when it has none). */
function boundNumber(bound: SymNode): number {
	if (bound.type === 'value' && typeof bound.value === 'number' && !Number.isFinite(bound.value)) return bound.value
	return compileReal(bound, [])([])
}

/**
 * @description D's value at a number, numerically (orders 1 to 4).
 * @param problem - why no symbolic derivative could be formed; the answer when this can't help either
 */
export function formulaPointsDerivative(node: Node, name: string, order: number, at: SymNode, bind: Binder, problem: CellError): Value {
	const refused = refusal(node, name, bind, problem)
	if (refused) return refused
	if (order > maxNumericOrder) return err('#VALUE!', `${problem.message ?? ''} Numerically, D goes up to order ${maxNumericOrder}.`.trim())
	const x = boundNumber(at)
	if (!Number.isFinite(x)) return err('#VALUE!', 'D needs a number to take its value at.')
	return runPoints(() => {
		const f = pointFunction(node, name, bind, 'D')
		if (order === 0) return f.at(x)
		const result = numericDerivative((point) => f.at(point), x, order)
		if (!Number.isFinite(result.value)) return f.firstError ?? err('#NUM!', `The function has no value near $${name} = ${x}.`)
		if (result.error > 1e-6 * Math.max(1, Math.abs(result.value))) return err('#NUM!', 'The derivative couldn’t be worked out reliably there: the function changes too abruptly.')
		return trustedDigits(result.value, result.error)
	})
}

/** @description A definite INTEGRAL numerically, with number bounds (either may be ±∞). */
export function formulaPointsIntegral(node: Node, name: string, from: SymNode, to: SymNode, bind: Binder, problem: CellError): Value {
	const refused = refusal(node, name, bind, problem)
	if (refused) return refused
	const a = boundNumber(from)
	const b = boundNumber(to)
	if (Number.isNaN(a) || Number.isNaN(b)) return err('#VALUE!', 'A bound of the integral has no value.')
	return runPoints(() => {
		const f = pointFunction(node, name, bind, 'INTEGRAL')
		const result = integrate((x) => f.at(x), a, b, mainThreadTolerance)
		if (result.ok) return trustedDigits(result.value, result.error)
		if (result.problem === 'no value') {
			const at = result.at !== undefined && Number.isFinite(result.at) ? ` (at $${name} = ${Number(result.at.toPrecision(6))})` : ''
			const reason = f.firstError?.message ? `: ${f.firstError.message}` : ''
			return err('#VALUE!', `The integrand has no value at a point between the bounds${at}${reason}`)
		}
		return err('#NUM!', 'The integral doesn’t converge, or converges too slowly to work out.')
	})
}
