/*
	──────────────────────────────
	     What a cell input is
	──────────────────────────────
	A cell's input is a formula (`=SUM(A1:A3)`), a named cell (`$total =SUM(A1:A3)`, which is the
	formula `=SUM(A1:A3)` that also defines the variable `total`), a whole-cell `{{…}}` read as one
	(`{{=SUM(A1:A3)}}`, `{{$total = SUM(A1:A3)}}`, `{{$total}}`), text with such `{{…}}` inside it (a
	template: `Total: {{=SUM(A1:A3)}}`), or typed input read by `parseLiteral`.

	→ KEY: what a `{{…}}` holds is read by the notes' own `classifyBrace` (`variables/brace.ts`), so
	  cells and notes agree on it; the expression inside follows the sheet's formula rules. A `{{…}}`
	  naming another note (`{{Budget:A1}}`) is no expression: it stays text, rendered as notes render it.
	→ KEY: a leading `'` keeps any input text (`'{{=1+1}}` shows `{{=1+1}}`).

	→ KEY: Markdown emphasis wrapped round the WHOLE input (`**…**`, `*…*`, `~~…~~`, `==…==`, and
	  `__…__` / `_…_`) is only how the cell looks: the input is read by what is inside it. `**123**` is
	  the number 123, `**=SUM(B4:B6)**` a formula and `**$test =SUM(B4:B6)**` a named cell, each shown
	  bold. Emphasis on part of the text (`**Total** for May`) leaves it text, as before.
	→ NOTE: a formula may end in ` =` (`$test =SUM(B4:B6) =`, the note's "show the result" form). It is
	  no part of the expression. A plain formula shows its value anyway; a named cell, which shows what is
	  written, then shows the answer after it too (`asks`, see `display.ts`).
	→ NOTE: a `$…$` formula in an expression is maths, read by the grammar (`note-syntax/formula-maths.ts`): so
	  `=$\frac12$*2` is a formula and `$1+1$ =` a calculation. A formula ending in an `=` of its own (`$1+1=$`)
	  has no `=` outside it: it stays a literal, typed maths asking for its answer (`typed-maths.ts`).
*/

import { isCellShaped } from '../address'
import { calculationOptionsError, classifyBrace, findBraces, hasOptionBar } from '../../variables/brace'
import { hasEmphasis } from '../../variables/emphasis'
import { wholeMaths } from '../../variables/inline'
import { variableNameSource } from '../../variables/reference'
import { openBracesAt } from '../../variables/brace-pairing'
import { parseLiteral, type Literal } from './literal'
import { findQuery } from '../../variables/query'
import { tokenize, type Token } from './tokens'

/** The look Markdown emphasis gives: `**` bold, `*` italic, `~~` strikethrough, `==` highlight. */
export type EmphasisMark = 'bold' | 'italic' | 'strike' | 'highlight'

/** One layer of emphasis round an input: the marker as written and what it means. */
export interface EmphasisLayer {
	marker: string
	mark: EmphasisMark
}

/** Where an input's content sits inside the emphasis round it, and the emphasis, outermost first. */
export interface Unwrapped {
	/** Offset of the content (just after the opening markers). */
	start: number
	/** Offset just after the content (where the closing markers begin). */
	end: number
	/** The wrapping layers, outermost first; empty when nothing wraps the input. */
	layers: EmphasisLayer[]
}

/** The markers read, longest first so `**` is never taken for two `*`. */
export const emphasisMarkers: readonly EmphasisLayer[] = [
	{ marker: '**', mark: 'bold' },
	{ marker: '__', mark: 'bold' },
	{ marker: '~~', mark: 'strike' },
	{ marker: '==', mark: 'highlight' },
	{ marker: '*', mark: 'italic' },
	{ marker: '_', mark: 'italic' }
]

