/*
	──────────────────────────────
	     Function definitions
	──────────────────────────────
	What every spreadsheet function declares: its implementation plus the signature and one-line
	description the formula editor shows while typing.

	→ KEY: the signature is the single source of the argument count. `define` reads it
	  (`ROUND(value, [places])` takes 1 or 2; a `…` takes any number more), so the hint the user
	  sees and the count the engine checks can't disagree.
	→ KEY: a function says how it takes its arguments (`call`): as values, worked out before the call
	  (most functions); as thunks, worked out when it asks (IF, IFERROR); or as the trees written, with a
	  binder that gives each `$name` its value or leaves it an unknown (SIMPLIFY, SOLVE; Math Q1, Q2).
	  `evaluate.ts` `callDefinition` is the one place that honours it, for `=` formulas and note maths alike.
*/

import type { EvalContext } from '../evaluate'
import type { Node } from '../parse'
import type { Value } from '../values'

/** The groups functions are listed under in autocomplete. */
export type FunctionCategory = 'Math' | 'Statistical' | 'Logical' | 'Info' | 'Text' | 'Date' | 'Lookup' | 'Array' | 'Financial' | 'Engineering'

/** An argument that is evaluated only when the function asks for it (IF's untaken branch never runs). */
export type Thunk = () => Value

/** What a function declares, for the engine and for the formula editor. */
interface FunctionInfo {
	/** Upper case, as written in formulas. */
	name: string
	category: FunctionCategory
	/** How it is called, Sheets style: `ROUND(value, [places])`. Optional arguments in brackets. */
	signature: string
	/** One sentence: what it returns. */
	description: string
	/** Fewest arguments, read from the signature. */
	minArgs: number
	/** Most arguments (Infinity after a `…`), read from the signature. */
	maxArgs: number
	/** Gives a different answer on every calculation (RAND, TODAY), so it recalculates with outside values. */
	volatile: boolean
	/**
	 * Returns a reference that is known only while calculating (OFFSET, INDIRECT), so the cells it
	 * reads can't be read from the formula text. It reads them through `EvalContext.dynamicRange`.
	 */
	dynamicReference: boolean
	/**
	 * Its work runs in the maths worker (mathjs, nerdamer) as a job whose answer may come later ("Maths that
	 * never blocks typing"). A declaration for the job plumbing; nothing reads it yet.
	 */
	engine?: 'worker'
}

/**
 * What a function that reads trees (`call: 'nodes'`) reads its arguments with. It works in the call's own
 * dialect: note rules for a call in note maths, Sheets' in a `=` formula.
 */
export interface Binder {
	/**
	 * `$name`'s value at the call's place, or undefined where nothing assigns it there, so it stays an
	 * unknown (Math Q1, Q2). An assigned value that is an error is that error, not an unknown.
	 */
	variable(name: string): Value | undefined
	/** An argument tree's value, worked out as the dialect works out any argument. */
	value(node: Node): Value
	/**
	 * An argument tree's value worked out exactly (EXACTLY, `math/functions/exactly.ts`): in the dialect, but
	 * in exact mode, so the functions it calls answer through their `exact` implementations. The tree's
	 * literals are made exact by the caller (`exactLiterals`), not here.
	 */
	exactly(node: Node): Value
	/**
	 * The same binder with `names` as unknowns that nothing assigns: `variable` gives undefined for them, and
	 * `value` and `exactly` work an argument out as though nothing assigned them, so a function reading trees
	 * nested in it (SIMPLIFY inside D) takes them as unknowns too. What a function that binds a name reads
	 * where the name is its own (`math/functions/formula-of.ts` `argumentBinder`). Without it, only `variable`
	 * hides them.
	 */
	withUnknowns?(names: readonly string[]): Binder
}

/** A function that takes values the caller has worked out. */
type Implementation = (args: Value[], ctx: EvalContext) => Value

/**
 * How a function takes its arguments, and its implementation for that:
 * - `values`: worked out before the call, left to right (most functions);
 * - `thunks`: worked out when the function asks, so an untaken branch never runs (IF, IFERROR);
 * - `nodes`: the argument trees as written, plus a binder for the values they read (SIMPLIFY, SOLVE).
 */
