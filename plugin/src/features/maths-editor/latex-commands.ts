/*
	──────────────────────────────
	    LaTeX commands, by name
	──────────────────────────────
	The commands the LaTeX entry dropdown offers (`latex-suggest.ts`): each with a name in words, what is
	inserted, and its kind. MathLive knows more, but keeps its list to itself (`suggest`, module-private in
	0.111.4) and has no names or templates for them, so this is the one list, in the order a short prefix
	offers them first (the most used of each kind first).

	→ NOTE: every template is one a field keeps as written (`latex-suggest.test.ts`, `runtime.carries`),
	  so a pick never gives the note LaTeX it would change.
	→ NOTE: a command may have more than one entry (`\sqrt`: a square root, and a root of any degree).
	→ GOTCHA: a letter style (`\mathfrak`) and text (`\text`) can't hold an empty box: a field doesn't keep
	  `\mathfrak{}` or `\text{}` as written, so it closed as soon as one was picked, and a sample letter
	  typed over loses its style (MathLive 0.111.4). Their pick continues the LaTeX entry instead
	  (`\mathfrak{`), the letters typed next.
*/

/** What kind of command it is: shown on the right of its row. */
export type LatexGroup = 'Structure' | 'Big operator' | 'Function' | 'Greek' | 'Operator' | 'Relation' | 'Arrow' | 'Logic' | 'Symbol' | 'Accent' | 'Letters' | 'Brackets'

/** One command, as the dropdown offers it. */
export interface LatexCommand {
	/** What is typed after the backslash to find it: `frac`. */
	command: string
	/** What it is, in words: `Fraction`. */
	name: string
	/** What a pick inserts, `#?` for each box to fill: `\frac{#?}{#?}`. */
	template: string
	/** Its kind. */
	group: LatexGroup
	/** How the command is written, when not `\` and its `command` (an environment, a pair of brackets). */
	written?: string
	/** A pick continues the LaTeX entry with `template`, not inserting it as maths (a letter style: see the file note). */
	continues?: true
	/** What its row's picture draws, when not its template (a letter style's sample letters). */
	preview?: string
}

/** An entry whose template is the bare command (a symbol). */
const symbol = (command: string, name: string, group: LatexGroup): LatexCommand => ({ command, name, template: `\\${command}`, group })

/** An entry taking one box after the command (`\hat{#?}`). */
const wrapping = (command: string, name: string, group: LatexGroup): LatexCommand => ({ command, name, template: `\\${command}{#?}`, group })

/** A letter style: its pick continues the LaTeX entry (see the file note), its picture three sample letters. */
const style = (command: string, name: string): LatexCommand => ({
	command,
	name,
	template: `\\${command}{`,
	group: 'Letters',
	written: `\\${command}{…}`,
	continues: true,
	preview: `\\${command}{ABC}`
})

/** A set of numbers, drawn in blackboard bold. */
const numbers = (letter: string, name: string): LatexCommand => ({ command: 'mathbb', name, template: `\\mathbb{${letter}}`, group: 'Letters', written: `\\mathbb{${letter}}` })

/** A pair of growing brackets around a box. */
const brackets = (command: string, name: string, left: string, right: string): LatexCommand => ({
	command,
	name,
	template: `\\left${left}#?\\right${right}`,
	group: 'Brackets',
	written: `\\left${left} … \\right${right}`
})

/** A matrix-like environment, two by two. */
const environment = (command: string, name: string): LatexCommand => ({
	command,
	name,
	template: `\\begin{${command}}#?&#?\\\\#?&#?\\end{${command}}`,
	group: 'Structure',
	written: `\\begin{${command}}`
})

