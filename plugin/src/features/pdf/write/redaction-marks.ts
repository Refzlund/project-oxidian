/*
	──────────────────────────────
	      Marking for redaction
	──────────────────────────────
	*Redact every match* (Docs/PDFs (design).md → Redact): a search over the pages' text, by words or by a
	pattern (an account number, `\d{4}-\d{4}-\d{4}`), turned into redaction marks. Pure: the view reads the
	page texts and their rectangles (`render/page-text.ts`) and stores what this returns.

	→ KEY: patterns run on OUR matcher, never on `RegExp`. A JavaScript regular expression backtracks, so a
	  pattern like `(a+)+b` over one page of text can run for hours, and it can't be stopped once started
	  (no timeout reaches a synchronous `exec`). This matcher simulates every possible way through the
	  pattern at once (Thompson's construction, as RE2 does), so its time grows with text length × pattern
	  size, never exponentially; a work budget bounds even that.
	→ KEY: it finds the LEFTMOST-LONGEST match (POSIX), where `RegExp` takes the leftmost-first: `a|ab`
	  over "ab" marks "ab", not "a". For redaction the longer mark is the safe one.
	→ NOTE: what it doesn't support it refuses with a `PatternError` (back-references, lookaround, `\p{…}`),
	  never silently matches something else.
	→ NOTE: positions count UTF-16 code units, as the page texts and `FindMatch` do.
*/

import type { FindMatch } from '../core/find'
import type { PageNumber, RedactionAnnotation, UserRect } from '../core/types'
import { coverRects, type PageText } from '../render/page-text'

/*
	──────────────────────────────
	        Parsing a pattern
	──────────────────────────────
*/

/** Thrown for a pattern this matcher can't read or doesn't support, with words for the person. */
export class PatternError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PatternError'
	}
}

/** Where an assertion holds: start or end of a line, a word boundary, or not one. */
type Assertion = 'lineStart' | 'lineEnd' | 'wordBoundary' | 'notWordBoundary'

/** A pattern as a tree. */
type Node =
	| { t: 'char'; test: (c: string) => boolean }
	| { t: 'cat'; items: Node[] }
	| { t: 'alt'; options: Node[] }
	| { t: 'repeat'; node: Node; min: number; max: number }
	| { t: 'assert'; kind: Assertion }

/** The longest pattern, and the largest `{n,m}` count, accepted: both bound the matcher's work. */
const maxSource = 1000
const maxCount = 1000

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c)
const isSpace = (c: string) => /\s/.test(c)
const isDigit = (c: string) => c >= '0' && c <= '9'

/** The class escapes (`\d`, `\W`…) as tests, by letter. */
const classEscapes: Record<string, (c: string) => boolean> = {
	d: isDigit,
	D: (c) => !isDigit(c),
	w: (c) => /\w/.test(c),
	W: (c) => !/\w/.test(c),
	s: isSpace,
	S: (c) => !isSpace(c)
}

/** Escapes that stand for one control character. */
const controlEscapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v', '0': '\0' }

