/*
	──────────────────────────────
	      ODE and DSOLVE
	──────────────────────────────
	Differential equations, written with `==` and derivatives as `D($y, $t)` (Math Q9), with the initial
	values as arguments:

	| Function                                                       | Answers                               |
	| -------------------------------------------------------------- | ------------------------------------- |
	| `ODE(D($y, $t) == SIN($t) - $y, $y, $t, 0, 1, 10)`              | a table of t and y(t), t from 0 to 10 |
	| `ODE({D($x, $t) == $y; D($y, $t) == -$x}, {$x, $y}, $t, 0, {1, 0}, 6)` | a system: t, x(t), y(t)   |
	| `ODE(D($y, $t, 2) == -$y, $y, $t, 0, {1, 0}, 6)`                | a second-order equation: t, y(t)      |
	| `DSOLVE(D($y, $t) == 2 * $y, $y, $t)`                           | `$C * EXP(2 $t)`                      |
	| `DSOLVE(D($y, $t) == 2 * $y, $y, $t, 0, 3)`                     | `3 * EXP(2 $t)`                       |

	ODE solves numerically (`numerics/ode.ts`, Dormand–Prince with adaptive steps) any order and any number
	of unknowns. DSOLVE solves exactly: the linear equations with constant coefficients of the first and
	second order here, on the main thread (`symbolic/linear-ode.ts`); any other first-order one as a maths
	job (`calculus/first-order-ode.ts`: linear with coefficients in t, by an integrating factor, or
	separable), which needs nerdamer's antiderivatives, so a cell shows `#BUSY!` and a note "working…"
	until it answers. Anything else it refuses, pointing to ODE.

	→ KEY: ODE answers a table, a row of names over its rows of values (`{"t", "y"; 0, 1; …}`), as MINIMIZE
	  does: a spreadsheet spills it, a note shows the literal, INDEX picks a value out, a chart can draw the
	  spilled range, and a plot draws it as a curve (`plots/plot-model.ts`: a `y = …` line whose value is a
	  table).
	→ KEY: both bind their unknowns and variable as MINIMIZE binds its variables (`formula-of.ts` `scopes`): a
	  note's `$t = 3` above doesn't fix `$t` in the equations. The start, initial values and end are worked
	  out where the call is written.
	→ KEY: the work runs within the numerical searches' limits (`formula-of.ts` `runSearch`): a solution
	  needing more evaluations or time than they allow answers `#NUM!` saying so, never a different table.
	  A solution that can't be followed (it blows up, or the equations lose their value) is `#NUM!` saying
	  the t it reached.
	→ NOTE: neither name is a Google Sheets or Excel function, so formulas using them export to xlsx as
	  their values (`sheets/xlsx-write.ts`).
	→ KEY: the job gets the equation as a tree, its unknown and variable as unknowns and y' a slot of its own
	  (`firstOrderJob`), every other `$name` and cell as its value; an unknown nothing assigns besides
	  these is refused here, as the answer can't hold it.
*/

