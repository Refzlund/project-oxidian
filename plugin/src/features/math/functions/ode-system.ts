/*
	──────────────────────────────
	   Differential equations, read
	──────────────────────────────
	What ODE and DSOLVE share: turning their equations, read as the trees written (`call: 'nodes'`), into a
	first-order system y' = f(t, y) of numbers. An equation is written with `==` and derivatives as
	`D($y, $t)` or `D($y, $t, 2)` (Math Q9); an argument that isn't an equation is the right-hand side of
	`D(unknown, variable) == …`, so `ODE(SIN($t) - $y, $y, $t, 0, 1, 10)` is `D($y, $t) == SIN($t) - $y`.

	→ KEY: the D(…) calls are read here, as notation, and never worked out: each becomes a slot the solver
	  fills, as a bound variable does (`formula-of.ts` `substitute`). So these functions need no derivative
	  of their own, and work whatever `D` itself does elsewhere.
	→ KEY: one equation per unknown, in the unknowns' order, each giving that unknown's highest derivative.
	  An equation not written solved for it (`D($y, $t) + $y == SIN($t)`) is solved for it numerically at
	  each step, which needs it to appear linearly: checked at the start and two points near it, refused
	  there saying to write it solved for D(…); and at every step, where an equation that stops being linear
	  in it has no value (NaN), so a wrong table is never given.
	→ KEY: an unknown of order k is k components of the state: itself, then its derivatives up to the
	  (k − 1)th. The initial values come in that order, unknown by unknown: `{y(t0), y'(t0)}` for one
	  second-order unknown.
	→ NOTE: the highest derivative of one unknown may not appear in another unknown's equation: that would
	  make the equations depend on each other's answers, which this reader doesn't solve.
*/

import { isCellError, type CellError } from '../../sheets/model'
import type { Binder } from '../../sheets/engine/functions/definition'
import { childNodes, type Node } from '../../sheets/engine/parse'
import { err } from '../../sheets/engine/values'
import { formulaOf, numberOf, type Search } from './formula-of'

/**
 * The functions that read derivatives as notation, each with the argument its equations are in: a `D(…)` there
 * is never called, so it counts as no unknown function even while `D` isn't one (`callsUnknownFunction`).
 */
export const derivativeNotation: ReadonlyMap<string, number> = new Map([
	['ODE', 0],
	['DSOLVE', 0]
])

/** The highest order a derivative may have. */
export const maxOrder = 10

/** The slot name for an unknown's derivative of an order: a name no `$variable` can have. */
export const derivativeName = (unknown: string, order: number): string => (order === 0 ? unknown : `${unknown}\u0001${order}`)

/** One equation, read: a tree of its own slots, and how to get its unknown's highest derivative from it. */
interface ReadEquation {
	/** The tree with every D(…) a slot: `left − right`, or the right-hand side alone. */
	tree: Node
	/** Whether `tree` IS the highest derivative's value (written solved for it), not an expression = 0. */
	solved: boolean
}

/** A differential equation system, read and ready to solve. */
export interface OdeSystem {
	/** The unknowns' names, without `$`. */
	unknowns: string[]
	/** Each unknown's order: the highest derivative written. */
	orders: number[]
	/** The state's slot names: each unknown and its derivatives below its order, unknown by unknown. */
	state: string[]
	/**
	 * The equations as trees of the variable, the state and each unknown's highest derivative (by
	 * `derivativeName`), for DSOLVE, which reads them as formulas of its own.
	 */
	equations: ReadEquation[]
}

/** A `D(unknown, variable[, order])` call's parts, or why it can't be read. */
function derivativeCall(node: Node & { type: 'call' }, unknowns: readonly string[], variable: string, bind: Binder, fn: string): { unknown: string; order: number } | CellError {
	const [what, by, order] = node.args
	if (node.args.length < 2 || node.args.length > 3 || what.type !== 'variable' || by.type !== 'variable') {
		return err('#VALUE!', `${fn}: write a derivative as D($y, $t), or D($y, $t, 2) for the second.`)
	}
	if (!unknowns.includes(what.name)) return err('#VALUE!', `${fn}: D($${what.name}, …) is the derivative of $${what.name}, which isn't one of the unknowns.`)
	if (by.name !== variable) return err('#VALUE!', `${fn}: D($${what.name}, $${by.name}) is taken along $${by.name}, but the equations are along $${variable}.`)
	if (!order) return { unknown: what.name, order: 1 }
	const value = numberOf(bind.value(order), fn, 1)
	if (isCellError(value)) return value
	if (!Number.isInteger(value) || value < 1 || value > maxOrder) return err('#VALUE!', `${fn}: a derivative's order is a whole number from 1 to ${maxOrder}.`)
	return { unknown: what.name, order: value }
}

