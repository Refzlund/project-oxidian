/*
	──────────────────────────────
	  Bold, italics, strikethrough and highlights
	──────────────────────────────
	How Obsidian's Reading view pairs `*`, `_`, `~~` and `==` runs into formatting, as measured with its own
	renderer (every case is in emphasis-measurements.md). One model, asked by inline maths (inline.ts: maths
	never runs past where formatting opened before it closes) and by assignments (`hasEmphasis`). Notes and
	spreadsheet cells agree on emphasis INSIDE an assignment's expression; emphasis round a whole cell input
	is only the cell's look, deliberately (see `unwrapEmphasis` in sheets/engine/input.ts).

	→ KEY: pure, and imports nothing but reference.ts, so the spreadsheet engine can use it.
	→ NOTE: Reading view, not CommonMark, and not Live Preview, which differs (see the measurements file):
	  a `*` run, or a `__` one, opens unless it touches text only on its left and closes unless it touches text
	  only on its right, so `2 ** 3 ** 4` and `a__b__c` are bold. A single `_` closes only before a space, a
	  punctuation mark or the end (`a_b_c` is plain). `~~` and `==` open only touching text on their right and
	  close only touching it on their left (`1 ~~ 2 ~~ 3` is plain). CommonMark's "rule of 3" holds: the `*`
	  in `**Area $w*h$**` touches text on both sides and closes no `**`.
*/

import { variableNameSource } from './reference'

/** A run of one marker character: where it ends, how long it is, and whether it can open or close. */
interface DelimiterRun {
	end: number
	length: number
	canOpen: boolean
	canClose: boolean
}

const markers = new Set(['*', '_', '~', '='])
const punctuation = /[\p{P}\p{S}]/u

/** Whether `c` is a marker character: `*`, `_`, `~` or `=`. */
export const isMarker = (c: string | undefined) => c !== undefined && markers.has(c)

/** The run of the marker character at `at` (which starts the run), by the measured rules (see the file's note). */
function delimiterRun(text: string, at: number): DelimiterRun {
	const c = text[at]
	let end = at + 1
	while (text[end] === c) end++
	const length = end - at
	const before = text[at - 1]
	const after = text[end]
	// Touching text on its right (`**a`) or on its left (`a**`).
	const right = after !== undefined && !/\s/.test(after)
	const left = before !== undefined && !/\s/.test(before)
	if (c === '~' || c === '=') {
		const formats = length >= 2
		return { end, length, canOpen: formats && right, canClose: formats && left }
	}
	const canOpen = right || !left
	if (c === '_' && length === 1) return { end, length, canOpen, canClose: left && (!right || punctuation.test(after)) }
	return { end, length, canOpen, canClose: left || !right }
}

/** A pair of runs that format the text between them. */
export interface EmphasisMatch {
	/** The marker character. */
	char: string
	/** The runs' lengths: the opening one's and the closing one's. */
	opener: number
	closer: number
}

/**
 * The formatting open at a point of a paragraph read left to right: the runs that can still be closed. Feed it
 * every marker run in order (`read`); it says what each closes.
 * → KEY: open runs are kept by character and by what decides a match (length mod 3, and whether the run can
 *   also close), so finding the nearest one a closer matches takes constant time.
 */
export class OpenEmphasis {
	/** By character, then by class (`length % 3`, plus 3 when the run can also close): open runs' starts and lengths. */
	readonly #open = new Map<string, { at: number; length: number }[][]>()

	constructor(private readonly text: string) {}

