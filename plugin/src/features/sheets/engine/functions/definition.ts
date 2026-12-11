/*
	──────────────────────────────
	     Function definitions
	──────────────────────────────
	What every spreadsheet function declares: its implementation plus the signature and one-line
	description the formula editor shows while typing.

	→ KEY: the signature is the single source of the argument count. `define` reads it
	  (`ROUND(value, [places])` takes 1 or 2; a `…` takes any number more), so the hint the user
	  sees and the count the engine checks can't disagree.
*/

import type { EvalContext } from '../evaluate'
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
}

/** A function: its info plus an implementation taking evaluated arguments, or thunks when `lazy`. */
export type FunctionDefinition = FunctionInfo &
	(
		| { lazy: false; impl: (args: Value[], ctx: EvalContext) => Value }
		| { lazy: true; impl: (args: Thunk[], ctx: EvalContext) => Value }
	)

/** Options a definition may add. */
interface DefineOptions {
	volatile?: boolean
	dynamicReference?: boolean
}

/**
 * Declares a function whose arguments are evaluated before the call.
 * @param signature - `NAME(arg, [optional], [more, …])`; sets the argument count
 */
export function define(
	category: FunctionCategory,
	signature: string,
	description: string,
	impl: (args: Value[], ctx: EvalContext) => Value,
	options: DefineOptions = {}
): FunctionDefinition {
	return { ...info(category, signature, description, options), lazy: false, impl }
}

/** Declares a function that evaluates its arguments itself, through thunks (IF, IFERROR, SWITCH). */
export function defineLazy(
	category: FunctionCategory,
	signature: string,
	description: string,
	impl: (args: Thunk[], ctx: EvalContext) => Value
): FunctionDefinition {
	return { ...info(category, signature, description, {}), lazy: true, impl }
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
		dynamicReference: options.dynamicReference ?? false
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
