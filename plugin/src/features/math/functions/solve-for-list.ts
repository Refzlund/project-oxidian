/*
	──────────────────────────────
	    SOLVE for a list unknown
	──────────────────────────────
	`SOLVE(MMULT($A, $v) == {5; 6}, $v)`: an equation that reads a list (one written out, or a variable or
	range holding one) can't be sent to nerdamer, so SOLVE solves it here, for `$v` as a list, where the
	equation is linear in it (`linear/probed-system.ts`, which solves by LINSOLVE's elimination). The answer
	is the list itself, exact where the equation's numbers are, so it can be used as a vector again.

	→ KEY: `$v`'s shape is written nowhere, so it is searched for: a column, then a row, of 1, 2, 3…
	  entries. The answer's shape is the first the equation can be worked out with AND has exactly one
	  solution in. A short list spreads over a longer one (`{0} + {1; 2}` is `{1; 2}`), so `$x * {1; 2} ==
	  {3; 6}` gives 3 (one entry fits) and `$v + {1; 2} == {3; 5}` gives `{2; 3}` (one entry can't).
	→ The search stops at the larger of the first workable shape's length and the number of equations it
	  gives, and never passes 64 entries.
	→ NOTE: only an equation the scalar route refuses comes here (`solve.ts`), so no answer SOLVE gave
	  before changes.
*/

import type { Binder } from '../../sheets/engine/functions/definition'
import { childNodes, mapChildNodes, type Node } from '../../sheets/engine/parse'
import { err, isMulti, toMatrix, type Value } from '../../sheets/engine/values'
import { isBusy, isCellError, type CellError } from '../../sheets/model'
import { entryOf, type Entry } from '../linear/field'
import { probedLinearSolution, type ProbedSolution } from '../linear/probed-system'
import { exact, type Scalar } from '../value'
import { exactLiterals } from './exactly'

/** The longest list the search tries. */
const longest = 64

/** A shape the unknown may take: a column (`columns` 1) or a row (`rows` 1). */
interface Shape {
	readonly rows: number
	readonly columns: number
}

/**
 * Whether an equation reads a list: some part of it that holds no unknown is worth more than one value
 * (`{5; 6}`, a `$A` assigned a matrix, a range).
 */
export function readsList(node: Node, bind: Binder): boolean {
	if (!readsUnknown(node, bind)) return isMulti(bind.value(node))
	return childNodes(node).some((child) => readsList(child, bind))
}

/** Whether a tree reads a `$name` nothing assigns at the call's place. */
const readsUnknown = (node: Node, bind: Binder): boolean => unknownsIn(node, bind).length > 0

/** The `$name`s a tree reads that nothing assigns at the call's place, in written order, without `$`. */
function unknownsIn(node: Node, bind: Binder): string[] {
	if (node.type === 'variable') return bind.variable(node.name) === undefined ? [node.name] : []
	return childNodes(node).flatMap((child) => unknownsIn(child, bind))
}

/**
 * @description SOLVE of an equation in lists, for `$name` as a list (see the header).
 * @param target - the equation, or an expression that is to be 0
 * @param name - the unknown, without `$`
 * @returns the list (a lone value for a one-entry list), `#BUSY!` while a value it reads is worked out,
 *   or an error saying why there is no single solution
 */