/** A tree with each `D(…)` call a slot (a variable named by `derivativeName`), and the derivatives it holds. */
function slotted(node: Node, unknowns: readonly string[], variable: string, bind: Binder, fn: string, found: { unknown: string; order: number }[]): Node | CellError {
	if (node.type === 'call' && node.name === 'D') {
		const call = derivativeCall(node, unknowns, variable, bind, fn)
		if (isCellError(call)) return call
		found.push(call)
		return { type: 'variable', name: derivativeName(call.unknown, call.order), start: node.start, end: node.end }
	}
	if (childNodes(node).length === 0) return node
	let failed: CellError | null = null
	const map = (child: Node): Node => {
		const done = slotted(child, unknowns, variable, bind, fn, found)
		if (isCellError(done)) {
			failed ??= done
			return child
		}
		return done
	}
	let out: Node
	switch (node.type) {
		case 'call':
			out = { ...node, args: node.args.map(map) }
			break
		case 'array':
			out = { ...node, rows: node.rows.map((row) => row.map(map)) }
			break
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			out = { ...node, operand: map(node.operand) }
			break
		case 'range':
		case 'binary':
		case 'equation':
			out = { ...node, left: map(node.left), right: map(node.right) }
			break
		default:
			out = node
	}
	return failed ?? out
}

/**
 * @description Reads equations (an equation, a right-hand side, or an array of either: see the header).
 * @param node - the equations argument's tree
 * @param unknowns - the unknowns' names, in order
 * @param variable - the variable they're along, without `$`
 * @returns the system, or why it can't be read (`#VALUE!`)
 */
export function readOdeSystem(node: Node, unknowns: readonly string[], variable: string, bind: Binder, fn: string): OdeSystem | CellError {
	const written = node.type === 'array' ? node.rows.flat() : [node]
	if (written.length !== unknowns.length) {
		return err('#VALUE!', `${fn}: give one equation per unknown (${written.length} equation${written.length === 1 ? '' : 's'} for ${unknowns.length} unknown${unknowns.length === 1 ? '' : 's'}).`)
	}
	const read: { tree: Node; derivatives: { unknown: string; order: number }[]; explicit: boolean; left: Node | null }[] = []
	for (const [i, equation] of written.entries()) {
		const derivatives: { unknown: string; order: number }[] = []
		if (equation.type === 'equation') {
			const left = slotted(equation.left, unknowns, variable, bind, fn, derivatives)
			if (isCellError(left)) return left
			const right = slotted(equation.right, unknowns, variable, bind, fn, derivatives)
			if (isCellError(right)) return right
			read.push({ tree: { type: 'binary', op: '-', left, right, start: equation.start, end: equation.end }, derivatives, explicit: false, left })
		} else {
			const tree = slotted(equation, unknowns, variable, bind, fn, derivatives)
			if (isCellError(tree)) return tree
			// (A right-hand side alone: the first derivative of its own unknown, so it can't hold one of its own:
			// `D($y, $t) + 1` would be y' = y' + 1.)
			if (derivatives.some((d) => d.unknown === unknowns[i])) {
				return err('#VALUE!', `${fn}: equation ${i + 1} alone stands for D($${unknowns[i]}, $${variable}) == it, so it can't hold a derivative of $${unknowns[i]}; write it as an equation with ==.`)
			}
			derivatives.push({ unknown: unknowns[i], order: 1 })
			read.push({ tree, derivatives, explicit: true, left: null })
		}
	}

	const orders = unknowns.map((unknown) => Math.max(0, ...read.flatMap((r) => r.derivatives.filter((d) => d.unknown === unknown).map((d) => d.order))))
	for (const [i, unknown] of unknowns.entries()) {
		if (orders[i] === 0) return err('#VALUE!', `${fn}: no equation has a derivative of $${unknown}; write it as D($${unknown}, $${variable}).`)
		if (!read[i].derivatives.some((d) => d.unknown === unknown && d.order === orders[i])) {
			return err('#VALUE!', `${fn}: equation ${i + 1} must give D($${unknown}, $${variable}${orders[i] > 1 ? `, ${orders[i]}` : ''}), the highest derivative of $${unknown}.`)
		}
		for (const [j, other] of read.entries()) {
			if (j !== i && other.derivatives.some((d) => d.unknown === unknown && d.order === orders[i])) {
				return err('#VALUE!', `${fn}: equation ${j + 1} uses the highest derivative of $${unknown}, which equation ${i + 1} gives; write each equation without the others' highest derivatives.`)
			}
		}
	}
	const state = unknowns.flatMap((unknown, i) => Array.from({ length: orders[i] }, (_, order) => derivativeName(unknown, order)))
	const equations = read.map((r, i) => {
		// Written solved for the highest derivative: `D($y, $t, k) == f` with f free of it.
		const top = derivativeName(unknowns[i], orders[i])
		const isTop = (n: Node | null) => n?.type === 'variable' && n.name === top
		if (r.explicit) return { tree: r.tree, solved: true }
		const { left, right } = r.tree as Node & { type: 'binary' }
		if (isTop(left) && !reads(right, top)) return { tree: right, solved: true }
		if (isTop(right) && !reads(left, top)) return { tree: left, solved: true }
		return { tree: r.tree, solved: false }
	})
	return { unknowns: [...unknowns], orders, state, equations }
}

