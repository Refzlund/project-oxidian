/*
	──────────────────────────────
	        SOLVE and INTERVAL
	──────────────────────────────
	SOLVE gives every solution, worked out in the maths worker (`engines/jobs/nerdamer-solve.ts`):

	| SOLVE(…)                                        | gives                                         |
	|-------------------------------------------------|-----------------------------------------------|
	| `$r^2 == 49, $r`                                | every root, a list: `-7, 7`                   |
	| `$x^2 + 1, $x` (an expression)                  | the roots of expression == 0: `-1i, 1i`       |
	| `$x^2 < 4, $x` (`<`, `<=`, `>`, `>=`)            | where it holds: `INTERVAL(-2, 2)`, or a list  |
	| `{$a + $b == 10, $a - $b == 2}, {$a, $b}`       | each solution a row of the unknowns' values   |
	| `MMULT($A, $v) == {5; 6}, $v` (reads a list)     | the list $v, if linear (`solve-for-list.ts`)    |

	INTERVAL(lo, hi, [lo_open], [hi_open]) makes the interval SOLVE writes, so an inserted answer calculates
	again; an end may be ∞ (`math/infinity.ts`).

	→ KEY: an equation is written with `==` inside SOLVE (Math Q9): a plain ` = ` would start the answer.
	→ KEY: like the other symbolic functions, SOLVE sees an unassigned `$x` as an unknown (Math Q1, Q2) and
	  reads written decimals exactly (`expressionArgument`).
	→ NOTE: neither name is a Google Sheets function (`registry-names.test.ts`); formulas using them export
	  to xlsx as their values (`sheets/xlsx-write.ts`).
*/

import { defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import type { Node } from '../../sheets/engine/parse'
import { err, isMulti, toBoolean, toScalar, type Value } from '../../sheets/engine/values'
import { isCellError, type CellError } from '../../sheets/model'
import { infinityArgument, isInfinite } from '../infinity'
import { exactToNumber } from '../kinds/exact'
import { jobValue } from '../job-function'
import type { SymNode } from '../symbolic/node'
import { interval, isRich, type Scalar } from '../value'
import { argumentBinder } from './formula-of'
import { readsList, solveForList } from './solve-for-list'
import { expressionArgument, unknownArgument } from './symbolic'

/** The inequality operators SOLVE takes. */
const inequalities = new Set(['<', '<=', '>', '>='])

/** An equation's two sides as trees, or an error. An expression on its own is `expression == 0`. */
function sidesArgument(node: Node, bind: Binder): [SymNode, SymNode] | CellError {
	const [leftNode, rightNode] = node.type === 'equation' ? [node.left, node.right] : [node, null]
	const left = expressionArgument(leftNode, bind)
	if (isCellError(left)) return left
	if (!rightNode) return [left, { type: 'value', value: 0 }]
	const right = expressionArgument(rightNode, bind)
	return isCellError(right) ? right : [left, right]
}

/** The unknowns of `{$a, $b}` (or one `$a`), in order, or an error: each a `$name`, none twice. */
function unknownsArgument(node: Node): string[] | CellError {
	const written = node.type === 'array' ? node.rows.flat() : [node]
	const names: string[] = []
	for (const element of written) {
		const name = unknownArgument(element, 'SOLVE')
		if (isCellError(name)) return name
		if (names.includes(name)) return err('#VALUE!', `SOLVE is given $${name} twice.`)
		names.push(name)
	}
	return names
}

/** SOLVE: every solution of an equation, an inequality or a system (see the header). */
function solve(args: Node[], outer: Binder): Value {
	const [target, unknown] = args
	// The unknowns are SOLVE's own in what it solves, whatever the note assigns (`argumentBinder`).
	const bind = argumentBinder({ name: 'SOLVE', args }, 0, outer)
	if (target.type === 'array') return solveSystem(target.rows.flat(), unknown, bind)
	if (unknown.type === 'array') return err('#VALUE!', 'SOLVE takes one unknown for one equation; give a list of equations to solve for several.')
	const name = unknownArgument(unknown, 'SOLVE')
	if (isCellError(name)) return name

	if (target.type === 'binary' && inequalities.has(target.op)) {
		const left = expressionArgument(target.left, bind)
		if (isCellError(left)) return left
		const right = expressionArgument(target.right, bind)
		if (isCellError(right)) return right
		return jobValue('nerdamer.solveInequality', [left, target.op, right, name])
	}
	const sides = sidesArgument(target, bind)
	if (!isCellError(sides)) return jobValue('nerdamer.solve', [...sides, name])
	// nerdamer can't hold a list, so an equation that reads one is solved here, for $x as a list.
	return readsList(target, bind) ? solveForList(target, name, bind) : sides
}

/** SOLVE of a system: its equations (each `==`, or an expression that is 0) for the unknowns listed. */
function solveSystem(written: Node[], unknown: Node, bind: Binder): Value {
	const names = unknownsArgument(unknown)
	if (isCellError(names)) return names
	const equations: [SymNode, SymNode][] = []
	for (const node of written) {
		const sides = sidesArgument(node, bind)
		if (isCellError(sides)) return sides
		equations.push(sides)
	}
	return jobValue('nerdamer.solveSystem', [equations, names])
}

/**
 * An interval's end: a number (a float or an exact fraction) or ±∞, read as a bound (`infinityArgument`);
 * an error for anything else.
 * @param position - 1 or 2, for the message
 */
function endArgument(node: Node, bind: Binder, position: number): Scalar | CellError {
	const value = infinityArgument(node, bind)
	if (isCellError(value)) return value
	const scalar = isMulti(value) ? null : toScalar(value)
	if (isCellError(scalar)) return scalar
	const isNumber = (typeof scalar === 'number' && !Number.isNaN(scalar)) || (isRich(scalar) && scalar.kind === 'exact')
	if (isNumber) return scalar
	return err('#VALUE!', `Function INTERVAL parameter ${position} must be a number or ∞.`)
}

/** Whether an end is open: TRUE/FALSE (or a number), FALSE when left out. */
function openArgument(node: Node | undefined, bind: Binder, position: number): boolean | CellError {
	if (!node || node.type === 'empty') return false
	const value = bind.value(node)
	if (isCellError(value)) return value
	return toBoolean(toScalar(value), 'INTERVAL', position)
}

/** INTERVAL: the values between two ends; an end that is ∞ is always open, as no number reaches it. */
function intervalFunction([loNode, hiNode, loOpenNode, hiOpenNode]: Node[], bind: Binder): Value {
	const lo = endArgument(loNode, bind, 1)
	if (isCellError(lo)) return lo
	const hi = endArgument(hiNode, bind, 2)
	if (isCellError(hi)) return hi
	const loOpen = openArgument(loOpenNode, bind, 3)
	if (isCellError(loOpen)) return loOpen
	const hiOpen = openArgument(hiOpenNode, bind, 4)
	if (isCellError(hiOpen)) return hiOpen
	if (endNumber(lo) > endNumber(hi)) return err('#NUM!', 'Function INTERVAL: the lower end is above the upper end.')
	// From an end to itself leaving it out holds nothing (`INTERVAL(1, 1, TRUE)`, `INTERVAL(∞, ∞)`): no interval.
	const empty = endNumber(lo) === endNumber(hi) && (loOpen || hiOpen || isInfinite(lo))
	if (empty) return err('#NUM!', 'Function INTERVAL: from an end to itself, leaving the end out, is empty.')
	return interval(lo, hi, loOpen || isInfinite(lo), hiOpen || isInfinite(hi))
}

/** An end's size, for comparing the two. */
const endNumber = (end: Scalar): number => (typeof end === 'number' ? end : isRich(end) && end.kind === 'exact' ? exactToNumber(end) : Number.NaN)

/** SOLVE and INTERVAL, for the registry. */
export const solveFunctions: FunctionDefinition[] = [
	defineNodes('Math', 'SOLVE(equation, unknown)', 'Every solution: SOLVE($r^2 == 49, $r) is -7, 7. An inequality gives where it holds; a list of equations and of unknowns solves a system.', solve, {
		engine: 'worker'
	}),
	defineNodes('Math', 'INTERVAL(lo, hi, [lo_open], [hi_open])', 'The values from lo to hi; an end may be ∞, and is left out where its flag is TRUE.', intervalFunction)
]
