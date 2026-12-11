/*
	──────────────────────────────
	    References as written
	──────────────────────────────
	A reference in a formula keeps what `address.ts` ranges drop: which parts are fixed with `$`,
	whether it is a whole column (`A:C`), a whole row (`2:5`) or open-ended (`A2:B`), and its sheet
	name as written. Formula text utilities rewrite these and print them back.
*/

import { columnName, maxCols, maxRows, quoteSheetName, type CellRange } from '../address'

/** One end of a written reference: a column, a row or both, each maybe fixed with `$`. */
export interface ReferencePart {
	/** 0-based column; absent for a whole-row part (`2` in `2:5`). */
	col?: number
	/** 0-based row; absent for a whole-column part (`A` in `A:C`). */
	row?: number
	/** The column is written with `$`. */
	absCol: boolean
	/** The row is written with `$`. */
	absRow: boolean
}

/** A reference as written: an optional sheet name, then one cell or a range. */
export interface ReferenceText {
	/** The sheet name, unquoted; absent means the formula's own sheet. */
	sheet?: string
	start: ReferencePart
	/** The second corner of a range; absent for one cell. */
	end?: ReferencePart
}

/**
 * The cells a written reference covers, normalised. A part without a row runs to the first or
 * last row of the grid (`A:A`, the end of `A2:A`), a part without a column to the first or last
 * column (`2:2`).
 */
export function referenceRange(ref: ReferenceText): CellRange {
	const end = ref.end ?? ref.start
	const rowA = ref.start.row ?? 0
	const colA = ref.start.col ?? 0
	const rowB = end.row ?? maxRows - 1
	const colB = end.col ?? maxCols - 1
	return {
		start: { row: Math.min(rowA, rowB), col: Math.min(colA, colB) },
		end: { row: Math.max(rowA, rowB), col: Math.max(colA, colB) }
	}
}

/** A reference written back as text: `$A$1`, `A1:B3`, `'Sheet 2'!A:A`, `2:5`, `A2:B`. */
export function formatReference(ref: ReferenceText): string {
	const prefix = ref.sheet === undefined ? '' : `${quoteSheetName(ref.sheet)}!`
	const start = formatPart(ref.start)
	return ref.end ? `${prefix}${start}:${formatPart(ref.end)}` : `${prefix}${start}`
}

/** One part written back: `$A$1`, `A`, `$2`. */
function formatPart(part: ReferencePart): string {
	const col = part.col === undefined ? '' : `${part.absCol ? '$' : ''}${columnName(part.col)}`
	const row = part.row === undefined ? '' : `${part.absRow ? '$' : ''}${part.row + 1}`
	return col + row
}
