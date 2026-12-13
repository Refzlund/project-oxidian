import { recordingJobs, type RecordedJob } from '../math/job-record'
import type { Node } from '../sheets/engine/parse'
import { callsUnknownFunction, evaluate, freeVariablesOf, parseExpression, parseStrict, toNumber, type Resolver, type Result } from './expression'
import { calculationOptionsError, hasOptionBar, type BraceTarget } from './brace'
import type { ReferenceTarget } from './reference'
import { refusedValue } from './query'
import type { Assignment, Equation, Query, Scan, SheetBlockScan } from './scan'
import { isSavedVariablesProperty } from './saved-values'
import { solve } from './solve'
import { evaluateFormula, isFormulaValue } from './spreadsheet-functions'
import { solveBoldSystem } from './systems'
import type { Scalar } from '../sheets/engine/values'
import { calculateQuery } from './latex/calculate'

export interface EvaluatedAssignment extends Assignment {
	result: Result
	/** Set when the value came from solving an equation. */
	equation?: Equation
	/** Set when it came from a run of bold equations solved as one system (`systems.ts`). */
	fromSystem?: true
}

export interface Answer {
	query: Query
	result: Result
	/** The maths jobs whose answers it used, in order, when it used any: its step-by-step working comes from these. */
	jobs?: RecordedJob[]
}

/**
 * @description A calculation's answer, with the jobs it used recorded (`job-record.ts`).
 * @param answerOf - works the calculation out
 */
export function recordedAnswer(query: Query, answerOf: (query: Query) => Result): Answer {
	const { value: result, jobs } = recordingJobs(() => answerOf(query))
	return jobs.length > 0 ? { query, result, jobs } : { query, result }
}

export interface NoteContext {
	/** Properties of this note and anything in other notes. */
	external(target: ReferenceTarget): Result
	/** Whether a note name in a reference (`Budget` in `{{Budget$x}}`) is this note itself. */
	isThisNote(note: string): boolean
	/**
	 * The named cells of an `oxidian-sheet` block in this note, calculated with `resolver` (which sees the
	 * values assigned above the block). Set by the spreadsheet feature; without it, blocks add nothing.
	 */
	sheetBlock?(source: string, resolver: Resolver): { name: string; result: Result }[]
}

export interface Evaluation {
	/** Assignments, and equations solved for a variable, in order. */
	assignments: EvaluatedAssignment[]
	/** The answer to each `... =` calculation, as seen at its place in the note. */
	answers: Answer[]
	/** The value of `name` as seen at `position` in the note. */
	valueAt(name: string, position: number): Result
	/**
	 * A `{{...}}`'s value as seen at `position`: a reference's value, a formula's (`{{=SUM(1, 2)}}`), or the
	 * value an assignment (`{{$x = 3}}`) gives its variable there.
	 */
	resolve(target: BraceTarget, position: number): Result
	/**
	 * A calculation's or formula's answer as seen at its place (`query.start`), for queries outside the
	 * note's own list too (a drawing's texts).
	 */
	answer(query: Query): Result
	/**
	 * The note's values as a calculation at `position` reads them: variables assigned above it, references,
	 * `{{=…}}`, and which `$name` nothing assigns there, so a symbolic function takes it as an unknown (Math
	 * Q1). For whatever works out expressions at a place in the note outside its own text: a drawing's shape
	 * settings, a chart's data, a spreadsheet block's formulas.
	 */
	resolverAt(position: number): Resolver
	/** Each variable's value at the end of the note: what is saved to frontmatter. */
	finalValues: Map<string, Result>
}

/**
 * Evaluates a note top to bottom. Within the note, every reference and calculation sees the
 * latest assignment before it. A note's own variables come only from its text, never from its
 * frontmatter: the `variables` property is just where the results are saved for other notes.
 */
