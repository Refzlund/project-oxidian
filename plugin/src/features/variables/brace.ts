/*
	──────────────────────────────
	   What a {{…}} holds
	──────────────────────────────
	Finds `{{…}}` in text (nested ones included) and says what each holds: a formula (`{{=SUM(1, 2)}}`),
	an assignment (`{{$x = 3}}`), or a reference (`{{$x}}`, `{{Budget:A6}}`, …). Notes, drawings' texts
	and spreadsheet cells all read `{{…}}` through here, so the three agree.

	→ KEY: pure, and imports nothing but `reference.ts`, so the spreadsheet engine can use it without
	  pulling in the notes' evaluator.
	→ NOTE: `parseReference` stays what it was (references only); charts, the navigator and renaming
	  links read it and know nothing of formulas.
*/

import { parseReference, variableNameSource, type ReferenceTarget } from './reference'

/**
 * What one `{{…}}` holds. A calculation takes no `|` options; its `options` is never set, so code can read
 * `target.options` from any `{{…}}`'s target (see `BraceTarget`).
 */
export type BraceContent =
	/** `{{=SUM(1, 2)}}`: a formula by the note's formula rules. `formula` keeps its leading `=`. */
	| { kind: 'formula'; formula: string; options?: undefined }
	/** `{{$x = 3}}`: an assignment by the assignment's rules; `expression` is the text after its `=`. */
	| { kind: 'assignment'; name: string; expression: string; options?: undefined }
	/** Anything else that is a reference: `{{$x}}`, `{{Note:prop}}`, `{{Budget:A6}}`, `{{Picture|64}}`. */
	| { kind: 'reference'; target: ReferenceTarget }

/** A `{{…}}` that works something out rather than reading a value: a formula or an assignment. */
export type InlineCalculation = Extract<BraceContent, { kind: 'formula' | 'assignment' }>

/**
 * What a `{{…}}` stands for, flat: a reference's own target, or a calculation. This is what the scan
 * stores and the evaluation resolves (see `Evaluation.resolve`).
 */
export type BraceTarget = ReferenceTarget | InlineCalculation

/** The `{{…}}` text's target (see `classifyBrace`), or null when it holds nothing. */
export function braceTarget(raw: string): BraceTarget | null {
	const content = classifyBrace(raw)
	if (!content) return null
	return content.kind === 'reference' ? content.target : content
}

/** Whether a target is a calculation (`{{=…}}`, `{{$x = …}}`), not a reference. */
export const isInlineCalculation = (target: BraceTarget): target is InlineCalculation =>
	target.kind === 'formula' || target.kind === 'assignment'

/** One `{{…}}` found in text: `raw` is what is between its outer braces. */
export interface BraceMatch {
	raw: string
	/** Offset of its first `{`. */
	from: number
	/** Just after its last `}`. */
	to: number
}

// `\$x = …` is how `$` is typed inside an open `{{` (auto-escape). `$x ==` compares and `$x =>` points.
const assignment = new RegExp(`^\\\\?\\$(${variableNameSource})[ \\t]*=(?![=>])([\\s\\S]*)$`, 'u')

/**
 * What the text between a `{{` and its `}}` holds, or null when it is nothing (`{{}}`, `{{=}}`, `{{$x = }}`,
 * `{{$x == 3}}`). A `\$` in a formula or an assignment reads as `$`. A trailing `=` asking for the answer
 * (`{{$x = 3 =}}`, `{{=SUM(1, 2) =}}`) is dropped: the value is shown anyway.
 */
export function classifyBrace(raw: string): BraceContent | null {
	const text = raw.trim()
	if (text.startsWith('=')) {
		const body = withoutAskingEquals(text.slice(1))
		return body ? { kind: 'formula', formula: `=${unescapeDollars(body)}` } : null
	}

	const m = assignment.exec(text)
	if (m) {
		const expression = withoutAskingEquals(m[2])
		return expression ? { kind: 'assignment', name: m[1], expression: unescapeDollars(expression) } : null
	}

	const target = parseReference(raw)
	return target ? { kind: 'reference', target } : null
}

/**
 * Reads the `{{…}}` of one line, from `from` to `to`, left to right, by the one rule every brace reader
 * shares (`findBraces`, and the editors' `openBracesAt`): nesting counts, a lone `{` or `}` opens or closes
 * no `{{…}}` (inside one it is a formula's array, `{{=SUM({1,2})}}`), and a `"…"` string inside one is text
 * (`{{=A1&"}}"}}`). A string still open at the line's end leaves its `{{` open.
 * An odd run of `{` starts with the lone one (`{{{a}}` is `{` and `{{a}}`); in a run of `}`, the arrays still
 * open close first, then pairs close `{{`, and one left over is lone.
 * → KEY: one pass with a stack of open `{{`, so a line of thousands of unclosed `{{` stays linear.
 * @param opened - called with each `{{`'s offset as it opens
 * @param closed - called with the offset of the `}}` closing the innermost open `{{`
 * @returns where each `{{` still open at `to` starts, outermost first
 */
