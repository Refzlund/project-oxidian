/*
	──────────────────────────────
	   Editing formula text
	──────────────────────────────
	Rewrites formula text the way Sheets does when cells are copied, rows are inserted or a sheet
	is renamed, and answers questions the formula editor asks while typing (which ranges to colour,
	which function the caret is in).

	→ KEY: everything works on tokens, never on raw text with regexes, so `"A1"` inside a string,
	  `$tax` and `{{Budget:A1}}` are never touched. Text between tokens is kept exactly.
	→ NOTE: a named cell's prefix (`$total =`) is kept as typed; only the formula after it changes.
	  Inputs that aren't formulas come back unchanged.
*/

import { maxCols, maxRows, type CellRange } from '../address'
import { expressionAt, expressionTokens } from './input'
import { formatReference, referenceRange, type ReferencePart, type ReferenceText } from './reference-text'
import { tokenize, type Token } from './tokens'

/** Rows or columns inserted (`count` > 0) or deleted (`count` < 0) on one sheet. */
export interface StructureChange {
	/** The name of the sheet that changed. */
	sheet: string
	axis: 'row' | 'col'
	/** 0-based index of the first inserted or deleted row/column. */
	at: number
	/** How many were inserted (positive) or deleted (negative). */
	count: number
}

/** A reference's place in formula text and the cells it covers, for colouring ranges while typing. */
export interface FormulaRange {
	/** Offset in the input where the reference starts. */
	start: number
	/** Offset just after it. */
	end: number
	/** The reference as typed. */
	text: string
	/** The sheet name, when the reference names one. */
	sheet?: string
	/** The cells it covers (whole columns run to the last row of the grid). */
	range: CellRange
}

/** The formula's tokens (a template's `{{=…}}` parts' too), or null when the input holds no expression. */
const formulaTokens = expressionTokens

/** The input with some tokens replaced: `replace` returns new text for a token, or null to keep it. */
function rewrite(input: string, tokens: Token[], replace: (token: Token) => string | null): string {
	let out = ''
	let at = 0
	for (const token of tokens) {
		const replacement = replace(token)
		if (replacement === null) continue
		out += input.slice(at, token.start) + replacement
		at = token.end
	}
	return out + input.slice(at)
}

/**
 * A formula moved by `dRow` rows and `dCol` columns (copy, paste, fill): relative parts shift,
 * `$` parts don't. A reference pushed off the grid becomes `#REF!`.
 */
export function shiftFormula(input: string, dRow: number, dCol: number): string {
	const tokens = formulaTokens(input)
	if (!tokens || (dRow === 0 && dCol === 0)) return input
	return rewrite(input, tokens, (token) => {
		if (token.kind !== 'reference') return null
		const shift = (part: ReferencePart): ReferencePart | null => {
			const col = part.col === undefined || part.absCol ? part.col : part.col + dCol
			const row = part.row === undefined || part.absRow ? part.row : part.row + dRow
			if ((col !== undefined && (col < 0 || col >= maxCols)) || (row !== undefined && (row < 0 || row >= maxRows))) return null
			return { ...part, col, row }
		}
		const start = shift(token.ref.start)
		const end = token.ref.end && shift(token.ref.end)
		if (!start || end === null) return '#REF!'
		return formatReference({ ...token.ref, start, end })
	})
}

/**
 * @description A formula as the cell at (`row`, `col`) holds it, with its own sheet's references written
 * relative to that cell, R1C1-style (`B5` in C6 → `R[-1]C[-1]`; `$B$5` → `R4C1`; `A:A` → `C[-2]:C[-2]`): what
 * stays the same when the cell's row or column moves and the references move with it. `{{…}}`, strings and
 * function names are kept exactly as written; so are references to other sheets, unless `otherSheets`.
 * → GOTCHA: neither reading alone matches every way a formula moves. Inserting, deleting or moving lines leaves
 * a reference to another sheet as written (`=Data!B4` stays), while a sort shifts it with its row like any other
 * (`sortRange` → `shiftFormula`: sorted to row 8 it reads `=Data!B8`). A judge of moved rows reads both ways.
 * Inputs that aren't formulas come back unchanged.
 * @param otherSheets - references to other sheets made relative too (`Data!B4` in C6 → `Data!R[-2]C[-1]`)
 * @example relativeFormula('=B5*2', 5, 2) // → '=R[-1]C[-1]*2'
 */
