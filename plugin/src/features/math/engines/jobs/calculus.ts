/*
	Calculus jobs: D, INTEGRAL, LIMIT, TAYLOR, SUMOF, PRODUCTOF, GRADIENT, JACOBIAN and HESSIAN, worked out
	in the maths worker. Runs only inside the worker (see `worker/main.ts`); importing this file from plugin
	code would put nerdamer on the main thread.

	→ KEY: the work itself lives in `math/calculus/`, which imports no library; this file hands it nerdamer
	  through a `NerdamerPort` and names the jobs. Each takes trees (`SymNode`, plain data) and answers a
	  value, an expression, a matrix of them, or a `#NUM!` (`calculus/port.ts`); a refusal fails the job with
	  its reason.
	→ NOTE: nerdamer keeps global state; these jobs set none (no variables, functions or settings). The
	  `decimal` port reads a constant's value at nerdamer's default 20 digits.
*/

import nerdamer from 'nerdamer'
import { derivative, hessian, jacobian, taylor } from '../../calculus/derivatives'
import { solveFirstOrder, type FirstOrderRequest } from '../../calculus/first-order-ode'
import { antiderivative, definiteIntegral } from '../../calculus/integrals'
import { limit, type Side } from '../../calculus/limits'
import { NerdamerFailed, type NerdamerPort } from '../../calculus/port'
import { accumulate } from '../../calculus/sums'
import type { SymNode } from '../../symbolic/node'
import type { JobTable } from '../../worker/serve'

/**
 * @description `work` with whatever nerdamer throws wrapped as `NerdamerFailed`: the boundary where its
 * errors (a division by zero, a command it can't do) become "nerdamer has no answer" for `math/calculus/`.
 * @throws NerdamerFailed with nerdamer's message, its error as the cause
 */
function guarded<T>(work: () => T): T {
	try {
		return work()
	} catch (error) {
		throw new NerdamerFailed(error instanceof Error ? error.message : String(error), { cause: error })
	}
}

/** nerdamer as the calculus code uses it. */
export const nerdamerPort: NerdamerPort = {
	run: (text) => guarded(() => nerdamer(text).toString()),
	decimal: (text) => {
		const written = guarded(() => nerdamer(text).evaluate().text({ decimal: true }))
		// A complex value (`1.5+2*i`) or anything unevaluated is no real number.
		return /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(written) ? Number(written) : Number.NaN
	}
}

export default {
	/**
	 * @description D: the derivative of a tree of an order, or its value at a point.
	 * @param tree - the expression, values bound (`functions/calculus.ts`)
	 * @param variable - the unknown, without `$`
	 * @param order - a whole number from 0
	 * @param at - the point as a tree, or null for the derivative itself
	 * @param exactly - inside EXACTLY: a value keeps its exact form
	 * @returns an expression or a number
	 * @throws why no trustworthy derivative could be given
	 */
	'calculus.derivative': (tree: SymNode, variable: string, order: number, at: SymNode | null, exactly: boolean) => derivative(nerdamerPort, tree, variable, order, at, exactly),
	/** @description JACOBIAN (and GRADIENT): first derivatives, a row per tree, a column per unknown. */
	'calculus.jacobian': (trees: SymNode[], variables: string[]) => jacobian(nerdamerPort, trees, variables),
	/** @description HESSIAN: the second derivatives of one tree. */
	'calculus.hessian': (tree: SymNode, variables: string[]) => hessian(nerdamerPort, tree, variables),
	/** @description INTEGRAL with two arguments: an antiderivative, checked. */
	'calculus.antiderivative': (tree: SymNode, variable: string) => antiderivative(nerdamerPort, tree, variable),
	/**
	 * @description INTEGRAL with bounds. A bound is a tree, ±∞ as a value node holding ±Infinity.
	 * @returns a number, an expression, or `#NUM!` for an integral that diverges
	 */
	'calculus.definite': (tree: SymNode, variable: string, from: SymNode, to: SymNode, exactly: boolean) => definiteIntegral(nerdamerPort, tree, variable, from, to, exactly),
	/**
	 * @description LIMIT. The point is a tree, ±∞ as a value node holding ±Infinity.
	 * @returns a number (±Infinity for ∞), an expression, or `#NUM!` when the two sides differ
	 */
	'calculus.limit': (tree: SymNode, variable: string, point: SymNode, side: Side, exactly: boolean) => limit(nerdamerPort, tree, variable, point, side, exactly),
	/** @description TAYLOR: the Taylor polynomial of a degree at a point. */
	'calculus.taylor': (tree: SymNode, variable: string, point: SymNode, degree: number) => taylor(nerdamerPort, tree, variable, point, degree),
	/** @description SUMOF. `to` may be ∞ (a value node holding Infinity). */
	'calculus.sum': (tree: SymNode, variable: string, from: SymNode, to: SymNode, exactly: boolean) => accumulate(nerdamerPort, 'sum', tree, variable, from, to, exactly),
	/**
	 * @description DSOLVE for a first-order equation outside the constant-coefficient forms: linear or separable.
	 * @returns an expression, a constant, the implicit solution as text, or `#NUM!` saying why there is none
	 */
	'calculus.dsolve': (request: FirstOrderRequest) => solveFirstOrder(nerdamerPort, request),
	/** @description PRODUCTOF. `to` may be ∞. */
	'calculus.product': (tree: SymNode, variable: string, from: SymNode, to: SymNode, exactly: boolean) => accumulate(nerdamerPort, 'product', tree, variable, from, to, exactly)
} satisfies JobTable
