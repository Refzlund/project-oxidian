/*
	──────────────────────────────
	   A formula of $x, as a function
	──────────────────────────────
	What MINIMIZE, MAXIMIZE, FINDROOT and CURVEFIT share: reading the variables they bind (`$x`, `{$x, $y}`)
	and their constraints from the argument trees (`call: 'nodes'`), and turning a formula of those variables
	into a function of numbers that the searches in `math/numerics/` call thousands of times.

	→ KEY: a bound variable is put into the tree as its value (`substitute`), and the tree is worked out by the
	  binder as any argument is, by the one evaluator, in a note, a formula or a cell alike. So the formula
	  may use every function, `{{…}}`, a note's variables and a sheet's cells, as a
	  plot's curve does (`plots/plot-model.ts`), and nothing is worked out twice in two ways.
	→ KEY: the function binds its variables: a note's `$x = 3` above doesn't fix `$x` in `MINIMIZE(… $x …, $x)`
	  (Math Q3: "except where the maths binds it"), and a cell's named `$x` doesn't either. A nested search (or
	  SUBS) that binds the same name binds its own where it is its own (`Scope`): the outer value doesn't reach
	  into its formula, but does reach its start. The symbolic and calculus functions (D, SOLVE, SUBS…) follow
	  the same table through `argumentBinder`, so there is one rule for every function that binds a name.
	→ KEY: a point where the formula has no value (LN of a negative, an error) is a point the search can't use
	  (NaN), not the answer; the first such error is kept, and is the answer if no point had a value.
	→ KEY: every search runs within a limit (`searchLimits`): a number of evaluations, the same on every
	  device, and a time, shared with any search nested inside it, which keeps typing from freezing on a slow
	  formula. Past either the answer is `#NUM!` saying so, never a different number. The time is not the
	  same on every device: a search that needs most of it (a constrained one in four variables, 40–130 ms
	  here, 324 ms once under load) can answer `#NUM!` on a slower phone or a busy moment, and a note with
	  several such searches spends that time on each, per recalculation.
	→ KEY: a formula that meets an answer still being worked out (`#BUSY!`, a maths job) ends the search at
	  once with that answer, so the calculation shows as pending and runs again when the job is done.
	→ NOTE: the formula runs on the main thread, as every note calculation does: it reads the note, cells and
	  references, which only the main thread has, so it can't be a worker job ("Maths that never blocks
	  typing"). The limits are what keep it from blocking.
*/

import { isBusy, isCellError, type CellError } from '../../sheets/model'
import type { Binder } from '../../sheets/engine/functions/definition'
import { childNodes, type Node } from '../../sheets/engine/parse'
import { err, isMatrix, isRange, toMatrix, type Scalar, type Value } from '../../sheets/engine/values'
import { richToNumber } from '../coerce'
import { isRich } from '../value'

/*
	──────────────────────────────
	           Limits
	──────────────────────────────
*/

/** How much work one search may do. Changed only by tests (`withSearchLimits`). */
export interface SearchLimits {
	/** The most evaluations of its formulas (the objective and each constraint count alike). */
	maxEvaluations: number
	/** The most milliseconds, for the search and any search nested in it. */
	timeLimitMs: number
	/** The clock, in ms. */
	now: () => number
}

/**
 * The limits every search runs within. Measured: a minimum in one variable takes about 450 evaluations, a
 * root about 800, Rosenbrock's valley about 1,800 and a constrained search in four variables (Hock–Schittkowski
 * 71) 37–38,000, which 100,000 holds with room; but that search takes 40–130 ms, so on a slow device the
 * time limit, not the count, is what stops it. The note evaluator takes 1–5 µs per evaluation of a typical
 * formula; 300 ms is a plot's time to draw (`plots/plot-view.svelte.ts`), and stops slower formulas sooner.
 */
const defaultLimits: SearchLimits = { maxEvaluations: 100_000, timeLimitMs: 300, now: () => performance.now() }

/** The limits in force. */
let limits: SearchLimits = defaultLimits

/** The deadline of the outermost search running, which a nested one shares; null when none runs. */
let activeDeadline: number | null = null

/**
 * @description Runs `work` with other limits, for tests (a clock that moves per evaluation, a small budget).
 * @returns what `work` returns
 */
export function withSearchLimits<T>(override: Partial<SearchLimits>, work: () => T): T {
	const saved = limits
	limits = { ...saved, ...override }
	try {
		return work()
	} finally {
		limits = saved
	}
}

/** Whether a search has run out of time since the outermost one started (see `Search.checkTime`). */
let timedOut = false