export function evaluateNote(scan: Scan, context: NoteContext): Evaluation {
	const evaluated: EvaluatedAssignment[] = []

	const assignedBefore = (name: string, position: number): Result | null => {
		for (let i = evaluated.length - 1; i >= 0; i--) {
			const a = evaluated[i]
			if (a.name === name && a.end <= position) return a.result
		}
		return null
	}

	/**
	 * `assignedBefore` as it was before runs of bold equations were solved as systems: a value a run gave
	 * (`fromSystem`) is passed over. A bold equation counts its unknowns this way (`equationParts`).
	 */
	const assignedBeforeSystems = (name: string, position: number): Result | null => {
		for (let i = evaluated.length - 1; i >= 0; i--) {
			const a = evaluated[i]
			if (a.name === name && a.end <= position && !a.fromSystem) return a.result
		}
		return null
	}

	const valueAt = (name: string, position: number): Result =>
		assignedBefore(name, position) ?? { error: `$${name} is not assigned above this line` }

	const isOwnVariable = (target: BraceTarget): target is Extract<ReferenceTarget, { kind: 'variable' }> =>
		target.kind === 'variable' && (!target.note || context.isThisNote(target.note))

	const isOwnVariablesProperty = (target: BraceTarget) =>
		target.kind === 'property' &&
		isSavedVariablesProperty(target.name) &&
		(!target.note || context.isThisNote(target.note))

	// This note's `variables` property is only what saving writes for other notes. The note itself never reads it:
	// in an assignment it would feed back into the next save, and elsewhere it could show hand-edited values.
	const ownVariablesError: Result = { error: "This note's saved variables can only be read from other notes" }

	const resolve = (target: BraceTarget, position: number): Result => {
		// A `{{…}}` calculation works out at its place, as the assignment it may be does (see the statements below).
		if (target.kind === 'formula') return calculatedValue(target.formula.slice(1), resolverAt(position))
		if (target.kind === 'assignment') return calculatedValue(target.expression, definingResolver(position))
		if (isOwnVariable(target)) return valueAt(target.name, position)
		if (isOwnVariablesProperty(target)) return ownVariablesError
		return context.external(target)
	}

	/** The note's values as seen at `position`, for a calculation or formula there. */
	const resolverAt = (position: number): Resolver => ({
		variable: (name) => valueAt(name, position),
		reference: (target) => resolve(target, position),
		calculation: (target) => resolve(target, position),
		isAssigned: (name) => assignedBefore(name, position) !== null
	})

	/**
	 * What an assignment or equation at `position` reads: the values above it, and the unknowns being
	 * solved for at the values the search tries.
	 */
	const definingResolver = (position: number, unknowns?: ReadonlyMap<string, Scalar>): Resolver => {
		const variable = (name: string): Result => {
			const tried = unknowns?.get(name)
			return tried !== undefined ? { value: tried } : valueAt(name, position)
		}
		return {
			variable,
			// `{{$x}}` and `{{ThisNote$x}}` are both this note's variable.
			reference: (target) => (isOwnVariable(target) ? variable(target.name) : resolve(target, position)),
			calculation: (target) => resolve(target, position),
			isAssigned: (name) => unknowns?.has(name) === true || assignedBefore(name, position) !== null
		}
	}

	// In order of where each ends: a `{{$x = …}}` inside another assignment (`$x = {{$x = 5}} + 1`) comes
	// first, so the line's own value is the one that stays. Statements that don't nest keep their order.
	const statements: ({ kind: 'assignment'; item: Assignment } | { kind: 'equation'; item: Equation } | { kind: 'sheet'; item: SheetBlockScan })[] = [
		...scan.assignments.map((item) => ({ kind: 'assignment' as const, item })),
		...scan.equations.map((item) => ({ kind: 'equation' as const, item })),
		...(context.sheetBlock ? (scan.sheets ?? []).map((item) => ({ kind: 'sheet' as const, item })) : [])
	].sort((a, b) => a.item.end - b.item.end || b.item.start - a.item.start)

	// A run of bold equations with too many unknowns each, being gathered into one system (see `joinsSystem`).
	let system: PendingSystem | null = null

	for (const statement of statements) {
		const parts = statement.kind === 'equation' ? equationParts(statement.item) : null
		const joins = system !== null && parts !== null && joinsSystem(system, statement.item as Equation, parts.unknowns)
		// The run ends before anything else: its unknowns take their values there, before the next line's.
		if (system && !joins) {
			solveRun(system)
			system = null
		}
		if (statement.kind === 'equation' && parts && parts.unknowns.length >= 2) {
			if (system) {
				system.equations.push({ equation: statement.item, difference: parts.difference })
				for (const name of parts.unknowns) system.unknowns.add(name)
			} else {
				system = { equations: [{ equation: statement.item, difference: parts.difference }], unknowns: new Set(parts.unknowns) }
			}
			continue
		}
		if (statement.kind === 'sheet') {
			// A spreadsheet block's named cells: worked out with what's assigned above the block, and seen
			// from the block's end on, like any assignment.
			const block = statement.item
			for (const { name, result } of context.sheetBlock!(block.source, definingResolver(block.start))) {
				evaluated.push({ name, expression: '', start: block.start, end: block.end, source: 'block', result })
			}
			continue
		}
		if (statement.kind === 'assignment') {
			const assignment = statement.item
			const resolver = definingResolver(assignment.start)
			// `{{$x = …}}` follows the formula rules, as `{{=…}}` and spreadsheet cells do, and so does a value
			// written as a formula with its own `=` (`**$tax = =10%**`, see `formulaValue`); the others note
			// maths. Other text starting with `=` (`$x = ==3`) is no formula: it stays text. A value that is a formula
			// asking for its answer (`**$r = $\frac12$ =**`) takes that answer, as `**$r = 1/2 =**` does.
			const { expression } = assignment
			const result = assignment.asking
				? calculateQuery(assignment.asking, resolver)
				: assignment.source === 'brace'
					? calculatedValue(expression, resolver)
					: expression.startsWith('=') && isFormulaValue(expression)
						? calculatedValue(expression.slice(1), resolver)
						: assignedValue(expression, resolver)
			evaluated.push({ ...assignment, result })
			continue
		}

		const equation = statement.item
		const solved = parts && solveEquation(equation, parts)
		if (solved) evaluated.push(solved)
	}
	if (system) solveRun(system)

	/**
	 * An equation's difference (left minus right) and its unknowns: the variables in it nothing assigns
	 * above it. Null when a side isn't note maths.
	 * → GOTCHA: a run's values don't count here (`assignedBeforeSystems`), so a bold equation anywhere after
	 *   a run has the unknowns it had before systems, and answers as it did (the task's rule, Math Q10):
	 *   `$a + 1 = 8` still solves $a as 7 after a run that gives $a = 6, whatever stands between them.
	 */
	function equationParts(equation: Equation): EquationParts | null {
		const left = parseStrict(equation.left)
		const right = parseStrict(equation.right)
		if (!left || !right) return null
		// Built, not written: its sides come from two texts, so it has no place in either.
		const difference: Node = { type: 'binary', op: '-', left, right, start: 0, end: 0 }
		// (A name a function binds of its own, as ODE's $t or INTEGRAL's unknown, is no unknown of the equation.)
		const used = freeVariablesOf(difference, isOwnVariable)
		return { difference, unknowns: [...used].filter((name) => assignedBeforeSystems(name, equation.start) === null) }
	}

	/**
	 * Solves a run of equations as one system when it has as many equations as unknowns; its unknowns take
	 * their values at the run's end. Any other run gives nothing, as each of its equations did alone.
	 */
	function solveRun({ equations, unknowns }: PendingSystem): void {
		if (equations.length < 2 || equations.length !== unknowns.size) return
		const names = [...unknowns]
		const first = equations[0].equation
		const last = equations[equations.length - 1].equation
		const outcome = solveBoldSystem(
			equations.map(({ difference }) => difference),
			names,
			(node, values) => evaluate(node, definingResolver(first.start, values))
		)
		const expression = equations.map(({ equation }) => `${equation.left} = ${equation.right}`).join(', ')
		names.forEach((name, k) => {
			const result: Result = outcome.kind === 'solved' ? { value: outcome.values[k] } : outcome.kind === 'pending' ? outcome.result : { error: outcome.problem }
			evaluated.push({ name, expression, start: first.start, end: last.end, source: last.source, result, equation: last, fromSystem: true })
		})
	}

	function solveEquation(equation: Equation, { difference, unknowns }: EquationParts): EvaluatedAssignment | null {
		// The unknown is the one variable in the equation that isn't assigned above it.
		if (unknowns.length !== 1) return null
		const [name] = unknowns

		// If the equation never evaluates (e.g. it uses an unknown variable), that is the reason to show;
		// if it does but has no zero, there is simply no solution.
		let problem: string | null = null
		let evaluated = false
		// An answer the equation needs is still being worked out: the solution waits for it rather than
		// reading "No solution" until it arrives. The search stops asking at once, so each evaluation of
		// the note posts one job, not one per point the search tries.
		let pending: Result | null = null
		const root = solve((x) => {
			if (pending) return null
			const r = evaluate(difference, definingResolver(equation.start, new Map([[name, x]])))
			if ('error' in r) {
				if (r.job) pending = r
				problem ??= r.error
				return null
			}
			evaluated = true
			return toNumber(r.value)
		})
		const result: Result =
			root !== null
				? { value: root }
				: (pending ?? { error: evaluated || !problem ? `No solution for $${name}` : problem })
		return {
			name,
			expression: `${equation.left} = ${equation.right}`,
			start: equation.start,
			end: equation.end,
			source: equation.source,
			result,
			equation
		}
	}

	const answer = (query: Query): Result => {
		if (query.refused !== undefined) return { error: query.refused, code: '#ERROR!' }
		const resolver = resolverAt(query.start)
		if (query.formula) return evaluateFormula(query.expression, resolver)
		if (query.latex || query.maths) return calculateQuery(query, resolver)
		const node = parseStrict(query.expression)
		return node ? evaluate(node, resolver) : { error: 'Not a calculation' }
	}
	const answers: Answer[] = scan.queries.map((query) => recordedAnswer(query, answer))

	const finalValues = new Map<string, Result>()
	for (const a of evaluated) finalValues.set(a.name, a.result)

	return { assignments: evaluated, answers, valueAt, resolve, answer, resolverAt, finalValues }
}