/** How a cell's input splits: a literal, or a formula whose expression runs from `start` to `end`. */
export type InputShape =
	| {
			kind: 'literal'
			/** Where the typed value sits (inside any emphasis round it). */
			start: number
			end: number
	  }
	| {
			kind: 'formula'
			/** The variable a named cell defines (`total` in `$total =…` and `{{$total = …}}`). */
			name?: string
			/** Offset of the expression: just after the formula's `=` (inside a `{{…}}`, its expression's start). */
			start: number
			/** Offset just after the expression: before closing emphasis and a trailing ` =` (or `}}`). */
			end: number
			/** Written as a whole-cell `{{…}}` (`{{=…}}`, `{{$x = …}}`, `{{$x}}`): the cell shows its value. */
			braced?: true
			/** A named cell ending in ` =` (`$x = SUM(A1:A3) =`): it shows the answer after what is written. */
			asks?: true
			/**
			 * A calculation ending in `=`, as a note writes one (`$test =`, `$test + 2 =`, `Total: 2 * 3 =`): it names
			 * nothing, shows what is written with the answer after it (`asks`), and its value is the answer.
			 */
			query?: true
			/** Why a `{{…}}` calculation can't be calculated (it has `|` options): its value is `#ERROR!` with this, and it names nothing. */
			refused?: string
	  }
	| {
			kind: 'template'
			/** Where the text sits (inside any emphasis round the whole input). */
			start: number
			end: number
			/** Its `{{…}}` holding expressions, in order (at least one). */
			parts: TemplatePart[]
	  }

/** One `{{=…}}`, `{{$x = …}}` or `{{$x}}` inside a template's text. */
export interface TemplatePart {
	/** The `{{…}}` itself: its first `{` and just after its last `}`. */
	from: number
	to: number
	/** The expression inside it. */
	start: number
	end: number
	/** The variable a `{{$x = …}}` sets. */
	name?: string
	/** Why it can't be calculated (see the formula shape's `refused`). */
	refused?: string
}

/** A `{{…}}` read as an expression: where the expression is, the variable it sets, and why it can't be calculated. */
type BracedExpression = { start: number; end: number; name?: string; refused?: string }

/**
 * A calculation's expression with a `|` in it (outside strings and nested `{{…}}`), as it is refused:
 * `|` gives a reference its options, and a calculation has none. It names nothing. The test and the
 * message are notes' own (`variables/brace.ts`), so both refuse alike.
 */
function refuseOptions(input: string, expression: BracedExpression): BracedExpression {
	if (!hasOptionBar(input.slice(expression.start, expression.end))) return expression
	return { start: expression.start, end: expression.end, refused: calculationOptionsError }
}

const namedCellPattern = new RegExp(`^\\s*\\\\?\\$(${variableNameSource})\\s*=`, 'u')
const space = /\s/

/** How an expression in a `{{…}}` starts: `=` or `$name =` (not `==` or `=>`). */
const typingHead = new RegExp(`^\\s*(?:=|\\\\?\\$(?:${variableNameSource})\\s*=(?![=>]))`, 'u')

/** Whether text starts as a formula or a named cell does (`=…`, `$name =…`). */
function formulaHead(text: string): boolean {
	if (text.startsWith('=')) return true
	const named = namedCellPattern.exec(text)
	return !!named && !isCellShaped(named[1])
}

/** Whether `input` from `from` to `to` is one character repeated. */
function sameCharacter(input: string, from: number, to: number): boolean {
	for (let at = from + 1; at < to; at++) if (input[at] !== input[from]) return false
	return true
}

/** The characters markers are made of: a layer can only start (and end) on a run of these. */
const markerChars = new Set(emphasisMarkers.map((layer) => layer.marker[0]))

/**
 * A test for whether a marker occurs in a stretch of `input`, answered in constant time from a table of
 * each marker's next occurrence (built the first time that marker is asked about).
 */
function occurrencesIn(input: string): (marker: string, from: number, to: number) => boolean {
	const nextAt = new Map<string, Int32Array>()
	const none = input.length + 1
	return (marker, from, to) => {
		let table = nextAt.get(marker)
		if (!table) {
			table = new Int32Array(input.length + 1).fill(none)
			let at = none
			for (let i = input.length - 1; i >= 0; i--) {
				if (input.startsWith(marker, i)) at = i
				table[i] = at
			}
			nextAt.set(marker, table)
		}
		return table[from] <= to - marker.length
	}
}

/**
 * The emphasis wrapped round a whole input, peeled layer by layer (`**~~5~~**` is bold and struck
 * through, round `5`). A layer counts when its content isn't empty, doesn't start or end with a space
 * (as in Markdown), and doesn't hold the marker again (`**a** and **b**` is two bold words, not one
 * bold text; `*x**` isn't emphasis) unless the content is a formula inside any emphasis of its own,
 * whose `*` multiplies (`*=A1*B1*`). Spaces round the outermost markers are allowed.
 *
 * → GOTCHA: whether a layer counts depends on what the layers INSIDE it leave (is that a formula?), so
 *   reading it outside-in and asking that question afresh at every layer is exponential in the number of
 *   markers (60 `_` took a second). Every layer peels the same size off both ends, so a layer is just a
 *   depth: the depths are worked out once each, innermost first, and the answer read outside-in.
 */