export function solveForList(target: Node, name: string, bind: Binder): Value {
	// Another unknown leaves every shape unworkable, and its name says more than any shape's error.
	const other = unknownsIn(target, bind).find((unknown) => unknown !== name)
	if (other !== undefined) return err('#VALUE!', `SOLVE solves an equation in lists for one unknown; this one also has $${other}.`)

	const difference = exactLiterals(target.type === 'equation' ? { type: 'binary', op: '-', left: target.left, right: target.right, start: target.start, end: target.end } : target)
	const valueAt = (point: readonly Scalar[], shape: Shape) => bind.exactly(substituted(difference, name, listNode(point, shape)))

	const outcomes = new Set<ProbedSolution<CellError>['kind']>()
	const refusals: CellError[] = []
	let bound = longest
	let searched = false
	for (let length = 1; length <= bound; length++) {
		for (const shape of shapesOf(length)) {
			const origin = valueAt(zeros(length), shape)
			if (isBusy(origin)) return origin
			const refusal = errorIn(origin)
			if (refusal) {
				refusals.push(refusal)
				continue
			}
			// The first shape that can be worked out bounds the search: no longer than it and the equations it gives.
			if (!searched) bound = Math.min(longest, Math.max(length, toMatrix(origin).flat().length))
			searched = true
			const outcome = probedLinearSolution<CellError>(length, (point) => {
				const value = valueAt(point, shape)
				if (isBusy(value)) return { stop: value }
				return isCellError(value) ? null : entriesOf(value)
			})
			if (outcome.kind === 'stopped') return outcome.stop
			if (outcome.kind === 'solved') return listAnswer(outcome.values, shape)
			outcomes.add(outcome.kind)
		}
	}
	return noSolution(name, outcomes, refusals)
}

/**
 * The first error in a value, a lone one or an entry of a list: a shape whose origin holds one can't be worked
 * out. An error meeting a list is a list of errors (`MMULT(…) - {1; 2}` where MMULT refuses the shape), as in
 * Sheets, so a lone-error test alone would take the shape for one that isn't linear.
 */
function errorIn(value: Value): CellError | undefined {
	return isCellError(value) ? value : toMatrix(value).flat().find(isCellError)
}

/** The shapes a list of `length` entries may take: a column, and (longer than one) a row. */
const shapesOf = (length: number): Shape[] =>
	length === 1
		? [{ rows: 1, columns: 1 }]
		: [
				{ rows: length, columns: 1 },
				{ rows: 1, columns: length }
			]

/** `length` exact zeros. */
const zeros = (length: number): Scalar[] => Array.from({ length }, () => exact(0n))

/** A list written out from its values, in `shape`, row by row. */
function listNode(values: readonly Scalar[], { rows, columns }: Shape): Node {
	const cells = Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c): Node => ({ type: 'value', value: values[r * columns + c], start: 0, end: 0 })))
	return { type: 'array', rows: cells, start: 0, end: 0 }
}

/** A tree with every `$name` in it replaced by `replacement`. */
function substituted(node: Node, name: string, replacement: Node): Node {
	if (node.type === 'variable' && node.name === name) return replacement
	return mapChildNodes(node, (child) => substituted(child, name, replacement))
}

/** A value's entries row by row, as linear algebra reads them; `null` if one isn't a number. */
function entriesOf(value: Value): Entry[] | null {
	const entries: Entry[] = []
	for (const scalar of toMatrix(value).flat()) {
		const entry = entryOf(scalar, 'SOLVE', 1)
		if (isCellError(entry)) return null
		entries.push(entry)
	}
	return entries
}

/** The solution in the unknown's shape: a lone value for one entry, else a column or a row. */
function listAnswer(values: readonly Scalar[], { rows, columns }: Shape): Value {
	if (values.length === 1) return values[0]
	return Array.from({ length: rows }, (_, r) => values.slice(r * columns, (r + 1) * columns))
}

/**
 * Why no shape gave one solution, most telling first: free entries, a non-linear equation, a
 * contradiction; or, where no shape could be worked out at all, that error when every shape gave the same.
 */
function noSolution(name: string, outcomes: ReadonlySet<string>, refusals: readonly CellError[]): CellError {
	if (outcomes.has('many')) return err('#VALUE!', `SOLVE: $${name} has many solutions here. Give its entries as unknowns to see them, as in SOLVE({…}, {$a, $b}).`)
	if (outcomes.has('not linear')) {
		return err('#VALUE!', `SOLVE solves for a list such as $${name} only where the equation is linear in it; give its entries as unknowns instead, as in SOLVE({$a^2 == 4, $b^2 == 9}, {$a, $b}).`)
	}
	if (outcomes.has('none')) return err('#VALUE!', `SOLVE found no list $${name} that solves it.`)
	const [first] = refusals
	if (first && refusals.every((refusal) => refusal.error === first.error && refusal.message === first.message)) return first
	return err('#VALUE!', `SOLVE couldn't work this out with $${name} as a list of up to ${longest} entries.`)
}