	/**
	 * Reads the run starting at `at` (a marker character's first), opening or closing formatting.
	 * @param matched - called with what it closes, if it closes something
	 * @returns where the run ends
	 */
	read(at: number, matched?: (match: EmphasisMatch) => void): number {
		const c = this.text[at]
		const run = delimiterRun(this.text, at)
		const opener = run.canClose ? this.#matching(c, run) : null
		if (opener) {
			matched?.({ char: c, opener: opener.length, closer: run.length })
			// The runs left open between an opener and its closer are dropped, of every character.
			for (const stacks of this.#open.values()) {
				for (const stack of stacks) while (stack.length && stack[stack.length - 1].at >= opener.at) stack.pop()
			}
		} else if (run.canOpen) {
			let stacks = this.#open.get(c)
			if (!stacks) this.#open.set(c, (stacks = [[], [], [], [], [], []]))
			stacks[(run.length % 3) + (run.canClose ? 3 : 0)].push({ at, length: run.length })
		}
		return run.end
	}

	/** Whether the run starting at `at` closes formatting opened before (maths opened in between can't cross it). */
	closesOpen(at: number): boolean {
		const c = this.text[at]
		if (!isMarker(c) || this.text[at - 1] === c) return false
		const run = delimiterRun(this.text, at)
		return run.canClose && this.#matching(c, run) !== null
	}

	/** The nearest open run a closing run of `c` matches, or null. */
	#matching(c: string, closer: DelimiterRun): { at: number; length: number } | null {
		let nearest: { at: number; length: number } | null = null
		const stacks = this.#open.get(c)
		if (!stacks) return null
		stacks.forEach((stack, kind) => {
			const top = stack[stack.length - 1]
			if (!top || (nearest && top.at <= nearest.at)) return
			// The rule of 3: when either run can both open and close, their lengths must not add up to a
			// multiple of 3, unless both lengths are. (`~~` and `==` are always 2 + 2.)
			const both = kind >= 3 || closer.canOpen
			const sum = (top.length + closer.length) % 3
			if (both && sum === 0 && !(top.length % 3 === 0 && closer.length % 3 === 0)) return
			nearest = top
		})
		return nearest
	}
}

/** A variable (`$name`, or `\$name` as auto-escape types it), read from `lastIndex`. */
const variableToken = new RegExp(`\\\\?\\$${variableNameSource}`, 'uy')

/** A closed string literal on one line (`"a"`, with `""` for a quote inside, as formulas write it), read from `lastIndex`. */
const stringToken = /"(?:[^"\n]|"")*"/y

/**
 * Where the closed string literal starting at `at` ends (just after its closing quote), or -1 when no string
 * closes on its line (then its quote is a plain character).
 */
export function stringEnd(text: string, at: number): number {
	stringToken.lastIndex = at
	return stringToken.test(text) ? stringToken.lastIndex : -1
}

/**
 * Whether an assignment's expression (its text after `=`) holds bold, strikethrough or a highlight (`**`,
 * `__`, `~~`, `==` formatting the text between) as Reading view shows it: then the line is formatted text
 * (`$c = **1+2+3** =` shows `1+2+3` in bold), and it assigns nothing. A note's assignment and a cell's ask
 * this alike, so they agree on the expression; emphasis round a whole cell input is the cell's look only.
 * → GOTCHA: a single `*` or `_` (`2*3*4`, which shows `3` in italics) is left out on purpose: it is how maths
 *   multiplies, and reading it as italics would end every such assignment.
 * → GOTCHA: a `$name` and a closed string literal (`"**"`) are each one token, so the markers in
 *   `$my__a + $my__b` and `"**"&A1&"**"` format nothing here. Reading view bolds both, but losing a variable to
 *   how a name or a text is spelt is worse (two deliberate deviations, see emphasis-measurements.md).
 */
export function hasEmphasis(expression: string): boolean {
	const emphasis = new OpenEmphasis(expression)
	let found = false
	const matched = (match: EmphasisMatch) => {
		if (match.opener >= 2 && match.closer >= 2) found = true
	}
	for (let i = 0; i < expression.length && !found; ) {
		variableToken.lastIndex = i
		const string = expression[i] === '"' ? stringEnd(expression, i) : -1
		if (string !== -1) i = string
		else if (variableToken.test(expression)) i = variableToken.lastIndex
		else if (expression[i] === '\\') i += 2
		else if (isMarker(expression[i])) i = emphasis.read(i, matched)
		else i++
	}
	return found
}
