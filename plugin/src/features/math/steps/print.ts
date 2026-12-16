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
	→ NOTE: a working's statements (`statements.ts`) are written as maths: an equation `l = r`, roots joined
	  by "or", a system as one equation per line (LaTeX `cases`), `D(f, $x)` as d/dx and `∫(f, $x)` as
	  INTEGRAL(f, $x) in note maths and ∫ f dx in LaTeX. A statement step has no `=` in front of it: it is
	  the next equation, not a value equal to the one before.
*/

import { latexSyntax } from '../symbolic/print'
import type { SymNode } from '../symbolic/node'
import type { TextStyle } from '../text-style'
import { expression, isRich, type Scalar } from '../value'
import { noteNumber, noteText } from '../value-text'
import { isCall, isStatement, statementNames } from './statements'
import type { Rule, Working } from './working'

/** How the maths of a working is written: as a note shows numbers (12 digits), exact values in full. */
const style: TextStyle = {
	number: noteNumber,
	scalar: (value: Scalar) => (isRich(value) ? noteText(value) : String(value)),
	symbol: (name) => `$${name}`,
	spaced: true
}

/** A tree with each antiderivative `∫(f, $x)` written as Oxidian's own INTEGRAL(f, $x). */
function asFormula(node: SymNode): SymNode {
	switch (node.type) {
		case 'call':
			return { ...node, name: node.name === statementNames.integral ? 'INTEGRAL' : node.name, args: node.args.map(asFormula) }
		case 'unary':
			return { ...node, operand: asFormula(node.operand) }
		case 'binary':
			return { ...node, left: asFormula(node.left), right: asFormula(node.right) }
		default:
			return node
	}
}

/**
 * A statement written with `write` for each expression in it: an equation `l = r`, roots joined by "or",
 * a system's equations joined by commas, "no solution"; an expression as itself.
 */
function statementWith(node: SymNode, write: (part: SymNode) => string, and = ', ', or = ' or ', none = 'no solution'): string {
	if (node.type === 'call' && node.name === statementNames.equation) return `${write(node.args[0])} = ${write(node.args[1])}`
	if (node.type === 'call' && node.name === statementNames.or) return node.args.map((arg) => statementWith(arg, write, and, or, none)).join(or)
	if (node.type === 'call' && node.name === statementNames.and) return node.args.map((arg) => statementWith(arg, write, and, or, none)).join(and)
	if (isCall(node, statementNames.none)) return none
	return write(node)
}

/** A tree or statement as note maths. */
const noteMaths = (node: SymNode): string => statementWith(node, (part) => noteText(expression(asFormula(part))))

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
	for (const step of working.steps.slice(0, hoverSteps))
		lines.push(`${isStatement(step.result) ? '' : '= '}${noteMaths(step.result)}   (${ruleText(step.rule)})`)
	const more = working.steps.length - hoverSteps
	if (more > 0) lines.push(`… ${more} more ${more === 1 ? 'step' : 'steps'}: use “Write the steps into the note”`)
	return lines
}

/** A tree or statement as LaTeX (see the header); a system's equations one a line in `cases`. */
export function latexMaths(node: SymNode): string {
	if (node.type === 'call' && node.name === statementNames.and) return `\\begin{cases} ${node.args.map(latexMaths).join(' \\\\ ')} \\end{cases}`
	return statementWith(node, expressionLatex, ', ', ' \\text{ or } ', '\\text{no solution}')
}

/** What stands for the n-th derivative or antiderivative while the rest is written (an unknown's name). */
const placeholder = (n: number): string => `\u0001${n}`

/**
 * An expression as LaTeX, products side by side where that reads unambiguously (see the header). A
 * derivative or antiderivative is written in place of a stand-in unknown, which LaTeX writes as an atom.
 */
function expressionLatex(node: SymNode): string {
	const parts: string[] = []
	const swapped = withStandIns(node, parts)
	// (`\frac`: the working is display maths, `$$…$$`, which draws every fraction full size.)
	let latex = latexSyntax(swapped, style, 'frac').replace(/ \\cdot (?![0-9.-]|\\frac|\\text)/g, ' ')
	parts.forEach((part, n) => {
		latex = latex.split(`\\mathrm{${placeholder(n)}}`).join(part)
	})
	return latex
}

/** A tree with each derivative and antiderivative replaced by a stand-in, its LaTeX kept in `parts`. */
function withStandIns(node: SymNode, parts: string[]): SymNode {
	if (node.type === 'call' && (node.name === statementNames.derivative || node.name === statementNames.integral) && node.args.length === 2) {
		const [inner, variable] = node.args
		const d = `d ${expressionLatex(variable)}`
		parts.push(
			node.name === statementNames.derivative
				? `\\frac{d}{${d}}\\left(${expressionLatex(inner)}\\right)`
				: `\\int \\left(${expressionLatex(inner)}\\right) \\, ${d}`
		)
		return { type: 'symbol', name: placeholder(parts.length - 1) }
	}
	switch (node.type) {
		case 'call':
			return { ...node, args: node.args.map((arg) => withStandIns(arg, parts)) }
		case 'unary':
			return { ...node, operand: withStandIns(node.operand, parts) }
		case 'binary':
			return { ...node, left: withStandIns(node.left, parts), right: withStandIns(node.right, parts) }
		default:
			return node
	}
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
	for (const step of working.steps) rows.push(`&${isStatement(step.result) ? ' ' : '= '}${latexMaths(step.result)} && ${ruleLatex(step.rule)}`)
	const lines = [`[!example]- ${title}`, '$$', '\\begin{aligned}', ...rows.map((row, i) => (i < rows.length - 1 ? `${row} \\\\` : row)), '\\end{aligned}', '$$']
	return lines.map((line) => `> ${line}`).join('\n')
}