export function readBraces(
	text: string,
	from: number,
	to: number,
	opened?: (at: number) => void,
	closed?: (at: number) => void
): number[] {
	/** The open `{{`, innermost last, each with how many lone `{` (arrays) are open inside it. */
	const open: { at: number; arrays: number }[] = []
	for (let i = from; i < to; ) {
		const c = text[i]
		if (c === '"' && open.length) {
			const end = stringEndBefore(text, i, to)
			// A string open to the line's end: nothing after its quote closes.
			if (end === -1) break
			i = end
			continue
		}
		if (c !== '{' && c !== '}') {
			i++
			continue
		}
		let run = 1
		while (i + run < to && text[i + run] === c) run++
		if (c === '{') {
			if (run % 2 && open.length) open[open.length - 1].arrays++
			for (let k = run % 2; k < run; k += 2) {
				open.push({ at: i + k, arrays: 0 })
				opened?.(i + k)
			}
		} else {
			for (let k = 0; k < run; ) {
				const innermost = open[open.length - 1]
				if (innermost?.arrays) {
					innermost.arrays--
					k++
				} else if (innermost && k + 1 < run) {
					open.pop()
					closed?.(i + k)
					k += 2
				} else {
					k++
				}
			}
		}
		i += run
	}
	return open.map((entry) => entry.at)
}

/**
 * Just after the `"` closing the string whose `"` is at `at`, or -1 when none does before `to`. A doubled `""`
 * (a quote within the string) needs no case of its own: closing the string and opening another there reads
 * the same braces.
 */
function stringEndBefore(text: string, at: number, to: number): number {
	// Within the line only, so a string left open costs no more than the rest of its line.
	for (let i = at + 1; i < to; i++) if (text[i] === '"') return i + 1
	return -1
}

/**
 * Every outermost `{{…}}` in `text`, left to right, with nested `{{…}}` inside it
 * (`{{=SUM({{Budget:A4:A6}})}}` is one), by `readBraces`' rule. A `{{…}}` never spans lines, and one left
 * open is skipped, which leaves the `{{…}}` inside it found on their own (`{{=SUM({{a}}` finds `{{a}}`).
 */
export function findBraces(text: string): BraceMatch[] {
	const found: BraceMatch[] = []
	for (let lineStart = 0; lineStart <= text.length; ) {
		const newline = text.indexOf('\n', lineStart)
		const lineEnd = newline === -1 ? text.length : newline
		/** The open `{{`, innermost last, each with the `{{…}}` closed inside it so far. */
		const open: { from: number; inner: BraceMatch[] }[] = []
		readBraces(
			text,
			lineStart,
			lineEnd,
			(at) => open.push({ from: at, inner: [] }),
			(at) => {
				const entry = open.pop()!
				const raw = text.slice(entry.from + 2, at)
				const into = open.length ? open[open.length - 1].inner : found
				// An empty `{{}}` is nothing; what was inside it can't be anything either.
				if (raw.trim()) into.push({ raw, from: entry.from, to: at + 2 })
			}
		)
		// A `{{` left open at the line's end: what closed inside it counts on its own.
		for (const entry of open) found.push(...entry.inner)
		lineStart = lineEnd + 1
	}
	return found.sort((a, b) => a.from - b.from)
}

/** Shown for a calculation with a `|` (`{{$x = 3|0.00}}`): options are for references only. */
export const calculationOptionsError = 'A calculation in {{…}} takes no |options.'

/** Whether `text` has a `|` (or `\|`) outside double-quoted strings and nested `{{…}}`. */
export function hasOptionBar(text: string): boolean {
	let depth = 0
	let quoted = false
	for (let i = 0; i < text.length; i++) {
		const c = text[i]
		if (quoted) {
			if (c === '"') quoted = false
		} else if (c === '"') {
			quoted = true
		} else if (c === '{' && text[i + 1] === '{') {
			depth++
			i++
		} else if (c === '}' && text[i + 1] === '}') {
			depth = Math.max(0, depth - 1)
			i++
		} else if (c === '|' && depth === 0) {
			return true
		}
	}
	return false
}

/** The text without a trailing `=` asking for the answer (but `>=`, `<=`, `!=`, `==` stay), trimmed. */
function withoutAskingEquals(text: string): string {
	const trimmed = text.trim()
	if (trimmed.endsWith('=') && !/[=!<>]$/.test(trimmed.slice(0, -1))) return trimmed.slice(0, -1).trim()
	return trimmed
}

/** `\$` as `$`: typed inside an open `{{`, the `$` is escaped against inline maths. */
const unescapeDollars = (text: string) => text.replace(/\\\$/g, '$')