/** Whether a tree reads a slot (or variable) of this name. */
export function reads(node: Node, name: string): boolean {
	if (node.type === 'variable') return node.name === name
	return childNodes(node).some((child) => reads(child, name))
}

/**
 * @description The system as a function of numbers for the solver: the state's derivative at t, NaN where an
 * equation has no value. An equation not solved for its highest derivative is solved for it from three
 * evaluations, at 0, 1 and 2 for it; where it isn't linear in it (`linearIn`), or its coefficient is 0, the
 * equation has no value.
 * @param position - the equations' argument position, for messages
 */
export function systemFunction(system: OdeSystem, variable: string, bind: Binder, search: Search, position: number): (t: number, state: readonly number[]) => number[] {
	const tops = system.unknowns.map((unknown, i) => derivativeName(unknown, system.orders[i]))
	const names = [variable, ...system.state, ...tops]
	const formulas = system.equations.map((e) => formulaOf(e.tree, names, bind, search, position))
	const offsets = system.orders.map((_, i) => system.orders.slice(0, i).reduce((sum, k) => sum + k, 0))
	return (t, state) => {
		const derivative = new Array<number>(state.length)
		const highest = new Array<number>(tops.length).fill(0)
		const point = [t, ...state, ...highest]
		for (const [i, equation] of system.equations.entries()) {
			const at = 1 + state.length + i
			point[at] = 0
			const atZero = formulas[i](point)
			if (equation.solved) highest[i] = atZero
			else {
				point[at] = 1
				const atOne = formulas[i](point)
				point[at] = 2
				const atTwo = formulas[i](point)
				const slope = atOne - atZero
				highest[i] = slope === 0 || !linearIn(atZero, atOne, atTwo) ? Number.NaN : -atZero / slope
			}
			point[at] = 0
		}
		for (const [i, order] of system.orders.entries()) {
			const o = offsets[i]
			for (let j = 0; j < order - 1; j++) derivative[o + j] = state[o + j + 1]
			derivative[o + order - 1] = highest[i]
		}
		return derivative
	}
}

/**
 * @description Whether each equation not written solved for its highest derivative is linear in it, checked
 * at the start and two points near it (each with highest derivatives 0, 1 and 2): if not, why. A point near
 * the start where the equation has no value is skipped; the solver meets it if the solution does.
 * @param start - the variable's value and the state at the start
 */
export function checkLinear(system: OdeSystem, variable: string, bind: Binder, search: Search, position: number, start: readonly number[], fn: string): CellError | null {
	const tops = system.unknowns.map((unknown, i) => derivativeName(unknown, system.orders[i]))
	const names = [variable, ...system.state, ...tops]
	for (const [i, equation] of system.equations.entries()) {
		if (equation.solved) continue
		const f = formulaOf(equation.tree, names, bind, search, position)
		const linearNear = (near: readonly number[], required: boolean) => {
			const at = (h: number) => {
				const point = [...near, ...tops.map(() => 0)]
				point[start.length + i] = h
				return f(point)
			}
			const [f0, f1, f2] = [at(0), at(1), at(2)]
			if (![f0, f1, f2].every(Number.isFinite)) return !required
			return linearIn(f0, f1, f2)
		}
		// (Near: shifted by irrational-looking amounts, so a term that vanishes at the start, as $y·D($y, $t)² from
		// y = 0 does, shows there.)
		const linear =
			linearNear(start, true) &&
			linearNear(start.map((v, j) => v + 0.6180339887 * (j + 1)), false) &&
			linearNear(start.map((v, j) => v - 0.7548776662 * (j + 1)), false)
		if (!linear) {
			const order = system.orders[i]
			return err('#VALUE!', `${fn}: write equation ${i + 1} solved for D($${system.unknowns[i]}, $${variable}${order > 1 ? `, ${order}` : ''}), as D(…) == …: as written it can't be solved for it.`)
		}
	}
	return null
}

/** Whether three values of an equation, at 0, 1 and 2 for its highest derivative, lie on a line (to rounding). */
function linearIn(atZero: number, atOne: number, atTwo: number): boolean {
	return Math.abs(atTwo - 2 * atOne + atZero) <= 1e-9 * Math.max(1, Math.abs(atZero), Math.abs(atOne), Math.abs(atTwo))
}
