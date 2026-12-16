/*
	──────────────────────────────
	     What an answer offers
	──────────────────────────────
	The entries of the answer menu (`answer-menu.ts`) and the edits they make, worked out from the answer
	and the text its calculation is in. Pure, so each entry is tested per kind of answer without a menu.

	→ KEY: every edit writes the maths into the text (`EXACTLY(…)`, `SOLVE(… == …, $x)`, ` in mi`), never
	  a setting: the user sees the syntax, and every device shows the same answer.
	→ KEY: only what applies is offered. "Show as a fraction" is offered when the calculation inside
	  EXACTLY would show something else (`EXACTLY(SQRT(2))` is still 1.41421356237, so it isn't offered there).
	→ NOTE: the exact edit is the command "Toggle exact answer"'s own (`exact-toggle.ts` `exactToggle`), so
	  whatever that command learns to toggle, the menu offers too.
	→ KEY: "Don't calculate" writes the asking `=` so that it asks nothing (`dont-calculate.ts`); a right-click
	  on the formula, or on the line while editing, offers "Calculate" to take it back (`formula-menu.ts`).
	→ KEY: "Insert the answer as LaTeX" writes fractions at the size the settings choose; for an answer with a
	  fraction, the entry after it writes them at the other size (`otherSizeAction`).
*/

import { answerWorking } from '../math/steps/answer-steps'
import type { Working } from '../math/steps/working'
import { isRich } from '../math/value'
import { conversionUnits, type TextChange } from './convert-to'
import { dontCalculateChange } from './dont-calculate'
import { paragraphAbove, shouldEscapeDollar } from './escape'
import type { Answer, EvaluatedAssignment } from './evaluate'
import { exactToggle } from './exact-toggle'
import { formatAnswer, type Result } from './expression'
import { answerToWrite, answerValueText } from './render'
import type { Query } from './scan'
import { blockEnd, stepsInsert } from './steps-command'
import type { FractionSize } from '../math/notation-symbols'
import { answerFractionSize, answerLatex, latexToWrite } from './typeset'
import { answerChange } from './latex/calculate'

/** Where an answer's calculation is, in a text that can be changed: a note, or a drawing's text. */
export interface AnswerPlace {
	/** The whole text, as it is now. */
	text: string
	/** The calculation, placed in `text` (a drawing's text has its own places, not the note's). */
	query: Query
	/** In code, where nothing is maths: an answer is written as shown, and a `$` never escaped. */
	inCode: boolean
}

/** What a place lets the menu do, beyond reading the answer. */
export interface AnswerFacts {
	/** The place to edit; null where nothing can be written (a hover preview). */
	place: AnswerPlace | null
	/** Whether the text is the note itself, where a block (the steps' callout) or a line elsewhere (above an equation) may be written; not a drawing's text. */
	writesBlocks: boolean
	/** Whether the answer may be written as LaTeX there (not in code). */
	writesLatex: boolean
	/** The note's assignments as evaluated, equations' solutions among them (`Evaluation.assignments`). */
	assignments: readonly EvaluatedAssignment[]
	/** Works a calculation out at its place in the note (`Evaluation.answer`): what an exact edit would show. */
	answerOf: (query: Query) => Result
}

/** One entry of the answer menu: its words, and what it needs to run. */
export type AnswerAction =
	| { id: 'insert'; label: string; change: TextChange }
	| { id: 'insert-latex'; label: string; change: TextChange }
	/** The answer as LaTeX with its fractions at the size the settings don't choose (`fraction`). */
	| { id: 'insert-latex-other'; label: string; change: TextChange; fraction: FractionSize }
	| { id: 'exact'; label: string; change: TextChange }
	| { id: 'all-solutions'; label: string; change: TextChange }
	| { id: 'convert'; label: string; units: string[] }
	| { id: 'show-steps'; label: string; working: Working }
	| { id: 'write-steps'; label: string; change: TextChange }
	| { id: 'copy'; label: string; text: string }
	| { id: 'dont-calculate'; label: string; change: TextChange }

/**
 * @description The entries an answer's menu offers, in order, each only where it applies (see the file's notes).
 * Nothing for an answer without a value (an error, one still being worked out).
 * @example answerActions(answerTo('1/3 + 1/6 ='), facts).map((a) => a.label)
 *   // ['Insert the answer', 'Show as a fraction', 'Copy the value', "Don't calculate"]
 */