/** Reads a pattern into a tree (JavaScript's syntax, the parts listed in this file's notes). */
function parse(source: string): Node {
	let at = 0
	const peek = () => source[at]
	const fail = (what: string): never => {
		throw new PatternError(`${what} (at character ${at + 1} of the pattern)`)
	}

	/** `\xHH` / `\uHHHH`: the character, or undefined when the digits aren't there. */
	const hexEscape = (length: number): string | undefined => {
		const digits = source.slice(at, at + length)
		if (digits.length !== length || !/^[0-9a-fA-F]+$/.test(digits)) return undefined
		at += length
		return String.fromCharCode(Number.parseInt(digits, 16))
	}

	/** An escape after `\` (already read): a test for a class, or one character. */
	const escape = (inClass: boolean): { test: (c: string) => boolean } | { char: string } | { assert: Assertion } => {
		const letter = source[at++]
		if (letter === undefined) return fail('The pattern ends with a lone \\')
		if (classEscapes[letter]) return { test: classEscapes[letter] }
		if (letter === 'b') return inClass ? { char: '\b' } : { assert: 'wordBoundary' }
		if (letter === 'B' && !inClass) return { assert: 'notWordBoundary' }
		if (controlEscapes[letter] !== undefined) return { char: controlEscapes[letter] }
		if (/[1-9]/.test(letter) || letter === 'k') return fail('References back to a group (\\1, \\k) aren\'t supported')
		if (letter === 'p' || letter === 'P') return fail('Unicode classes (\\p{…}) aren\'t supported')
		if (letter === 'x') return { char: hexEscape(2) ?? 'x' }
		if (letter === 'u') return { char: hexEscape(4) ?? 'u' }
		if (letter === 'c' && /[a-zA-Z]/.test(peek() ?? '')) return { char: String.fromCharCode(source.charCodeAt(at++) % 32) }
		return { char: letter }
	}

	/** `[…]`, after its `[`. */
	const charClass = (): Node => {
		const negated = peek() === '^'
		if (negated) at++
		const tests: ((c: string) => boolean)[] = []
		while (peek() !== ']') {
			if (at >= source.length) fail('A [ is never closed')
			let low: string
			if (peek() === '\\') {
				at++
				const escaped = escape(true)
				if ('test' in escaped) {
					tests.push(escaped.test)
					continue
				}
				low = (escaped as { char: string }).char
			} else low = source[at++]
			// A range `a-z`, unless the `-` is last (`[a-]`).
			if (peek() === '-' && source[at + 1] !== ']' && at + 1 < source.length) {
				at++
				let high: string
				if (peek() === '\\') {
					at++
					const escaped = escape(true)
					if (!('char' in escaped)) fail('A range must end in one character')
					high = (escaped as { char: string }).char
				} else high = source[at++]
				if (high < low) fail(`The range ${low}-${high} is out of order`)
				tests.push((c) => c >= low && c <= high)
			} else {
				const only = low
				tests.push((c) => c === only)
			}
		}
		at++
		const inside = (c: string) => tests.some((test) => test(c))
		return { t: 'char', test: negated ? (c) => !inside(c) : inside }
	}

	/** One thing that can be repeated: a character, a class, a group, or an assertion. */
	const atom = (): Node => {
		const c = source[at++]
		if (c === '(') {
			if (source.startsWith('?:', at)) at += 2
			else if (/^\?(=|!|<=|<!)/.test(source.slice(at))) fail('Lookahead and lookbehind ((?=…), (?!…)) aren\'t supported')
			else if (source.startsWith('?<', at)) {
				const close = source.indexOf('>', at)
				if (close < 0) fail('A group name is never closed')
				at = close + 1
			} else if (peek() === '?') fail('Unknown group (?…)')
			const inner = alternation()
			if (peek() !== ')') fail('A ( is never closed')
			at++
			return inner
		}
		if (c === '[') return charClass()
		if (c === '.') return { t: 'char', test: (x) => x !== '\n' && x !== '\r' }
		if (c === '^') return { t: 'assert', kind: 'lineStart' }
		if (c === '$') return { t: 'assert', kind: 'lineEnd' }
		if (c === '\\') {
			const escaped = escape(false)
			if ('assert' in escaped) return { t: 'assert', kind: escaped.assert }
			if ('test' in escaped) return { t: 'char', test: escaped.test }
			const only = escaped.char
			return { t: 'char', test: (x) => x === only }
		}
		if (c === ')') return fail('A ) has no (')
		if ('*+?'.includes(c)) return fail(`Nothing before ${c} to repeat`)
		return { t: 'char', test: (x) => x === c }
	}

	/** `{n}`, `{n,}` or `{n,m}` at `at`, or undefined when it isn't one (then `{` is a plain character). */
	const braces = (): { min: number; max: number } | undefined => {
		const found = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at))
		if (!found) return undefined
		at += found[0].length
		const min = Number(found[1])
		const max = found[2] === undefined ? min : found[3] === '' ? Number.POSITIVE_INFINITY : Number(found[3])
		if (min > maxCount || (max !== Number.POSITIVE_INFINITY && max > maxCount)) fail(`Counts above ${maxCount} aren't supported`)
		if (max < min) fail(`{${min},${max}} is out of order`)
		return { min, max }
	}

	/** An atom and the quantifier after it, if any. */
	const repeated = (): Node => {
		const node = atom()
		const c = peek()
		let range: { min: number; max: number } | undefined
		if (c === '*') range = { min: 0, max: Number.POSITIVE_INFINITY }
		else if (c === '+') range = { min: 1, max: Number.POSITIVE_INFINITY }
		else if (c === '?') range = { min: 0, max: 1 }
		if (range) at++
		else if (c === '{') range = braces()
		if (!range) return node
		if (node.t === 'assert') fail('An assertion (^, $, \\b) can\'t be repeated')
		// Lazy (`*?`) means the same here: matches are leftmost-longest anyway.
		if (peek() === '?') at++
		if (peek() !== undefined && '*+?'.includes(peek()!)) fail('Two repeats in a row')
		return { t: 'repeat', node, min: range.min, max: range.max }
	}

	/** Atoms one after the other, up to `|`, `)` or the end. */
	const sequence = (): Node => {
		const items: Node[] = []
		while (at < source.length && peek() !== '|' && peek() !== ')') items.push(repeated())
		return { t: 'cat', items }
	}

	const alternation = (): Node => {
		const options = [sequence()]
		while (peek() === '|') {
			at++
			options.push(sequence())
		}
		return options.length === 1 ? options[0] : { t: 'alt', options }
	}

	const tree = alternation()
	if (at < source.length) fail('A ) has no (')
	return tree
}

