/*
	──────────────────────────────
	  Inline maths and code spans
	──────────────────────────────
	Where Obsidian reads `$…$` maths and `` `…` `` code inside a line or a paragraph, as measured in its
	Reading view (see blocks.test.ts and plain-assignments.test.ts).

	→ Every search here is linear in the text: a code span's closing run is looked up in an index of the
	  text's backtick runs, never scanned for again from each opening run.
*/
import type { Span } from './blocks'
import { OpenEmphasis } from './emphasis'

/**
 * Inline maths (`$…$`) and code spans (`` `…` ``) in a paragraph's text (its lines joined with `\n`), read
 * left to right as Obsidian does: whichever starts first wins, so a `$` inside backticks can close maths
 * opened before them. As measured in Obsidian, a `$` followed by a non-space opens maths that only the next
 * `$` can close, and only with no space or tab before it and no digit after it. A line break before it is
 * fine: `$a = 1⏎$b = 2` shows as maths up to the second line's `$`. An escaped `\$` neither opens nor closes.
 * Maths never runs past the end of bold or italics opened before its `$`: `**$a = 1**⏎`$b = 2`` is bold and
 * code, where `$a = 1**⏎`$b = 2`` is maths up to the code's `$`. What pairs into bold or italics is
 * emphasis.ts's model, measured in Reading view (see emphasis-measurements.md).
 * @param withinLine - the `$` signs read as Live Preview reads every `$`, within their own line: maths one
 *   opens never closes on a later line, and one never closes maths opened on an earlier line. The scanner
 *   passes the `$` starting a plain assignment line (`$a = 2`), which declares even where Reading view would
 *   pair it with the next line's `$`. Absent, every `$` pairs as Reading view pairs it.
 */
export function inlineSpans(text: string, withinLine?: (dollar: number) => boolean): Span[] {
	const spans: Span[] = []
	const runs = new BacktickRuns(text)
	const emphasis = new OpenEmphasis(text)
	let i = 0
	while (i < text.length) {
		const c = text[i]
		if (c === '\\') {
			i += 2
		} else if (c === '`') {
			let run = 1
			while (text[i + run] === '`') run++
			const close = runs.next(run, i + run)
			if (close !== -1) spans.push({ from: i, to: close + run })
			i = close === -1 ? i + run : close + run
		} else if (c === '$' && text[i + 1] === '$') {
			i += 2
		} else if (c === '$') {
			const close = mathsClose(text, i, emphasis, withinLine)
			if (close !== -1) spans.push({ from: i, to: close + 1 })
			i = close === -1 ? i + 1 : close + 1
		} else if (c === '*' || c === '_') {
			i = emphasis.read(i)
		} else {
			i++
		}
	}
	return spans
}

/**
 * Inline code within single lines, left to right, exactly as the pattern `` /(`+)((?:(?!\1)[^\n])+?)\1/g ``
 * finds it, in linear time (that pattern's backtracking is cubic in a run of backticks). An opening run of
 * n backticks closes at the next n backticks on its line, which can be the start of a longer run; the text
 * between them is never empty and never holds n backticks in a row. From a run, the pattern takes the
 * longest opening that has such a close, starting as early in the run as that allows.
 */
export function lineCodeSpans(text: string): { from: number; to: number; content: string }[] {
	const runs = new BacktickRuns(text).all
	// The longest run after each run on its own line (0 for none).
	const longestAfter = new Array<number>(runs.length).fill(0)
	for (let i = runs.length - 2; i >= 0; i--) {
		const sameLine = !text.slice(runs[i].start, runs[i + 1].start).includes('\n')
		longestAfter[i] = sameLine ? Math.max(runs[i + 1].length, longestAfter[i + 1]) : 0
	}

	const spans: { from: number; to: number; content: string }[] = []
	let position = 0
	for (let i = 0; i < runs.length; i++) {
		const end = runs[i].start + runs[i].length
		if (end <= position) continue
		const longest = longestAfter[i]
		if (longest === 0) continue
		// What is left of this run (a close can end inside one), and the opening taken from it.
		const left = end - Math.max(runs[i].start, position)
		const used = Math.min(left, 2 * longest - 1)
		const opening = Math.min(used, longest)
		let close = i + 1
		while (runs[close].length < opening) close++
		const from = end - used
		spans.push({ from, to: runs[close].start + opening, content: text.slice(from + opening, runs[close].start) })
		position = runs[close].start + opening
		i = close - 1
	}
	return spans
}

