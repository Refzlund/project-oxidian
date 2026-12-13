/*
	──────────────────────────────
	   Where a function is typed
	──────────────────────────────
	Decides, from the text of a line before the cursor, whether a function name is being typed
	(for autocomplete) and which function call the cursor is inside (for the argument hint). The hint
	also shows for a call written in capitals that starts a calculation (`EXACTLY(` at a line's start),
	where the name list opens only on Ctrl+Space (`forcedFunctionName`), never unasked.
	Pure, so it is tested without an editor; `function-suggest.ts` wires it into Obsidian.

	→ GOTCHA: prose is full of `x = word`, and code of `done = True`. A word only counts as a
	  function name where the scanner would read maths: after a formula's `=` (with the formula
	  straight after it) or an assignment's `=`, or in a calculation, after an operator that follows a
	  variable, a reference or a `)`. Code is the editor's to rule out (see `function-suggest.ts`).
*/

import { functionDefinitions } from '../sheets/engine/functions/registry'
import { functionAt, type FunctionContext } from '../sheets/engine/refs'
import { openBracesAt } from './brace-pairing'
import { withoutInlineCode } from './escape'
import { linePrefixSource } from './query'
import { variableNameSource } from './reference'

/** A function name being typed: its start in the line and the letters so far. */
export interface TypedName {
	start: number
	prefix: string
}

const wordBeforeCursor = /[\p{L}_][\p{L}\p{N}_]*$/u
// What may come right before a function name: an operator, `(`, or an argument separator.
const canPrecedeName = /[=(,;+\-*/^&%<>]/
// An assignment (`**$v = `, `` `$v = ``, `{{$v = `, or `$v = ` starting a line, after any list, quote,
// task or heading markers: `- $v = `) and a formula's `=` (at the start, or after a space, markup or
// `{{`, with the formula straight after it), as the scanner reads them. `$v ==` compares, so it is no assignment.
const assignmentStart = new RegExp(`(?:^${linePrefixSource}|\\*\\*|__|\`|\\{\\{)\\\\?\\$${variableNameSource}[ \\t]*=(?!=)`, 'u')
const formulaStart = /(?:^|[\s*_|]|\{\{)=(?=[^\s=])/
// What an open `{{` holding a calculation starts with: `=`, or `$v =` (`\$v =`, as typed), not `$v ==`.
const openCalculation = new RegExp(`^(?:=|\\\\?\\$${variableNameSource}[ \\t]*=(?![=>]))`, 'u')
// A calculation without an `=` yet: an operator after a variable, a reference or a `)`. A plain number
// before an operator isn't enough: "Part 2 - Setup" is prose.
const calculation = /(?:\$[\p{L}_][\p{L}\p{N}_]*|\}\}|\))\s*[-+*/^%&<>,;]$/u

/** Where the maths on a line starts (just after an assignment's or formula's `=`), or null when there is none. */
function mathsStart(before: string): number | null {
	const starts = [assignmentStart.exec(before), formulaStart.exec(before)]
		.filter((m) => m !== null)
		.map((m) => m.index + m[0].length)
	return starts.length ? Math.min(...starts) : null
}

/**
 * The function name being typed at the end of `before` (the line up to the cursor), or null when the
 * cursor isn't after a function name's letters in maths.
 */
