/*
	nerdamer jobs. Runs only inside the maths worker (see `worker/main.ts`); importing this file from
	plugin code would put nerdamer on the main thread.

	→ NOTE: nerdamer keeps global state (variables, functions). nerdamer 2.1.0 has no `flush`; it has
	  `clearVars` and `clearFunctions`. A job that sets either must clear it before returning. The
	  symbolic jobs below set neither: they only parse text.
	→ KEY: the symbolic jobs take an expression tree (`SymNode`, plain data) and answer a value: a number,
	  an exact fraction or an expression, in the shape `arrange` gives (`symbolic/arrange.ts`). The text
	  crossing into nerdamer and back is `symbolic/nerdamer-syntax.ts`'s.
	→ GOTCHA: nerdamer's own defects are worked around here and pinned in `nerdamer.test.ts`: `gcd` of
	  coprime polynomials can answer the decimal `1.0`, and `divide` drops a remainder without a word, so
	  CANCEL checks each division.
*/

import nerdamer from 'nerdamer'
import { answerOf, arrange, collected, fractionsCleared, leadsNegative, overOneDenominator } from '../../symbolic/arrange'
import { gcd } from '../../value'
import { readNerdamer, writeNerdamer, writeWithNames, type NerdamerText } from '../../symbolic/nerdamer-syntax'
import type { SymNode } from '../../symbolic/node'
import type { JobTable } from '../../worker/serve'

/** nerdamer's text for its answer to `text`. */
const run = (text: string): string => nerdamer(text).toString()

/** A nerdamer function applied to a tree, read back and arranged as the answer. */
function applied(fn: string, tree: SymNode, factored = false) {
	const written = writeNerdamer(tree)
	return answerOf(arrange(readNerdamer(run(`${fn}(${written.text})`), written.names), { factored }))
}

/** CANCEL's answer: see `cancelled`. */
function cancelAnswer(tree: SymNode) {
	const written = writeNerdamer(tree)
	return answerOf(cancelled(written))
}

/**
 * @description A rational expression over one denominator, with what the top and bottom share cancelled,
 * each multiplied out, and the bottom's leading term positive: `(x^2 + 2x + 1) / (x^2 - 1)` is
 * `(x + 1) / (x - 1)`. A bottom that ends up a number divides the top's terms (`$x / 2 + 1/2`).
 */
function cancelled({ text, names }: NerdamerText): SymNode {
	const tree = readNerdamer(run(text), names)
	const { numerator, denominator } = overOneDenominator(tree)
	let top = run(`expand(${writeWithNames(numerator, names)})`)
	let bottom = run(`expand(${writeWithNames(denominator, names)})`)
	// Fractions inside the top or bottom (`($x/2 + 1) / $x`) cleared, so the two are compared in whole numbers.
	const clearing = [top, bottom].map((part) => fractionsCleared(readNerdamer(part, names))).reduce((a, b) => (a * b) / gcd(a, b))
	if (clearing !== 1n) {
		top = run(`expand(${clearing}*(${top}))`)
		bottom = run(`expand(${clearing}*(${bottom}))`)
	}

	const shared = run(`gcd(${top},${bottom})`)
	// Nothing shared: `1`, or the decimal `1.0` nerdamer answers for some coprime pairs (a defect).
	if (!/^-?1(\.0*)?$/.test(shared)) {
		const quotient = run(`divide(${top},${shared})`)
		const divisor = run(`divide(${bottom},${shared})`)
		// `divide` answers the quotient even when there is a remainder; only an exact division may stand.
		if (run(`expand((${top})-(${quotient})*(${shared}))`) === '0' && run(`expand((${bottom})-(${divisor})*(${shared}))`) === '0') {
			top = run(`expand(${quotient})`)
			bottom = run(`expand(${divisor})`)
		}
	}

	let upper = readNerdamer(top, names)
	let lower = readNerdamer(bottom, names)
	if (leadsNegative(lower)) {
		upper = readNerdamer(run(`expand(-(${top}))`), names)
		lower = readNerdamer(run(`expand(-(${bottom}))`), names)
	}
	const arrangedLower = arrange(lower)
	if (arrangedLower.type === 'value') return arrange({ type: 'binary', op: '/', left: upper, right: arrangedLower })
	return { type: 'binary', op: '/', left: arrange(upper), right: arrangedLower }
}

/** SUBS's answer: the tree with its values already in place, worked out as nerdamer works out any text. */
function substitutedAnswer(tree: SymNode) {
	const written = writeNerdamer(tree)
	return answerOf(arrange(readNerdamer(run(written.text), written.names)))
}

/** COLLECT's answer: the tree multiplied out, its terms grouped by their power of `name`. */
function collectedAnswer(tree: SymNode, name: string) {
	const written = writeNerdamer(tree)
	return answerOf(collected(readNerdamer(run(`expand(${written.text})`), written.names), name))
}

export default {
	/**
	 * @description Smoke job: evaluates nerdamer syntax symbolically and answers its text.
	 * @param expression - nerdamer syntax, e.g. `integrate(x*sin(x), x)`
	 * @returns nerdamer's text for the answer, e.g. `sin(x)-x*cos(x)`
	 * @throws nerdamer's parse or evaluation error
	 */
	'nerdamer.evaluate': (expression: string) => nerdamer(expression).toString(),
	/**
	 * @description SIMPLIFY: nerdamer's `simplify`.
	 * @param tree - the expression, values bound (`functions/symbolic.ts`)
	 * @returns a number or an expression (see the header)
	 * @throws nerdamer's error (a division by zero), or why the tree or the answer can't cross
	 */
	'nerdamer.simplify': (tree: SymNode) => applied('simplify', tree),
	/** @description EXPAND: nerdamer's `expand`. Same contract as `nerdamer.simplify`. */
	'nerdamer.expand': (tree: SymNode) => applied('expand', tree),
	/** @description FACTOR: nerdamer's `factor`, arranged keeping its factors. Same contract as `nerdamer.simplify`. */
	'nerdamer.factor': (tree: SymNode) => applied('factor', tree, true),
	/** @description CANCEL: see `cancelled`. Same contract as `nerdamer.simplify`. */
	'nerdamer.cancel': (tree: SymNode) => cancelAnswer(tree),
	/**
	 * @description COLLECT: see `collectedAnswer`. Same contract as `nerdamer.simplify`.
	 * @param name - the unknown to collect by, its name without `$`
	 */
	'nerdamer.collect': (tree: SymNode, name: string) => collectedAnswer(tree, name),
	/** @description SUBS: the tree with the values already put in for its unknowns (`functions/symbolic.ts`), worked out. */
	'nerdamer.subs': (tree: SymNode) => substitutedAnswer(tree)
} satisfies JobTable
