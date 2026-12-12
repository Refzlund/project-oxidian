import { recordingJobs, type RecordedJob } from '../math/job-record'
import type { Node } from '../sheets/engine/parse'
import { callsUnknownFunction, evaluate, parseExpression, parseStrict, toNumber, variablesOf, type Resolver, type Result } from './expression'
import { calculationOptionsError, hasOptionBar, type BraceTarget } from './brace'
import type { ReferenceTarget } from './reference'
import type { Assignment, Equation, Query, Scan, SheetBlockScan } from './scan'
import { isSavedVariablesProperty } from './saved-values'
import { solve } from './solve'
import { evaluateFormula, isFormulaValue } from './spreadsheet-functions'
import { calculateLatex } from './latex/calculate'

export interface EvaluatedAssignment extends Assignment {
	result: Result
	/** Set when the value came from solving an equation. */
	equation?: Equation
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

	const definingResolver = (position: number, unknown?: { name: string; value: number }): Resolver => {
		const variable = (name: string): Result =>
			unknown && name === unknown.name ? { value: unknown.value } : valueAt(name, position)
		return {
			variable,
			// `{{$x}}` and `{{ThisNote$x}}` are both this note's variable.
			reference: (target) => (isOwnVariable(target) ? variable(target.name) : resolve(target, position)),
			calculation: (target) => resolve(target, position),
			isAssigned: (name) => (unknown !== undefined && name === unknown.name) || assignedBefore(name, position) !== null
		}
	}

	// In order of where each ends: a `{{$x = …}}` inside another assignment (`$x = {{$x = 5}} + 1`) comes
	// first, so the line's own value is the one that stays. Statements that don't nest keep their order.
	const statements: ({ kind: 'assignment'; item: Assignment } | { kind: 'equation'; item: Equation } | { kind: 'sheet'; item: SheetBlockScan })[] = [
		...scan.assignments.map((item) => ({ kind: 'assignment' as const, item })),
		...scan.equations.map((item) => ({ kind: 'equation' as const, item })),
		...(context.sheetBlock ? (scan.sheets ?? []).map((item) => ({ kind: 'sheet' as const, item })) : [])
	].sort((a, b) => a.item.end - b.item.end || b.item.start - a.item.start)

	for (const statement of statements) {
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
			// maths. Other text starting with `=` (`$x = ==3`) is no formula: it stays text.
			const { expression } = assignment
			const result =
				assignment.source === 'brace'
					? calculatedValue(expression, resolver)
					: expression.startsWith('=') && isFormulaValue(expression)
						? calculatedValue(expression.slice(1), resolver)
						: assignedValue(expression, resolver)
			evaluated.push({ ...assignment, result })
			continue
		}

		const equation = statement.item
		const solved = solveEquation(equation)
		if (solved) evaluated.push(solved)
	}

	function solveEquation(equation: Equation): EvaluatedAssignment | null {
		const left = parseStrict(equation.left)
		const right = parseStrict(equation.right)
		if (!left || !right) return null
		// Built, not written: its sides come from two texts, so it has no place in either.
		const difference: Node = { type: 'binary', op: '-', left, right, start: 0, end: 0 }

		// The unknown is the one variable in the equation that isn't assigned above it.
		const used = variablesOf(difference, isOwnVariable)
		const unknowns = [...used].filter((name) => assignedBefore(name, equation.start) === null)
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
			const r = evaluate(difference, definingResolver(equation.start, { name, value: x }))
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
		const resolver = resolverAt(query.start)
		if (query.formula) return evaluateFormula(query.expression, resolver)
		if (query.latex) return calculateLatex(query.expression, resolver)
		const node = parseStrict(query.expression)
		return node ? evaluate(node, resolver) : { error: 'Not a calculation' }
	}
	const answers: Answer[] = scan.queries.map((query) => recordedAnswer(query, answer))

	const finalValues = new Map<string, Result>()
	for (const a of evaluated) finalValues.set(a.name, a.result)

	return { assignments: evaluated, answers, valueAt, resolve, answer, resolverAt, finalValues }
}

/**
 * The value an assignment's expression gives its variable. A name that isn't a function
 * (`**$cite = Smith(2020)**`) keeps the value as text, as before functions existed.
 */
function assignedValue(expression: string, resolver: Resolver): Result {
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