/*
	──────────────────────────────
	    The program and its run
	──────────────────────────────
*/

/** One step of the compiled pattern. `char` and `assert` go on to the next step. */
type Step = { op: 'char'; test: (c: string) => boolean } | { op: 'split'; to: [number, number] } | { op: 'jump'; to: number } | { op: 'assert'; kind: Assertion } | { op: 'match' }

/** The most steps a compiled pattern may have: `{n,m}` copies its part, so this bounds the copies. */
const maxSteps = 20000

/** A pattern compiled once, searched with as often as needed (`findPattern`). */
export interface CompiledPattern {
	/** What was typed. */
	source: string
	ignoreCase: boolean
	steps: Step[]
}

/**
 * Compiles a pattern in JavaScript's syntax: characters and escapes, `.`, classes (`[a-z]`, `[^…]`, `\d`
 * `\w` `\s` and their capitals), groups (`(…)`, `(?:…)`, `(?<name>…)`), `|`, the repeats `*` `+` `?`
 * `{n}` `{n,}` `{n,m}` (a lazy `?` after them changes nothing), and `^` `$` (line start and end), `\b`, `\B`.
 *
 * @throws {PatternError} for anything else (back-references, lookaround, `\p{…}`), or a pattern too large
 */
export function compilePattern(source: string, options: { ignoreCase?: boolean } = {}): CompiledPattern {
	if (!source) throw new PatternError('The pattern is empty')
	if (source.length > maxSource) throw new PatternError(`Patterns longer than ${maxSource} characters aren't supported`)
	const ignoreCase = options.ignoreCase ?? false
	const steps: Step[] = []
	const push = (step: Step) => {
		if (steps.length >= maxSteps) throw new PatternError('The pattern is too large to search with')
		steps.push(step)
		return steps.length - 1
	}
	const emit = (node: Node) => {
		if (node.t === 'char') {
			const test = node.test
			push({ op: 'char', test: ignoreCase ? (c) => test(c) || test(c.toLowerCase()) || test(c.toUpperCase()) : test })
		} else if (node.t === 'assert') push({ op: 'assert', kind: node.kind })
		else if (node.t === 'cat') for (const item of node.items) emit(item)
		else if (node.t === 'alt') {
			// split → option 1 → jump end; split → option 2 → jump end; …; last option.
			const jumps: number[] = []
			node.options.forEach((option, i) => {
				if (i === node.options.length - 1) return emit(option)
				const split = push({ op: 'split', to: [0, 0] })
				emit(option)
				jumps.push(push({ op: 'jump', to: 0 }))
				;(steps[split] as { to: [number, number] }).to = [split + 1, steps.length]
			})
			for (const jump of jumps) (steps[jump] as { to: number }).to = steps.length
		} else {
			for (let i = 0; i < node.min; i++) emit(node.node)
			if (node.max === Number.POSITIVE_INFINITY) {
				const split = push({ op: 'split', to: [0, 0] })
				emit(node.node)
				push({ op: 'jump', to: split })
				;(steps[split] as { to: [number, number] }).to = [split + 1, steps.length]
			} else {
				// Each optional copy may stop the repeat: all of them skip to the end.
				const splits: number[] = []
				for (let i = node.min; i < node.max; i++) {
					splits.push(push({ op: 'split', to: [0, 0] }))
					emit(node.node)
				}
				for (const split of splits) (steps[split] as { to: [number, number] }).to = [split + 1, steps.length]
			}
		}
	}
	emit(parse(source))
	push({ op: 'match' })
	return { source, ignoreCase, steps }
}