export function unwrapEmphasis(input: string): Unwrapped {
	let from = 0
	let to = input.length
	while (from < to && space.test(input[from])) from++
	while (to > from && space.test(input[to - 1])) to--

	// Layers sit on the run of marker characters at both ends; deeper than that nothing can wrap.
	let run = 0
	while (from + run < to - 1 - run && markerChars.has(input[from + run]) && markerChars.has(input[to - 1 - run])) run++
	if (!run) return { start: 0, end: input.length, layers: [] }
	// One marker character over and over (`*****`, `=====`) is that text, as a horizontal rule is no emphasis.
	if (sameCharacter(input, from, to)) return { start: 0, end: input.length, layers: [] }

	const contains = occurrencesIn(input)
	const formulaAt = new Map<number, boolean>()
	const isFormulaAt = (depth: number) => {
		let known = formulaAt.get(depth)
		if (known === undefined) formulaAt.set(depth, (known = formulaHead(input.slice(from + depth, to - depth))))
		return known
	}
	// At each depth: the layer peeled there (if any), and the depth its content is finally read at.
	const peeled: (EmphasisLayer | undefined)[] = new Array(run + 1)
	const innermost: number[] = new Array(run + 1)
	innermost[run] = run
	for (let depth = run - 1; depth >= 0; depth--) {
		innermost[depth] = depth
		const start = from + depth
		const end = to - depth
		for (const layer of emphasisMarkers) {
			const size = layer.marker.length
			if (end - start <= 2 * size) continue
			if (!input.startsWith(layer.marker, start) || !input.endsWith(layer.marker, end)) continue
			if (space.test(input[start + size]) || space.test(input[end - size - 1])) continue
			if (contains(layer.marker, start + size, end - size) && !isFormulaAt(innermost[depth + size])) continue
			peeled[depth] = layer
			innermost[depth] = innermost[depth + size]
			break
		}
	}

	const layers: EmphasisLayer[] = []
	for (let depth = 0, layer = peeled[0]; layer; depth += layer.marker.length, layer = peeled[depth]) layers.push(layer)
	const read = innermost[0]
	return layers.length ? { start: from + read, end: to - read, layers } : { start: 0, end: input.length, layers }
}

/** Where a formula's expression ends: before a trailing ` =` (the note's "show the result" form). */
function expressionEnd(input: string, start: number, end: number): number {
	let at = end
	while (at > start && space.test(input[at - 1])) at--
	if (at - 1 > start && input[at - 1] === '=' && space.test(input[at - 2])) return at - 1
	return end
}

/**
 * Where a `{{…}}`'s expression ends: before a trailing `=` asking for the answer, by `classifyBrace`'s
 * rule (dropped unless the character before it makes a comparison: `>=`, `<=`, `!=`, `==`).
 */
function bracedEnd(input: string, start: number, end: number): number {
	let at = end
	while (at > start && space.test(input[at - 1])) at--
	if (at > start && input[at - 1] === '=' && !/[=!<>]/.test(input[at - 2] ?? '')) return at - 1
	return end
}

/**
 * What the `{{…}}` from `from` to `to` holds as an expression for a cell: `{{=…}}`, `{{$x = …}}` (which
 * sets `x`), or `{{$x}}` (this sheet's or the note's variable). Null for anything else (`{{Budget:A1}}`,
 * `{{Budget$x}}`, `{{$x|0.00}}`, `{{$A1 = 5}}`), which a cell keeps as text.
 */
function bracedExpression(input: string, from: number, to: number): BracedExpression | null {
	const inside = from + 2
	const close = to - 2
	const content = classifyBrace(input.slice(inside, close))
	if (!content) return null
	let at = inside
	while (at < close && space.test(input[at])) at++
	if (content.kind === 'formula') return refuseOptions(input, { start: at + 1, end: bracedEnd(input, at + 1, close) })
	if (content.kind === 'assignment') {
		// A name shaped like a cell names nothing, as `$A1 = 5` in a cell is text: `{{$A1 = 5}}` stays text too.
		if (isCellShaped(content.name)) return null
		const equals = input.indexOf('=', at)
		return refuseOptions(input, { start: equals + 1, end: bracedEnd(input, equals + 1, close), name: content.name })
	}
	const { target } = content
	if (target.kind !== 'variable' || target.note !== undefined || target.options?.length) return null
	let end = close
	while (end > at && space.test(input[end - 1])) end--
	return { start: at, end }
}