/** The answer of a search that ran out of time. */
function timeOut(fn: string): CellError {
	return err('#NUM!', `${fn} took longer than ${limits.timeLimitMs} ms to work out and stopped, so typing doesn't freeze.`)
}

/** Thrown inside a search to end it with an answer: out of evaluations or time, or an answer still pending. */
class Stopped {
	constructor(readonly answer: CellError) {}
}

/** One search's bookkeeping: what it has spent, and the first error its formulas met. */
export class Search {
	evaluations = 0
	/** The first error a formula gave at some point, the answer when no point had a value. */
	firstError: CellError | null = null
	/** Whether some point had a value: then a failure is the search's (no root), not the formula's error. */
	anyValue = false
	readonly #deadline: number

	/**
	 * @param fn - the function searching, for messages
	 * @param deadline - when it must stop, in the clock's ms
	 */
	constructor(
		readonly fn: string,
		deadline: number
	) {
		this.#deadline = deadline
	}

	/** Counts one evaluation; throws `Stopped` past the limits. */
	count(): void {
		this.evaluations++
		if (this.evaluations > limits.maxEvaluations) {
			throw new Stopped(err('#NUM!', `${this.fn} needed more than ${limits.maxEvaluations.toLocaleString('en')} evaluations and stopped.`))
		}
		// (The clock is read every 32 evaluations: reading it costs about as much as a short formula.)
		if (this.evaluations % 32 === 0) this.checkTime()
	}

	/**
	 * Throws `Stopped` when the deadline has passed. Also called after each evaluation once some search ran out
	 * of time (`timedOut`): a search nested in this one stopped, and since they share the deadline this one
	 * must stop too, rather than run 32 more evaluations, each starting a nested search that stops at once.
	 */
	checkTime(): void {
		if (limits.now() > this.#deadline) {
			timedOut = true
			throw new Stopped(timeOut(this.fn))
		}
	}

	/** Ends the search with an answer still being worked out. */
	pending(answer: CellError): never {
		throw new Stopped(answer)
	}
}

/**
 * @description Runs a search: gives it a `Search` whose deadline is the earlier of its own time limit and the
 * deadline of a search it is nested in, and turns its `Stopped` into the answer.
 * @param fn - the function's name, for messages
 * @param work - the search; returns the function's answer
 * @returns the answer, or the error that stopped the search
 */
export function runSearch(fn: string, work: (search: Search) => Value): Value {
	const outer = activeDeadline
	// (Nested in a search whose time is already up, this one stops after its first evaluation: `timedOut`.)
	const deadline = Math.min(outer ?? Number.POSITIVE_INFINITY, limits.now() + limits.timeLimitMs)
	activeDeadline = deadline
	try {
		return work(new Search(fn, deadline))
	} catch (thrown) {
		if (thrown instanceof Stopped) return thrown.answer
		throw thrown
	} finally {
		activeDeadline = outer
		if (outer === null) timedOut = false
	}
}

/*
	──────────────────────────────
	   Variables and constraints
	──────────────────────────────
*/

/** The variables a function binds, as written. */
export interface Variables {
	/** Their names without `$`, in order. */
	names: string[]
	/** Written as a column (`{$x; $y}`), so answers per variable come as a column too. */
	column: boolean
}

/**
 * @description The variables argument: `$x`, or an array of distinct `$name`s in one row or one column.
 * @param position - the argument's 1-based position, for messages
 */
export function variablesArgument(node: Node, fn: string, position: number, what = 'variables'): Variables | CellError {
	const wrong = err('#VALUE!', `Function ${fn} parameter ${position} must be the ${what}, written $x or {$x, $y}.`)
	if (node.type === 'variable') return { names: [node.name], column: false }
	if (node.type !== 'array') return wrong
	const cells = node.rows.flat()
	const column = node.rows.length > 1
	if (column && node.rows.some((row) => row.length !== 1)) return wrong
	const names: string[] = []
	for (const cell of cells) {
		if (cell.type !== 'variable') return wrong
		if (names.includes(cell.name)) return err('#VALUE!', `Function ${fn} parameter ${position} names $${cell.name} twice.`)
		names.push(cell.name)
	}
	return { names, column }
}

/** Whether a tree reads one of the names as a variable. */
export function readsAny(node: Node, names: readonly string[]): boolean {
	if (node.type === 'variable') return names.includes(node.name)
	return childNodes(node).some((child) => readsAny(child, names))
}

/** The constraints read from arguments: bounds on single variables, and every other one as a formula. */
export interface ConstraintTrees {
	/** Each variable's lower bound, −∞ where it has none. */
	lo: number[]
	/** Each variable's upper bound, +∞ where it has none. */
	hi: number[]
	/** Formulas h with h = 0. */
	equalities: Node[]
	/** Formulas g with g ≤ 0. */
	inequalities: Node[]
}