export function relativeFormula(input: string, row: number, col: number, otherSheets = false): string {
	const tokens = formulaTokens(input)
	if (!tokens) return input
	const part = (at: ReferencePart) =>
		`${at.row === undefined ? '' : at.absRow ? `R${at.row}` : `R[${at.row - row}]`}${at.col === undefined ? '' : at.absCol ? `C${at.col}` : `C[${at.col - col}]`}`
	return rewrite(input, tokens, (token) => {
		if (token.kind !== 'reference' || (token.ref.sheet !== undefined && !otherSheets)) return null
		const relative = token.ref.end ? `${part(token.ref.start)}:${part(token.ref.end)}` : part(token.ref.start)
		return token.ref.sheet === undefined ? relative : `${token.ref.sheet}!${relative}`
	})
}

/**
 * @description A formula with every reference left out, `#` in its place, whatever sheet it names: what stays the same
 * however lines move, wherever the lines it reads go. A sum under a column keeps the rows it reads as an empty row goes in
 * above it, so its references relative to its own cell change (`relativeFormula`) though it only moved. A reference that
 * lost its cells (`#REF!`) counts as one. Everything else, numbers too, is kept as written, and so is an input that isn't a
 * formula.
 * @example formulaShape('=B5*2+SUM(Data!A:A)') // → '=#*2+SUM(#)'
 */
export function formulaShape(input: string): string {
	const tokens = formulaTokens(input)
	return tokens ? rewrite(input, tokens, (token) => (token.kind === 'reference' || (token.kind === 'error' && token.code === '#REF!') ? '#' : null)) : input
}

/**
 * A formula after rows or columns were inserted or deleted on a sheet, as Sheets rewrites it:
 * references past the change move, ranges spanning it grow or shrink, and references to deleted
 * cells become `#REF!`. `$` doesn't matter here: the cells themselves moved.
 * @param formulaSheet - the name of the sheet the formula is on (for references without a sheet)
 */
export function adjustForStructure(input: string, change: StructureChange, formulaSheet: string): string {
	const tokens = formulaTokens(input)
	if (!tokens || change.count === 0) return input
	const target = change.sheet.toLowerCase()
	return rewrite(input, tokens, (token) => {
		if (token.kind !== 'reference') return null
		if ((token.ref.sheet ?? formulaSheet).toLowerCase() !== target) return null
		const adjusted = adjustReference(token.ref, change)
		if (adjusted === null) return '#REF!'
		return adjusted === token.ref ? null : formatReference(adjusted)
	})
}

/** One reference after an insertion or deletion; null when everything it pointed at was deleted. */
function adjustReference(ref: ReferenceText, change: StructureChange): ReferenceText | null {
	const field = change.axis
	const limit = field === 'row' ? maxRows : maxCols
	const a = ref.start[field]
	const b = ref.end?.[field]
	if (a === undefined && b === undefined) return ref

	if (change.count > 0) {
		const move = (v: number | undefined) => (v === undefined || v < change.at ? v : v + change.count)
		const start = move(a)
		const end = move(b)
		if (start !== undefined && start >= limit) return null
		return withAxis(ref, field, start, end === undefined ? undefined : Math.min(end, limit - 1))
	}

	const removed = -change.count
	const last = change.at + removed - 1
	const deleted = (v: number) => v >= change.at && v <= last
	const below = (v: number) => (v > last ? v - removed : v)

	if (!ref.end) {
		if (a === undefined) return ref
		return deleted(a) ? null : withAxis(ref, field, below(a), undefined)
	}
	if (a === undefined || b === undefined) {
		// A range open on this axis (`A2:B`) runs to the edge, so it is never deleted whole.
		const move = (v: number | undefined) => (v === undefined ? v : deleted(v) ? change.at : below(v))
		return withAxis(ref, field, move(a), move(b))
	}

	const low = Math.min(a, b)
	const high = Math.max(a, b)
	if (low >= change.at && high <= last) return null
	const start = deleted(low) ? change.at : below(low)
	const end = deleted(high) ? change.at - 1 : below(high)
	return withAxis(ref, field, start, end)
}