/**
 * Whether a cell's text is kept as text by a leading `'` (`'{{=1+1}}` shows as written), read inside any
 * emphasis round the whole input (`**'{{=1}}**`). The cell (`splitInput`) and its editor ask the same.
 * → NOTE: emphasis-free text is read as is, spaces included: ` '{{=1}}` starts with a space, so it is no
 *   such text and its `{{=1}}` is worked out.
 */
export function keptAsText(input: string | undefined): boolean {
	if (!input) return false
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end).startsWith("'")
}

/**
 * Splits a cell input. `=…` is a formula; `$name =…` / `\$name = …` is a named cell when the name
 * isn't shaped like a cell (`$A1 = 5` stays text). A whole-cell `{{=…}}`, `{{$name = …}}` or `{{$name}}`
 * is a formula too (`braced`); text holding some is a template. Everything else is a literal. Emphasis
 * round the whole input is looked through (`**=SUM(A1:A3)**` is a formula).
 */
export function splitInput(input: string | undefined): InputShape {
	if (!input) return { kind: 'literal', start: 0, end: 0 }
	const { start, end, layers } = unwrapEmphasis(input)
	const content = input.slice(start, end)
	// A bare `=` inside markers (`*=*`, `**=**`) is that sign shown italic or bold (text, as it was before emphasis was read), not an empty formula.
	if (layers.length && content === '=') return { kind: 'literal', start, end }
	// `==` left over (`==$e = 2 ==`, whose closing `==` follows a space) is no highlight, and no formula either: a note shows it as text.
	if (content.startsWith('==')) return { kind: 'literal', start, end }
	if (content.startsWith('=')) return { kind: 'formula', start: start + 1, end: expressionEnd(input, start + 1, end) }
	// One formula as a note reads it (`$E = mc^2$`, as the maths field writes it) is no assignment. Only a whole
	// one: a note also reads `$a =$b+1` as maths up to `=$`, but in a cell that has always named `a`.
	const named = wholeMaths(content.trim()) !== null ? null : namedCellPattern.exec(content)
	// Emphasis inside the expression (`$c = **SUM(B4:B6)** =`) makes it formatted text, as in a note, not a
	// formula to fail. The note asks the same rule (see variables/emphasis.ts).
	// → NOTE: emphasis round the WHOLE input is the cell's look (Ctrl+I, strike, highlight write it), so it never
	//   un-names a cell, although a note reads `*$x = 1*` as plain italics: turning italics on must not
	//   silently delete a variable other cells and notes read. Emphasis INSIDE the expression does follow the note.
	// `$test =` assigns nothing (its expression is empty): it asks for `$test`, as in a note (below).
	const assignsSomething = !!named && content.slice(named[0].length).trim() !== ''
	if (named && assignsSomething && !isCellShaped(named[1]) && !hasEmphasis(content.slice(named[0].length))) {
		const from = start + named[0].length
		const expression = expressionEnd(input, from, end)
		return expression === end ? { kind: 'formula', name: named[1], start: from, end } : { kind: 'formula', name: named[1], start: from, end: expression, asks: true }
	}
	// A calculation ending in `=` (`$test + 2 =`, `A1 * 2 =`) is found by the note's own rule (`findQuery`), read
	// as the sheet reads maths, so a cell and a note agree on what asks for an answer; the answer is worked out by
	// the sheet, as a named cell's is. One the rule refuses (`10 % 3 =`: write MOD(10, 3)) is that error.
	if (!keptAsText(input) && !content.includes('{{')) {
		const query = findQuery(content, 'sheet')
		if (query) {
			const from = start + query.expressionStart
			const refused = query.refused !== undefined && { refused: query.refused }
			return { kind: 'formula', start: from, end: from + query.expression.length, asks: true, query: true, ...refused }
		}
	}
	if (keptAsText(input) || !content.includes('{{')) return { kind: 'literal', start, end }

	const parts: TemplatePart[] = []
	for (const brace of findBraces(content)) {
		const from = start + brace.from
		const to = start + brace.to
		const expression = bracedExpression(input, from, to)
		if (!expression) continue
		// The whole cell is one `{{…}}`: a formula, shown as its value.
		if (brace.from === 0 && brace.to === content.length) return { kind: 'formula', ...expression, braced: true }
		parts.push({ from, to, ...expression })
	}
	return parts.length ? { kind: 'template', start, end, parts } : { kind: 'literal', start, end }
}

