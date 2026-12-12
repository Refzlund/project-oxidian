/*
	──────────────────────────────
	  Optimisation, roots and fits
	──────────────────────────────
	MINIMIZE, MAXIMIZE, FINDROOT and CURVEFIT: numerical searches over a formula of `$x` (or several
	variables), which they read as the tree written (`call: 'nodes'`), so `$x` needs no value above. The
	searches themselves are `math/numerics/`; `formula-of.ts` turns the formula into a function of numbers.

	→ KEY: MINIMIZE and MAXIMIZE answer a small table, a row of names over a row of values:
	  `{"x", "minimum"; 2, 1}`. A spreadsheet spills it as two rows with headers; a note shows the literal,
	  which reads back as the same table; INDEX picks a value out. FINDROOT and CURVEFIT answer only values
	  (a number, or one per variable in the variables' orientation), so they calculate on directly.
	→ KEY: constraints are arguments (Math Q9): `$x + $y == 10`, `$x >= 0`. A bound on one variable is kept
	  exactly; any other constraint goes through the augmented Lagrangian (`numerics/constrained.ts`).
	→ KEY: an answer is the simplest number where the search can't tell it from what it found
	  (`numerics/nice.ts`): MINIMIZE(($x − 2)^2 + 1, $x) is 2, not 2.00000000003.
	→ NOTE: no name here is Google Sheets' (`registry-names.test.ts`), and Excel has none of them either (its
	  Solver is a dialog, not a function), so these export to xlsx as their values.
*/

