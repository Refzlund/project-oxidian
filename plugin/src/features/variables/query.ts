import { childNodes, type Node } from '../sheets/engine/parse'
import { callsUnknownFunction, isCalculation, parseStrict } from './expression'
import { binaryOperatorSymbols, holdsImplicitProduct } from './note-syntax/notation'
import { noteTokens, readMaths, type MathsPlace, type ReadOptions } from './note-syntax/notations'
import type { Token } from './note-syntax/tokens'
import { holdsQuestionInWords } from './note-syntax/words'
import { variableNameSource } from './reference'
import { isFormula, readsTrees } from './spreadsheet-functions'

/** A calculation asking for its answer: `2 + 2 =`, `$variable + 5 =`, `$x =`. Offsets are within the line. */
export interface QueryMatch {
	expression: string
	expressionStart: number
	/** Offset of the `=`. */
	equals: number
	/** Where the answer is shown/inserted: after the `=` and any spaces following it. */
	answerAt: number
	/** No space after the `=`, so one is added before the answer. */
	needsSpace: boolean
	/**
	 * Why the stretch asking for its answer is no maths, in words that say what to write instead (`10 % 3 =`:
	 * write MOD(10, 3); `1,5 + 1 =`: write 1.5): its answer is that error, rather than no answer or a wrong one.
	 */
	refused?: string
}

// What may follow the `=`: spaces, a closing bold/italic marker, a table cell border.
const trailing = /^(\s*)(?:\*\*|__|\*|_)?\s*\|?\s*$/
/** What may follow a calculation's asking `=` (see `trailing`); group 1 is the spaces right after it. LaTeX formulas share it (`latex/calculate.ts`). */
export const answerTrailing = trailing
/**
 * List, quote, heading and task markers at the start of a line (without the `^`): not part of a
 * calculation, and what may come before a plain assignment (`- $x = 3`, see `scan.ts`).
 */