/**
 * Where the `$` closing maths opened by the `$` at `open` is, or -1 when that `$` opens none.
 * @param emphasis - the bold and italics open before `open`: maths can't run past where one of them closes
 * @param withinLine - the `$` signs whose maths stays on their line (see `inlineSpans`)
 */
function mathsClose(text: string, open: number, emphasis?: OpenEmphasis, withinLine?: (dollar: number) => boolean): number {
	if (!text[open + 1] || /\s/.test(text[open + 1])) return -1
	let crossedLine = false
	for (let i = open + 1; i < text.length; i++) {
		if (emphasis?.closesOpen(i)) return -1
		if (text[i] === '\n') crossedLine = true
		if (i === open + 1 || text[i] !== '$' || text[i - 1] === '\\') continue
		// Only the next `$` can close, so one that may not pair across the line break leaves the maths unclosed.
		if (crossedLine && withinLine && (withinLine(open) || withinLine(i))) return -1
		return /[^\S\n]/.test(text[i - 1]) || /\d/.test(text[i + 1] ?? '') ? -1 : i
	}
	return -1
}

/**
 * @description Where the `$` closing the inline maths opened by the `$` at `open` is, by `inlineSpans`' rule as it
 * reads a text starting at `open` (no emphasis open before it); -1 when that `$` opens none. Reads only as far as
 * the next unescaped `$`, so a reader asking at every `$` of a text reads it once in all.
 * @example inlineMathsClose('$1+1$*2', 0) // 4
 * @example inlineMathsClose('$A$1', 0) // -1: a digit follows the second `$`
 */
export function inlineMathsClose(text: string, open: number): number {
	return mathsClose(text, open)
}

/**
 * Whether Obsidian reads the `$` starting `line` as opening inline maths (`$E = mc^2$`), so the line shows
 * as maths and isn't an assignment: `$total = $a + $b` and `$x = 3$5` are no maths (see `inlineSpans`).
 * → GOTCHA: a `$` after a bracket or operator closes it: `$y = ROUND($a, 2)` is maths up to `($`.
 *   Writing `\$y = …` (or bold, where the `$` is escaped as it is typed) keeps such a line an assignment.
 */
export function opensInlineMaths(line: string): boolean {
	return line.startsWith('$') && mathsClose(line, 0) !== -1
}

/**
 * The LaTeX inside text that is wholly one formula: `$$…$$`, or `$…$` as a note's line reads it
 * (`inlineSpans`, so `$5 and $6` and `$ 5 $` are none). Null for any other text.
 * @param text - the text, already trimmed
 * @example wholeMaths('$\\frac12$') // '\\frac12'
 */
export function wholeMaths(text: string): string | null {
	// (Only a quick way out for the text most cells hold: `inlineSpans` decides.)
	if (text[0] !== '$' || text[text.length - 1] !== '$') return null
	if (/^\$\$[^$]+\$\$$/.test(text)) return text.slice(2, -2)
	const spans = inlineSpans(text)
	return spans[0]?.from === 0 && spans[0].to === text.length ? text.slice(1, -1) : null
}

/** A text's maximal runs of backticks, in order, and for each length where its runs start. */
class BacktickRuns {
	readonly all: { start: number; length: number }[] = []
	private readonly starts = new Map<number, number[]>()

	constructor(text: string) {
		for (let i = 0; i < text.length; i++) {
			if (text[i] !== '`') continue
			let length = 1
			while (text[i + length] === '`') length++
			this.all.push({ start: i, length })
			const starts = this.starts.get(length)
			if (starts) starts.push(i)
			else this.starts.set(length, [i])
			i += length - 1
		}
	}

	/** Start of the first run of exactly `length` backticks starting at or after `from`, or -1. */
	next(length: number, from: number): number {
		const starts = this.starts.get(length)
		if (!starts) return -1
		let low = 0
		let high = starts.length
		while (low < high) {
			const middle = (low + high) >> 1
			if (starts[middle] < from) low = middle + 1
			else high = middle
		}
		return low < starts.length ? starts[low] : -1
	}
}
