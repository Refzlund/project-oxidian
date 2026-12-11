/*
	──────────────────────────────
	     Inconsistent formulas
	──────────────────────────────
	Excel's green corner mark: a formula that breaks the pattern of its neighbours. A cell is marked when
	its two neighbours on one axis (above and below, or left and right) hold the same formula once
	shifted to where they are, and the cell's own formula is not that formula shifted to it.
	`=A1*2`, `=A2*5`, `=A3*2` down a column marks the middle one.

	→ KEY: worked out per cell as it is drawn (`grid-view.svelte.ts`), so it must be cheap: the answer
	  depends only on the three formulas and the axis (shifting is relative), so it is cached by them.
	→ KEY: formulas are compared as formulas, not as typed text: the emphasis round a cell (Ctrl+B
	  writes `**=A2*2**`), the case of references and the spaces outside strings don't count.
	→ NOTE: only plain `=` formulas count. A named cell (`$x =…`) and a `{{…}}` are written once, by
	  design, and are never "the formula of a column".
*/

import { normaliseFormula, shiftFormula } from './engine/refs'
import { splitInput } from './engine/input'
import { setInput } from './edit'
import { keepingEmphasis } from './emphasis'
import type { SheetSession } from './session.svelte'

/** A cell's typed input on the sheet being drawn, by position (undefined for none). */
export type InputReader = (row: number, col: number) => string | undefined

/** Why a formula is marked, and the neighbours' formula it would take instead. */
export interface FormulaInconsistency {
	/** The text shown on hovering the mark. */
	reason: string
	/** Where the fix copies from: the cell above, or (along a row) the cell to the left. */
	from: 'above' | 'left'
	/** The neighbours' formula, shifted to this cell (without the cell's emphasis, which the fix keeps). */
	input: string
}

/** Results by axis and the three formulas. Cleared when it grows past `cacheLimit`. */
const cache = new Map<string, Verdict>()
const cacheLimit = 20_000

/** What one axis says about a cell: its neighbours' formula when the cell breaks it, else whether they form a pattern it fits. */
type Verdict = { broken: string } | 'fits' | 'no pattern'

/** Whether an input is a plain `=` formula, emphasis round it or not: not a named cell, a `{{…}}` or a literal. */
export function isPlainFormula(input: string | undefined): input is string {
	if (!input) return false
	const shape = splitInput(input)
	return shape.kind === 'formula' && shape.name === undefined && !shape.braced
}

/** A plain formula without the emphasis round it: `**=A1*2**` → `=A1*2`. */
function formulaOf(input: string): string {
	const shape = splitInput(input)
	return shape.kind === 'formula' ? input.slice(shape.start - 1, shape.end) : input
}

/**
 * A formula as compared: references and function names in upper case (`normaliseFormula`), and no
 * spaces outside its strings (`=A1 * 2` is `=A1*2`; `="a b"` keeps its space).
 */
export function formulaKey(formula: string): string {
	// Quotes inside a string are doubled, so the text alternates outside, inside, outside… at each `"`.
	return normaliseFormula(formulaOf(formula))
		.split('"')
		.map((part, i) => (i % 2 === 0 ? part.replace(/\s+/g, '') : part))
		.join('"')
}

/**
 * What the neighbours `before` and `after` say about the cell between them: the formula they agree on,
 * shifted onto the cell, when the cell's formula differs from it; `fits` when it doesn't; `no pattern`
 * when they don't agree.
 *
 * @param step - The shift from one cell to the next along the axis: `[1, 0]` down, `[0, 1]` right.
 */
function verdict(before: string, self: string, after: string, step: readonly [number, number]): Verdict {
	const key = `${step[0]}|${before}\u0000${self}\u0000${after}`
	const known = cache.get(key)
	if (known !== undefined) return known
	if (cache.size >= cacheLimit) cache.clear()
	const expected = shiftFormula(before, step[0], step[1])
	const agree = formulaKey(shiftFormula(before, step[0] * 2, step[1] * 2)) === formulaKey(after)
	let found: Verdict = 'no pattern'
	if (agree && !expected.includes('#REF!')) found = formulaKey(expected) === formulaKey(self) ? 'fits' : { broken: expected }
	cache.set(key, found)
	return found
}

/**
 * Whether the formula at a cell breaks its neighbours' pattern: along its column (the cells above and
 * below), then, unless it fits its column, along its row (left and right). Null for a cell that isn't a
 * plain formula, or fits.
 */
export function formulaInconsistency(read: InputReader, row: number, col: number): FormulaInconsistency | null {
	const own = read(row, col)
	if (!isPlainFormula(own)) return null
	const self = formulaOf(own)

	const above = row > 0 ? read(row - 1, col) : undefined
	const below = read(row + 1, col)
	if (isPlainFormula(above) && isPlainFormula(below)) {
		const found = verdict(formulaOf(above), self, formulaOf(below), [1, 0])
		// A cell that fits its column is no exception, whatever its row does.
		if (found === 'fits') return null
		if (found !== 'no pattern') return { reason: 'Inconsistent formula: it differs from the formulas above and below it.', from: 'above', input: found.broken }
	}

	const left = col > 0 ? read(row, col - 1) : undefined
	const right = read(row, col + 1)
	if (isPlainFormula(left) && isPlainFormula(right)) {
		const found = verdict(formulaOf(left), self, formulaOf(right), [0, 1])
		if (typeof found === 'object') return { reason: 'Inconsistent formula: it differs from the formulas left and right of it.', from: 'left', input: found.broken }
	}
	return null
}

/** The inconsistency of the active cell on the sheet shown, if its formula is marked. */
export function activeInconsistency(session: SheetSession): FormulaInconsistency | null {
	const { row, col } = session.selection.active
	return formulaInconsistency((r, c) => session.cellAt(r, c)?.input, row, col)
}

/**
 * "Copy formula from above" (or from the left): the active cell takes its neighbours' formula, keeping
 * its own emphasis (bold stays bold), in one undo step.
 */
export function copyNeighbourFormula(session: SheetSession) {
	const found = activeInconsistency(session)
	if (!found) return
	const at = { ...session.selection.active }
	const sheetId = session.sheetId
	const stored = session.cellAt(at.row, at.col)?.input
	session.apply((spreadsheet) => setInput(spreadsheet, sheetId, at, keepingEmphasis(stored, found.input)))
}
