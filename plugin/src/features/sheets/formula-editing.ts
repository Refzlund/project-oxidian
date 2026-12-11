/*
	──────────────────────────────
	   Typing a formula in a cell
	──────────────────────────────
	What the cell editor and formula bar ask while a formula is being typed, as Sheets answers it:
	whether a click or an arrow picks a cell into the formula, which function name is being typed
	(for autocomplete), which ranges to colour, and how a finished formula is tidied before saving.
	Pure: it works on text and a caret.

	→ KEY: "pointing" (clicks and arrows pick cells) is only on right after something a reference can
	  follow (`=`, `(`, `,`, an operator) or right after a reference picked that way, as in Sheets;
	  anywhere else the arrows commit (or move the caret while editing in place).
	→ KEY: inside a `{{=…}}` or `{{$x = …}}` in a cell's text (typed so far or closed), it all works as
	  in a formula: autocomplete, argument hints, pointing and coloured ranges (`expressionAt`).
*/

import { formatRange, quoteSheetName, type CellRange } from './address'
import { expressionAt, expressionSpans, expressionText, splitInput } from './engine/input'
import { formulaRanges, normaliseFormula } from './engine/refs'
import { tokenize } from './engine/tokens'

/** Whether an input is a formula (or a named cell, which is one). */
export const isFormulaText = (text: string) => splitInput(text).kind === 'formula'

/** The colours references are drawn in while a formula is typed, in order, as Sheets cycles its own. */
export const referenceColors = ['blue', 'red', 'yellow', 'green', 'purple', 'orange', 'cyan', 'pink'] as const

/** A reference in the formula being typed, with its colour. */
export interface ColoredRange {
	/** Where it is in the text. */
	start: number
	end: number
	/** The sheet it names, if any (otherwise the edited cell's sheet). */
	sheet?: string
	range: CellRange
	/** A theme colour name from `referenceColors`. */
	color: string
}

/** The formula's references, each with its colour; the same reference typed twice keeps one colour. */
export function coloredRanges(text: string): ColoredRange[] {
	if (!expressionSpans(text).length) return []
	const colors = new Map<string, string>()
	return formulaRanges(text).map((ref) => {
		const key = `${ref.sheet?.toLowerCase() ?? ''}!${formatRange(ref.range)}`
		let color = colors.get(key)
		if (!color) colors.set(key, (color = referenceColors[colors.size % referenceColors.length]))
		const out: ColoredRange = { start: ref.start, end: ref.end, range: ref.range, color }
		if (ref.sheet !== undefined) out.sheet = ref.sheet
		return out
	})
}

/** Characters after which a reference can be typed. */
const pointable = new Set(['=', '(', ',', ';', '+', '-', '*', '/', '^', '&', '<', '>', ':', '{'])

/**
 * Whether a click or an arrow would pick a cell into the formula at the caret: the text before it ends
 * (ignoring spaces) with something a reference can follow. `picked` is the span of a reference picked
 * just before; with the caret at its end, picking replaces it.
 */
export function canPoint(text: string, caret: number, picked: { start: number; end: number } | null = null): boolean {
	const expression = expressionAt(text, caret)
	if (!expression) return false
	if (picked && caret === picked.end) return true
	const before = text.slice(0, caret).trimEnd()
	if (before.length < expression.start) return true
	return pointable.has(before[before.length - 1])
}

/** A cell or range written for a formula: `B3`, `B3:C9`, or `'Sheet 2'!B3` from another sheet. */
export function referenceText(range: CellRange, sheetName: string | null): string {
	const text = formatRange(range)
	return sheetName === null ? text : `${quoteSheetName(sheetName)}!${text}`
}

/**
 * Puts a picked reference into the formula: in place of the one picked before (when the caret is at
 * its end), else at the caret. Returns the new text, the caret after it, and its span.
 */
export function insertReference(text: string, caret: number, picked: { start: number; end: number } | null, reference: string): { text: string; caret: number; picked: { start: number; end: number } } {
	const replacing = picked && caret === picked.end
	const start = replacing ? picked.start : caret
	const end = replacing ? picked.end : caret
	const next = text.slice(0, start) + reference + text.slice(end)
	return { text: next, caret: start + reference.length, picked: { start, end: start + reference.length } }
}

/** A function name being typed at the caret, for autocomplete: its text and where it starts. Null elsewhere. */
export function nameAtCaret(text: string, caret: number): { prefix: string; start: number } | null {
	const expression = expressionAt(text, caret)
	if (!expression) return null
	const before = text.slice(0, caret)
	const match = /[A-Za-z][A-Za-z0-9._]*$/.exec(before)
	if (!match) return null
	const start = caret - match[0].length
	// After `$`, `'`, `!` or a letter/digit it's a variable, a sheet or a reference, not a function name.
	const prev = before[start - 1]
	if (prev !== undefined && /[$'!\p{L}\p{N}_"]/u.test(prev)) return null
	if (start < expression.start) return null
	// Inside a string, nothing is a name.
	if (insideString(text, expression.start, start)) return null
	return { prefix: match[0], start }
}

/** Puts a chosen function in place of the name being typed: `SU|` → `SUM(|`. */
export function completeFunction(text: string, caret: number, name: string): { text: string; caret: number } {
	const at = nameAtCaret(text, caret)
	const start = at ? at.start : caret
	// The rest of the name after the caret is replaced too (`SU|M(` → `SUM(`, not `SUM(M(`).
	const after = text.slice(caret).replace(/^[A-Za-z0-9._]*/, '')
	const open = after.startsWith('(') ? '' : '('
	const next = text.slice(0, start) + name + open + after
	return { text: next, caret: start + name.length + 1 }
}

/**
 * A finished formula tidied as Sheets saves it: function names and references in upper case, `;`
 * between arguments as `,` (`normaliseFormula`), and brackets left open closed at the end. Other input
 * comes back as it is.
 */
export function finishFormula(text: string): string {
	const shape = splitInput(text)
	// (A template's `{{=…}}` parts are tidied too; their brackets are left as typed.)
	if (shape.kind === 'template') return normaliseFormula(text)
	if (shape.kind !== 'formula') return text
	let open = 0
	for (const token of tokenize(expressionText(text, shape), shape.start)) {
		if (token.kind !== 'punctuation') continue
		if (token.char === '(') open++
		else if (token.char === ')') open = Math.max(0, open - 1)
	}
	// (Brackets close inside closing emphasis and before a trailing ` =`: `**=SUM(A1**` → `**=SUM(A1)**`.)
	const head = text.slice(0, shape.end).trimEnd()
	const tail = shape.end < text.length ? text.slice(head.length) : ''
	return normaliseFormula(head + ')'.repeat(open) + tail)
}

/** Whether `offset` is inside a string literal of the formula starting at `from`. */
function insideString(text: string, from: number, offset: number): boolean {
	for (const token of tokenize(text, from)) {
		if (token.start >= offset) return false
		if (token.kind === 'string' && token.start < offset && (offset < token.end || !token.closed)) return true
	}
	return false
}

/** A formula's text split into pieces, its references carrying their colours (for the editors' coloured text). */
export function colorSegments(text: string): { text: string; color?: string }[] {
	const out: { text: string; color?: string }[] = []
	let at = 0
	for (const ref of coloredRanges(text)) {
		if (ref.start > at) out.push({ text: text.slice(at, ref.start) })
		out.push({ text: text.slice(ref.start, ref.end), color: ref.color })
		at = ref.end
	}
	if (at < text.length) out.push({ text: text.slice(at) })
	return out
}
