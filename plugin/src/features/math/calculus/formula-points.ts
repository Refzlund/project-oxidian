/*
	──────────────────────────────
	   A formula of $x, at numbers
	──────────────────────────────
	The calculus functions' numeric way for a formula the maths worker can't take: a function no symbolic
	engine knows around the unknown (`INTEGRAL(GAMMA($x), $x, 1, 2)`, `D(BESSELJ($x, 1), $x, 1, 2)`). The
	unknown is put into the argument tree as a number, and the tree is worked out by the call's binder as
	any argument is, by the one evaluator, so the formula may use every function, a note's variables, `{{…}}`
	and a sheet's cells.

	→ KEY: it runs on the main thread, as every note calculation does: it reads the note and the cells, which
	  only the main thread has. So it has a budget, 20,000 evaluations and 150 ms, past which the answer is
	  `#NUM!` saying so: typing never freezes. The evaluation count is the same on every device; the time
	  isn't, so a calculation near the time limit (an infinite PRODUCTOF reads 16,384 factors) can answer
	  on a fast device and stop on a slow one.
	→ KEY: an infinite sum or product reads its terms in decimals even inside EXACTLY (`inDecimals`): its answer
	  is a decimal however they come out, and it reads thousands of them. `EXACTLY(SUMOF(1/FACT($k), $k, 0, ∞))`
	  read 4,096 exact factorials, each longer than the last, and stopped on the time limit where it is e
	  outside. Everything else keeps exact mode, where an exact point can be a number a float has none for
	  (`1/FACT(500)` in a finite sum, `FACT(200)/FACT(199)` in an integrand).
	→ KEY: a point where the formula has no value (an error) is NaN to the numeric method, as a pole is; the
	  first such error is kept for the message.
	→ KEY: a formula that meets an answer still being worked out (`#BUSY!`) stops at once with it, so the
	  calculation shows as pending and runs again when the answer arrives. A formula whose worker function
	  reads the unknown would ask a new job at every point, so `workerCallReading` refuses it beforehand.
	→ TODO(calculus residual: one formula-of-x module): `math/functions/formula-of.ts` (MINIMIZE, FINDROOT)
	  does the same for its searches, with limits shared by nested searches; this file should become a use of
	  it. Kept apart while the two branches landed separately.
*/

import { functionDefinitions } from '../../sheets/engine/functions/registry'
import type { Binder } from '../../sheets/engine/functions/definition'
import { childNodes, type Node } from '../../sheets/engine/parse'
import { err, isMulti, toMatrix, type Value } from '../../sheets/engine/values'
import { isBusy, isCellError, type CellError } from '../../sheets/model'
import { isRich } from '../value'
import { exactFloat } from './real-function'

/** How much one numeric calculation may do on the main thread. */
export interface PointLimits {
	/** The most evaluations of the formula. */
	maxEvaluations: number
	/** The most milliseconds. */
	timeLimitMs: number
	/** The clock, in ms. */
	now: () => number
}

/** The limits every main-thread calculation runs within. */
export const pointLimits: PointLimits = { maxEvaluations: 20_000, timeLimitMs: 150, now: () => performance.now() }

/** Thrown inside a calculation to end it with an answer: out of budget, or pending. */
export class Stopped {
	constructor(readonly answer: CellError) {}
}

/** A formula of one unknown as a function of numbers, with what its evaluation met. */
export interface PointFunction {
	/** The formula's value with the unknown at `x`; NaN where it has none. @throws Stopped past the budget or when pending */
	at(x: number): number
	/** The first error the formula gave at a point, for the message when there was no answer. */
	readonly firstError: CellError | null
}

/**
 * @description A formula as a function of the number its unknown stands for.
 * @param node - the formula as written
 * @param name - the unknown, without `$`
 * @param fn - the function asking, for messages
 */
