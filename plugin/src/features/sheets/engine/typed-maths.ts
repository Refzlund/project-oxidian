/*
	──────────────────────────────
	     Typed maths in a cell
	──────────────────────────────
	A cell whose whole input is one `$…$` or `$$…$$` formula, as a note reads it, is the number the formula
	works out to (`$\frac12$` is 0.5), worked out by the note's own LaTeX reading (`calculateLatex`). The
	cell still shows the formula (`display.ts`'s `typedMaths`) and keeps it as its input
	([[Maths editor in notes]], part 9).

	  readTypedInput(input)       a cell's input as its value: `readLiteral`, plus typed maths; asks no maths job
	  parseTypedInput(text)       the same for text without emphasis: what a filter's condition reads
	  calculateTypedInput(input)  `readTypedInput` that may ask jobs: the workbook's, in the cell's own watch
	  canBeTypedMaths(input)      whether an input may be typed maths at all (the workbook reads those in a watch)
	  askingLatex(text)           a formula asking for its answer with an `=` of its own (`$1+1=$`), as a note reads it
	  formulaMathsValue(latex)    a `$…$` inside a `=` formula (`=$\frac12$*2`), worked out the same way

	→ KEY: only the workbook asks the maths engine for typed maths, as a cell's own calculation with its budget
	  (`calculateTypedInput`). Every other reader (a paste's or an import's "does this read back as text", a
	  filter's condition) asks no job (`asksNoJob`): maths a job would answer is `#BUSY!` there, never posted,
	  unless its answer is known already (a cell worked it out). So `'$\int…$` is quoted when written as text,
	  as it would read back as something else, and a condition is text until the answer is known.

	→ KEY: only where a person enters a cell's content: a cell's input as typed or loaded, a filter's
	  condition, and so a CSV import. Never where a formula turns text into a number (VALUE, text in
	  arithmetic, criteria): those follow Google Sheets, where `VALUE("$\frac12$")` is #VALUE! (decision 2).
	  So `literal.ts`, which formulas read text with, doesn't import this module.
	→ NOTE: maths with no plain number for an answer stays text: one reading a variable or a `{{…}}`, a unit,
	  a comparison, a complex number, an exact fraction asked for with EXACTLY, an error. Typed maths that asks
	  nothing (`$x^2$`) has no dependencies in the workbook, so it reads no variables (a note doesn't calculate
	  it either); maths asking for its answer and maths in a `=` formula do (below).
	→ KEY: the variable calculus works over (`\int … dx`, `\sum_{k=…}`, `\lim_{x \to …}`, `\frac{d}{dx}`) is
	  local to it (`calculateLatex`), as in a note. Any other letter has a value as far as functions can
	  tell, so `\sum_{i=1}^{n} i` or a SIMPLIFY of free letters asks no job and stays text at once.
	→ KEY: maths a job answers (calculus, mostly) is `#BUSY!` with the job while it runs (`busyError`), then
	  its answer. The workbook reads typed maths as the cell's own calculation (`workbook.ts` `typedValue`):
	  in a job watch, with the cell's RAND and NOW, waiting in `busyCells` as a formula does. That keeps its
	  value the same on every load: never text while the job runs and a number once its answer is cached.
	→ NOTE: an exact answer from a job, not asked for with EXACTLY, is its number (∫₀¹ x² dx is 1/3, as the
	  calculus functions answer, so the cell is 0.333…), as an answer is decimal unless EXACTLY asks (Math
	  Q5). One that asked no job (FACTORINT's) stays text, as it always did.
	→ GOTCHA: a cell's input is read again on every load, so a text cell that held exactly such a formula
	  loads as its number.
	→ KEY: a formula ending in an `=` of its own (`$1+1=$`) asks for its answer, by the note's rule
	  (`equalsInMaths`): the cell is the number the formula before that `=` works out to, shown as written with
	  the answer after it (`display.ts`). It reads the sheet's `$variables` (`calculateTypedValue` with the
	  workbook's `read`), and the workbook records them (`mathsVariables`), so `$x^2=$` follows the named cell `$x`.
	  One that is no calculation (`$f(x)=$`, how a definition starts: a letter nothing assigns, LaTeX that can't be
	  read, an answer with no plain number) stays text, as a note shows no answer for it; an error it makes
	  (`$\frac10=$`, a `$x` holding one) is the cell's error, as a note shows it (`askedAnswer`). (`$1+1$ =`, with the `=` after the maths, is a calculation: `input.ts` reads it
	  with `findQuery`, its `$…$` read by `note-syntax/formula-maths.ts`.)
	→ GOTCHA: so a text cell holding exactly such a formula with a number loads as that number too.
	→ KEY: a `$…$` inside a `=` formula (`=$1+1$`, `=$\frac12$*2`; `note-syntax/formula-maths.ts` finds it) is
	  worked out here too (`formulaMathsValue`), reading the sheet's `$variables` as a note's maths reads the
	  note's (the workbook records them: `mathsVariables`), in the formula's own job watch; there a value
	  with no plain number (a unit, a complex number, EXACTLY's fraction) is the formula's value as it is, and an
	  error is the formula's error, as anything in a `=` formula is.
*/