import { isCellError, type CellError } from '../../sheets/model'
import { defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import type { Node } from '../../sheets/engine/parse'
import { err, toMatrix, toScalar, type Scalar, type Value } from '../../sheets/engine/values'
import { feasibleWithin, minimizeConstrained, violation } from '../numerics/constrained'
import { levenbergMarquardt, sumOfSquares } from '../numerics/least-squares'
import { minimize1D } from '../numerics/minimize-1d'
import { minimizeND, startsIn, type MinimumND } from '../numerics/minimize-nd'
import { simplest } from '../numerics/nice'
import { newtonRoot, rootInBracket, rootMethods, searchRoot, secantRoot, type RootMethod, type RootOutcome } from '../numerics/roots'
import {
	constraintsArgument,
	dataNumber,
	formulaOf,
	numbersOf,
	optional,
	perVariable,
	runSearch,
	variablesArgument,
	type Search,
	type Variables
} from './formula-of'

/*
	──────────────────────────────
	      MINIMIZE, MAXIMIZE
	──────────────────────────────
*/

/** Which way a search looks: down for MINIMIZE, up for MAXIMIZE. */
type Sense = 'minimum' | 'maximum'

/**
 * @description A point made simpler (`nice.ts`): first every coordinate at once (a constrained answer such as
 * (5, 5) only stays on its constraint when both move together), then one coordinate at a time.
 * @param noWorse - whether a candidate is at least as good as the point it would replace
 */
function simplified(x: readonly number[], noWorse: (candidate: readonly number[], current: readonly number[]) => boolean): number[] {
	const together = simplest(x, () => true)
	const start = together.some((v, i) => v !== x[i]) && noWorse(together, x) ? together : [...x]
	return simplest(start, noWorse)
}

/** MINIMIZE or MAXIMIZE: the table of where and how low (or high) the expression is. */
function optimum(sense: Sense, fn: string) {
	return (args: Node[], bind: Binder): Value =>
		runSearch(fn, (search) => {
			const variables = variablesArgument(args[1], fn, 2)
			if (isCellError(variables)) return variables
			const { names } = variables
			const constraints = constraintsArgument(args.slice(2), names, bind, fn, 3)
			if (isCellError(constraints)) return constraints

			const objective = formulaOf(args[0], names, bind, search, 1)
			// Searches look for a minimum; a maximum is the minimum of −f.
			const f = sense === 'minimum' ? objective : (point: readonly number[]) => -objective(point)
			const toConstraint = (node: Node) => formulaOf(node, names, bind, search, 3)
			const parts = { equalities: constraints.equalities.map(toConstraint), inequalities: constraints.inequalities.map(toConstraint) }
			const box = { lo: constraints.lo, hi: constraints.hi }
			const general = parts.equalities.length + parts.inequalities.length > 0

			let found: MinimumND | { failure: string }
			if (general) found = minimizeConstrained(f, names.length, box, parts)
			else if (names.length === 1) {
				const one = minimize1D((x) => f([x]), box.lo[0], box.hi[0])
				found = 'failure' in one ? one : { x: [one.x], fx: one.fx }
			} else found = minimizeND(f, names.length, box)
			if ('failure' in found) return noOptimum(found.failure, sense, fn, search)

			const off = (point: readonly number[]) => violation(parts, point)
			const x = simplified(found.x, (candidate, current) => {
				const within = candidate.every((v, i) => v >= box.lo[i] && v <= box.hi[i])
				return within && f(candidate) <= f(current) && off(candidate) <= Math.max(off(current), general ? feasibleWithin(current) * 1e-3 : 0)
			})
			const value = objective(x)
			if (Number.isNaN(value)) return search.firstError ?? err('#NUM!', `Function ${fn} found no point where the expression has a value.`)
			return [
				[...names, sense],
				[...x, value + 0]
			]
		})
}

/** The answer when a search found no optimum. */
function noOptimum(failure: string, sense: Sense, fn: string, search: Search): CellError {
	if (failure === 'unbounded')
		return err(
			'#NUM!',
			`Function ${fn} found no ${sense}: the expression keeps ${sense === 'minimum' ? 'falling' : 'rising'} without end, or towards a value it never reaches.`
		)
	if (failure === 'infeasible') return err('#NUM!', `Function ${fn} found no point that meets every constraint.`)
	return search.firstError ?? err('#NUM!', `Function ${fn} found no point where the expression has a value.`)
}

/*
	──────────────────────────────
	          FINDROOT
	──────────────────────────────
*/

/** The equations of FINDROOT's first argument: an equation, an expression (= 0), or an array of either. */
function equationsOf(node: Node): Node[] {
	const one = (part: Node): Node =>
		part.type === 'equation' ? { type: 'binary', op: '-', left: part.left, right: part.right, start: part.start, end: part.end } : part
	return node.type === 'array' ? node.rows.flat().map(one) : [one(node)]
}

/** The method argument, in any case; undefined when left out. */
function methodArgument(value: Value | undefined, fn: string, position: number): RootMethod | undefined | CellError {
	if (value === undefined) return undefined
	const scalar = toScalar(value)
	if (isCellError(scalar)) return scalar
	const method = typeof scalar === 'string' ? scalar.trim().toLowerCase() : ''
	if ((rootMethods as readonly string[]).includes(method)) return method as RootMethod
	return err('#VALUE!', `Function ${fn} parameter ${position} must be "newton", "secant", "bisection" or "brent".`)
}

/** FINDROOT: where the equation holds (or the expression is 0), by the method and from the start given. */
function findRoot(args: Node[], bind: Binder): Value {
	return runSearch('FINDROOT', (search) => {
		const fn = 'FINDROOT'
		const variables = variablesArgument(args[1], fn, 2)
		if (isCellError(variables)) return variables
		const equations = equationsOf(args[0])
		if (equations.length !== variables.names.length) {
			return err('#VALUE!', `Function ${fn} needs as many equations as variables: it has ${equations.length} and ${variables.names.length}.`)
		}
		const startValue = optional(args, 2, bind)
		const start = startValue === undefined ? undefined : numbersOf(startValue, fn, 3)
		if (isCellError(start)) return start
		const method = methodArgument(optional(args, 3, bind), fn, 4)
		if (isCellError(method)) return method
		const formulas = equations.map((node) => formulaOf(node, variables.names, bind, search, 1))
		return variables.names.length === 1 ? rootOfOne(formulas[0], start, method, variables, search) : rootOfSystem(formulas, start, method, variables, search)
	})
}

/** FINDROOT in one variable. */
function rootOfOne(
	h: (point: readonly number[]) => number,
	start: number[] | undefined,
	method: RootMethod | undefined,
	variables: Variables,
	search: Search
): Value {
	const fn = 'FINDROOT'
	const f = (x: number) => h([x])
	if (start && start.length > 2) return err('#VALUE!', `Function ${fn} parameter 3 must be a start, or two ends {a, b} around the root.`)

	let outcome: RootOutcome
	if (!start) {
		// Nothing given: Newton's or the secant method from 0, or a search for a sign change.
		outcome = method === 'newton' ? newtonRoot(f, 0) : method === 'secant' ? secantRoot(f, 0) : searchRoot(f)
	} else if (start.length === 1) {
		if (method === 'bisection' || method === 'brent')
			return err('#VALUE!', `Function ${fn} with "${method}" needs two ends {a, b} around the root, where the signs differ.`)
		outcome = method === 'secant' ? secantRoot(f, start[0]) : newtonRoot(f, start[0])
	} else {
		const [a, b] = start
		if (method === 'newton') outcome = newtonRoot(f, (a + b) / 2)
		else if (method === 'secant') outcome = secantRoot(f, a, b)
		else outcome = rootInBracket(f, Math.min(a, b), Math.max(a, b), method ?? 'brent')
	}

	if ('failure' in outcome) {
		if (search.firstError && !search.anyValue) return search.firstError
		switch (outcome.failure) {
			case 'same-sign':
				return err('#NUM!', `Function ${fn}: the expression has the same sign at both ends of {${start![0]}, ${start![1]}}, so they don't bracket a root.`)
			case 'discontinuous':
				return err('#NUM!', `Function ${fn}: the expression changes sign between the ends, but at a jump or a pole, not a root.`)
			default:
				return err('#NUM!', `Function ${fn} found no root${start ? ` from ${start.length === 1 ? start[0] : `{${start.join(', ')}}`}` : ''}.`)
		}
	}
	const [root] = simplified([outcome.root], (candidate, current) => Math.abs(h(candidate)) <= Math.abs(h(current)))
	return perVariable([root + 0], variables)
}

/** FINDROOT for a system: Levenberg–Marquardt on the equations, a root where they all reach 0. */
function rootOfSystem(
	hs: ((point: readonly number[]) => number)[],
	start: number[] | undefined,
	method: RootMethod | undefined,
	variables: Variables,
	search: Search
): Value {
	const fn = 'FINDROOT'
	const n = variables.names.length
	if (method && method !== 'newton') return err('#VALUE!', `Function ${fn} solves a system by "newton" only.`)
	if (start && start.length !== n) return err('#VALUE!', `Function ${fn} parameter 3 must give a start for each of the ${n} variables.`)
	const residuals = (p: readonly number[]) => hs.map((h) => h(p))
	const size = (p: readonly number[]) => sumOfSquares(residuals(p))

	// From the start given; without one, from the fixed starts in turn until one reaches a root.
	for (const from of start ? [start] : startsIn({ lo: new Array(n).fill(-Infinity), hi: new Array(n).fill(Infinity) }, n)) {
		const initial = size(from)
		const solved = levenbergMarquardt(residuals, from)
		if (!solved) continue
		// A root, not merely the least the sum of squares gets: |h| tiny next to where it started.
		const scale = Math.max(1, initial === Number.POSITIVE_INFINITY ? 1 : Math.sqrt(initial))
		if (Math.sqrt(solved.sumOfSquares) > 1e-9 * scale) continue
		const root = simplified(solved.p, (candidate, current) => size(candidate) <= size(current))
		return perVariable(
			root.map((v) => v + 0),
			variables
		)
	}
	if (search.firstError && !search.anyValue) return search.firstError
	return err('#NUM!', `Function ${fn} found no root${start ? ` from {${start.join(', ')}}` : ''}.`)
}

/*
	──────────────────────────────
	          CURVEFIT
	──────────────────────────────
*/

/** The data points of CURVEFIT: each point's variables, and its y. */
interface DataPoints {
	xs: number[][]
	ys: number[]
}

/**
 * @description CURVEFIT's known data: y one row or column; x as many values (one variable), or one row of k
 * values per point (k variables; k columns beside a y column, or k rows over a y row). A point with a blank,
 * text or a boolean in it is left out, as SLOPE leaves it out; an error in the data is the answer.
 */
function dataPoints(xValue: Value, yValue: Value, k: number, fn: string): DataPoints | CellError {
	const xm = toMatrix(xValue)
	const ym = toMatrix(yValue)
	const yColumn = ym[0].length === 1
	const ys = yColumn ? ym.map((row) => row[0]) : ym.length === 1 ? ym[0] : null
	if (!ys) return err('#VALUE!', `Function ${fn} parameter 5 must be one row or one column of known y values.`)
	const n = ys.length
	let points: Scalar[][] | null = null
	if (k === 1 && xm.flat().length === n) points = xm.flat().map((v) => [v])
	else if (yColumn && xm.length === n && xm[0].length === k) points = xm
	else if (!yColumn && xm[0].length === n && xm.length === k) points = xm[0].map((_, j) => xm.map((row) => row[j]))
	if (!points) return err('#N/A', `Function ${fn}: the known x values don't match the ${n} known y values${k > 1 ? ` with ${k} values each` : ''}.`)

	const data: DataPoints = { xs: [], ys: [] }
	for (let i = 0; i < n; i++) {
		const read = [...points[i], ys[i]].map((cell) => dataNumber(cell, fn, 4))
		const error = read.find(isCellError)
		if (error) return error
		if (read.every((v) => typeof v === 'number')) {
			data.xs.push(read.slice(0, -1) as number[])
			data.ys.push(read[read.length - 1] as number)
		}
	}
	return data
}

/** CURVEFIT: the parameters that make the model come closest to the data, in least squares. */
function curveFit(args: Node[], bind: Binder): Value {
	return runSearch('CURVEFIT', (search) => {
		const fn = 'CURVEFIT'
		const variables = variablesArgument(args[1], fn, 2)
		if (isCellError(variables)) return variables
		const parameters = variablesArgument(args[2], fn, 3, 'parameters')
		if (isCellError(parameters)) return parameters
		const clash = parameters.names.find((name) => variables.names.includes(name))
		if (clash) return err('#VALUE!', `Function ${fn}: $${clash} can't be both a variable and a parameter.`)
		const data = dataPoints(bind.value(args[3]), bind.value(args[4]), variables.names.length, fn)
		if (isCellError(data)) return data
		const p = parameters.names.length
		if (data.ys.length < p) return err('#NUM!', `Function ${fn} needs at least as many data points as parameters: it has ${data.ys.length} and ${p}.`)
		const startValue = optional(args, 5, bind)
		const start = startValue === undefined ? new Array<number>(p).fill(1) : numbersOf(startValue, fn, 6)
		if (isCellError(start)) return start
		if (start.length !== p) return err('#VALUE!', `Function ${fn} parameter 6 must give a start for each of the ${p} parameters.`)

		// The model as a function of the parameters and then the variables.
		const model = formulaOf(args[0], [...parameters.names, ...variables.names], bind, search, 1)
		const residuals = (q: readonly number[]) => data.xs.map((x, i) => model([...q, ...x]) - data.ys[i])
		const fitted = levenbergMarquardt(residuals, start)
		if (!fitted || fitted.sumOfSquares === Number.POSITIVE_INFINITY) {
			return search.firstError ?? err('#NUM!', `Function ${fn}: the model has no value at the start, ${start.join(', ')}.`)
		}
		const size = (q: readonly number[]) => sumOfSquares(residuals(q))
		const best = simplified(fitted.p, (candidate, current) => size(candidate) <= size(current))
		return perVariable(
			best.map((v) => v + 0),
			parameters
		)
	})
}

/*
	──────────────────────────────
	        The definitions
	──────────────────────────────
*/

/** MINIMIZE, MAXIMIZE, FINDROOT and CURVEFIT, for the registry. */
export const optimisationFunctions: FunctionDefinition[] = [
	defineNodes(
		'Math',
		'MINIMIZE(expression, variables, [constraint, …])',
		'Returns where an expression of $x (or {$x, $y}) is lowest and its value there; constraints are equations (==) or inequalities.',
		optimum('minimum', 'MINIMIZE')
	),
	defineNodes(
		'Math',
		'MAXIMIZE(expression, variables, [constraint, …])',
		'Returns where an expression of $x (or {$x, $y}) is highest and its value there; constraints are equations (==) or inequalities.',
		optimum('maximum', 'MAXIMIZE')
	),
	defineNodes(
		'Math',
		'FINDROOT(equation, variables, [start], [method])',
		'Returns where an equation (==) or expression of $x is 0, from a start or between two ends {a, b}; method "newton", "secant", "bisection" or "brent".',
		findRoot
	),
	defineNodes(
		'Statistical',
		'CURVEFIT(model, variables, parameters, known_x, known_y, [start])',
		'Returns the parameters that fit a model of $x to known data most closely (least squares).',
		curveFit
	)
]
