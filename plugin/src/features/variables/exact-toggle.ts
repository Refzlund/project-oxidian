/*
	──────────────────────────────
	    Exact answer on and off
	──────────────────────────────
	The per-answer toggle of the Exact fractions task: the command "Toggle exact answer" wraps the
	calculation on the cursor's line in EXACTLY(…), so `1/3 + 1/6 =` answers 1/2, and unwraps it again. A
	formula's LaTeX (`$\frac13$ =`) is wrapped as LaTeX writes it, `\operatorname{EXACTLY}\left(…\right)`
	(`formulaExactToggle`, which the answer menu calls too).

	→ KEY: the toggle lives in the note's text, never in a setting or a per-device mode: every device
	  shows, and saves, the same answer ("New kinds of values": no per-device modes that change values).
	→ NOTE: only a calculation still asking for its answer (`… =`) is toggled. Once an answer is written
	  after the `=` it is text, and wrapping the calculation would leave that text stale.
*/

import type { Editor } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { Node } from '../sheets/engine/parse'
import { parseStrict } from './expression'
import { operandText } from './latex/calculate'
import { readLatex } from './latex/read'
import { findQuery } from './query'
import { scan } from './scan'

/** A change to one line: replace `from`…`to` (offsets in the line) with `insert`. */
export interface LineChange {
	from: number
	to: number
	insert: string
}

/**
 * The change that turns a line's calculation exact, or back: `1/3 =` ↔ `EXACTLY(1/3) =`, and a formula's
 * `$\frac13$ =` ↔ `$\operatorname{EXACTLY}\left(\frac13\right)$ =` (`formulaExactToggle`).
 * @returns null when the line has no calculation or formula asking for its answer
 * @example exactToggle('Half: 1/3 + 1/6 =') // { from: 6, to: 15, insert: 'EXACTLY(1/3 + 1/6)' }
 */
export function exactToggle(line: string): LineChange | null {
	const query = findQuery(line)
	const formula = formulaExactToggle(line)
	// The longer one: in `$\frac12$ + $a =` the calculation holding the formula, not `$a` alone.
	if (formula && (!query || formula.from < query.expressionStart)) return formula
	return query && calculationToggle(query.expression, query.expressionStart, parseStrict(query.expression))
}

/**
 * The change that turns a calculation of note maths exact or back, given its tree (`node`), read from its text
 * or from a stand-in for it (`operandText`), whose offsets are the same.
 * @param expressionStart - where the calculation starts in its line
 */
function calculationToggle(expression: string, expressionStart: number, node: Node | null): LineChange {
	const to = expressionStart + expression.length
	const wrapped = node?.type === 'call' && node.name === 'EXACTLY' && node.args.length === 1 && node.start === 0 && node.end === expression.length
	if (wrapped) {
		const [inner] = node.args
		return { from: expressionStart, to, insert: expression.slice(inner.start, inner.end) }
	}
	return { from: expressionStart, to, insert: `EXACTLY(${expression})` }
}

/**
 * The change that turns a line's answer exact or back where the answer comes from LaTeX: a formula asking
 * for it (`$\frac13$ =`, `$\frac13=$`), whose LaTeX is wrapped in `\operatorname{EXACTLY}\left(…\right)` or
 * unwrapped (`toggleExactLatex`), or a calculation with formulas inside it (`$\frac13$ + 1 =`), wrapped in
 * `EXACTLY(…)` as any calculation is. Pure, for the command and the answer menu alike.
 * @param line - one line of the note
 * @returns null when no formula on the line asks for its answer
 * @example formulaExactToggle('$\\frac13$ =') // { from: 1, to: 8, insert: '\\operatorname{EXACTLY}\\left(\\frac13\\right)' }
 */
export function formulaExactToggle(line: string): LineChange | null {
	const query = scan(line)
		.queries.filter((q) => (q.latex || q.maths) && !q.written)
		.at(-1)
	if (!query) return null
	if (query.maths && query.equalsInMaths) {
		// `1 + $\frac13=$`: wrapping it would shut its `=` inside EXACTLY(…), so the `=` moves out first, as writing
		// the answer moves it (`1 + $\frac13$ =`), and that line is toggled.
		const { from, to } = query.equalsInMaths
		const moved = `${line.slice(0, from)}${line.slice(to, query.end)} =${line.slice(query.end)}`
		const change = exactToggle(moved)
		return change && changeBetween(line, moved.slice(0, change.from) + change.insert + moved.slice(change.to))
	}
	if (query.maths) {
		const regions = query.maths.map((region) => ({ ...region, from: region.from - query.start, to: region.to - query.start }))
		return calculationToggle(query.expression, query.start, parseStrict(operandText(query.expression, regions).text))
	}
	const from = query.start + (query.latex === 'display' ? 2 : 1)
	const to = from + query.expression.length
	// (LaTeX running over lines, as in a quote, isn't the line's text as written.)
	if (line.slice(from, to) !== query.expression) return null
	return { from, to, insert: toggleExactLatex(query.expression) }
}

/** The one change that turns `before` into `after`: what lies between their common start and their common end. */
function changeBetween(before: string, after: string): LineChange {
	let from = 0
	while (from < before.length && from < after.length && before[from] === after[from]) from++
	let end = 0
	while (end < before.length - from && end < after.length - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
	return { from, to: before.length - end, insert: after.slice(from, after.length - end) }
}

// A whole `EXACTLY(…)` as LaTeX writes it: the name upright, in capitals, or as an operator, then its bracket.
const exactlyCall = /^(\s*)(?:\\operatorname\s*\{\s*EXACTLY\s*\}|\\(?:mathrm|text)\s*\{\s*EXACTLY\s*\}|EXACTLY)\s*(?:\\left\s*\(([\s\S]*)\\right\s*\)|\(([\s\S]*)\))(\s*)$/

/**
 * A formula's LaTeX made exact, `\operatorname{EXACTLY}\left(…\right)` around it, or back when it is one
 * EXACTLY call as a whole (in any of the ways the reader takes one: `\operatorname`, `\mathrm`, capitals).
 * @example toggleExactLatex('\\frac13') // '\\operatorname{EXACTLY}\\left(\\frac13\\right)'
 */
export function toggleExactLatex(latex: string): string {
	const call = exactlyCall.exec(latex)
	const reading = call ? readLatex(latex) : null
	const whole = reading && 'node' in reading && reading.node.type === 'call' && reading.node.name === 'EXACTLY' && reading.node.args.length === 1
	if (call && whole) return `${call[1]}${(call[2] ?? call[3]).trim()}${call[4]}`
	const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(latex)!
	return `${before}\\operatorname{EXACTLY}\\left(${inner}\\right)${after}`
}

/**
 * @description Adds the command "Toggle exact answer". Side effect: registers the command; it is offered
 * while inline maths is on and the cursor's line holds a calculation asking for its answer.
 */
export function registerExactToggle(plugin: OxidianPlugin) {
	plugin.addCommand({
		id: 'toggle-exact-answer',
		name: 'Toggle exact answer',
		icon: 'lucide-divide',
		editorCheckCallback: (checking, editor: Editor) => {
			if (!plugin.settings.data.math.enabled) return false
			const { line } = editor.getCursor()
			const change = exactToggle(editor.getLine(line))
			if (!change) return false
			if (!checking) editor.replaceRange(change.insert, { line, ch: change.from }, { line, ch: change.to })
			return true
		}
	})
}
