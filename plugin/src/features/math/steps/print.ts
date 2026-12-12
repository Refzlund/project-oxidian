/*
	──────────────────────────────
	       Writing a working
	──────────────────────────────
	A working as text for a hover (note maths, one step a line) and as Markdown for the note: a folded
	callout holding one rendered `aligned` block, each step's rule beside it.

	→ KEY: the Markdown holds no `$name` and no line ending in `=`, so nothing in it calculates or assigns:
	  the maths is LaTeX inside `$$…$$` (whose letters are maths letters), and the rules are `\text{…}`.
	→ NOTE: LaTeX products are written side by side (`2 x^{2}`) rather than with `\cdot`, as maths is
	  printed, except before a number, a fraction or a constant's text (`x \cdot 2`, `2 \cdot \frac{1}{2}`), where
	  side by side would read as one number or a mixed number (2½).
*/

import { latexSyntax } from '../symbolic/print'
import type { SymNode } from '../symbolic/node'
import type { TextStyle } from '../text-style'
import { expression, isRich, type Scalar } from '../value'
import { noteNumber, noteText } from '../value-text'
import type { Rule, Working } from './working'

/** How the maths of a working is written: as a note shows numbers (12 digits), exact values in full. */
const style: TextStyle = {
	number: noteNumber,
	scalar: (value: Scalar) => (isRich(value) ? noteText(value) : String(value)),
	symbol: (name) => `$${name}`,
	spaced: true
}

/** A tree as note maths. */
const noteMaths = (node: SymNode): string => noteText(expression(node))

/** A rule as words with note maths in between. */
export function ruleText(rule: Rule): string {
	return rule.map((part) => (typeof part === 'string' ? part : noteMaths(part))).join('')
}

/** The most steps a hover lists; past it, it says how many more there are. */
export const hoverSteps = 10

/**
 * @description A working as the lines of a hover: the start, then `= step   (rule)` for each step.
 * @example workingLines(working) // ['Steps:', '($x + 2)^2', '= $x^2 + 2 $x * 2 + 2^2   (Square of a sum: …)', …]
 */
export function workingLines(working: Working): string[] {
	const lines = ['Steps:', noteMaths(working.start)]
	for (const step of working.steps.slice(0, hoverSteps)) lines.push(`= ${noteMaths(step.result)}   (${ruleText(step.rule)})`)
	const more = working.steps.length - hoverSteps
	if (more > 0) lines.push(`… ${more} more ${more === 1 ? 'step' : 'steps'}: use “Write the steps into the note”`)
	return lines
}

/** A tree as LaTeX, products side by side where that reads unambiguously (see the header). */
export function latexMaths(node: SymNode): string {
	return latexSyntax(node, style).replace(/ \\cdot (?![0-9.-]|\\frac|\\text)/g, ' ')
}

/** Text LaTeX shows as written inside `\text{…}`. */
function latexText(text: string): string {
	return text.replace(/[\\{}$&#%_^~]/g, (char) =>
		char === '\\' ? '\\textbackslash{}' : char === '^' ? '\\textasciicircum{}' : char === '~' ? '\\textasciitilde{}' : `\\${char}`
	)
}

/** A rule as LaTeX: its words in `\text{…}`, its maths as maths. */
function ruleLatex(rule: Rule): string {
	return rule.map((part) => (typeof part === 'string' ? (part === '' ? '' : `\\text{${latexText(part)}}`) : latexMaths(part))).join(' ')
}

/**
 * @description A working as a folded callout for a note: a title line, then one `aligned` block with each
 * step and its rule.
 * @param title - the callout's title, plain words (no `$`)
 * @returns Markdown lines, without a trailing newline
 */
export function workingCallout(working: Working, title = 'Steps'): string {
	const rows = [`& ${latexMaths(working.start)}`]
	for (const step of working.steps) rows.push(`&= ${latexMaths(step.result)} && ${ruleLatex(step.rule)}`)
	const lines = [`[!example]- ${title}`, '$$', '\\begin{aligned}', ...rows.map((row, i) => (i < rows.length - 1 ? `${row} \\\\` : row)), '\\end{aligned}', '$$']
	return lines.map((line) => `> ${line}`).join('\n')
}