/** The comparisons a constraint may use, with whether the left side is the smaller. */
const inequalitySides: Readonly<Record<string, 'left-smaller' | 'right-smaller'>> = {
	'<': 'left-smaller',
	'<=': 'left-smaller',
	'>': 'right-smaller',
	'>=': 'right-smaller'
}

/** `left − right` as a tree, spanning both. */
function difference(left: Node, right: Node): Node {
	return { type: 'binary', op: '-', left, right, start: left.start, end: right.end }
}

/**
 * @description Constraint arguments: each an equation (`a == b`), an inequality (`a <= b`, `a > b`, …; a
 * strict one is taken as its closure) or an array of inequalities. One that compares a bound variable alone
 * with something that reads none (`$x >= 0`, `1 < $y`) is a bound; the rest are formulas.
 * @param nodes - the constraint arguments' trees
 * @param names - the bound variables
 * @param firstPosition - the 1-based position of the first, for messages
 */
export function constraintsArgument(
	nodes: readonly Node[],
	names: readonly string[],
	bind: Binder,
	fn: string,
	firstPosition: number
): ConstraintTrees | CellError {
	const read: ConstraintTrees = {
		lo: names.map(() => Number.NEGATIVE_INFINITY),
		hi: names.map(() => Number.POSITIVE_INFINITY),
		equalities: [],
		inequalities: []
	}
	const one = (node: Node, position: number): CellError | null => {
		if (node.type === 'empty') return null
		if (node.type === 'array') {
			for (const cell of node.rows.flat()) {
				const problem = one(cell, position)
				if (problem) return problem
			}
			return null
		}
		if (node.type === 'equation') {
			read.equalities.push(difference(node.left, node.right))
			return null
		}
		const side = node.type === 'binary' ? inequalitySides[node.op] : undefined
		if (node.type !== 'binary' || !side) {
			const hint = node.type === 'binary' && node.op === '=' ? ' Write an equation with ==.' : ''
			return err('#VALUE!', `Function ${fn} parameter ${position} must be a constraint: an equation (==) or an inequality (<, <=, >, >=).${hint}`)
		}
		const [small, large] = side === 'left-smaller' ? [node.left, node.right] : [node.right, node.left]
		// A bound: one side a bound variable alone, the other reading none.
		const variableSide = (candidate: Node, other: Node) => candidate.type === 'variable' && names.includes(candidate.name) && !readsAny(other, names)
		if (variableSide(small, large) || variableSide(large, small)) {
			const upper = variableSide(small, large)
			const variable = (upper ? small : large) as Node & { type: 'variable' }
			const limit = numberOf(bind.value(upper ? large : small), fn, position)
			if (isCellError(limit)) return limit
			const index = names.indexOf(variable.name)
			if (upper) read.hi[index] = Math.min(read.hi[index], limit)
			else read.lo[index] = Math.max(read.lo[index], limit)
			return null
		}
		read.inequalities.push(difference(small, large))
		return null
	}
	for (let i = 0; i < nodes.length; i++) {
		const problem = one(nodes[i], firstPosition + i)
		if (problem) return problem
	}
	if (read.lo.some((lo, i) => lo > read.hi[i])) return err('#NUM!', `Function ${fn}: the bounds leave no value for ${names.map((n) => `$${n}`).join(', ')}.`)
	return read
}

/*
	──────────────────────────────
	   Formulas as functions
	──────────────────────────────
*/

/**
 * Where a function binds names of its own: which arguments name them (`names`), and in which other arguments
 * those names are its own (`scoped`). In every other argument they are the caller's: FINDROOT's start is
 * worked out where FINDROOT is written, so in `MINIMIZE(FINDROOT($x^2 - 4, $x, $x), $x)` the start is the
 * outer $x and the equation's $x the root's own. SUBS binds its unknowns in its expression only, as its
 * values are worked out outside it (`SUBS($x - $y, $x, $y, $y, $x)` swaps them).
 *
 * → KEY: the one table of which functions bind which names: a search's `substitute` reads it, a symbolic or
 *   calculus function reads its arguments through it (`argumentBinder`: `D($x^3, $x)` below `**$x = 2**` is
 *   `3 $x^2`, its point still the note's), and so does a plot, which gives no slider to a name a function
 *   binds (`variables/expression.ts` `freeVariablesOf`). A function that takes an unknown or variable of its
 *   own belongs here.
 */
interface Scope {
	names: (index: number) => boolean
	scoped: (index: number) => boolean
}

