/*
	──────────────────────────────
	       Trim whitespace
	──────────────────────────────
	Sheets' "Data cleanup → Trim whitespace" on the selection: typed text loses its leading and trailing
	white space, and runs of spaces inside it become one. Formulas and text with calculations in it are
	left alone. Pure.

	→ NOTE: a non-breaking space is kept, as Sheets keeps it: it is usually there on purpose (`10 kg`).
	  Line breaks are kept too, without the spaces either side of them.
*/

import { parseCell, type CellRange } from './address'
import { splitInput, unwrapEmphasis } from './engine/input'
import type { CellData, Spreadsheet } from './model'

/**
 * Text trimmed (see the section note).
 * @example trimWhitespace('  a   b \n  c ') // 'a b\nc'
 */
export function trimWhitespace(text: string): string {
	return text
		.replace(/[ \t]+/g, ' ')
		.replace(/ ?(\r\n|\r|\n) ?/g, '$1')
		.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
}

/**
 * A cell input trimmed, inside any Markdown emphasis round it (`  **a  b**` → `**a b**`). A leading `'`
 * (text kept as text) stays and what follows it is trimmed. Formulas and templates come back as they are.
 */
export function trimmedInput(input: string): string {
	if (splitInput(input).kind !== 'literal') return input
	const outer = trimWhitespace(input)
	const { start, end, layers } = unwrapEmphasis(outer)
	const content = outer.slice(start, end)
	const trimmed = content.startsWith("'") ? `'${trimWhitespace(content.slice(1))}` : trimWhitespace(content)
	// A space was all that kept `  =1+1` text: without it, it would read as a formula, so it stays text.
	const kept = splitInput(trimmed).kind === 'literal' ? trimmed : `'${trimmed}`
	if (!layers.length) return kept
	// (Emphasis can't wrap nothing: a cell left empty inside its markers loses them too.)
	return kept && kept !== "'" ? outer.slice(0, start) + kept + outer.slice(end) : ''
}

/** What trimming did. */
export interface TrimOutcome {
	spreadsheet: Spreadsheet
	/** How many cells changed. */
	changed: number
}

/**
 * Trims every typed value in some ranges (see the section note).
 *
 * @param skipRows - Rows left alone (those a filter hides, as Sheets leaves them).
 */
export function trimRanges(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[], skipRows: ReadonlySet<number> = new Set()): TrimOutcome {
	let changed = 0
	const inRanges = (row: number, col: number) => ranges.some((r) => row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col)
	const cells = spreadsheet.cells.map((cell): CellData => {
		if (cell.sheet !== sheetId || !cell.input) return cell
		const at = parseCell(cell.cell)
		if (!at || skipRows.has(at.row) || !inRanges(at.row, at.col)) return cell
		const trimmed = trimmedInput(cell.input)
		if (trimmed === cell.input) return cell
		changed++
		const next: CellData = { ...cell }
		if (trimmed) next.input = trimmed
		else delete next.input
		return next
	})
	return { spreadsheet: changed ? { ...spreadsheet, cells } : spreadsheet, changed }
}

/** "Trimmed 4 cells", the notice after trimming. */
export function trimNotice(changed: number): string {
	return changed ? `Trimmed whitespace in ${changed} cell${changed === 1 ? '' : 's'}.` : 'No whitespace to trim.'
}