export function answerActions(answer: Answer, facts: AnswerFacts): AnswerAction[] {
	if (!('value' in answer.result)) return []
	const { value } = answer.result
	const { place } = facts
	const actions: AnswerAction[] = []
	const working = answer.jobs ? answerWorking(answer.jobs, value) : null

	if (place) {
		const insert = answerInsertChange(answer, place, false)
		if (insert) actions.push({ id: 'insert', label: 'Insert the answer', change: insert })
		// (Inside display maths the answer is written as LaTeX either way: one entry.)
		const latex =
			facts.writesLatex && !place.inCode && !writesInsideMaths(place.query) && latexToWrite(answer) !== null ? answerInsertChange(answer, place, true) : null
		if (latex) actions.push({ id: 'insert-latex', label: 'Insert the answer as LaTeX', change: latex })
		const otherSize = latex ? otherSizeAction(answer, place) : null
		if (otherSize) actions.push(otherSize)
		const exact = exactAction(answer, place, facts.answerOf)
		if (exact) actions.push({ id: 'exact', ...exact })
		// (Only in a note: a drawing's text has places of its own, and the equation is in the note.)
		const solutions = facts.writesBlocks ? allSolutionsChange(answer, place, facts.assignments) : null
		if (solutions) actions.push({ id: 'all-solutions', label: 'Show all solutions', change: solutions })
		const units = place.query.formula || place.query.latex ? [] : conversionUnits(value)
		if (units.length > 0) actions.push({ id: 'convert', label: 'Convert to…', units })
	}
	if (working) actions.push({ id: 'show-steps', label: 'Show the steps', working })
	if (working && place && facts.writesBlocks) actions.push({ id: 'write-steps', label: 'Write the steps into the note', change: stepsChange(place, working) })
	const text = answerValueText(answer)
	if (text !== null) actions.push({ id: 'copy', label: 'Copy the value', text })
	const off = place && facts.writesBlocks && !place.inCode && !inAssignment(place.query, facts.assignments) ? dontCalculateChange(place.text, place.query) : null
	if (off) actions.push({ id: 'dont-calculate', label: "Don't calculate", change: off })
	return actions
}

/** The words of the entry that writes an answer's fractions at a size, by that size. */
const otherSizeLabels: Record<FractionSize, string> = {
	frac: 'Insert the answer as LaTeX, small fraction',
	dfrac: 'Insert the answer as LaTeX, full-size fraction'
}

/**
 * @description "Insert the answer as LaTeX" with its fractions at the size the settings don't choose: small
 * (`\frac`) while answers are written full size (`\dfrac`, the default), full size while they are small (Arthur,
 * 2026-12-16: the setting stays, and the menu offers the other). Only for an answer whose LaTeX the size changes,
 * one with a fraction outside a power (`latexToWrite`), and only where it is written as LaTeX at all.
 * @param place - where the answer is written; the caller has checked it takes LaTeX
 * @returns null for an answer the size doesn't change
 */
function otherSizeAction(answer: Answer, place: AnswerPlace): AnswerAction | null {
	const fraction: FractionSize = answerFractionSize() === 'dfrac' ? 'frac' : 'dfrac'
	if (latexToWrite(answer, fraction) === latexToWrite(answer)) return null
	const change = answerInsertChange(answer, place, true, fraction)
	return change ? { id: 'insert-latex-other', label: otherSizeLabels[fraction], change, fraction } : null
}

/**
 * @description Whether a calculation is part of an assignment's value (`**$r = 1/2 =**`, `$r = $\frac12$ =`): the
 * assignment takes its answer, and a mark keeping the `=` from asking would become part of what it holds.
 * @param assignments - the note's assignments, in the note's places (the calculation's own where the place is the note)
 */
function inAssignment(query: Query, assignments: readonly EvaluatedAssignment[]): boolean {
	return assignments.some(({ start, end, source }) => source !== 'brace' && start <= query.start && query.end <= end)
}