/** A function whose second argument names its unknowns, its own in the first (D, INTEGRAL, SUMOF, SOLVE…). */
const ownInExpression: Scope = { names: (i) => i === 1, scoped: (i) => i === 0 }

/** The functions that bind names, by name (see `Scope`). */
const scopes: Readonly<Record<string, Scope>> = {
	MINIMIZE: { names: (i) => i === 1, scoped: (i) => i !== 1 },
	MAXIMIZE: { names: (i) => i === 1, scoped: (i) => i !== 1 },
	FINDROOT: { names: (i) => i === 1, scoped: (i) => i === 0 },
	CURVEFIT: { names: (i) => i === 1 || i === 2, scoped: (i) => i === 0 },
	SUBS: { names: (i) => i % 2 === 1, scoped: (i) => i === 0 },
	// (Their unknowns and variable are their own in the equations; the start, values and end are the caller's.)
	ODE: { names: (i) => i === 1 || i === 2, scoped: (i) => i === 0 },
	DSOLVE: { names: (i) => i === 1 || i === 2, scoped: (i) => i === 0 },
	// (The unknown is its own in the expression; a bound, point, order, side or degree is the caller's.)
	D: ownInExpression,
	INTEGRAL: ownInExpression,
	LIMIT: ownInExpression,
	TAYLOR: ownInExpression,
	SUMOF: ownInExpression,
	PRODUCTOF: ownInExpression,
	GRADIENT: ownInExpression,
	JACOBIAN: ownInExpression,
	HESSIAN: ownInExpression,
	SOLVE: ownInExpression,
	COLLECT: ownInExpression
}

/**
 * @description The names a call binds of its own, and which arguments name them and in which they are its own
 * (see `Scope`); null for a call that binds none.
 */
export function bindingOf(node: Node & { type: 'call' }): (Scope & { own: string[] }) | null {
	const scope = scopes[node.name]
	return scope ? { ...scope, own: ownNames(node, scope) } : null
}

/**
 * @description The binder a function that binds names reads argument `index` with: where its names are its
 * own (the name arguments themselves and the `scoped` ones), they are unknowns whatever the caller assigns,
 * so `D($x^3, $x)` below `**$x = 2**` differentiates in x (Math Q3: "except where the maths binds it"); in
 * every other argument (a bound, a point, a start, a value) the caller's binder, so `D($x^3, $x, 1, $x)`
 * takes its value at the note's $x. A function that binds no names reads every argument with `bind`.
 * @param call - the function's name and argument trees, as written
 * @param index - the 0-based argument
 * @example argumentBinder({ name: 'INTEGRAL', args }, 0, bind) // the integrand's binder: $x an unknown
 */
export function argumentBinder(call: { name: string; args: readonly Node[] }, index: number, bind: Binder): Binder {
	const scope = scopes[call.name]
	if (!scope || !(scope.names(index) || scope.scoped(index))) return bind
	return ownBinder(bind, ownNames(call, scope))
}

/**
 * @description `bind` with `names` as unknowns nothing assigns (`Binder.withUnknowns`); a binder without that
 * hides them from `variable` only.
 */
export function ownBinder(bind: Binder, names: readonly string[]): Binder {
	if (names.length === 0) return bind
	if (bind.withUnknowns) return bind.withUnknowns(names)
	return {
		variable: (name) => (names.includes(name) ? undefined : bind.variable(name)),
		value: (node) => bind.value(node),
		exactly: (node) => bind.exactly(node),
		decimally: (node) => (bind.decimally ? bind.decimally(node) : bind.value(node)),
		withUnknowns: (more) => ownBinder(bind, [...names, ...more])
	}
}

/** The names written in a call's name arguments (`$x`, `{$x, $y}`). */
function ownNames(node: { args: readonly Node[] }, scope: Scope): string[] {
	return node.args.flatMap((arg, i) => {
		if (!scope.names(i)) return []
		if (arg.type === 'variable') return [arg.name]
		if (arg.type === 'array') return arg.rows.flat().flatMap((cell) => (cell.type === 'variable' ? [cell.name] : []))
		return []
	})
}

/**
 * @description A tree with each bound variable replaced by its slot, a value node whose value the search sets;
 * a call that binds a name of its own keeps it where it is its own (see `Scope`).
 * @param slots - the slot of each bound variable, by name
 */