/** A reference with one axis of its start and end parts replaced; the same object when nothing moved. */
function withAxis(ref: ReferenceText, field: 'row' | 'col', start: number | undefined, end: number | undefined): ReferenceText {
	if (ref.start[field] === start && ref.end?.[field] === end) return ref
	const next: ReferenceText = { ...ref, start: { ...ref.start, [field]: start } }
	if (ref.end) next.end = { ...ref.end, [field]: end }
	return next
}

/** A formula with references to one sheet renamed (names compare without case). */
export function renameSheet(input: string, oldName: string, newName: string): string {
	const tokens = formulaTokens(input)
	if (!tokens) return input
	const old = oldName.toLowerCase()
	return rewrite(input, tokens, (token) => {
		if (token.kind !== 'reference' || token.ref.sheet?.toLowerCase() !== old) return null
		return formatReference({ ...token.ref, sheet: newName })
	})
}

/** Every reference in a formula with its text span and cells, for colouring ranges while typing. */
export function formulaRanges(input: string): FormulaRange[] {
	const tokens = formulaTokens(input) ?? []
	const ranges: FormulaRange[] = []
	for (const token of tokens) {
		if (token.kind !== 'reference') continue
		const entry: FormulaRange = { start: token.start, end: token.end, text: token.text, range: referenceRange(token.ref) }
		if (token.ref.sheet !== undefined) entry.sheet = token.ref.sheet
		ranges.push(entry)
	}
	return ranges
}

/**
 * A formula written the way it is saved: function names, references, TRUE/FALSE and error codes
 * in upper case, and `;` between arguments as `,` ("One formula language", point 7). `;` between
 * rows of an array literal stays. A note turns `;` into `,` as it is typed (`separatesArguments` in
 * variables/function-context.ts).
 */
export function normaliseFormula(input: string): string {
	const tokens = formulaTokens(input)
	if (!tokens) return input
	const brackets: ('(' | '{')[] = []
	return rewrite(input, tokens, (token) => {
		switch (token.kind) {
			case 'function':
				return token.name
			case 'reference':
				return formatReference(token.ref)
			case 'boolean':
				return token.value ? 'TRUE' : 'FALSE'
			case 'error':
				return token.text.toUpperCase()
			case 'punctuation':
				if (token.char === '(' || token.char === '{') brackets.push(token.char)
				else if (token.char === ')' || token.char === '}') brackets.pop()
				else if (token.char === ';' && brackets[brackets.length - 1] === '(') return ','
				return null
			default:
				return null
		}
	})
}

/** The function call the caret is inside, and which argument (0-based) it is in. */
export interface FunctionContext {
	/** Upper case. */
	name: string
	argIndex: number
}

/**
 * The innermost function call around the caret, for argument hints: `=ROUND(A1, |` gives
 * ROUND, argument 1. Null outside any call. Only tokens that end before the caret count.
 */
export function functionAt(input: string, caret: number): FunctionContext | null {
	// (The expression the caret is in: the formula, or a `{{=…}}` in text, typed so far or closed.)
	const span = expressionAt(input, caret)
	if (!span) return null
	const tokens = tokenize(span.end === input.length ? input : input.slice(0, span.end), span.start)
	const frames: ({ kind: 'call'; name: string; argIndex: number } | { kind: 'group' })[] = []
	let pendingName: string | null = null
	for (const token of tokens) {
		if (token.end > caret) break
		if (token.kind === 'function') {
			pendingName = token.name
			continue
		}
		if (token.kind === 'punctuation') {
			if (token.char === '(') frames.push(pendingName ? { kind: 'call', name: pendingName, argIndex: 0 } : { kind: 'group' })
			else if (token.char === '{') frames.push({ kind: 'group' })
			else if (token.char === ')' || token.char === '}') frames.pop()
			else {
				const top = frames[frames.length - 1]
				if (top?.kind === 'call') top.argIndex++
			}
		}
		pendingName = null
	}
	for (let i = frames.length - 1; i >= 0; i--) {
		const frame = frames[i]
		if (frame.kind === 'call') return { name: frame.name, argIndex: frame.argIndex }
	}
	return null
}