import { defaultJobBudget, jobWatch, watching, type JobWatch } from '../../math/jobs'
import { exactToNumber } from '../../math/kinds/exact'
import { isRich } from '../../math/value'
import { freeVariablesOf, pendingJob, type Resolver, type Result } from '../../variables/expression'
import { wholeMaths } from '../../variables/inline'
import { calculateLatex, equalsInMaths } from '../../variables/latex/calculate'
import { readLatex } from '../../variables/latex/read'
import { fromEngineValue, toEngineValue } from '../../variables/value-crossing'
import { withVolatile, type VolatileSource } from '../../variables/volatile'
import { busyError, type BusyError } from '../model'
import { functionDefinitions } from './functions/registry'
import { readLiteral, unwrapEmphasis } from './input'
import { parseLiteral, type Literal } from './literal'
import type { Value } from './values'

/** The job budget of a reader that must not ask the maths engine: a job it would need is held back, never posted. */
const asksNoJob = 0

/**
 * A cell's input as its value, read inside any emphasis round it: as `readLiteral`, and a formula that is
 * the whole input as the number it works out to (`**$\frac12$**` is 0.5). Asks no maths job: one a job
 * would answer is `#BUSY!` unless its answer is known (see the header).
 * @param input - the cell's input as stored
 */
export function readTypedInput(input: string | undefined): Literal {
	return readTyped(input, asksNoJob)
}

/**
 * `readTypedInput` as the workbook reads a cell: maths a job answers asks for it, within the budget of the
 * watch the cell is calculated in (`workbook.ts` `typedValue`).
 * @param input - the cell's input as stored
 */
export function calculateTypedInput(input: string | undefined): Literal {
	return readTyped(input, defaultJobBudget)
}

/**
 * `calculateTypedInput` as the workbook reads a cell, with a typed formula's answer as a `=` formula's is
 * (`isTypedFormula`): SOLVE's solutions or a list as they are, for the cell to spill; an expression as itself;
 * an error as the cell's error, saying why. Maths asking for its answer (`$x^2=$`, `askedLatex`) reads the sheet's
 * variables through `read`. Any other typed maths is `calculateTypedInput`'s value.
 * @param input - the cell's input as stored
 * @param read - the cell's variables; without them maths asking for its answer is worked out as typed maths, reading none
 */
export function calculateTypedValue(input: string | undefined, read?: CellVariables): Value {
	const asked = read ? askedLatex(input) : null
	if (asked !== null && read) return askedAnswer(asked, readLiteral(input).value, read)
	if (!input || !isTypedFormula(input)) return calculateTypedInput(input).value
	const { start, end } = unwrapEmphasis(input)
	const latex = wholeMaths(input.slice(start, end).trim())
	if (latex === null) return calculateTypedInput(input).value
	return toEngineValue(calculateLatex(latex, unknownsToRead))
}