export function substitute(node: Node, slots: ReadonlyMap<string, Node & { type: 'value' }>): Node {
	if (node.type === 'variable') return slots.get(node.name) ?? node
	if (node.type === 'call') {
		const scope = scopes[node.name]
		const own = scope ? ownNames(node, scope) : []
		const inner = own.length === 0 ? slots : new Map([...slots].filter(([name]) => !own.includes(name)))
		const args = node.args.map((arg, i) => {
			const visible = scope && (scope.names(i) || scope.scoped(i)) ? inner : slots
			return visible.size === 0 ? arg : substitute(arg, visible)
		})
		return { ...node, args }
	}
	switch (node.type) {
		case 'array':
			return { ...node, rows: node.rows.map((row) => row.map((cell) => substitute(cell, slots))) }
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return { ...node, operand: substitute(node.operand, slots) }
		case 'range':
		case 'binary':
		case 'equation':
			return { ...node, left: substitute(node.left, slots), right: substitute(node.right, slots) }
		default:
			return node
	}
}

/**
 * @description A value as the number a search compares: a number, an exact or dimensionless value as its
 * number; a lone cell of a list as itself. Anything else is `#VALUE!`, an error itself.
 * @param position - the 1-based argument position, for messages
 */
export function numberOf(value: Value, fn: string, position: number): number | CellError {
	let scalar: Scalar
	if (isRange(value) || isMatrix(value)) {
		const matrix = toMatrix(value)
		if (matrix.length !== 1 || matrix[0].length !== 1) return err('#VALUE!', `Function ${fn} parameter ${position} must work out to one number, not a list.`)
		scalar = matrix[0][0]
	} else scalar = value
	if (typeof scalar === 'number') return scalar
	if (isCellError(scalar)) return scalar
	if (isRich(scalar)) return richToNumber(scalar, fn, position)
	const shown = scalar === null ? 'a blank' : typeof scalar === 'boolean' ? (scalar ? 'TRUE' : 'FALSE') : `'${scalar}'`
	return err('#VALUE!', `Function ${fn} parameter ${position} must work out to a number, but it is ${shown}.`)
}

/**
 * @description A formula of the bound variables as a function of their values: NaN where it has no value
 * (its first error kept in `search.firstError`).
 * @param node - the formula's tree
 * @param names - the bound variables, in the order of a point's values
 * @param position - the formula's 1-based argument position, for messages
 * @returns the function; it throws `Stopped` (caught by `runSearch`) past the limits or on a pending answer
 */
export function formulaOf(node: Node, names: readonly string[], bind: Binder, search: Search, position: number): (point: readonly number[]) => number {
	const slots = new Map(names.map((name) => [name, { type: 'value', value: 0, start: node.start, end: node.start } as Node & { type: 'value' }]))
	const tree = substitute(node, slots)
	const ordered = names.map((name) => slots.get(name)!)
	return (point) => {
		search.count()
		for (let i = 0; i < ordered.length; i++) ordered[i].value = point[i] + 0
		const value = bind.value(tree)
		if (timedOut) search.checkTime()
		const number = numberOf(value, search.fn, position)
		if (isCellError(number)) {
			// (`numberOf` passes a pending answer through, as itself or as a list's one cell.)
			if (isBusy(number)) search.pending(number)
			search.firstError ??= number
			return Number.NaN
		}
		search.anyValue = true
		return number
	}
}

/**
 * @description A value argument read as numbers, in order (a number, or a list): a start, known data.
 * @returns the numbers, or the first error (`#VALUE!` for text and the like)
 */
export function numbersOf(value: Value, fn: string, position: number): number[] | CellError {
	const numbers: number[] = []
	for (const cell of toMatrix(value).flat()) {
		const number = numberOf(cell, fn, position)
		if (isCellError(number)) return number
		numbers.push(number)
	}
	return numbers
}

/**
 * @description One cell of known data, as statistics read it (SLOPE, FORECAST): a number, or an exact value
 * or a date as its number; `skip` for a blank, text or a boolean, which leaves its point out; an error is the
 * answer, and so is a value that has no number (a quantity with a unit, an expression).
 */
export function dataNumber(cell: Scalar, fn: string, position: number): number | 'skip' | CellError {
	if (typeof cell === 'number') return cell
	if (cell === null || typeof cell === 'string' || typeof cell === 'boolean') return 'skip'
	if (isCellError(cell)) return cell
	return richToNumber(cell, fn, position)
}

/** An optional argument's value: undefined when it was left out or left empty (`F(a, , c)`). */
export function optional(args: readonly Node[], index: number, bind: Binder): Value | undefined {
	const node = args[index]
	return node === undefined || node.type === 'empty' ? undefined : bind.value(node)
}

/** Answers per variable, in the orientation the variables were written in. */
export function perVariable(values: readonly Scalar[], variables: Variables): Scalar | Scalar[][] {
	if (values.length === 1) return values[0]
	return variables.column ? values.map((v) => [v]) : [[...values]]
}