export function pointFunction(node: Node, name: string, bind: Binder, fn: string, limits: PointLimits = pointLimits): PointFunction {
	let evaluations = 0
	let firstError: CellError | null = null
	const deadline = limits.now() + limits.timeLimitMs
	return {
		at(x: number): number {
			evaluations++
			if (evaluations > limits.maxEvaluations) throw new Stopped(err('#NUM!', `${fn} needed more than ${limits.maxEvaluations.toLocaleString('en')} evaluations and stopped.`))
			// (The clock is read every 32 evaluations: reading it costs about as much as a short formula.)
			if (evaluations % 32 === 0 && limits.now() > deadline) {
				throw new Stopped(err('#NUM!', `${fn} took longer than ${limits.timeLimitMs} ms to work out and stopped, so typing doesn’t freeze.`))
			}
			const value = bind.value(withNumber(node, name, x))
			if (isBusy(value)) throw new Stopped(value)
			const number = numberOf(value)
			if (Number.isNaN(number) && isCellError(value)) firstError ??= value
			return number
		},
		get firstError() {
			return firstError
		}
	}
}

/**
 * @description The same binder with `value` outside exact mode (`Binder.decimally`), for a method whose
 * answer is a decimal however its points come out: inside EXACTLY too, so its points cost no exact work.
 * @example pointFunction(node, 'k', inDecimals(bind), 'SUMOF') // FACT($k) as Sheets' float, also inside EXACTLY
 */
export function inDecimals(bind: Binder): Binder {
	const { decimally } = bind
	return decimally ? { ...bind, value: (node) => decimally(node) } : bind
}

/**
 * @description Runs a numeric calculation, turning a `Stopped` into its answer.
 * @returns what `work` returns, or the answer that stopped it
 */
export function runPoints(work: () => Value): Value {
	try {
		return work()
	} catch (thrown) {
		if (thrown instanceof Stopped) return thrown.answer
		throw thrown
	}
}

/** A tree with every `$name` replaced by a number. */
function withNumber(node: Node, name: string, x: number): Node {
	switch (node.type) {
		case 'variable':
			return node.name === name ? { type: 'number', value: x, start: node.start, end: node.end } : node
		case 'call':
			return { ...node, args: node.args.map((arg) => withNumber(arg, name, x)) }
		case 'array':
			return { ...node, rows: node.rows.map((row) => row.map((cell) => withNumber(cell, name, x))) }
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return { ...node, operand: withNumber(node.operand, name, x) }
		case 'range':
		case 'binary':
		case 'equation':
			return { ...node, left: withNumber(node.left, name, x), right: withNumber(node.right, name, x) }
		default:
			return node
	}
}

/** A value as the number a numeric method works with: NaN for an error, text, TRUE/FALSE or a list of several. */
function numberOf(value: Value): number {
	if (isMulti(value)) {
		const matrix = toMatrix(value)
		return matrix.length === 1 && matrix[0].length === 1 ? numberOf(matrix[0][0]) : Number.NaN
	}
	if (value === null) return 0
	if (typeof value === 'number') return value
	if (isRich(value)) {
		if (value.kind === 'exact') return exactFloat(value.num, value.den)
		if (value.kind === 'complex') return value.im === 0 ? value.re : Number.NaN
	}
	return Number.NaN
}

/**
 * @description The first call to a function that runs in the maths worker (SIMPLIFY, INTEGRAL…) whose
 * arguments read `$name`, or null: worked out at every point, it would ask a new job each time.
 */
export function workerCallReading(node: Node, name: string): string | null {
	if (node.type === 'call' && functionDefinitions.get(node.name)?.engine === 'worker' && reads(node, name)) return node.name
	for (const child of childNodes(node)) {
		const found = workerCallReading(child, name)
		if (found) return found
	}
	return null
}

/** Whether a tree reads `$name`. */
export function reads(node: Node, name: string): boolean {
	if (node.type === 'variable') return node.name === name
	return childNodes(node).some((child) => reads(child, name))
}