/** Where an input's expressions are: a formula's one, a template's parts; none for a literal. */
export function expressionSpans(input: string | undefined): { start: number; end: number }[] {
	const shape = splitInput(input)
	if (shape.kind === 'formula') return [{ start: shape.start, end: shape.end }]
	if (shape.kind === 'template') return shape.parts.map(({ start, end }) => ({ start, end }))
	return []
}

/**
 * The tokens of an input's expressions (a template's parts one after another), positioned in the input;
 * null for a literal. What reference rewriting, colouring and tidying work on.
 */
export function expressionTokens(input: string): Token[] | null {
	const spans = expressionSpans(input)
	if (!spans.length) return null
	return spans.flatMap(({ start, end }) => tokenize(end === input.length ? input : input.slice(0, end), start))
}

/**
 * The expression being typed at the caret, for the editors' hints, autocomplete and pointing: a
 * formula's, a complete `{{=…}}` / `{{$x = …}}` the caret is in, or one still open before the caret
 * (`Total: {{=SU|`, its `}}` not typed yet). Null elsewhere.
 */
export function expressionAt(text: string, caret: number): { start: number; end: number } | null {
	// `$total =` with nothing after it yet is an assignment being typed (saved as is, it asks for `$total`):
	// what follows the `=` is its expression, so cells can be pointed at and functions listed there.
	const typing = namedCellPattern.exec(text)
	if (typing && !isCellShaped(typing[1]) && text.slice(typing[0].length).trim() === '' && caret >= typing[0].length) return { start: typing[0].length, end: text.length }
	for (const span of expressionSpans(text)) if (caret >= span.start && caret <= span.end) return span
	const shape = splitInput(text)
	if (shape.kind === 'formula') return null
	// The innermost `{{` still open at the caret (nesting counts: in `{{=SUM({{$a}}, |` the calculation's),
	// as the editors' brace pairing and `{{` list read it.
	const opened = openBracesAt(text, caret)
	const open = opened[opened.length - 1]
	if (open === undefined) return null
	const lineEnd = text.indexOf('\n', caret)
	const head = typingHead.exec(text.slice(open + 2, caret))
	if (!head) return null
	return { start: open + 2 + head[0].length, end: lineEnd === -1 ? text.length : lineEnd }
}

/**
 * An input as left once its emphasis is taken off, kept the text it was: a bare `=` (what `*=*` holds) is
 * written `'=`, since on its own it would read as an empty formula.
 */
export function bareEqualsAsText(input: string): string {
	return input === '=' ? "'=" : input
}

/** A typed (non-formula) input's value and implied format, read inside any emphasis round it (`**12%**` is 0.12). */
export function readLiteral(input: string | undefined): Literal {
	if (!input) return parseLiteral(input)
	const { start, end } = unwrapEmphasis(input)
	return parseLiteral(start === 0 && end === input.length ? input : input.slice(start, end))
}

/**
 * Whether a cell's expression is a formula's, after its own `=`, so a top-level `=` compares (`=A1=B1`, and a
 * named cell `$ok =A1=B1`; rule 7). A cell asking as a note does (`A1 = 3 =`) and a `{{$x = …}}` assignment
 * have no such `=`: there, as in a note, a top-level `=` isn't maths. The workbook calculates by it and the
 * xlsx writer exports by it, so a cell goes out to Excel read as it calculates here.
 */
export function comparesAtTop(shape: Extract<InputShape, { kind: 'formula' }>): boolean {
	return !shape.query && !(shape.braced && shape.name !== undefined)
}

/** A formula input cut just after its expression, so tokens read from `shape.start` stop before closing emphasis. */
export function expressionText(input: string, shape: Extract<InputShape, { kind: 'formula' }>): string {
	return shape.end === input.length ? input : input.slice(0, shape.end)
}
