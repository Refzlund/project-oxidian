/*
	──────────────────────────────
	    Sum of the selection
	──────────────────────────────
	What Sheets shows at the bottom right for a selection, here at the right end of the tabs: the sum,
	average and count of the numbers selected. Pure.
*/

import { chartNumber } from '../math/coerce'
import { formatCellValue } from './number-format'
import type { CellValue, NumberFormat } from './model'

/** Figures about the numbers in a selection. */
export interface SelectionStats {
	sum: number
	/** The mean of the numbers (0 when there are none). */
	average: number
	/** How many numbers there are. */
	count: number
}

/**
 * The sum, average and count of the numbers among some values (text, booleans, errors and blanks don't count;
 * a rich value counts as the number it stands for, if any: `math/coerce.ts` `chartNumber`).
 */
export function selectionStats(values: Iterable<CellValue>): SelectionStats {
	let sum = 0
	let count = 0
	for (const value of values) {
		const number = chartNumber(value)
		if (number === null) continue
		sum += number
		count++
	}
	return { sum, average: count ? sum / count : 0, count }
}

/**
 * The text for a selection's sum: `Sum: 12  Average: 4  Count: 3`, with the sum and average in the
 * format of the first number (a currency sum reads as currency). Null with fewer than two numbers, as
 * Sheets shows nothing then.
 */
export function statusText(stats: SelectionStats, format: NumberFormat | undefined, locale?: string): string | null {
	if (stats.count < 2) return null
	const shown = (n: number) => formatCellValue(Number(n.toPrecision(15)), format, locale)
	return `Sum: ${shown(stats.sum)}   Average: ${shown(stats.average)}   Count: ${stats.count}`
}

/*
	──────────────────────────────
	         Column stats
	──────────────────────────────
	Sheets' "Data → Column stats" for one column: how many cells hold something, how many are blank,
	how many different values there are, the sum, average, minimum and maximum of its numbers, and its
	most common values. One pass, so 100,000 rows take milliseconds.
*/

/** One of a column's most common values. */
export interface CommonValue {
	/** What the cells show. */
	text: string
	/** How many cells show it. */
	count: number
}

/** Figures about one column (see the section note). */
export interface ColumnStats {
	/** Cells holding something. */
	count: number
	blanks: number
	/** Different values among the cells holding something, by what they show (case counts: `a` and `A` are two). */
	unique: number
	/** How many of the cells hold numbers; the figures below are over those. */
	numbers: number
	sum: number
	/** The mean of the numbers; null when there are none, as are `min` and `max`. */
	average: number | null
	min: number | null
	max: number | null
	/** The most common values, most first; equally common ones in the order they first appear. */
	top: CommonValue[]
}

/** One cell of a column: its value and what it shows. */
export interface ColumnCell {
	value: CellValue
	shown: string
}

/**
 * The figures for a column's cells (see the section note). A blank is a cell with no value or an empty
 * text; a number counts toward the sum only when finite.
 *
 * @param topCount - How many of the most common values to give.
 */
export function columnStats(cells: Iterable<ColumnCell>, topCount = 5): ColumnStats {
	let count = 0
	let blanks = 0
	let numbers = 0
	let sum = 0
	let min = Number.POSITIVE_INFINITY
	let max = Number.NEGATIVE_INFINITY
	// (A Map keeps first-seen order, which breaks ties among the most common.)
	const tally = new Map<string, number>()
	for (const { value, shown } of cells) {
		if (value === null || value === '') {
			blanks++
			continue
		}
		count++
		tally.set(shown, (tally.get(shown) ?? 0) + 1)
		const number = chartNumber(value)
		if (number === null) continue
		numbers++
		sum += number
		if (number < min) min = number
		if (number > max) max = number
	}
	// Kept sorted and at most `topCount` long, so a column of 100,000 different values isn't sorted whole.
	const top: CommonValue[] = []
	for (const [text, n] of tally) {
		if (top.length >= topCount && (topCount <= 0 || n <= top[topCount - 1].count)) continue
		// (Strictly more, so an equal count stays after the one seen first.)
		const at = top.findIndex((other) => n > other.count)
		top.splice(at === -1 ? top.length : at, 0, { text, count: n })
		if (top.length > topCount) top.pop()
	}
	return {
		count,
		blanks,
		unique: tally.size,
		numbers,
		sum,
		average: numbers ? sum / numbers : null,
		min: numbers ? min : null,
		max: numbers ? max : null,
		top
	}
}