export const linePrefixSource = String.raw`\s*(?:>\s*)*(?:[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+|#{1,6}\s+)?`
const linePrefix = new RegExp(`^${linePrefixSource}`)
// A calculation starts at the line's start or after a space, markup or punctuation, never mid-word
// (so `2026-12-08 =` is not read as `12-08`).
const canPrecede = /[\s*_|>:,;(["'“‘]/
const maxLineLength = 1000
/** Text ending in an assignment's name (`**$a `, `\$total`): the `=` after it assigns, it doesn't start a formula. */
const assignmentEquals = /\\?\$[\p{L}_][\p{L}\p{N}_]*\s*$/u
/** What follows a formula's `=`: a number, a sign, a bracket, a quote, `$`, `{{`, or a function call; not a bare word (`=yes`). */
const formulaShaped = /^\s*(?:[\d.(+\-"{$]|\\\$|[\p{L}_][\p{L}\p{N}_.]*\s*\()/u

// What rendering may drop or add around maths: spacing, and the `*` and `_` that Markdown turns into italics
// or bold (`=2*3*4` renders as `=2<em>3</em>4`). Comparing without them finds a calculation either way.
const unrendered = /[\s*_]/

/**
 * Whether rendered text (Reading view) ends with `expression =`. Rendering drops `\` before `$`,
 * may change spacing, and turns `*` and `_` into formatting, so all of those are ignored.
 */
export function renderedEndsWith(rendered: string, expression: string): boolean {
	const normalize = (s: string) => s.replace(/\\\$/g, '$').replace(/[\s*_]+/g, '')
	return normalize(rendered).endsWith(`${normalize(expression)}=`)
}

/**
 * Where `expression` appears in rendered text (Reading view), from offset `from` on, as [start, end)
 * offsets into `rendered`. Like `renderedEndsWith`, spacing, `*`, `_` and the `\` before `$` are ignored.
 * Null when it isn't there.
 */
export function findRendered(rendered: string, expression: string, from = 0): [number, number] | null {
	const wanted = expression.replace(/\\\$/g, '$').replace(/[\s*_]+/g, '')
	if (!wanted) return null
	// The rendered text without what rendering changes, and where each of its characters came from.
	const offsets: number[] = []
	let squeezed = ''
	for (let i = from; i < rendered.length; i++) {
		if (unrendered.test(rendered[i])) continue
		offsets.push(i)
		squeezed += rendered[i]
	}
	const at = squeezed.indexOf(wanted)
	if (at === -1) return null
	return [offsets[at], offsets[at + wanted.length - 1] + 1]
}

/**
 * Finds a calculation that ends the line with `=`. The calculation is the longest stretch of text
 * before the `=` that is valid maths (with an operator, variable or reference), so in
 * "I had 3 apples and 2 + 2 =" it is `2 + 2`.
 *
 * A stretch that would be maths but for a mistake the grammar can name is found too, refused with the reason
 * (`refused`): `%` between two operands (`10 % 3`, write MOD(10, 3); rule 3), a calculation starting straight
 * after a digit and a comma (`1,5 + 1`, which would answer 6; rule 16), and one going on from a time with no zone or
 * a ratio (`12:30 + 1`, which would answer 31; `3:4 + 1`).
 *
 * A stretch that reads like prose is the calculation only where it starts the line (`startsLine`); one refused for
 * its separator but holding implicit × (`3,4,5 $total`) reads like prose too. A question
 * in words (`half of 10`, `days until Oct 14`) is never one anywhere else: inside a sentence its words are the
 * sentence's, and the question's last words alone (`km in mi` after `5`) would answer something else. A stretch
 * holding implicit × is one inside a sentence only where no shorter stretch is a calculation: "Week 3 $sales ="
 * answers `$sales`, as it did before implicit × existed, while "2 $x =" answers 2 × $x.
 */
export function findQuery(line: string, place: MathsPlace = 'note'): QueryMatch | null {
	if (line.length > maxLineLength) return null
	const equals = line.lastIndexOf('=')
	if (equals <= 0) return null
	if ('=!<>'.includes(line[equals - 1])) return null
	const after = trailing.exec(line.slice(equals + 1))
	if (!after) return null

	const before = line.slice(0, equals)
	const from = linePrefix.exec(before)?.[0].length ?? 0
	/** The longest calculation holding implicit × inside a sentence, taken only when no other is found. */
	let proseLike: QueryMatch | null = null
	// A formula's `=` starts maths that runs to the end of the line (see `findFormulas`), so no calculation
	// starts inside it: `=$a % 3 + $b =` must not answer `3 + $b`, whether or not the formula is valid.
	// An assignment's `=` (`**$a =5** so $a * 2 =`) and words like `=yes` don't count; anything shaped like a
	// formula does, valid or not.
	for (let at = before.indexOf('=', from); at !== -1; at = before.indexOf('=', at + 1)) {
		if (assignmentEquals.test(before.slice(from, at))) continue
		if (startsFormula(before, at, from) && formulaShaped.test(before.slice(at + 1))) return null
	}
	for (let i = from; i < before.length; i++) {
		if (/\s/.test(before[i])) continue
		// Straight after an assignment's `=` counts too: `**$value =SUM(1,2,3) =**` answers like `= SUM(…)`.
		const afterAssignment = before[i - 1] === '=' && assignmentEquals.test(before.slice(from, i - 1))
		if (i > from && !canPrecede.test(before[i - 1]) && !afterAssignment) continue
		// Not a dangling operator from the text before ("abc + 3 =", "x - 3 =", "Income − $tax ="); a negative
		// number is fine.
		if (danglingOperator(before, i)) continue
		const spaces = after[1].length
		const placed = (start: number, refused?: string): QueryMatch => ({
			expression: before.slice(start).trimEnd(),
			expressionStart: start,
			equals,
			answerAt: equals + 1 + spaces,
			needsSpace: spaces === 0,
			...(refused !== undefined && { refused })
		})
		const expression = before.slice(i).trimEnd()
		const node = parseStrict(expression, place)
		// Never straight after a digit and a comma (`1,5 + 1`): the number was written with a separator, and the
		// stretch after it would be a wrong answer. Refused with why where that stretch is maths. One holding
		// implicit × reads like prose, as below: `Scores 3,4,5 $total =` gives way to the shorter `$total`.
		// Never inside a time either (`12:30 + 1`, which answered 31). Where an operator goes on from the time, the
		// writer meant the time: refused with how to write one. Anything else is the sentence's (`12:30 ½ =` answers
		// `½`, as `Week 3 $sales =` answers `$sales`).
		const colon = colonBefore(before, i, from)
		if (colon) {
			// (Read with any other time in it as a number, so `12:30 - 11:00` is refused too.)
			const goesOn = node ?? parseStrict(expression.replace(/\d+(?::\d+)+/g, '0'), place)
			if (colon.why !== null && goesOn && isCalculation(goesOn) && operatorFollows(before, colon.end)) return placed(colon.start, colon.why)
			continue
		}
		const separated = separatorBefore(before, i, from)
		if (separated) {
			if (!node || !isCalculation(node)) continue
			const refused = placed(separated.start, separated.why)
			if (!holdsImplicitProduct(node, expression)) return refused
			proseLike ??= refused
			continue
		}
		if (!node) {
			const why = mistakeRefusal(expression, { readsTrees, place })
			// Refused even inside a sentence (`About 50% $a =`): giving way to the shorter `$a` would also answer
			// `Total 10 % $b + 1 =` with `$b + 1`, a wrong answer where the writer meant the remainder.
			if (why !== null) return placed(i, why)
			continue
		}
		// `f(2) + 3 * 4 =` answers `3 * 4`: an unknown function is part of the sentence, not the maths. In a cell,
		// a bare word is prose too (`Total: 2 * 3 =`), as it is in a note: only a formula reads named ranges.
		if (!isCalculation(node) || callsUnknownFunction(node) || holdsName(node)) continue
		// A `$variable` in maths, then a number (`$a 2 + 1 =`, `$a ½ =`, `2 $a ½ of 4 =`): implicit × never goes before
		// a number, so the maths would start after the variable and answer without it. Refused with how to write the
		// product. With words before the variable it is the sentence's, as `Week 3 $sales =` is the other way round.
		const beside = variableBeside(before, i, from)
		const besideFrom = beside && mathsReachingVariable(before, from, beside.start, beside.end)
		if (beside && besideFrom !== null) return placed(besideFrom, beside.why)
		const match = placed(i)
		if (startsLine(before, from, i)) return match
		if (holdsQuestionInWords(node)) continue
		if (!holdsImplicitProduct(node, expression)) return match
		proseLike ??= match
	}
	return proseLike
}

// A `$variable` (or `\$variable`, as typed) and the spaces after it, ending the text.
const variableThenSpace = new RegExp(String.raw`\\?\$(${variableNameSource})[ \t]+$`, 'u')

/** The tokens a number may start the maths with after a `$variable`: a number, a set fraction or a date. */
const numberKinds: ReadonlySet<Token['kind']> = new Set(['number', 'fraction', 'date'])

/**
 * Where the maths that a `$variable` (from `start` to `end`) ends starts, when nothing but maths comes before it:
 * the variable itself when it starts the line or a table cell (markup aside) or an assignment's value, or the
 * start of the line's or cell's text when all of it up to the variable is maths (`2 $a`). Null when words come
 * first ("Rent $a"): the variable is then the sentence's.
 * @param from - where the line's text starts (after list, quote and heading markers)
 */
function mathsReachingVariable(text: string, from: number, start: number, end: number): number | null {
	if (startsLine(text, from, start)) return start
	const lead = text.slice(from, start)
	const cell = from + lead.lastIndexOf('|') + 1
	const own = text.slice(cell, start).trimEnd()
	if (own.endsWith('=') && assignmentEquals.test(own.slice(0, -1))) return start
	const begin = cell + (/^[\s*_]*/.exec(text.slice(cell, start))?.[0].length ?? 0)
	return parseStrict(text.slice(begin, end)) ? begin : null
}

/**
 * The `$variable` written straight before `i`, a space between, when a number, a set fraction or a date starts the
 * maths at `i` (`$a 2`, `$a ½`, `$a 5 km`): where the variable starts and ends, and how to write the product meant,
 * the number with its unit. Null otherwise.
 * @param from - where the line's text starts (after list, quote and heading markers)
 */
function variableBeside(text: string, i: number, from: number): { start: number; end: number; why: string } | null {
	const tokens = noteTokens(text.slice(i)) ?? []
	if (!numberKinds.has(tokens[0]?.kind)) return null
	const end = i + (tokens[1]?.kind === 'unit' ? tokens[1].end : tokens[0].end)
	const variable = variableThenSpace.exec(text.slice(from, i))
	if (!variable) return null
	const start = from + variable.index
	return { start, end: start + variable[0].trimEnd().length, why: `A number after $${variable[1]} isn't multiplied by it: write $${variable[1]} * ${text.slice(i, end)}` }
}

/**
 * The number written with a separator that ends straight before `i` (`1,5`, `1,000` before `5` or `000`), where
 * it starts, and what to write instead; null when `i` doesn't follow a digit and a comma.
 * @param from - where the line's text starts (after list, quote and heading markers)
 */
function separatorBefore(text: string, i: number, from: number): { start: number; why: string } | null {
	if (text[i - 1] !== ',' || !/\d/.test(text[i - 2] ?? '')) return null
	let start = i - 1
	while (start > from && /[\d.,]/.test(text[start - 1])) start--
	let end = i
	while (end < text.length && /[\d.,]/.test(text[end])) end++
	const written = text.slice(start, end)
	if (/^\d{1,3}(?:,\d{3})+$/.test(written)) return { start, why: `Maths has no thousands separators: write ${written.replaceAll(',', '')}` }
	if (/^\d+,\d+$/.test(written)) return { start, why: `A comma separates a function's arguments: write ${written.replace(',', '.')} for a decimal` }
	return { start, why: `A comma separates a function's arguments: write ${written} as one number, without commas` }
}

/**
 * The digits and `:` written round `i` when `i` follows a digit and a colon (`12:30`, `12:30:45`, `3:4`): where they
 * start and end, and what to write instead, a time with its zone or a ratio as a fraction. `why` is null where the
 * digits are part of a word before them (`A1:3`), which says nothing. Null when `i` doesn't follow a digit and `:`.
 * @param from - where the line's text starts (after list, quote and heading markers)
 */
function colonBefore(text: string, i: number, from: number): { start: number; end: number; why: string | null } | null {
	if (text[i - 1] !== ':' || !/\d/.test(text[i - 2] ?? '')) return null
	let start = i - 1
	while (start > from && /[\d:]/.test(text[start - 1])) start--
	let end = i
	while (end < text.length && /[\d:]/.test(text[end])) end++
	const written = text.slice(start, end)
	if (/[\p{L}\p{N}_$.]/u.test(text[start - 1] ?? '')) return { start, end, why: null }
	if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(written)) return { start, end, why: `A time needs its zone to calculate: write ${written} CET, as in ${written} CET + 1 hour` }
	if (/^\d+:\d+$/.test(written)) return { start, end, why: `A ratio isn't calculated: write ${written.replace(':', '/')} for its value` }
	return { start, end, why: null }
}

/** Whether an operator comes next after `at` (spaces aside), so the maths goes on from what ends there. */
function operatorFollows(text: string, at: number): boolean {
	const next = text.slice(at).trimStart()[0] ?? ''
	return /[-+*/^%&<>=]/.test(next) || binaryOperatorSymbols.has(next)
}

/**
 * Why `text` is no maths when it would be but for a mistake the grammar names: `%` between two operands
 * (`10 % 3`, `$a%3 + $b`), which was the remainder in notes and is a percentage in the one language (rule 3),
 * naming MOD; or `==` written to compare (`IF($a == 3, 1, 2)`), which makes an equation, for SOLVE
 * (`equations.ts`). Null for anything else, prose with a `%` in it included ("growth of 10% 3 years
 * running"): the refusal holds only when reading each such mistake as what was meant makes the whole text maths.
 */
export function mistakeRefusal(text: string, options: ReadOptions): string | null {
	if (!text.includes('%') && !text.includes('==')) return null
	// One reading with every such mistake read on: `findQuery` asks this at each place a calculation may start,
	// so reading the text again for each `%` grew with the cube of a long line's length.
	const reading = readMaths(text, { ...options, setsMistakesAside: true })
	return reading.node && reading.mistake ? reading.mistake.why : null
}

/** Whether a tree reads a named range (a bare word, in a spreadsheet's grammar only). */
function holdsName(node: Node): boolean {
	return node.type === 'name' || childNodes(node).some(holdsName)
}

/**
 * Whether the character at `i` is an operator that needs an operand before it, so a calculation can't start
 * there: `+ * / % ^`, the paper notation's `× · ÷ ≥ ≤ ≠ ±` (`notation.ts`), and `-` or `−` before a space (a
 * minus straight before its number is a sign: `-3`).
 */
function danglingOperator(text: string, i: number): boolean {
	const char = text[i]
	if (/[+*/%^]/.test(char) || binaryOperatorSymbols.has(char) && char !== '−') return true
	return (char === '-' || char === '−') && /\s/.test(text[i + 1] ?? ' ')
}

/**
 * Whether only markup or spaces come before offset `at` in its table cell, or in the line from `from` (after
 * list, quote and heading markers): where a calculation that reads like prose may start.
 */
function startsLine(line: string, from: number, at: number): boolean {
	const lead = line.slice(from, at)
	return /^[\s*_]*$/.test(lead.slice(lead.lastIndexOf('|') + 1))
}

/**
 * A `=` formula in note text, e.g. `=SUM(123+24)`: a calculation where a top-level `=` compares. Offsets are within the line.
 * `expression` is the formula with its `=`; the answer goes after it.
 */
export interface FormulaMatch extends QueryMatch {
	/** End of the formula's text (before ` =` or a written answer). */
	expressionEnd: number
	/** Where the formula's text ends in the line, a written answer or asking `=` included. */
	end: number
	/** The formula doesn't end in `=`, so its answer is shown and written as ` = 147`. */
	withEquals: boolean
	/** Its answer is already written after the last ` = ` (`=SUM(123+24) = 147`): nothing to show. */
	written: boolean
}

// A formula's `=` comes at the start of the line (after list, quote and heading markers), or after a
// space, bold/italic markup or a table border, and is directly followed by the formula.
const canPrecedeFormula = /[\s*_|]/
const boldMarkers = ['**', '__']

/**
 * Finds `=` formulas in a line, left to right ("One formula language", point 3). A formula runs to the
 * end of the line, to the closing marker when bold starts right before its `=` (`**=SUM(1, 2)**`), or
 * to the cell's end in a table row. It ends in one of three ways:
 * - nothing: `=SUM(123+24)` shows ` = 147` after it;
 * - ` =`: `=SUM(123+24) =` shows `147` after the `=`, like a calculation;
 * - a written answer after the last ` = `: `=SUM(123+24) = 147` (nothing is shown).
 * Text that doesn't parse as a Sheets formula, or is just a number or text (`=4`), is not a formula.
 */
export function findFormulas(line: string): FormulaMatch[] {
	if (line.length > maxLineLength || !line.includes('=')) return []
	const formulas: FormulaMatch[] = []
	const from = linePrefix.exec(line)?.[0].length ?? 0
	const isTableRow = line.trimStart().startsWith('|')
	for (let at = line.indexOf('=', from); at !== -1; at = line.indexOf('=', at + 1)) {
		if (!startsFormula(line, at, from)) continue
		const formula = formulaAt(line, at, segmentEnd(line, at, isTableRow))
		if (!formula) continue
		formulas.push(formula)
		at = formula.end - 1
	}
	return formulas
}

/**
 * Whether the `=` at `at` can start a formula: it comes at `from` (the start of the line's text) or after
 * a space, markup or a table border, and the formula follows straight after it (`a = 5` is no formula).
 */
function startsFormula(line: string, at: number, from: number): boolean {
	const next = line[at + 1]
	if (next === undefined || /[\s=]/.test(next)) return false
	return at === from || canPrecedeFormula.test(line[at - 1])
}

/** Where the text a formula starting at `at` may use ends: a closing bold marker, a table cell's border, or the line's end. */
function segmentEnd(line: string, at: number, isTableRow: boolean): number {
	const marker = boldMarkers.find((m) => line.slice(at - m.length, at) === m)
	if (marker) {
		const close = line.indexOf(marker, at + 1)
		return close === -1 ? line.length : close
	}
	if (isTableRow) {
		for (let i = at + 1; i < line.length; i++) if (line[i] === '|' && line[i - 1] !== '\\') return i
	}
	return line.length
}

/** The formula starting with the `=` at `at` and using the text up to `limit`, or null when it isn't one. */
function formulaAt(line: string, at: number, limit: number): FormulaMatch | null {
	// Closing markup at the end isn't part of the formula (`**Total: =SUM(1, 2)**`).
	const text = line.slice(at, limit).replace(/\s*(?:\*\*|__|\*|_)?\s*$/, '')
	const textEnd = at + text.length

	// `=SUM(1, 2) =`: asking for the answer, like a calculation.
	const asking = /\s=$/.test(text)
	if (asking) {
		const expression = text.slice(0, -1).trimEnd()
		const refused = isFormula(expression) ? undefined : (mistakeRefusal(expression, formulaOptions) ?? null)
		if (refused === null) return null
		const spaces = /^\s*/.exec(line.slice(textEnd))?.[0].length ?? 0
		const answerAt = textEnd + spaces
		return {
			expression,
			expressionStart: at,
			expressionEnd: at + expression.length,
			equals: textEnd - 1,
			answerAt,
			needsSpace: spaces === 0,
			end: textEnd,
			withEquals: false,
			written: false,
			...(refused !== undefined && { refused })
		}
	}

	// `=SUM(1, 2) = 3`: the formula and its written answer.
	const split = lastAnswerSplit(text)
	if (split !== -1 && text.slice(split + 1).trim() !== '') {
		const expression = text.slice(0, split).trimEnd()
		if (isFormula(expression)) {
			return {
				expression,
				expressionStart: at,
				expressionEnd: at + expression.length,
				equals: at + split,
				answerAt: textEnd,
				needsSpace: false,
				end: textEnd,
				withEquals: false,
				written: true
			}
		}
	}

	const refused = isFormula(text) ? undefined : (mistakeRefusal(text, formulaOptions) ?? null)
	if (refused === null) return null
	return {
		expression: text,
		expressionStart: at,
		expressionEnd: textEnd,
		equals: at,
		answerAt: textEnd,
		needsSpace: false,
		end: textEnd,
		withEquals: true,
		written: false,
		...(refused !== undefined && { refused })
	}
}

/** How a formula's text (from its `=`) is read: a top-level `=` compares after the leading one (rule 7). */
const formulaOptions: ReadOptions = { readsTrees, comparesAtTop: true, from: 1 }

/**
 * Why a value written in a note is no maths, when it would be but for a mistake the grammar names
 * (`mistakeRefusal`): an assignment's value (`**$r = 10 % 3**`, or `= =10 % 3` with its own `=`) is that
 * error rather than the text, as its meaning changed from the remainder it was.
 * @param text - the value as written, its own leading `=` included when it has one
 */
export function refusedValue(text: string): string | null {
	return mistakeRefusal(text, text.startsWith('=') ? formulaOptions : { readsTrees })
}

/** The offset of the last ` = ` (spaces around it) outside quotes, `{{…}}` and brackets; -1 when there is none. */
export function lastAnswerSplit(text: string): number {
	let found = -1
	let depth = 0
	let quoted = false
	for (let i = 1; i < text.length; i++) {
		const c = text[i]
		if (quoted) {
			if (c === '"') quoted = false
			continue
		}
		if (c === '"') quoted = true
		else if ('({['.includes(c)) depth++
		else if (')}]'.includes(c)) depth--
		else if (c === '=' && depth === 0 && /\s/.test(text[i - 1]) && /\s/.test(text[i + 1] ?? '')) found = i
	}
	return found
}