/** An equation as solving reads it: left minus right, and the variables nothing assigns above it. */
interface EquationParts {
	/** The left side minus the right, as one tree. */
	readonly difference: Node
	/** Its unknowns, without `$`. */
	readonly unknowns: string[]
}

/** Bold equations being gathered into one system, in order, with every unknown they have between them. */
interface PendingSystem {
	/** Each equation with its difference. */
	readonly equations: { equation: Equation; difference: Node }[]
	/** The unknowns, in the order they first appear. */
	readonly unknowns: Set<string>
}

/**
 * Whether an equation with too many unknowns of its own joins the run being gathered (Every solution, Rules):
 * it is the next bold equation, on the next line or the same one, and shares an unknown with the run. A
 * one-unknown equation never joins: it is solved where it stands, as before systems.
 */
function joinsSystem(system: PendingSystem, equation: Equation, unknowns: readonly string[]): boolean {
	const last = system.equations[system.equations.length - 1].equation
	return equation.followsEquation === true && equation.source === last.source && unknowns.length >= 2 && unknowns.some((name) => system.unknowns.has(name))
}

/**
 * The value an assignment's expression gives its variable. A name that isn't a function
 * (`**$cite = Smith(2020)**`) keeps the value as text, as before functions existed, and so does other text that
 * isn't maths; a value the grammar refuses with a reason (`10 % 3`: write MOD(10, 3)) is that error.
 */
function assignedValue(expression: string, resolver: Resolver): Result {
	const refused = refusedValue(expression)
	if (refused !== null) return { error: refused, code: '#ERROR!' }
	const node = parseExpression(expression)
	return callsUnknownFunction(node) ? { value: expression } : evaluate(node, resolver)
}

/**
 * A `{{=…}}` formula's or `{{$x = …}}` assignment's value: `expression` (the text after the `=`) by the
 * formula rules. A `|` outside strings is an error: options are for references only.
 */
function calculatedValue(expression: string, resolver: Resolver): Result {
	if (hasOptionBar(expression)) return { error: calculationOptionsError }
	return evaluateFormula(`=${expression}`, resolver)
}