/**
 * @description Whether an answer is written inside its formula rather than after it: a display formula asking with
 * its own `=` (`$$⏎1 + 2 \cdot 3 =⏎$$`), whose answer goes after that `=`, as LaTeX (`1 + 2 \cdot 3 = 7`). An inline
 * formula's `=` moves out (`$\frac12$ = 0.5`, `answerChange`); moved out of a block, it would leave text after the
 * closing `$$`, and Obsidian reads no block there: Reading view then draws the rest of the paragraph as maths.
 */
export const writesInsideMaths = (query: Query): boolean => query.latex === 'display' && !!query.equalsInMaths

/**
 * @description What Tab (or Alt-click, `asLatex`) writes after a calculation's `=`, as a change to its text:
 * the answer with its spacing, `$` escaped where the note would read it as maths (`answerToWrite`), or as
 * LaTeX (`latexToWrite`), which in code it never is; an answer with no LaTeX form is written as text then.
 * Inside display maths asking with its own `=` (`writesInsideMaths`), its LaTeX after that `=`, either way.
 * @param fraction - the size its fractions are written at as LaTeX; the settings' by default
 * @returns null where nothing is written (an error, an answer already written)
 */
export function answerInsertChange(answer: Answer, place: AnswerPlace, asLatex: boolean, fraction: FractionSize = answerFractionSize()): TextChange | null {
	const { text, query, inCode } = place
	if (writesInsideMaths(query) && query.equalsInMaths) {
		const latex = 'value' in answer.result && !query.written ? answerLatex(answer.result.value, fraction)?.latex : undefined
		const at = query.equalsInMaths.to
		return latex ? { from: at, to: at, insert: ` ${latex}` } : null
	}
	const lineFrom = text.lastIndexOf('\n', query.answerAt - 1) + 1
	const lineEnd = text.indexOf('\n', query.answerAt)
	const line = text.slice(lineFrom, lineEnd === -1 ? text.length : lineEnd)
	const latex = asLatex && !inCode ? latexToWrite(answer, fraction) : null
	const insert = latex ?? answerToWrite(answer, text.slice(lineFrom, query.answerAt), paragraphAbove(linesAbove(text, lineFrom), line), inCode)
	// (A formula asking with its own `=`, `$\frac12=$`, has that `=` moved out: `answerChange`.)
	return insert === null ? null : answerChange(query, insert, text)
}

/** How many lines above a line are read for its paragraph, as Live Preview reads them (`live-preview.ts`). */
const paragraphLookBack = 50

/** The lines above the line starting at `lineFrom`, the nearest last, at most `paragraphLookBack` of them. */
function linesAbove(text: string, lineFrom: number): string[] {
	if (lineFrom === 0) return []
	return text.slice(0, lineFrom - 1).split('\n').slice(-paragraphLookBack)
}

/** Where a calculation's maths is in its text: after a LaTeX formula's `$` or `$$`, from its start otherwise. */
function expressionRange(query: Query): [number, number] {
	const from = query.start + (query.latex === 'display' ? 2 : query.latex ? 1 : 0)
	return [from, from + query.expression.length]
}

/**
 * @description The exact edit for an answer: "Toggle exact answer"'s change to its line (`exactToggle`), when
 * it changes this calculation and what it would show. Its words say which way: "Show as a fraction" when the
 * exact answer is a fraction, "Show exactly" for any other exact answer (every digit of `2^100`), and "Show
 * as a decimal" when it takes EXACTLY away.
 * @param answerOf - works a calculation out at its place in the note
 */
export function exactAction(answer: Answer, place: AnswerPlace, answerOf: (query: Query) => Result): { label: string; change: TextChange } | null {
	const { text, query } = place
	const lineFrom = text.lastIndexOf('\n', query.start - 1) + 1
	const lineEnd = text.indexOf('\n', query.start)
	const lineChange = exactToggle(text.slice(lineFrom, lineEnd === -1 ? text.length : lineEnd))
	if (!lineChange) return null
	const change = { from: lineFrom + lineChange.from, to: lineFrom + lineChange.to, insert: lineChange.insert }
	const [from, to] = expressionRange(query)
	if (change.from < from || change.to > to) return null

	// The calculation as the edit leaves it, worked out where it is: offered only when it shows something else.
	const expression = text.slice(from, change.from) + change.insert + text.slice(change.to, to)
	const toggled = answerOf({ ...answer.query, expression })
	const unwraps = change.insert.length < change.to - change.from
	if ('error' in toggled) return toggled.job ? { label: unwraps ? 'Show as a decimal' : 'Show exactly', change } : null
	if (!('value' in answer.result) || formatAnswer(toggled.value) === formatAnswer(answer.result.value)) return null
	if (unwraps) return { label: 'Show as a decimal', change }
	const fraction = isRich(toggled.value) && toggled.value.kind === 'exact' && toggled.value.den !== 1n
	return { label: fraction ? 'Show as a fraction' : 'Show exactly', change }
}