/**
 * @description The value of maths asking for its answer with an `=` of its own (`$x^2=$`), as a note shows its
 * answer (`calculateQuery`): its number; the error it makes (`$\frac10=$`, or `$x` holding one) shown as the
 * cell's error; and its text when it is no calculation at all, as typeset maths ending in `=` is in a note: LaTeX
 * that can't be read, a letter nothing assigns (`$f(x)=$`), or an answer with no plain number.
 * @param asked - the LaTeX before its `=` (`askedLatex`)
 * @param text - the cell's text, which it is when it asks nothing
 * @param read - the cell's variables
 */
function askedAnswer(asked: string, text: Value, read: CellVariables): Value {
	const { result, watch } = answerIn(asked, cellResolver(read))
	const answer = plainAnswer(result, watch, asked)
	if (answer !== null || !('error' in result)) return answer ?? text
	const typesetText = 'error' in readLatex(asked) || mathsVariables(asked).some((name) => read.isUnknown?.(name) ?? false)
	return typesetText ? text : toEngineValue(result)
}

/**
 * The functions written by name that make typed maths a typed formula (`isTypedFormula`): those that take
 * unknowns (they read trees, `call: 'nodes'`), but EXACTLY, which reads them only to make literals exact, and
 * INTERVAL, which only reads ∞ there.
 */
function takesUnknowns(name: string): boolean {
	const upper = name.toUpperCase()
	return upper !== 'EXACTLY' && upper !== 'INTERVAL' && functionDefinitions.get(upper)?.call === 'nodes'
}

/** `\operatorname{NAME}`, as a function written by name in LaTeX (`latex/read.ts`); the name in group 1. */
const namedFunction = /\\operatorname\s*\{\s*([A-Za-z][A-Za-z0-9.]*)\s*\}/g

/**
 * @description Whether a cell's input is a typed formula: one whole `$…$` or `$$…$$` formula (inside any
 * emphasis round it) that calls by name a function taking unknowns, `\operatorname{SOLVE}(x^2=4, x)` or
 * `\operatorname{SIMPLIFY}(x+x)`. It is the cell's calculation as `=SOLVE($x^2 == 4, $x)` is: its letters are
 * unknowns, it shows its answer (an expression, or a list spilling down the column) rather than the formula,
 * and its error shows as a formula's does. Typed maths of notation alone (`$\frac12$`, `$\int_0^1 x^2\,dx$`)
 * stays as the header says.
 * @param input - the cell's input as stored
 */
export function isTypedFormula(input: string | undefined): boolean {
	// (A leading `'` keeps it text: `'$…$` is no whole formula to `wholeMaths`.)
	if (!input?.includes('operatorname')) return false
	const { start, end } = unwrapEmphasis(input)
	const latex = wholeMaths(input.slice(start, end).trim())
	if (latex === null) return false
	for (const match of latex.matchAll(namedFunction)) if (takesUnknowns(match[1])) return true
	return false
}

/**
 * Typed input as a value, as `parseLiteral` reads it, and a formula that is the whole text as the number it
 * works out to. Text kept as text by a leading `'` stays text. Asks no maths job, as `readTypedInput`.
 * @param text - typed input, without emphasis round it
 * @example parseTypedInput('$\\frac12$') // { value: 0.5 }
 */
export function parseTypedInput(text: string | undefined): Literal {
	return parseTyped(text, asksNoJob)
}

/**
 * A cell's input as its value, inside any emphasis round it.
 * @param budget - how many maths jobs it may post (`asksNoJob`: none)
 */
function readTyped(input: string | undefined, budget: number): Literal {
	if (!input) return readLiteral(input)
	const { start, end } = unwrapEmphasis(input)
	return parseTyped(start === 0 && end === input.length ? input : input.slice(start, end), budget)
}

/**
 * Typed input without emphasis as a value.
 * @param budget - how many maths jobs it may post (`asksNoJob`: none)
 */