export function typedFunctionName(before: string): TypedName | null {
	const word = wordBeforeCursor.exec(before)
	if (!word) return null
	const start = word.index
	// `$total` is a variable, `{{Budget` a reference, `1e5` a number.
	if (start > 0 && /[$\\{\p{N}.]/u.test(before[start - 1])) return null

	const lead = before.slice(0, start).trimEnd()
	if (isInOpenReference(lead)) return null
	const begin = mathsStart(before)
	const inMaths = begin !== null && start >= begin && canPrecedeName.test(lead[lead.length - 1] ?? '')
	return inMaths || calculation.test(lead) ? { start, prefix: word[0] } : null
}

/**
 * Where Ctrl+Space may open the function list, for `before` (the line up to the cursor): over a function
 * name being typed (as `typedFunctionName`), or with nothing typed yet where a function could start in
 * maths, such as straight after a formula's or assignment's `=` (`=` alone, `**$v =`) or after `(`, `,`
 * or an operator there. Also where a calculation can start with a call (`callCanStart`): at a line's start,
 * after a label's `:` or a cell's `|`, with a name begun there or nothing yet. The list never opens there
 * unasked, because a capital at a line's start is often prose; Ctrl+Space is asking. Null elsewhere, so
 * prose keeps Ctrl+Space for whatever else uses it.
 */
export function forcedFunctionName(before: string): TypedName | null {
	const typed = typedFunctionName(before)
	if (typed) return typed
	const word = wordBeforeCursor.exec(before)
	const at = word?.index ?? before.length
	if (canStartCall(before, at)) return { start: at, prefix: word?.[0] ?? '' }
	if (word) return null
	const lead = before.trimEnd()
	// A formula's `=` that nothing follows yet, which `mathsStart` can't see (it wants the formula after it).
	const bareFormula = /(?:^|[\s*_|]|\{\{)=$/.test(before) && !/[=!<>]=$/.test(before)
	const begin = bareFormula ? lead.length : mathsStart(before)
	if (begin === null) return null
	const nothingYet = before.slice(begin).trim() === ''
	return nothingYet || canPrecedeName.test(lead[lead.length - 1] ?? '') ? { start: before.length, prefix: '' } : null
}

/**
 * Whether `lead` ends inside a `{{` that holds a reference (`{{Budget`, `{{=SUM({{Bud`), where a word is a
 * note's or property's name. Inside a `{{=…}}` or `{{$v = …}}` it is maths.
 */
function isInOpenReference(lead: string): boolean {
	// The innermost `{{` still open, nesting counted, as the `{{` pairing and list read it.
	const opened = openBracesAt(lead, lead.length)
	const open = opened[opened.length - 1]
	if (open === undefined) return false
	return !openCalculation.test(lead.slice(open + 2).trimStart())
}

// A function's name in capitals, then its `(`: `EXACTLY(`, `NORM.DIST(`.
const capitalsCall = /[A-Z][A-Z\d_]*(?:\.[A-Z\d_]+)*(?=\()/y
// Where a calculation can start with a call: the line's start (after list, quote, heading and task markers,
// and a bold marker), after a label's `:` or a table cell's `|`, or after an operator that follows a
// variable, a reference or a `)`, as `calculation` reads one.
// (The line's start last: it matches nothing at all at offset 0, which would pass over `$a * ` there.)
const callCanStart = new RegExp(String.raw`(?:\$[\p{L}_][\p{L}\p{N}_]*|\}\}|\))\s*[-+*/^%&<>]\s*|[:|]\s*|^${linePrefixSource}(?:\*\*|__)?`, 'gu')

/**
 * Where the first call to a known function written in capitals starts a calculation in `before`
 * (`EXACTLY(1/3 + `, `- SOLVE(`, `Half: EXACTLY(`), or null. Capitals and the `(` together are unambiguous:
 * prose writes "see IF(clause" mid-sentence, never at the start of a line, a label or a cell.
 */
function capitalsCallStart(before: string): number | null {
	for (const match of before.matchAll(callCanStart)) {
		const at = match.index + match[0].length
		capitalsCall.lastIndex = at
		const name = capitalsCall.exec(before)?.[0]
		if (name && functionDefinitions.has(name)) return at
	}
	return null
}

/** Whether a calculation can start with a call at `at` in `before`, as `callCanStart` reads one. */
function canStartCall(before: string, at: number): boolean {
	for (const match of before.matchAll(callCanStart)) if (match.index + match[0].length === at) return true
	return false
}

/**
 * The known function call around the cursor and the argument it is in, for `before` (the line up to
 * the cursor): `**$v = ROUND($a, ` gives ROUND, argument 1, and so does `ROUND($a, ` starting a line
 * (see `capitalsCallStart`). Null outside a call, and in prose like "see the IF(clause, ".
 */
export function functionCallAt(before: string): FunctionContext | null {
	const begin = mathsStart(before) ?? capitalsCallStart(before)
	if (begin === null) return null
	const formula = `=${before.slice(begin)}`
	const call = functionAt(formula, formula.length)
	return call && functionDefinitions.has(call.name) ? call : null
}

// A function's name right before its `(`, dotted names included (`NORM.DIST(`); not a `$variable`'s.
const nameBeforeBracket = /(?<![$\\\p{L}\p{N}_.])([\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}\p{N}_]+)*)$/u

/**
 * Whether a `;` typed after `before` (the line up to the cursor) separates a function's arguments, so it is
 * written as `,` ("One formula language", point 7: a file always holds `,`). That is when the innermost
 * bracket still open is a known function's `(`, in maths or prose alike (`ROUND(2.5;`, `{{=SUM(1;`). Inside an
 * array literal (`=SUM({1, 2;`), where `;` starts a row, in text in double quotes, or in inline code, it stays.
 * Code blocks are the editor's to rule out (see argument-separator.ts).
 * → NOTE: a cell's formula gets the same rule when it is saved, from its tokens (`normaliseFormula` in
 *   sheets/engine/refs.ts); a note is rewritten as it is typed instead, so it reads the line so far.
 */
export function separatesArguments(before: string): boolean {
	const text = withoutInlineCode(before)
	if (text === null) return false
	const frames: ('call' | 'group' | 'array' | 'brace')[] = []
	for (let i = 0; i < text.length; i++) {
		const c = text[i]
		if (c === '"') {
			const close = text.indexOf('"', i + 1)
			if (close === -1) return false
			i = close
		} else if (c === '{' && text[i + 1] === '{') {
			frames.push('brace')
			i++
		} else if (c === '}' && text[i + 1] === '}' && frames[frames.length - 1] === 'brace') {
			frames.pop()
			i++
		} else if (c === '(') {
			const name = nameBeforeBracket.exec(text.slice(0, i))?.[1]
			frames.push(name && functionDefinitions.has(name.toUpperCase()) ? 'call' : 'group')
		} else if (c === '{') {
			frames.push('array')
		} else if (c === ')' || c === '}') {
			frames.pop()
		}
	}
	return frames[frames.length - 1] === 'call'
}

/** A signature cut into its parts, with the argument the cursor is in marked: for the argument hint. */
export interface SignaturePart {
	text: string
	current: boolean
}

/**
 * Splits `ROUND(value, [places])` into `ROUND(`, `value`, `, `, `[places]`, `)`, marking argument
 * `argIndex`. Past the last written argument of a `…` signature, the last one is marked.
 */
export function signatureParts(signature: string, argIndex: number): SignaturePart[] {
	const open = signature.indexOf('(')
	const close = signature.lastIndexOf(')')
	const args = splitArguments(signature.slice(open + 1, close))
	const marked = args.length === 0 ? -1 : Math.min(argIndex, args.length - 1)
	const repeats = signature.includes('…')
	const parts: SignaturePart[] = [{ text: signature.slice(0, open + 1), current: false }]
	args.forEach((arg, i) => {
		if (i > 0) parts.push({ text: ', ', current: false })
		const current = i === marked && (argIndex < args.length || repeats)
		parts.push({ text: arg, current })
	})
	parts.push({ text: signature.slice(close), current: false })
	return parts
}

/** The top-level arguments of a signature's argument list (`[a, …]` stays one part). */
function splitArguments(list: string): string[] {
	const args: string[] = []
	let depth = 0
	let current = ''
	for (const char of list) {
		if (char === '[') depth++
		if (char === ']') depth--
		if (char === ',' && depth === 0) {
			args.push(current.trim())
			current = ''
			continue
		}
		current += char
	}
	if (current.trim()) args.push(current.trim())
	return args
}
