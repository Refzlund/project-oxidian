/*
	──────────────────────────────
	   Note maths: questions in words
	──────────────────────────────
	The questions in words Tahoe Math rewrote by fixed rules with no model (its `ruleRewrite`), as far as they
	are arithmetic (Port Tahoe Math extras):

	  `half of 150`, `a third of $rent`, `one quarter of 80`, `a fifth of 20`   divided by 2, 3, 4, 5

	An optional `the`, `my` or `our` may follow (`half of my $rent`), and case doesn't matter (`Half of 10`).
	As in Tahoe, the word takes everything after it up to a comparison: `half of 10 + 2` is 6.

	→ KEY: a question in words is the WHOLE calculation, never words inside a sentence: the words are read
	  only as the first token of a text, and `findQuery` (`query.ts`) takes such a calculation where it starts
	  the line (after list markers and markup, or a table cell's border), and nowhere else. So "I spent half
	  of 10 + 2 =" still answers `10 + 2`.
	→ GOTCHA: Tahoe's `double`, `twice` and `triple` (no `of`) are left out on purpose: a line often starts
	  with a label word before its maths, and `Twice $m * 2 =` (a line in this repo's own tests) would answer
	  4 × $m instead of $m * 2. Every form kept here needs its `of`.
	→ NOTE: Tahoe's questions about dates (`days until Oct 14`) and units (`how many cups in a gallon`) wait on
	  [[Unit conversions]], which owns dates and units; its model-written rewrites (Tahoe Intelligence) are a
	  separate, Mac-only plugin and aren't ported.
*/

import { childNodes, type Node } from '../../sheets/engine/parse'
import type { NodeEvaluator, Notation, PrefixRule } from './grammar'
import { noteOperate } from './note-values'
import type { TokenReader } from './tokens'

/** Each question's words, and the number they divide the value after them by. */
const questionWords: readonly { words: string; by: number }[] = [
	{ words: 'half of', by: 2 },
	{ words: 'a half of', by: 2 },
	{ words: 'a third of', by: 3 },
	{ words: 'one third of', by: 3 },
	{ words: 'a quarter of', by: 4 },
	{ words: 'one quarter of', by: 4 },
	{ words: 'a fifth of', by: 5 }
]

/**
 * The prefix operator's name for a question in words: the words in lower case with single spaces, after
 * `words: `, which every question's operator starts with (here and in `questions.ts`).
 *
 * → GOTCHA: a function declaration, not a `const`: `questions.ts` calls it while its own tables are built,
 * and when a run imports this file first, the import cycle (words → parse → registry → notations →
 * questions → words) runs `questions.ts` before this file's body. A declaration is there from the start;
 * a `const` isn't yet ("before initialization"). `registry-load-order.test.ts` imports this file first.
 */
export function opName(words: string): string {
	return `words: ${words}`
}

// Longest first, so `a half of` isn't read as `a` and then nothing.
const wordsPattern = new RegExp(
	`(${[...questionWords]
		.map((word) => word.words)
		.sort((a, b) => b.length - a.length)
		.map((words) => words.replace(/ /g, '\\s+'))
		.join('|')})(?:\\s+(?:the|my|our))?(?=\\s)`,
	'iuy'
)

/** A question word, only as the very first token of the text. */
const reader: TokenReader = {
	order: 60,
	read({ text }, at, before) {
		if (before.length > 0) return null
		wordsPattern.lastIndex = at
		const match = wordsPattern.exec(text)
		if (!match) return null
		const words = match[1].toLowerCase().replace(/\s+/g, ' ')
		return {
			kind: 'operator',
			op: opName(words),
			start: at,
			end: wordsPattern.lastIndex
		}
	}
}

const prefix: PrefixRule[] = questionWords.map(({ words }) => ({
	symbol: opName(words),
	parse(token, parser) {
		// Everything up to a comparison, as Tahoe's rewrite `(rest) / 2` took the whole rest of the question.
		const operand = parser.expression(10)
		return (
			operand && {
				type: 'prefix',
				op: opName(words),
				operand,
				start: token.start,
				end: operand.end
			}
		)
	}
}))

const evaluators: NodeEvaluator[] = questionWords.map(({ words, by }) => ({
	type: 'prefix',
	op: opName(words),
	value: (operand) => noteOperate('/', operand, by)
}))

/** `half of 150`, `a third of $rent`. */
export const words: Notation = {
	name: 'words',
	readers: [reader],
	prefix,
	evaluators
}

/**
 * Whether a tree holds a question in words (here or in `questions.ts`), which `findQuery` takes only at the
 * start of a line.
 */
export function holdsQuestionInWords(node: Node): boolean {
	return (node.type === 'prefix' && node.op.startsWith(opName(''))) || childNodes(node).some(holdsQuestionInWords)
}