import { isCellError, type CellError } from '../../sheets/model'
import { defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import type { Node } from '../../sheets/engine/parse'
import { err, isMatrix, isRange, toMatrix, type Scalar, type Value } from '../../sheets/engine/values'
import { solveInitialValue, tableSteps } from '../numerics/ode'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { freeUnknowns } from '../calculus/port'
import { jobValue } from '../job-function'
import { answerOf } from '../symbolic/arrange'
import { symbolic, type CallRule } from '../symbolic/from-tree'
import { crossesToNerdamer, writeProblem } from '../symbolic/nerdamer-syntax'
import { linearForm, linearSolution, satisfies, type EquationFunction } from '../symbolic/linear-ode'
import { exactLiterals } from './exactly'
import { formulaOf, numberOf, runSearch, variablesArgument, type Search } from './formula-of'
import { checkLinear, derivativeName, readOdeSystem, reads, systemFunction, type OdeSystem } from './ode-system'

/** The most rows (intervals) an ODE table may have. */
export const maxSteps = 10_000

/** The table's rows when the call gives no count: ten intervals, eleven rows. */
const defaultSteps = 10

/**
 * A solution's value as the table gives it: ten significant digits, so a note's twelve don't show the method's
 * noise (its tolerance per step is 1E-11 of y, `numerics/ode.ts`). Over a long or chaotic run the error adds
 * up past that, as with any numerical method.
 */
const vouched = (value: number) => Number(value.toPrecision(10)) + 0

/** A t as a message writes it: six significant digits. */
const shownT = (t: number) => String(Number(t.toPrecision(6)))

/** The unknowns and the variable of a call: their names, checked to be distinct `$name`s. */
function namesOf(args: Node[], fn: string): { unknowns: string[]; variable: string } | CellError {
	const unknowns = variablesArgument(args[1], fn, 2, 'unknowns')
	if (isCellError(unknowns)) return unknowns
	const variable = variablesArgument(args[2], fn, 3, 'variable')
	if (isCellError(variable)) return variable
	if (variable.names.length !== 1) return err('#VALUE!', `Function ${fn} parameter 3 must be one variable, written $t.`)
	if (unknowns.names.includes(variable.names[0])) return err('#VALUE!', `Function ${fn}: $${variable.names[0]} can't be both an unknown and the variable.`)
	return { unknowns: unknowns.names, variable: variable.names[0] }
}

/** The numbers an argument gives: one number, or a list of them (a row or a column). */
function numbersArgument(value: Value, fn: string, position: number): number[] | CellError {
	const cells: Scalar[] = isRange(value) || isMatrix(value) ? toMatrix(value).flat() : [value as Scalar]
	const numbers: number[] = []
	for (const cell of cells) {
		const n = numberOf(cell, fn, position)
		if (isCellError(n)) return n
		numbers.push(n)
	}
	return numbers
}

/** How many initial values a system needs, and in what order, said as a message. */
function initialHint(system: OdeSystem, variable: string): string {
	return system.unknowns
		.flatMap((unknown, i) => Array.from({ length: system.orders[i] }, (_, order) => (order === 0 ? `$${unknown}` : `D($${unknown}, $${variable}${order > 1 ? `, ${order}` : ''})`)))
		.join(', ')
}

/** The answer when a solution couldn't be followed to its end. */
function unfollowed(fn: string, failure: { failure: 'undefined' | 'stalled'; at: number }, search: Search): CellError {
	if (failure.failure === 'undefined') {
		const why = search.firstError?.message ? ` (${search.firstError.message})` : ''
		return err('#NUM!', `${fn}: the equations have no value at ${shownT(failure.at)}, so the solution can't be followed past it${why}.`)
	}
	return err('#NUM!', `${fn}: the solution can't be followed past ${shownT(failure.at)}: it grows without bound there, or changes too fast to follow.`)
}

/** ODE: the table of a numerical solution (see the header). */
function ode(args: Node[], bind: Binder): Value {
	const fn = 'ODE'
	if (args.length < 6 || args.length > 7) return err('#N/A', `Function ${fn} takes 6 or 7 arguments: equations, unknowns, variable, start, initial values, end and [steps].`)
	const names = namesOf(args, fn)
	if (isCellError(names)) return names
	const { unknowns, variable } = names
	const system = readOdeSystem(args[0], unknowns, variable, bind, fn)
	if (isCellError(system)) return system

	const t0 = numberOf(bind.value(args[3]), fn, 4)
	if (isCellError(t0)) return t0
	const initial = numbersArgument(bind.value(args[4]), fn, 5)
	if (isCellError(initial)) return initial
	if (initial.length !== system.state.length) {
		return err('#VALUE!', `Function ${fn} parameter 5 must give ${system.state.length} initial value${system.state.length === 1 ? '' : 's'}: ${initialHint(system, variable)} at the start.`)
	}
	const t1 = numberOf(bind.value(args[5]), fn, 6)
	if (isCellError(t1)) return t1
	if (t1 === t0) return err('#VALUE!', `Function ${fn}: the end must differ from the start.`)
	let steps = defaultSteps
	if (args[6] && args[6].type !== 'empty') {
		const given = numberOf(bind.value(args[6]), fn, 7)
		if (isCellError(given)) return given
		if (!Number.isInteger(given) || given < 1 || given > maxSteps) return err('#VALUE!', `Function ${fn} parameter 7 must be a whole number of steps from 1 to ${maxSteps.toLocaleString('en')}.`)
		steps = given
	}

	return runSearch(fn, (search) => {
		const nonlinear = checkLinear(system, variable, bind, search, 1, [t0, ...initial], fn)
		if (nonlinear) return nonlinear
		const f = systemFunction(system, variable, bind, search, 1)
		const ts = tableSteps(t0, t1, steps)
		const solved = solveInitialValue(f, t0, initial, ts)
		if (!Array.isArray(solved)) return unfollowed(fn, solved, search)
		// Each unknown's own value: the first of its components.
		const offsets = system.orders.map((_, i) => system.orders.slice(0, i).reduce((sum, k) => sum + k, 0))
		return [[variable, ...unknowns], ...solved.map((state, row) => [ts[row], ...offsets.map((o) => vouched(state[o]))])]
	})
}

/** DSOLVE: the exact solution of a linear equation with constant coefficients (see the header). */
function dsolve(args: Node[], bind: Binder): Value {
	const fn = 'DSOLVE'
	if (args.length !== 3 && args.length !== 5) return err('#N/A', `Function ${fn} takes 3 arguments (equation, unknown, variable), or 5 with a start and initial values.`)
	const names = namesOf(args, fn)
	if (isCellError(names)) return names
	const { unknowns, variable } = names
	if (unknowns.length !== 1) return err('#VALUE!', `Function ${fn} solves one equation in one unknown; ODE solves systems numerically.`)
	const system = readOdeSystem(args[0], unknowns, variable, bind, fn)
	if (isCellError(system)) return system
	const order = system.orders[0]
	if (order > 2) return err('#NUM!', `Function ${fn} solves equations of the first and second order; ODE solves this one numerically.`)
	let initial: { t0: number; values: number[] } | null = null
	if (args.length === 5) {
		const t0 = numberOf(bind.value(args[3]), fn, 4)
		if (isCellError(t0)) return t0
		const values = numbersArgument(bind.value(args[4]), fn, 5)
		if (isCellError(values)) return values
		if (values.length !== order) return err('#VALUE!', `Function ${fn} parameter 5 must give ${order} initial value${order === 1 ? '' : 's'}: ${initialHint(system, variable)} at the start.`)
		initial = { t0, values }
	}
	// The free constants' names, kept clear of the unknown's and the variable's.
	const taken = [variable, unknowns[0]]
	const base = ['C', 'K', 'A'].find((name) => !taken.some((t) => t === name || t.startsWith(name))) ?? 'C'
	const job = () => firstOrderJob(system, unknowns[0], variable, bind, initial, base)
	// The constant-coefficient forms have numbers for coefficients and the right side, so an equation reading $t
	// isn't one (and the numeric reading of the form couldn't see a term in $t that is 0 where it looks:
	// SIN(100 PI() $t)).
	if (reads(system.equations[0].tree, variable)) return order === 1 ? job() : err('#NUM!', notLinear(fn))

	let outside = false
	const answer = runSearch(fn, (search) => {
		const [equation] = system.equations
		const top = derivativeName(unknowns[0], order)
		const formula = formulaOf(equation.tree, [variable, ...system.state, top], bind, search, 1)
		// F(t, y, y', y''): the equation as an expression that is 0 where it holds.
		const F: EquationFunction = (t, ys) => {
			const value = formula([t, ...ys])
			return equation.solved ? ys[order] - value : value
		}
		const form = linearForm(F, order)
		if (!form || form.a[order] === 0) {
			outside = true
			return err('#NUM!', notLinear(fn))
		}
		const request = { variable, constants: order === 1 ? [base] : [`${base}1`, `${base}2`], initial }
		const solution = linearSolution(form, request)
		if (!solution || !satisfies(solution, F, form, request)) {
			// Constant coefficients only where it was read: a first-order one may still be separable or linear.
			outside = true
			return err('#NUM!', `Function ${fn} couldn't check its answer against the equation, so it gives none; ODE solves it numerically.`)
		}
		return answerOf(solution)
	})
	return outside && order === 1 ? job() : answer
}

/** Calls a tree keeps for nerdamer; the rest are worked out first, as INTEGRAL's are (`calculus.ts`). */
const symbolicCalls: CallRule = {
	keeps: crossesToNerdamer,
	readsTrees: (name) => functionDefinitions.get(name)?.call === 'nodes'
}

/**
 * @description DSOLVE's first-order equation as a maths job (`calculus/first-order-ode.ts`): its tree with the
 * unknown, the variable and y' (a slot, `derivativeName`) as unknowns, literals exact, everything else its
 * value. Side effect: posts the job the first time it is asked for.
 * @returns the job's answer, `#BUSY!` while it is worked out, or why the equation can't be sent
 */
function firstOrderJob(system: OdeSystem, unknown: string, variable: string, bind: Binder, initial: { t0: number; values: number[] } | null, constant: string): Value {
	const slope = derivativeName(unknown, 1)
	const own = new Set([variable, unknown, slope])
	// The equation's own names stay unknowns whatever a note assigns above the call.
	const ownBind: Binder = {
		variable: (name) => (own.has(name) ? undefined : bind.variable(name)),
		value: (node) => bind.value(node),
		exactly: (node) => bind.exactly(node)
	}
	const [equation] = system.equations
	const tree = symbolic(exactLiterals(equation.tree), ownBind, symbolicCalls)
	if (isCellError(tree)) return tree
	const problem = writeProblem(tree)
	if (problem) return err('#VALUE!', `DSOLVE: ${problem} ODE solves it numerically.`)
	const stray = [...freeUnknowns(tree)].find((name) => !own.has(name))
	if (stray !== undefined) return err('#VALUE!', `DSOLVE: $${stray} has no value here, and the solution can't hold an unknown other than $${unknown} and $${variable}.`)
	const start = initial ? { t0: initial.t0, y0: initial.values[0] } : null
	return jobValue('calculus.dsolve', [{ tree, solved: equation.solved, variable, unknown, slope, constant, initial: start }])
}

/** Why DSOLVE gives no answer to an equation outside its forms. */
const notLinear = (fn: string) =>
	`Function ${fn} solves linear equations with numbers for coefficients (D($y, $t) == a $y + b, or a D($y, $t, 2) + b D($y, $t) + c $y == d); ODE solves this one numerically.`

/** ODE and DSOLVE, for the registry. */
export const differentialFunctions: FunctionDefinition[] = [
	defineNodes(
		'Math',
		'ODE(equations, unknowns, variable, start, initial_values, end, [steps])',
		'Returns a table of the numerical solution of differential equations (D($y, $t) == …) from initial values, from start to end in steps (10 by default).',
		ode
	),
	defineNodes(
		'Math',
		'DSOLVE(equation, unknown, variable, [start], [initial_values])',
		'Returns the exact solution of a linear differential equation with constant coefficients, of the first or second order (D($y, $t) == 2 * $y), with constants $C or from initial values.',
		dsolve
	)
]