/** Every command the dropdown offers, the most used of each kind first. */
export const latexCommands: readonly LatexCommand[] = [
	// Structures.
	{ command: 'frac', name: 'Fraction', template: '\\frac{#?}{#?}', group: 'Structure' },
	{ command: 'sqrt', name: 'Square root', template: '\\sqrt{#?}', group: 'Structure' },
	// (The degree in braces: an empty one is written `\sqrt[{}]{}`, which a field keeps; `\sqrt[]{}` it doesn't.)
	{ command: 'sqrt', name: 'Root of any degree', template: '\\sqrt[{#?}]{#?}', group: 'Structure', written: '\\sqrt[n]' },
	{ command: 'binom', name: 'Binomial coefficient', template: '\\binom{#?}{#?}', group: 'Structure' },
	{ command: 'dfrac', name: 'Fraction, full size', template: '\\dfrac{#?}{#?}', group: 'Structure' },
	{ command: 'tfrac', name: 'Fraction, small', template: '\\tfrac{#?}{#?}', group: 'Structure' },
	{ command: 'text', name: 'Text', template: '\\text{', group: 'Structure', written: '\\text{…}', continues: true, preview: '\\text{abc}' },
	wrapping('operatorname', 'Operator name', 'Structure'),
	wrapping('overline', 'Line over', 'Structure'),
	wrapping('underline', 'Line under', 'Structure'),
	{ command: 'overbrace', name: 'Brace over, with a label', template: '\\overbrace{#?}^{#?}', group: 'Structure' },
	{ command: 'underbrace', name: 'Brace under, with a label', template: '\\underbrace{#?}_{#?}', group: 'Structure' },
	wrapping('boxed', 'Box around', 'Structure'),
	wrapping('cancel', 'Struck out', 'Structure'),
	environment('pmatrix', 'Matrix in parentheses'),
	environment('bmatrix', 'Matrix in square brackets'),
	environment('vmatrix', 'Determinant'),
	environment('matrix', 'Matrix without brackets'),
	environment('cases', 'Cases'),

	// Big operators.
	{ command: 'sum', name: 'Sum', template: '\\sum_{#?}^{#?}', group: 'Big operator' },
	{ command: 'int', name: 'Integral', template: '\\int_{#?}^{#?}#?\\,\\mathrm{d}#?', group: 'Big operator' },
	{ command: 'prod', name: 'Product', template: '\\prod_{#?}^{#?}', group: 'Big operator' },
	{ command: 'lim', name: 'Limit', template: '\\lim_{#?\\to#?}', group: 'Big operator' },
	{ command: 'iint', name: 'Double integral', template: '\\iint_{#?}#?', group: 'Big operator' },
	{ command: 'iiint', name: 'Triple integral', template: '\\iiint_{#?}#?', group: 'Big operator' },
	{ command: 'oint', name: 'Contour integral', template: '\\oint_{#?}#?', group: 'Big operator' },
	{ command: 'bigcup', name: 'Union of many', template: '\\bigcup_{#?}^{#?}', group: 'Big operator' },
	{ command: 'bigcap', name: 'Intersection of many', template: '\\bigcap_{#?}^{#?}', group: 'Big operator' },
	{ command: 'coprod', name: 'Coproduct', template: '\\coprod_{#?}^{#?}', group: 'Big operator' },

	// Functions, written upright.
	symbol('sin', 'Sine', 'Function'),
	symbol('cos', 'Cosine', 'Function'),
	symbol('tan', 'Tangent', 'Function'),
	symbol('ln', 'Natural logarithm', 'Function'),
	symbol('log', 'Logarithm', 'Function'),
	{ command: 'log', name: 'Logarithm to a base', template: '\\log_{#?}', group: 'Function', written: '\\log_b' },
	symbol('exp', 'Exponential', 'Function'),
	symbol('cot', 'Cotangent', 'Function'),
	symbol('sec', 'Secant', 'Function'),
	symbol('csc', 'Cosecant', 'Function'),
	symbol('arcsin', 'Inverse sine', 'Function'),
	symbol('arccos', 'Inverse cosine', 'Function'),
	symbol('arctan', 'Inverse tangent', 'Function'),
	symbol('sinh', 'Hyperbolic sine', 'Function'),
	symbol('cosh', 'Hyperbolic cosine', 'Function'),
	symbol('tanh', 'Hyperbolic tangent', 'Function'),
	symbol('max', 'Maximum', 'Function'),
	symbol('min', 'Minimum', 'Function'),
	symbol('det', 'Determinant of', 'Function'),
	symbol('gcd', 'Greatest common divisor', 'Function'),
	symbol('arg', 'Argument (angle)', 'Function'),

	// Greek letters.
	symbol('alpha', 'Alpha', 'Greek'),
	symbol('beta', 'Beta', 'Greek'),
	symbol('gamma', 'Gamma', 'Greek'),
	symbol('delta', 'Delta', 'Greek'),
	symbol('epsilon', 'Epsilon', 'Greek'),
	symbol('varepsilon', 'Epsilon, curly', 'Greek'),
	symbol('zeta', 'Zeta', 'Greek'),
	symbol('eta', 'Eta', 'Greek'),
	symbol('theta', 'Theta', 'Greek'),
	symbol('vartheta', 'Theta, curly', 'Greek'),
	symbol('iota', 'Iota', 'Greek'),
	symbol('kappa', 'Kappa', 'Greek'),
	symbol('lambda', 'Lambda', 'Greek'),
	symbol('mu', 'Mu', 'Greek'),
	symbol('nu', 'Nu', 'Greek'),
	symbol('xi', 'Xi', 'Greek'),
	symbol('pi', 'Pi', 'Greek'),
	symbol('varpi', 'Pi, curly', 'Greek'),
	symbol('rho', 'Rho', 'Greek'),
	symbol('varrho', 'Rho, curly', 'Greek'),
	symbol('sigma', 'Sigma', 'Greek'),
	symbol('varsigma', 'Sigma, final', 'Greek'),
	symbol('tau', 'Tau', 'Greek'),
	symbol('upsilon', 'Upsilon', 'Greek'),
	symbol('phi', 'Phi', 'Greek'),
	symbol('varphi', 'Phi, curly', 'Greek'),
	symbol('chi', 'Chi', 'Greek'),
	symbol('psi', 'Psi', 'Greek'),
	symbol('omega', 'Omega', 'Greek'),
	symbol('Gamma', 'Capital gamma', 'Greek'),
	symbol('Delta', 'Capital delta', 'Greek'),
	symbol('Theta', 'Capital theta', 'Greek'),
	symbol('Lambda', 'Capital lambda', 'Greek'),
	symbol('Xi', 'Capital xi', 'Greek'),
	symbol('Pi', 'Capital pi', 'Greek'),
	symbol('Sigma', 'Capital sigma', 'Greek'),
	symbol('Upsilon', 'Capital upsilon', 'Greek'),
	symbol('Phi', 'Capital phi', 'Greek'),
	symbol('Psi', 'Capital psi', 'Greek'),
	symbol('Omega', 'Capital omega', 'Greek'),

	// Operators.
	symbol('times', 'Times', 'Operator'),
	symbol('cdot', 'Dot (times)', 'Operator'),
	symbol('div', 'Divided by', 'Operator'),
	symbol('pm', 'Plus or minus', 'Operator'),
	symbol('mp', 'Minus or plus', 'Operator'),
	symbol('circ', 'Composed with (ring)', 'Operator'),
	symbol('ast', 'Asterisk', 'Operator'),
	symbol('star', 'Star', 'Operator'),
	symbol('bullet', 'Bullet', 'Operator'),
	symbol('oplus', 'Circled plus', 'Operator'),
	symbol('otimes', 'Circled times', 'Operator'),
	symbol('cup', 'Union', 'Operator'),
	symbol('cap', 'Intersection', 'Operator'),
	symbol('setminus', 'Set minus', 'Operator'),

	// Relations.
	symbol('le', 'Less than or equal to', 'Relation'),
	symbol('ge', 'Greater than or equal to', 'Relation'),
	symbol('ne', 'Not equal to', 'Relation'),
	symbol('approx', 'Approximately equal to', 'Relation'),
	symbol('equiv', 'Identical to', 'Relation'),
	symbol('sim', 'Similar to', 'Relation'),
	symbol('simeq', 'Asymptotically equal to', 'Relation'),
	symbol('cong', 'Congruent to', 'Relation'),
	symbol('propto', 'Proportional to', 'Relation'),
	symbol('ll', 'Much less than', 'Relation'),
	symbol('gg', 'Much greater than', 'Relation'),
	symbol('in', 'Element of', 'Relation'),
	symbol('notin', 'Not an element of', 'Relation'),
	symbol('ni', 'Has as an element', 'Relation'),
	symbol('subset', 'Subset of', 'Relation'),
	symbol('subseteq', 'Subset of or equal to', 'Relation'),
	symbol('supset', 'Superset of', 'Relation'),
	symbol('supseteq', 'Superset of or equal to', 'Relation'),
	symbol('parallel', 'Parallel to', 'Relation'),
	symbol('perp', 'Perpendicular to', 'Relation'),
	symbol('mid', 'Divides', 'Relation'),
	symbol('nmid', 'Does not divide', 'Relation'),
	symbol('leq', 'Less than or equal to', 'Relation'),
	symbol('geq', 'Greater than or equal to', 'Relation'),
	symbol('neq', 'Not equal to', 'Relation'),

	// Arrows.
	symbol('to', 'To (arrow)', 'Arrow'),
	symbol('rightarrow', 'Arrow right', 'Arrow'),
	symbol('leftarrow', 'Arrow left', 'Arrow'),
	symbol('leftrightarrow', 'Arrow both ways', 'Arrow'),
	symbol('Rightarrow', 'Implies (double arrow)', 'Arrow'),
	symbol('Leftarrow', 'Is implied by (double arrow)', 'Arrow'),
	symbol('Leftrightarrow', 'If and only if (double arrow)', 'Arrow'),
	symbol('implies', 'Implies', 'Arrow'),
	symbol('iff', 'If and only if', 'Arrow'),
	symbol('mapsto', 'Maps to', 'Arrow'),
	symbol('longrightarrow', 'Long arrow right', 'Arrow'),
	symbol('uparrow', 'Arrow up', 'Arrow'),
	symbol('downarrow', 'Arrow down', 'Arrow'),
	symbol('nearrow', 'Arrow up and right', 'Arrow'),
	symbol('searrow', 'Arrow down and right', 'Arrow'),
	symbol('hookrightarrow', 'Arrow right with a hook', 'Arrow'),

	// Logic and sets.
	symbol('forall', 'For all', 'Logic'),
	symbol('exists', 'There exists', 'Logic'),
	symbol('nexists', 'There exists no', 'Logic'),
	symbol('neg', 'Not', 'Logic'),
	symbol('land', 'And', 'Logic'),
	symbol('lor', 'Or', 'Logic'),
	symbol('emptyset', 'Empty set', 'Logic'),
	symbol('varnothing', 'Empty set, round', 'Logic'),
	symbol('therefore', 'Therefore', 'Logic'),
	symbol('because', 'Because', 'Logic'),

	// Symbols.
	symbol('infty', 'Infinity', 'Symbol'),
	symbol('partial', 'Partial derivative', 'Symbol'),
	symbol('nabla', 'Nabla (del)', 'Symbol'),
	{ command: 'circ', name: 'Degrees', template: '^{\\circ}', group: 'Symbol', written: '^\\circ' },
	symbol('angle', 'Angle', 'Symbol'),
	symbol('triangle', 'Triangle', 'Symbol'),
	symbol('ldots', 'Dots, low', 'Symbol'),
	symbol('cdots', 'Dots, centred', 'Symbol'),
	symbol('vdots', 'Dots, vertical', 'Symbol'),
	symbol('ddots', 'Dots, diagonal', 'Symbol'),
	symbol('hbar', 'Reduced Planck constant', 'Symbol'),
	symbol('ell', 'Script l', 'Symbol'),
	symbol('aleph', 'Aleph', 'Symbol'),
	symbol('Re', 'Real part', 'Symbol'),
	symbol('Im', 'Imaginary part', 'Symbol'),
	symbol('prime', 'Prime', 'Symbol'),
	symbol('dagger', 'Dagger', 'Symbol'),
	symbol('flat', 'Flat', 'Symbol'),
	symbol('sharp', 'Sharp', 'Symbol'),
	symbol('natural', 'Natural', 'Symbol'),

	// Accents.
	wrapping('hat', 'Hat', 'Accent'),
	wrapping('bar', 'Bar', 'Accent'),
	wrapping('vec', 'Vector arrow', 'Accent'),
	wrapping('dot', 'Dot (rate of change)', 'Accent'),
	wrapping('ddot', 'Two dots', 'Accent'),
	wrapping('tilde', 'Tilde', 'Accent'),
	wrapping('widehat', 'Hat, wide', 'Accent'),
	wrapping('widetilde', 'Tilde, wide', 'Accent'),
	wrapping('overrightarrow', 'Arrow over', 'Accent'),

	// Letters in another style, and the sets of numbers.
	numbers('R', 'Reals'),
	numbers('N', 'Natural numbers'),
	numbers('Z', 'Integers'),
	numbers('Q', 'Rationals'),
	numbers('C', 'Complex numbers'),
	style('mathbb', 'Blackboard bold letters'),
	style('mathcal', 'Calligraphic letters'),
	style('mathfrak', 'Fraktur letters'),
	style('mathrm', 'Upright letters'),
	style('mathbf', 'Bold letters'),
	style('mathit', 'Italic letters'),
	style('mathsf', 'Sans-serif letters'),
	style('mathtt', 'Typewriter letters'),
	style('mathscr', 'Script letters'),

	// Brackets that grow with what is in them.
	brackets('left', 'Parentheses, growing', '(', ')'),
	brackets('left', 'Square brackets, growing', '[', ']'),
	brackets('left', 'Braces, growing', '\\{', '\\}'),
	brackets('left', 'Absolute value', '|', '|'),
	brackets('left', 'Norm', '\\|', '\\|'),
	brackets('langle', 'Angle brackets', '\\langle', '\\rangle'),
	brackets('lfloor', 'Floor', '\\lfloor', '\\rfloor'),
	brackets('lceil', 'Ceiling', '\\lceil', '\\rceil')
]