/** A `$name` alone, as a calculation asking for a variable's value (`$r =`). */
const bareVariable = /^\\?\$([\p{L}_][\p{L}\p{N}_]*)$/u
/** What a new line beside another keeps of its start: indentation, quote markers and a bullet (not a task's box, nor a number). */
const keptLineStart = /^\s*(?:>\s*)*(?:[-*+]\s+)?/

/**
 * @description "Show all solutions": for a variable whose value a bold equation gave (one solution, as a
 * numeric search finds it), a line asking SOLVE for every one: `**$r ^ 2 = 49**` and `$r =` give
 * `SOLVE($r ^ 2 == 49, $r) =`. It goes on a line of its own just below the answer's line, read after it: SOLVE's
 * unknown is its own (`math/functions/formula-of.ts` `argumentBinder`), so the equation's value above it
 * doesn't reach into it.
 * Each `$` is written as typing it would write it (`shouldEscapeDollar`). Null for any other answer, a run of
 * equations solved as one system included, and an answer in a table (a line of its own would break it).
 * @param assignments - the note's assignments as evaluated, in the note's places (`answer.query`'s)
 */
export function allSolutionsChange(answer: Answer, place: AnswerPlace, assignments: readonly EvaluatedAssignment[]): TextChange | null {
	const { query } = answer
	const name = query.formula || query.latex ? null : bareVariable.exec(query.expression.trim())?.[1]
	if (!name) return null
	const solved = [...assignments].reverse().find((assignment) => assignment.name === name && assignment.end <= query.start)
	const equation = solved?.equation
	if (!solved || !equation || solved.fromSystem || !('value' in solved.result)) return null

	const { text, inCode } = place
	const lineFrom = text.lastIndexOf('\n', query.start - 1) + 1
	const found = text.indexOf('\n', query.start)
	const lineEnd = found === -1 ? text.length : found
	const line = text.slice(lineFrom, lineEnd)
	// A line of its own would break a table the answer is a row of.
	if (/^\s*(?:>\s*)*\|/.test(line)) return null
	const start = keptLineStart.exec(line)?.[0] ?? ''
	const unescaped = (side: string) => side.trim().replace(/\\\$/g, '$')
	const solve = `SOLVE(${unescaped(equation.left)} == ${unescaped(equation.right)}, $${name}) =`
	const written = inCode ? solve : escapedAsTyped(start, solve, paragraphAbove(linesAbove(text, lineEnd + 1), start))
	return { from: lineEnd, to: lineEnd, insert: `\n${start}${written}` }
}

/**
 * @description Text as typing it after `before` would leave it: each `$` that auto-escape would write as `\$`
 * written so (`shouldEscapeDollar`), as an answer taken with Tab is (`math/value-text.ts` `insertText`).
 * @param above - the paragraph's lines above, joined with `\n` (`paragraphAbove`)
 */
function escapedAsTyped(before: string, text: string, above: string): string {
	let written = ''
	let from = 0
	for (let at = text.indexOf('$'); at !== -1; at = text.indexOf('$', at + 1)) {
		written += text.slice(from, at)
		if (shouldEscapeDollar(before + written, above)) written += '\\'
		from = at
	}
	return written + text.slice(from)
}

/**
 * @description "Write the steps into the note": the steps' callout after the block the calculation's line is
 * in, as the command of that name writes it (`steps-command.ts`).
 */
export function stepsChange(place: AnswerPlace, working: Working): TextChange {
	const { text, query } = place
	const lines = text.split('\n')
	const line = text.slice(0, query.start).split('\n').length - 1
	const last = blockEnd(line, lines.length, (n) => lines[n])
	const at = lines.slice(0, last + 1).join('\n').length
	return { from: at, to: at, insert: stepsInsert(working) }
}