/** Whether an assertion holds between `text[at - 1]` and `text[at]`. */
function holds(kind: Assertion, text: string, at: number): boolean {
	const before = text[at - 1]
	const after = text[at]
	if (kind === 'lineStart') return at === 0 || before === '\n' || before === '\r'
	if (kind === 'lineEnd') return at === text.length || after === '\n' || after === '\r'
	const boundary = isWordChar(before) !== isWordChar(after)
	return kind === 'wordBoundary' ? boundary : !boundary
}

/** What a search found, and whether it stopped early. */
export interface PatternSearch {
	matches: FindMatch[]
	/** `limit`: more matches than asked for; `budget`: the pattern costs too much on this text. */
	stopped?: 'limit' | 'budget'
}

/** The work (thread steps) one search may do before it stops: a few seconds at most. */
export const defaultPatternBudget = 50_000_000

/**
 * Every place a pattern matches in the page texts, in page order and then text order, not overlapping,
 * each the leftmost-longest match from where the last one ended. Empty matches are skipped (a mark
 * needs something to cover).
 *
 * @param pageTexts - each page's text, index 0 = page 1 (`PageText.text`)
 * @param pattern - compiled, or a source to compile (see `compilePattern`)
 * @param options.limit - the most matches to return
 * @param options.budget - the most work to do, so no pattern can hang the view (`defaultPatternBudget`)
 * @throws {PatternError} for a source that doesn't compile
 */
export function findPattern(pageTexts: readonly string[], pattern: CompiledPattern | string, options: { ignoreCase?: boolean; limit?: number; budget?: number } = {}): PatternSearch {
	const { steps } = typeof pattern === 'string' ? compilePattern(pattern, { ignoreCase: options.ignoreCase }) : pattern
	const limit = options.limit ?? 10000
	let budget = options.budget ?? defaultPatternBudget
	const matches: FindMatch[] = []

	for (let index = 0; index < pageTexts.length; index++) {
		const text = pageTexts[index]
		let from = 0
		while (from <= text.length) {
			if (matches.length >= limit) return { matches, stopped: 'limit' }
			const found = leftmostLongest(steps, text, from, () => --budget > 0)
			if (found === 'budget') return { matches, stopped: 'budget' }
			if (!found) break
			if (found.end > found.start) matches.push({ page: index + 1, start: found.start, end: found.end })
			from = found.end > found.start ? found.end : found.start + 1
		}
	}
	return { matches }
}

/**
 * The leftmost-longest match starting at or after `from`. Threads are the pattern's steps a match could be
 * at, each with where its match began; one per step, the earliest beginning kept (Pike's VM).
 *
 * @param spend - takes one unit of work; false when the budget is gone
 */
function leftmostLongest(steps: Step[], text: string, from: number, spend: () => boolean): { start: number; end: number } | undefined | 'budget' {
	/** Adds a thread, following splits, jumps and assertions that hold at `at`. */
	const add = (list: Map<number, number>, step: number, start: number, at: number) => {
		const known = list.get(step)
		if (known !== undefined && known <= start) return
		list.set(step, start)
		const s = steps[step]
		if (s.op === 'jump') add(list, s.to, start, at)
		else if (s.op === 'split') {
			add(list, s.to[0], start, at)
			add(list, s.to[1], start, at)
		} else if (s.op === 'assert' && holds(s.kind, text, at)) add(list, step + 1, start, at)
	}

	let best: { start: number; end: number } | undefined
	let current = new Map<number, number>()
	for (let at = from; at <= text.length; at++) {
		// A new match may begin here only while none has been found.
		if (!best) add(current, 0, at, at)
		if (!current.size) {
			if (best) break
			continue
		}
		const next = new Map<number, number>()
		for (const [step, start] of current) {
			if (!spend()) return 'budget'
			const s = steps[step]
			if (s.op === 'match') {
				if (!best || start < best.start || (start === best.start && at > best.end)) best = { start, end: at }
			} else if (s.op === 'char' && at < text.length && s.test(text[at])) add(next, step + 1, start, at + 1)
		}
		// Threads that began after the best match can't beat it.
		if (best) for (const [step, start] of next) if (start > best.start) next.delete(step)
		current = next
	}
	return best
}

