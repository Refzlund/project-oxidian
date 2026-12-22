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

/** Rows moved within some columns of one sheet, as a sort or "Remove duplicates" moves them (`reorderRows`). */
export interface RowsReordered {
	/** The name of the sheet whose rows moved. */
	sheet: string
	/** The first row moved, 0-based. */
	first: number
	/** The first and last column the rows moved within, inclusive. */
	cols: readonly [number, number]
	/** Row `first + i` went to row `order[i]`, or was deleted where that is -1. */
	order: readonly number[]
}

/**
 * @description A formula after rows moved within some columns (a sort or "Remove duplicates", `reorderRows`), each of
 * its references following the cells it reads, as an insertion or deletion of lines takes them (`adjustForStructure`),
 * never shifted with the formula's own row as when copied (`shiftFormula`, which the move itself does to the formulas
 * it moves). For a formula that never went through the move as it was made: one typed elsewhere afterwards, taken
 * through an undo or redo of it (`followedCell`, op-replay.ts). A reference names the same cells after as before, `$`
 * parts and all (the cells themselves moved); one to another sheet, or to cells the move left where they were, stays as
 * written.
 * → KEY: a reference follows only where every cell it covers moved by the same number of rows, none deleted: one cell,
 *   or a range whose cells landed as a range, in their order. Anything else (a range whose rows the move scattered or
 *   put in another order, one split by the move's columns, a cell the move deleted) has nowhere to follow to, and the
 *   formula is returned as null: read where it stands it would show another value, and rewritten it would read other
 *   cells, so the caller holds it aside instead. (Kept to whole shifts, every rewrite is undone exactly by the move's
 *   inverse, so an undo and a redo of it give the formula back as it was typed. A range that kept its cells as a set,
 *   in another order, is held too: INDEX, MATCH or LOOKUP over it would read another cell.)
 * → KEY: a named range is the spreadsheet's, and nothing rewrites it as rows move (`reorderRows` leaves the names), so a
 *   formula reading one can't follow the cells it read: one whose name covers any cell the move moved, by any number of
 *   rows or off the grid, is returned as null too. A name over cells the move left still reads them.
 * @param formulaSheet - the name of the sheet the formula is on (for references without a sheet)
 * @param names - the spreadsheet's named ranges, by their names in lower case, each where it points (`namedReference`)
 * @returns the formula rewritten; unchanged when it isn't one or nothing it reads moved; null when a reference has
 *   nowhere to follow to
 * @example followedFormula('=B2*10', 'Sheet 1', { sheet: 'Sheet 1', first: 1, cols: [0, 3], order: [3, 2, 1] }) // → '=B4*10'
 */
export function followedFormula(input: string, formulaSheet: string, moved: RowsReordered, names: ReadonlyMap<string, ReferenceText> = new Map()): string | null {
	const tokens = formulaTokens(input)
	if (!tokens) return input
	const target = moved.sheet.toLowerCase()
	let apart = false
	const followed = rewrite(input, tokens, (token) => {
		// (A name is never rewritten: it reads the same cells only where none of them moved.)
		const named = token.kind === 'name' ? names.get(token.name.toLowerCase()) : undefined
		if (named?.sheet?.toLowerCase() === target && rowsShift(named, moved) !== 0) apart = true
		if (token.kind !== 'reference' || (token.ref.sheet ?? formulaSheet).toLowerCase() !== target) return null
		const shift = rowsShift(token.ref, moved)
		if (shift === null) apart = true
		if (!shift) return null
		return formatReference(withAxis(token.ref, 'row', rowShifted(token.ref.start.row, shift), token.ref.end && rowShifted(token.ref.end.row, shift)))
	})
	return apart ? null : followed
}

/**
 * @description Where a named range points, as a reference with its sheet named (`followedFormula`'s `names`), read as a
 * formula reads it: a range written without a sheet is on the first sheet, as the workbook resolves it.
 * @param range - the name's range text (`'Sheet 1'!B2:B4`)
 * @param firstSheet - the name of the spreadsheet's first sheet, by order
 * @returns null when the text isn't one reference (a name pointing nowhere, `#REF!`)
 * @example namedReference('B2:B4', 'Sheet 1') // → B2:B4 on Sheet 1
 */
export function namedReference(range: string, firstSheet: string): ReferenceText | null {
	const tokens = formulaTokens(`=${range}`)
	const only = tokens?.length === 1 && tokens[0].kind === 'reference' ? tokens[0].ref : null
	return only && { ...only, sheet: only.sheet ?? firstSheet }
}

/**
 * @description How many rows every cell a reference covers moved by (`followedFormula`): 0 when none moved, null when
 * they didn't all move by one number (or one was deleted, or the range is open-ended and moved).
 */
function rowsShift(ref: ReferenceText, moved: RowsReordered): number | null {
	const covered = referenceRange(ref)
	const last = moved.first + moved.order.length - 1
	const [low, high] = [Math.max(covered.start.row, moved.first), Math.min(covered.end.row, last)]
	if (low > high || covered.end.col < moved.cols[0] || covered.start.col > moved.cols[1]) return 0
	// (A range reaching past the moved rows or columns covers cells that stayed: every cell it covers must stay too.)
	const within = covered.start.row >= moved.first && covered.end.row <= last && covered.start.col >= moved.cols[0] && covered.end.col <= moved.cols[1]
	const shift = moved.order[low - moved.first] - low
	for (let row = low; row <= high; row++) {
		const to = moved.order[row - moved.first]
		if (to < 0 || to - row !== shift) return null
	}
	if (shift !== 0 && (!within || ref.start.row === undefined || (ref.end && ref.end.row === undefined))) return null
	return shift
}

/** A written row moved by `shift` rows; a part with no row keeps none. */
const rowShifted = (row: number | undefined, shift: number) => (row === undefined ? undefined : row + shift)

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
