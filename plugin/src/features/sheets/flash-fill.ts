/*
	──────────────────────────────
	          Flash Fill
	──────────────────────────────
	Fills a column from an example or two typed beside its source columns, as Excel's Flash Fill
	and Google Sheets' Smart Fill do: with `Priyanka` typed beside `Priyanka Opera 3/7/1982`, every
	row gets its first name. Pure and on the device: the wiring passes cell texts in and writes the
	outputs it gets back.

	- `flashFill` (Ctrl+E): learns from every example and fills every row it can read.
	- `suggestFlashFill` (the faint preview while the next example is typed): the same on a smaller
	  budget, shown only while the text typed so far agrees with it.

	The language and the learning are in `flash-fill-program.ts` and `flash-fill-learn.ts`; which
	program wins when several fit, in `flash-fill-rank.ts`.

	→ KEY: a row the learnt program can't read gets null (stays empty), never a guess.
	→ KEY: fixed text is not a pattern. A program must read a source cell, and with one example (or
	  the same text typed twice) fixed letters and digits must be whole words of two or more
	  characters, never glued to a read piece inside a word: one `ada.lovelace@company.com` learns
	  the address, but `Food` typed in a Category column learns nothing, and `FY2023` beside `2023`
	  needs a second example (`FY2024`). Filling one value down is the fill handle's job.
	  The rule itself: `flash-fill-learn.ts`.
	→ NOTE: with one example the simplest program wins, and "simplest" is a choice. The owner's
	  sample: `Priyanka Opera 3/7/1982` → `Opera` learns "the last run of letters", so
	  `Shah Rukh Don 10/12/1978` gets `Don`. A second example changes it: `Rukh Don` there learns
	  "from after the 1st space to the end of the last run of letters", `Rukh` learns "the 2nd word".
*/

import { learnProgram, type LearnExample, type SearchBudget } from './flash-fill-learn'
import { describeProgram, runProgram, type Program } from './flash-fill-program'

/** What Flash Fill learnt and what it writes. */
export interface FlashFillResult {
	/**
	 * One entry per row of `sources`: the example itself on an example row, the program's output
	 * where it can read the row, else null (leave the cell empty). A row whose source cells are all
	 * empty is null too.
	 */
	outputs: (string | null)[]
	/** The pattern in words, for a tooltip: `the 1st word of column 1`. */
	describe: string
	/** The learnt program, to run on rows added later (`runProgram`). */
	program: Program
}

/** Display settings for `describe`. */
export interface FlashFillOptions {
	/** What to call each source column in `describe` (`A`, `Name`); "column 1", "column 2", … when absent. */
	columnNames?: readonly string[]
}

/** The example being typed, for the preview. */
export interface FlashFillTyping {
	/** Its row in `sources`. */
	row: number
	/** The text typed so far. */
	text: string
}

/**
 * Ctrl+E's budget: generous, since it runs once per key press. Measured (2026-12-11): ordinary
 * examples need 300–2,200 work and under 110 states; copying a whole 150-character cell with two
 * examples needs about 34,000 work. A 300-character cell of digits and spaces ran out in ≈50 ms.
 */
const fillBudget: SearchBudget = { work: 60_000, states: 50_000 }

/** The preview's budget: it runs on every keystroke, so it gives up a tenth as soon and shows nothing. */
const suggestBudget: SearchBudget = { work: 6_000, states: 5_000 }

/** The longest example learnt from; a longer one is not a pattern to fill by. */
const maxExampleLength = 200

/** The longest source cell on an example row learnt from. */
const maxSourceLength = 1_000

/**
 * Learns a pattern from the examples and fills every row with it.
 *
 * @param sources - Per row, the shown text of the source columns (the neighbours left and right of
 *   the column being filled), in a fixed column order. Rows may be ragged; a missing cell is ''.
 * @param examples - Row index → the text typed there. Empty texts are ignored.
 * @returns null when there is no example, no program fits them all within the constants rule
 *   (see above), an example is too long (`maxExampleLength`), or the search runs over budget.
 * @example
 * flashFill([['Priyanka Opera 3/7/1982'], ['Shah Rukh Don 10/12/1978']], new Map([[0, 'Priyanka']]))
 * // { outputs: ['Priyanka', 'Shah'], describe: 'the 1st word of column 1', … }
 */
export function flashFill(sources: readonly (readonly string[])[], examples: ReadonlyMap<number, string>, options: FlashFillOptions = {}): FlashFillResult | null {
	const typed = examplesOf(examples)
	const program = learnFrom(sources, typed, fillBudget)
	return program ? resultOf(sources, typed, program, options) : null
}

/**
 * The preview shown while an example is being typed: learnt from the finished examples and shown
 * only while the typed text begins the predicted value; failing that, learnt again with the typed
 * text as a finished example (the user may have typed a different pattern). Gives up early, on a
 * smaller budget than `flashFill`.
 *
 * @param examples - The finished examples (row → text); `typing.row` among them is ignored.
 * @param typing - The cell being typed in and its text so far.
 * @returns null when there is no finished example, nothing is typed yet, or no pattern fits.
 *   Otherwise `outputs[typing.row]` is the predicted value, which starts with `typing.text`.
 */
export function suggestFlashFill(
	sources: readonly (readonly string[])[],
	examples: ReadonlyMap<number, string>,
	typing: FlashFillTyping,
	options: FlashFillOptions = {}
): FlashFillResult | null {
	if (!typing.text) return null
	const finished = examplesOf(examples).filter((example) => example.row !== typing.row)
	if (finished.length === 0) return null

	const program = learnFrom(sources, finished, suggestBudget)
	if (program && runProgram(program, sources[typing.row] ?? [])?.startsWith(typing.text)) return resultOf(sources, finished, program, options)

	const withTyped = [...finished, { row: typing.row, output: typing.text }].sort((a, b) => a.row - b.row)
	const relearnt = learnFrom(sources, withTyped, suggestBudget)
	return relearnt ? resultOf(sources, withTyped, relearnt, options) : null
}

/** The non-empty examples, in row order. */
function examplesOf(examples: ReadonlyMap<number, string>): LearnExample[] {
	return [...examples]
		.filter(([, output]) => output !== '')
		.map(([row, output]) => ({ row, output }))
		.sort((a, b) => a.row - b.row)
}

/** Learns within the size limits, or null when there's nothing to learn from or it's too big to. */
function learnFrom(sources: readonly (readonly string[])[], examples: LearnExample[], budget: SearchBudget): Program | null {
	if (examples.length === 0) return null
	const tooBig = examples.some((example) => example.output.length > maxExampleLength || (sources[example.row] ?? []).some((cell) => cell.length > maxSourceLength))
	if (tooBig) return null
	return learnProgram(sources, examples, budget)
}

/**
 * Runs a learnt program over every row.
 * @throws Error when the program doesn't write an example it was learnt from, a bug in the learner.
 */
function resultOf(sources: readonly (readonly string[])[], examples: LearnExample[], program: Program, options: FlashFillOptions): FlashFillResult {
	const exampleAt = new Map(examples.map((example) => [example.row, example.output]))
	for (const example of examples) {
		const written = runProgram(program, sources[example.row] ?? [])
		if (written !== example.output) throw new Error(`Flash Fill learnt a program that writes ${JSON.stringify(written)} for the example ${JSON.stringify(example.output)}`)
	}

	const outputs = sources.map((cells, row) => {
		const example = exampleAt.get(row)
		if (example !== undefined) return example
		if (cells.every((cell) => !cell)) return null
		return runProgram(program, cells)
	})
	return { outputs, describe: describeProgram(program, options.columnNames), program }
}
