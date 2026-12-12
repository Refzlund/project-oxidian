/*
	──────────────────────────────
	   The notations note maths reads
	──────────────────────────────
	One line per notation. A task adding notation (complex numbers, units, `√ π !`…) writes its module
	(readers plus rules, see `grammar.ts`) and adds it here; nothing else changes.

	→ GOTCHA: every notation widens which prose counts as a calculation (Math Q10). Run the differential
	  test (`differential.test.ts`) and look at what it reports before adding one.
*/

import { arrays } from './arrays'
import { constants } from './constants'
import { core } from './core'
import { dates } from './dates'
import { equations } from './equations'
import { imaginary } from './imaginary'
import { notation } from './notation'
import { percentages } from './percentages'
import { questionsInWords } from './questions'
import { times } from './times'
import type { Node } from '../../sheets/engine/parse'
import { evaluatorKey, grammar, parseTokens, type NodeEvaluator, type Notation, type NotationNode } from './grammar'
import { tokenize, type Token } from './tokens'
import { units } from './units'
import { words } from './words'

/**
 * Every notation, in no particular order: readers sort by their `order`, and rules may not clash.
 *
 * → GOTCHA: a function, not a constant. These modules sit in an import cycle (notation → parse → registry →
 * … → symbolic/read → this file), so at load time some of them may not be initialised yet, depending on
 * which file a run imports first. Nothing may read them until first use.
 */
export function notations(): Notation[] {
	return [core, arrays, equations, imaginary, units, dates, times, notation, percentages, words, constants, questionsInWords]
}

/** The tables, built once, on first use (see `notations`). */
let builtGrammar: ReturnType<typeof grammar> | undefined

/** The tables, building them on the first call. */
function noteGrammar(): ReturnType<typeof grammar> {
	return (builtGrammar ??= grammar(notations()))
}

/** The tokens of note maths, or null when some stretch of `text` is no token. */
export function noteTokens(text: string): Token[] | null {
	return tokenize(text, noteGrammar().readers)
}

/**
 * `text` as one note maths expression, or null when it isn't exactly one (or holds nothing).
 * @param readsTrees - whether a function of this name reads its arguments as trees, so `==` may make an
 *   equation in its arguments; without it, `==` is never maths (saved expressions are read so)
 */
export function parseNoteMaths(text: string, readsTrees?: (name: string) => boolean): Node | null {
	const tokens = noteTokens(text)
	return tokens && tokens.length > 0 ? parseTokens(tokens, noteGrammar(), readsTrees) : null
}

/** The evaluator of a note-only node, from the notation that makes it; undefined when none does. */
export function noteEvaluator(node: NotationNode): NodeEvaluator | undefined {
	const op = node.type === 'prefix' || node.type === 'postfix' ? node.op : undefined
	return noteGrammar().evaluators.get(evaluatorKey(node.type, op))
}
