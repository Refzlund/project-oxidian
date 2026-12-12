/*
	──────────────────────────────
	   Words that calculate
	──────────────────────────────
	What a word typed in a field becomes, so the calculations read it as typed ("Typing maths" in
	Tasks/Maths editor in notes.md; the reader is `variables/latex/read.ts`). Pure: the caller gives the
	word, what ended it, and the field's LaTeX before it (`conversions.ts` applies the result).
	- A function's name (any case) typed and then `(`: the function, `\operatorname{SOLVE}`. Its brackets
	  and `,`-separated arguments are typed as usual, an equation (`x^2=4`) among them. A function that
	  takes no arguments (`PI()`) isn't one `(` opens.
	- A unit after a number or a closing bracket, ended by a space or an operator: `5 km` → `5\,\mathrm{km}`.
	  After `in`, `to` or `→` the unit needs no thin space: `\text{ in }\mathrm{mi}`. Only a unit the reader
	  reads as one: `\mathrm{d}` is its differential, so `5 d` (the day) stays 5·d.
	- `in` or `to` typed with a space on each side, after a quantity with a unit: the conversion keyword,
	  `\text{ in }`. After a plain number, `in` is the inch.

	→ KEY: a word that is no function, unit or keyword stays as typed, and only these places convert it.
	  So ordinary words, `sin(x)` and `2x` are as before, and a word followed by the pause never becomes a
	  function or a unit (it could still be the start of a longer word).
	→ GOTCHA: a single letter is a variable in a maths region (Math Q3), so a one-letter unit converts only
	  after a typed space (`5 m`), never glued to its number (`2m` is 2·m), and the only one-letter function
	  is the derivative, `D(`: the sheets' `N(` and `T(` would turn `N(t+1)` into a number unchanged.
*/

import { isUnitProblem, parseUnit } from '../math/units/unit'
import { functionDefinitions } from '../sheets/engine/functions/registry'
import { readLatex } from '../variables/latex/read'

/**
 * Function names the calculations read as typed, letters before `(` (`sin(x)`: `read.ts`, its
 * `plainFunctionNames`), which MathLive writes as letters: left so, as before.
 */
export const plainFunctionWords: ReadonlySet<string> = new Set(['sin', 'cos', 'tan', 'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan', 'ln', 'log', 'exp'])

/** How a word was typed, and what is before it. */
export interface TypedWord {
	/** The word: letters and digits, not starting with a digit. */
	word: string
	/** The key that ended it (`(`, ` `, `+`, Enter …), or null when the pause ended it. */
	boundary: string | null
	/** Whether a space was typed right before it (and no digit glued to it, as in `5km`). */
	spaced: boolean
	/** The field's LaTeX before it: read only when a unit or the keyword could follow. */
	before: () => string
}

/** A LaTeX that ends a quantity's number: a digit, or a closing bracket (`\right)`, `)`, `]`). */
const endsInNumber = /(?:\d|\\right\)|\\right\]|[)\]])$/
/** A LaTeX that ends a quantity with a unit: `\mathrm{km}`, or one with a power (`\mathrm{m}^2`). */
const endsInUnit = /\\mathrm\{[^{}]+\}(?:\^(?:\d|\{[^{}]*\}))?$/
/** A LaTeX that ends in the conversion keyword or an arrow: the unit to convert to comes next. */
const endsInKeyword = /(?:\\text\{ (?:in|to) \}|\\to|\\rightarrow)$/

/**
 * @description The function a word names, for a word typed right before `(`: `solve` → `SOLVE`.
 * @param word - the word typed
 * @returns its LaTeX, `\operatorname{SOLVE}`, or null: no function, one taking no arguments (`pi`), a single
 *   letter but `D`, or one the calculations read as typed (`sin`)
 */
export function functionLatex(word: string): string | null {
	if (plainFunctionWords.has(word)) return null
	// A single letter is a variable, but for the derivative (see the file note).
	if (word.length === 1 && word !== 'D') return null
	const name = word.toUpperCase()
	// The registry is read here, when a word is typed, never while modules load (`registry.ts`).
	const takesArguments = (functionDefinitions.get(name)?.maxArgs ?? 0) > 0
	return takesArguments ? `\\operatorname{${name}}` : null
}

/**
 * @description The unit a word names where a unit can stand: after a number or a closing bracket, or
 * after the conversion keyword.
 * @param typed - the word and its place
 * @returns its LaTeX (`\,\mathrm{km}`, or `\mathrm{mi}` after the keyword), or null
 */
export function unitLatex(typed: TypedWord): string | null {
	if (typed.boundary === null || typed.boundary === '(') return null
	if (typed.word.length === 1 && !typed.spaced) return null
	const reading = parseUnit(typed.word, false)
	if (!reading || isUnitProblem(reading) || reading.parts.length === 0) return null
	// The unit as the reader reads it, in its own case: `\mathrm{d}` is a differential to it.
	const read = readLatex(`1\\,\\mathrm{${typed.word}}`)
	if (!('node' in read) || read.node.type !== 'unit') return null
	const before = typed.before()
	if (endsInKeyword.test(before)) return `\\mathrm{${typed.word}}`
	return endsInNumber.test(before) ? `\\,\\mathrm{${typed.word}}` : null
}

/**
 * @description The conversion keyword, for `in` or `to` typed with a space on each side after a
 * quantity with a unit.
 * @param typed - the word and its place
 * @returns `\text{ in }` or `\text{ to }`, or null
 */
export function keywordLatex(typed: TypedWord): string | null {
	if ((typed.word !== 'in' && typed.word !== 'to') || !typed.spaced || typed.boundary !== ' ') return null
	return endsInUnit.test(typed.before()) ? `\\text{ ${typed.word} }` : null
}