function parseTyped(text: string | undefined, budget: number): Literal {
	const literal = parseLiteral(text)
	if (typeof literal.value !== 'string' || literal.format?.kind === 'text') return literal
	const maths = typedMathsValue(literal.value.trim(), budget)
	return maths === null ? literal : { value: maths }
}

/**
 * What typed maths may read: nothing, so a formula reading a variable or a `{{…}}` has no answer and stays
 * text. The variables its calculus works over are its own (`calculateLatex` sees to that), so they are
 * unknowns there; every other name counts as assigned, so it never becomes an unknown.
 */
const nothingToRead: Resolver = {
	variable: (name) => ({ error: `${name} has no value in typed maths` }),
	reference: () => ({ error: 'Typed maths reads no references' })
}

/**
 * What a typed formula reads (`isTypedFormula`): nothing either, but every letter is an unknown, as an
 * unassigned `$x` is in `=SIMPLIFY($x + $x)`, so `\operatorname{SIMPLIFY}(x+x)` is `2 $x`.
 */
const unknownsToRead: Resolver = { ...nothingToRead, isAssigned: () => false }

/**
 * Whether an input may be typed maths: every formula has a `$` (a price such as `$5` has one too). The
 * workbook reads only these as a calculation of their own (`workbook.ts` `typedValue`).
 */
export const canBeTypedMaths = (input: string): boolean => input.includes('$')

/**
 * @description The LaTeX a typed formula asks the answer of with an `=` of its own at its end (`$1+1=$`), by the
 * note's own rule (`equalsInMaths`: `$x \le=$`, `$a==$` and `$:=$` ask nothing), without that `=`; null for text
 * that is no such formula. A note shows the answer after the formula; so does a cell (`display.ts` `shownText`).
 * @param text - typed input without emphasis, trimmed
 * @example askingLatex('$1+1=$') // '1+1'
 * @example askingLatex('$1+1$') // null
 */
export function askingLatex(text: string): string | null {
	if (!/=\s*\$+$/.test(text)) return null
	const latex = wholeMaths(text)
	if (latex === null) return null
	const region = { from: 0, to: text.length, latex, display: text.startsWith('$$') }
	return equalsInMaths(text, region)?.expression ?? null
}

/**
 * @description Whether a cell's input is typed maths asking for its answer (`askingLatex`), inside any emphasis
 * round it (`**$1+1=$**`): the cell is the answer's number and shows the formula with the answer after it.
 * @param input - the cell's input as stored
 */
export function asksTypedAnswer(input: string | undefined): boolean {
	return askedLatex(input) !== null
}

/**
 * @description The LaTeX a cell's typed maths asks the answer of (`askingLatex`, inside any emphasis round the
 * input), or null. A typed formula (`isTypedFormula`) is none: it shows its answer as a `=` formula does.
 * @param input - the cell's input as stored
 */
export function askedLatex(input: string | undefined): string | null {
	if (!input?.includes('=') || isTypedFormula(input)) return null
	const { start, end } = unwrapEmphasis(input)
	return askingLatex(input.slice(start, end).trim())
}

/**
 * The number typed maths works out to; `#BUSY!` with the job while a maths job works its answer out (or,
 * past `budget`, would); null when the text isn't wholly maths or has no plain number for an answer. A formula
 * asking with an `=` of its own (`$1+1=$`, `askingLatex`) is its answer's number, as a note shows it; one with no
 * number for an answer (`$f(x)=$`, the start of a definition) stays text, as a note shows no answer for it.
 * @param budget - how many maths jobs it may post
 */
function typedMathsValue(text: string, budget: number): number | BusyError | null {
	const latex = askingLatex(text) ?? wholeMaths(text)
	if (latex === null) return null
	const watch = jobWatch(budget)
	const result = watching(watch, () => calculateLatex(latex, nothingToRead))
	return plainAnswer(result, watch, latex)
}