/*
	──────────────────────────────
	        Matches into marks
	──────────────────────────────
*/

/** A stretch of a page's text with the rectangles that hide it (one per text run: `coverRects`). */
export interface TextMatchRects {
	page: PageNumber
	rects: UserRect[]
	/** The words, kept with the mark for the redacted copy's leak check. */
	text: string
}

/** A match's rectangles and words, from its page's text (`render/page-text.ts`). */
export function textMatchRects(page: PageText, match: FindMatch): TextMatchRects {
	return { page: match.page, rects: coverRects(page, match.start, match.end), text: page.text.slice(match.start, match.end) }
}

/** How much a mark reaches past its text, as a share of the line's height, by default. */
export const defaultMarkPad = 0.2

/**
 * A rectangle grown by `pad` × its height on the left and right, and a tenth of that above and below.
 *
 * → NOTE: on a page whose characters aren't placed on their glyphs (`PageTexts.placed`; *Redact every match*
 *   reads pages unplaced), `coverRects` spreads a run's width evenly over its letters, so a match inside a run
 *   can start or end part of a letter away from where it is drawn. The pad covers that; the redacted copy's
 *   check then proves nothing is left under the mark, not that the mark covers every letter it was meant to.
 */
function padded([l, b, r, t]: UserRect, pad: number): UserRect {
	const across = (t - b) * pad
	const up = across / 10
	return [l - across, b - up, r + across, t + up]
}

/** Whether two rectangles are on one line (overlap by half the lower one's height) and touch. */
function sameLine(a: UserRect, b: UserRect): boolean {
	const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
	const touch = Math.max(a[0], b[0]) <= Math.min(a[2], b[2])
	return touch && overlap >= Math.min(a[3] - a[1], b[3] - b[1]) / 2
}

/** Padded rectangles, those on one line that touch joined into one. */
export function markRects(rects: UserRect[], pad: number): UserRect[] {
	const joined: UserRect[] = []
	for (const rect of rects.map((r) => padded(r, pad))) {
		const line = joined.findIndex((other) => sameLine(other, rect))
		if (line < 0) joined.push(rect)
		else {
			const o = joined[line]
			joined[line] = [Math.min(o[0], rect[0]), Math.min(o[1], rect[1]), Math.max(o[2], rect[2]), Math.max(o[3], rect[3])]
		}
	}
	return joined
}

/** What marks made from matches carry besides their place. */
export interface MarkOptions {
	/** The companion note's current `pageMap` version. */
	map: number
	/** A fresh annotation id each call. */
	newId: () => string
	/** The box colour in the copy (`#rrggbb`); black when not given. */
	color?: string
	/** A label drawn in each box in the copy. */
	label?: string
	/** How far a mark reaches past its text, as a share of the line height (`defaultMarkPad`). */
	pad?: number
}

/**
 * One redaction annotation per match: its rectangles padded, and those on one line joined; its words kept
 * as `text` for the copy's leak check. Matches without rectangles (text the page doesn't place) are skipped.
 */
export function redactionsFromMatches(matches: TextMatchRects[], options: MarkOptions): RedactionAnnotation[] {
	const pad = options.pad ?? defaultMarkPad
	return matches
		.filter((match) => match.rects.length)
		.map((match) => ({
			id: options.newId(),
			type: 'redaction' as const,
			page: match.page,
			map: options.map,
			rects: markRects(match.rects, pad),
			text: match.text,
			...(options.color ? { color: options.color } : {}),
			...(options.label ? { label: options.label } : {})
		}))
}