export type CallingConvention =
	| { call: 'values'; impl: Implementation }
	| { call: 'thunks'; impl: (args: Thunk[], ctx: EvalContext) => Value }
	| { call: 'nodes'; impl: (args: Node[], bind: Binder, ctx: EvalContext) => Value }

/**
 * Other implementations a `values` function may have, each taking the same values:
 * - `exact`: used in exact mode (`EvalContext.exact`, inside EXACTLY): FACT, COMBIN and GCD give exact
 *   integers there. Without one, exact mode uses `impl`.
 * - `sheetsForm`: used in `=` formulas, where a function Sheets also has must answer as Sheets does
 *   (an IM function's complex answer is Sheets' text there, a complex value in note maths; decisions 1–2).
 *   Without one, `=` formulas use `impl` too.
 */
interface Alternatives {
	exact?: Implementation
	sheetsForm?: Implementation
}

/** A function: its info, how it takes its arguments, and any alternative implementations. */
export type FunctionDefinition = FunctionInfo & CallingConvention & Alternatives

/** Options a definition may add. */
interface DefineOptions extends Alternatives {
	volatile?: boolean
	dynamicReference?: boolean
	engine?: 'worker'
}

/**
 * Declares a function whose arguments are evaluated before the call.
 * @param signature - `NAME(arg, [optional], [more, …])`; sets the argument count
 */
export function define(
	category: FunctionCategory,
	signature: string,
	description: string,
	impl: Implementation,
	options: DefineOptions = {}
): FunctionDefinition {
	const { exact, sheetsForm } = options
	return { ...info(category, signature, description, options), call: 'values', impl, ...(exact && { exact }), ...(sheetsForm && { sheetsForm }) }
}

/** Declares a function that evaluates its arguments itself, through thunks (IF, IFERROR, SWITCH). */
export function defineLazy(
	category: FunctionCategory,
	signature: string,
	description: string,
	impl: (args: Thunk[], ctx: EvalContext) => Value
): FunctionDefinition {
	return { ...info(category, signature, description, {}), call: 'thunks', impl }
}

/**
 * Declares a function that reads its arguments as the trees written (`call: 'nodes'`): a symbolic one,
 * for which `$x` with no value is an unknown rather than an error.
 * @param impl - gets the argument trees (an `==` in one is an `equation` node) and a binder for the
 *   values they read; `math/symbolic/from-tree.ts` turns a tree into an expression with it
 */
export function defineNodes(
	category: FunctionCategory,
	signature: string,
	description: string,
	impl: (args: Node[], bind: Binder, ctx: EvalContext) => Value,
	options: Pick<DefineOptions, 'volatile' | 'engine'> = {}
): FunctionDefinition {
	return { ...info(category, signature, description, options), call: 'nodes', impl }
}

/** The shared part of a definition, with the argument count read from the signature. */
function info(category: FunctionCategory, signature: string, description: string, options: DefineOptions): FunctionInfo {
	const open = signature.indexOf('(')
	const name = signature.slice(0, open)
	const { minArgs, maxArgs } = arity(signature.slice(open + 1, signature.lastIndexOf(')')))
	return {
		name,
		category,
		signature,
		description,
		minArgs,
		maxArgs,
		volatile: options.volatile ?? false,
		dynamicReference: options.dynamicReference ?? false,
		...(options.engine && { engine: options.engine })
	}
}

/**
 * The argument count a signature's argument list allows. Each top-level argument is required;
 * each `[…]` group adds one optional argument; a `…` anywhere makes the count unlimited.
 */
function arity(list: string): { minArgs: number; maxArgs: number } {
	if (list.trim() === '') return { minArgs: 0, maxArgs: 0 }
	let depth = 0
	let required = 0
	let optional = 0
	let unlimited = false
	for (const part of list.split(',')) {
		const opens = part.split('[').length - 1
		const closes = part.split(']').length - 1
		if (part.includes('…')) unlimited = true
		if (depth === 0) {
			if (opens === 0) required++
			else optional++
		}
		depth += opens - closes
	}
	return { minArgs: required, maxArgs: unlimited ? Number.POSITIVE_INFINITY : required + optional }
}