/**
 * @description The number a cell's maths answers, by typed maths' rule; `#BUSY!` while a job works it out; null
 * when the answer is no plain number (an error, a unit, a complex number, an exact fraction EXACTLY asked for).
 * @param result - what `calculateLatex` gave
 * @param watch - the watch it was worked out in, which says whether it asked a job
 * @param latex - the LaTeX worked out, which says whether it asked for EXACTLY
 */
function plainAnswer(result: Result, watch: JobWatch, latex: string): number | BusyError | null {
	const job = pendingJob(result)
	if (job) return busyError(job, 'error' in result ? result.error : '')
	if (!('value' in result)) return null
	// (Note maths never answers with an infinite number: it says "Not a finite number" instead.)
	if (typeof result.value === 'number') return result.value
	// An exact answer a job gave, not asked for, is its number; one asked for stays text (a cell's number can't hold it).
	const unasked = watch.asked.size > 0 && !/EXACTLY/i.test(latex)
	return isRich(result.value) && result.value.kind === 'exact' && unasked ? exactToNumber(result.value) : null
}

/** What maths in a cell reads its variables through: the workbook's own reading of `$name` (its `EvalContext`). */
export interface CellVariables {
	/** `$name`: the sheet's named cell, else the note's variable above the sheet, else why there is none. */
	variable(name: string): Value
	/** Whether `$name` has no value here at all, so a function reading trees (SIMPLIFY) takes it as an unknown. */
	isUnknown?(name: string): boolean
}

/**
 * The resolver maths in a cell reads through: its letters are the sheet's `$variables`, as a note's maths reads the
 * note's (`x` in `$x^2$ =` is the named cell `$x`). A `{{…}}` inside the maths reads nothing.
 */
function cellResolver(read: CellVariables): Resolver {
	return {
		variable: (name) => fromEngineValue(read.variable(name)),
		reference: () => ({ error: 'Maths between $ signs in a cell reads no {{…}}' }),
		isAssigned: (name) => !(read.isUnknown?.(name) ?? false)
	}
}

/** The answer of `latex` read with `resolver`, in a job watch of its own (nested in the cell's), and that watch. */
function answerIn(latex: string, resolver: Resolver): { result: Result; watch: JobWatch } {
	const watch = jobWatch()
	return { result: watching(watch, () => calculateLatex(latex, resolver)), watch }
}

/**
 * @description The variables maths in a cell reads (`x` in `$x^2$`), which the workbook records as what the cell
 * depends on, so the cell is worked out again when one changes. Not the variables its calculus works over (`x` in
 * `\int_0^1 x\,dx`), which are its own. None for LaTeX that can't be read.
 * @example mathsVariables('x^2 + \int_0^1 t\,dt') // ['x']
 */
export function mathsVariables(latex: string): string[] {
	const reading = readLatex(latex)
	if ('error' in reading) return []
	// (Free variables only: the calculus' own, a sum's k or a derivative's x, are bound by its function.)
	return [...freeVariablesOf(reading.node, () => true)]
}

/**
 * @description The value of maths written in a `=` formula or a calculation (a `maths` node, `=$\frac12$*2`,
 * `$x^2$ =`), worked out as typed maths works out a cell (`calculateLatex`) but reading the sheet's variables, as a
 * note's maths reads the note's, in the job watch the formula is calculated in, so a job still working makes the
 * cell `#BUSY!` and wait. Its plain number where typed maths has one (`plainAnswer`); otherwise what the maths
 * answered, as a `=` formula holds it (a unit, a complex number, an exact fraction), or its error, saying why (an
 * unknown variable is `#NAME?`, as `=$x` is).
 * @param volatile - what RAND and NOW read: the formula's own cell's, so the maths draws as the formula does
 * @param read - the cell's variables (`mathsVariables` lists the ones the workbook must record)
 * @example formulaMathsValue('1+1', source, context) // 2
 */
export function formulaMathsValue(latex: string, volatile: VolatileSource, read: CellVariables): Value {
	const { result, watch } = withVolatile(volatile, () => answerIn(latex, cellResolver(read)))
	return plainAnswer(result, watch, latex) ?? toEngineValue(result)
}
