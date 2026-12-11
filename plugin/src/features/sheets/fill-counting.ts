/*
	──────────────────────────────
	      Text that counts on
	──────────────────────────────
	Fill series for text with a number in it: quarters that wrap at 4 (`Q4 2026` → `Q1 2027`), ordinals
	(`1st` → `2nd`, `1.` → `2.`), and text ending in a number (`Item 9` → `Item 10`). Every source cell of a
	line must be the same kind, written the same way round its number, or the line is copied instead.

	→ KEY: `1.` alone is an ordinal (Danish and German write `1.`, `2.` for first, second), never a decimal:
	  a decimal has digits after its point, so `1.5`, `1.000`, `01.` and `-1.` don't count here. The sheet
	  reads `1.` as the number 1, so the value a cell holds is the same either way; what changes is that a
	  single `1.` counts on (`2.`) instead of being copied, and two of them keep their dots (`3.`, not `3`).
	→ NOTE: an ordinal or a quarter only counts when it is the one number in the text, so `1st Quarter 2026`
	  is left to the year at its end (`1st Quarter 2027`), as text ending in a number always has been.
*/

import type { Series } from './fill-series'

/**
 * The step of whole numbers forming an exact, non-zero progression; 1 for one number on its own; null when
 * the steps differ, aren't whole, or are 0 (the same value over and over is copied).
 */
export function integerStep(values: readonly number[]): number | null {
	if (values.length === 1) return 1
	const step = values[1] - values[0]
	if (step === 0 || !Number.isInteger(step)) return null
	for (let i = 2; i < values.length; i++) if (values[i] - values[i - 1] !== step) return null
	return step
}

/**
 * Positions in a cycle of `size` (0 to size − 1) laid out as one forward run, each a whole number of places
 * past the one before, so wrapping reads as going on (Nov, Jan → 10, 12): steps are taken forward, mod size.
 */
export function unwrapCycle(positions: readonly number[], size: number): number[] {
	const run = [positions[0]]
	for (let i = 1; i < positions.length; i++) run.push(run[i - 1] + mod(positions[i] - positions[i - 1], size))
	return run
}

/** The remainder of a division, never negative (`mod(-1, 4)` is 3). */
export function mod(value: number, size: number): number {
	return ((value % size) + size) % size
}

/*
	──────────────────────────────
	           Quarters
	──────────────────────────────
*/

/** The quarter words read before a number 1–4, in the languages fills know names in. */
const quarterWords = 'q|qtr\\.?|quarter|kvartal|quartal|trimestre|kwartaal|neljännes'

/** `Q1`, `Qtr 2`, `Quarter 3`, `Kvartal 4`, with an optional year after (`Q1 2026`, `Q1-2026`) or before (`2026 Q1`). */
const quarterPattern = new RegExp(`^(?:(\\d{4})(\\s*[-/]\\s*|\\s+))?(${quarterWords})(\\s*)([1-4])(?:(\\s*[-/]\\s*|\\s+)(\\d{4}))?$`, 'i')

/** One cell's quarter: where it falls, and how to write any other quarter the same way. */
interface QuarterCell {
	/** Quarters counted from year 0 when a year is written (2026 Q1 is 8104), else 0–3. */
	position: number
	/** Whether a year is written, so the quarters run on through the years instead of wrapping. */
	dated: boolean
	/** The cell's word as typed (case and all), so `qtr` stays `qtr`. */
	word: string
	/** Any quarter written in this cell's way. */
	write: (position: number) => string
}

/** A quarter read from text, or null. */
function readQuarter(text: string): QuarterCell | null {
	const match = quarterPattern.exec(text)
	if (!match) return null
	const [, yearBefore, sepBefore, word, gap, quarter, sepAfter, yearAfter] = match
	if (yearBefore && yearAfter) return null
	const year = yearBefore ?? yearAfter
	const index = Number(quarter) - 1
	if (year === undefined) return { position: index, dated: false, word, write: (p) => `${word}${gap}${mod(p, 4) + 1}` }
	const write = (p: number) => {
		const label = `${word}${gap}${mod(p, 4) + 1}`
		const written = String(Math.floor(p / 4)).padStart(4, '0')
		return yearBefore ? `${written}${sepBefore}${label}` : `${label}${sepAfter}${written}`
	}
	return { position: Number(year) * 4 + index, dated: true, word, write }
}

/**
 * Quarters: wrap at 4 (`Q3`, `Q4`, `Q1`) or, with a year, run on into the next year (`Q4 2026` → `Q1 2027`).
 * Every cell must use the same word (case aside) and all or none a year. Each new cell is written the way
 * the source cell it repeats was. Null when the text isn't quarters.
 */
export function quarterSeries(texts: readonly string[]): Series | null {
	const cells: QuarterCell[] = []
	for (const text of texts) {
		const cell = readQuarter(text)
		if (!cell) return null
		cells.push(cell)
	}
	const { dated, word } = cells[0]
	if (cells.some((cell) => cell.dated !== dated || cell.word.toLowerCase() !== word.toLowerCase())) return null
	const run = dated ? cells.map((cell) => cell.position) : unwrapCycle(cells.map((cell) => cell.position), 4)
	const step = integerStep(run)
	if (step === null) return null
	return (k) => cells[mod(k, cells.length)].write(run[0] + step * k)
}

/*
	──────────────────────────────
	           Ordinals
	──────────────────────────────
*/

/** One English ordinal in a text (`1st`, `22ND`): its digits and suffix, not inside a longer number. */
const suffixOrdinalPattern = /(?<![\d.,])(\d+)(st|nd|rd|th)(?![\p{L}\d])/giu

/** A bare dotted ordinal: `1.` (no leading zero, no sign, nothing after the dot). */
const dotOrdinalPattern = /^([1-9]\d*)\.$/

/** A dotted ordinal leading text without other digits: `1. Runde`, `2. Quartal`. */
const leadingDotOrdinalPattern = /^([1-9]\d*)\.(\s+\D*[^\s\d])$/

/** One cell's ordinal: its number, and how to write any other number the same way. */
interface OrdinalCell {
	value: number
	/** The text round the number, which every cell of a series must share. */
	shape: string
	write: (value: number) => string
}

/** Whether text is a bare dotted ordinal (`1.`), which the sheet otherwise reads as a number. */
export function isDotOrdinal(text: string): boolean {
	return dotOrdinalPattern.test(text)
}

/** The English suffix for a number: 1st, 2nd, 3rd, 4th, 11th–13th, 21st, 111th. */
export function ordinalSuffix(value: number): string {
	const last2 = mod(value, 100)
	if (last2 >= 11 && last2 <= 13) return 'th'
	return ['th', 'st', 'nd', 'rd'][mod(value, 10)] ?? 'th'
}

/** An ordinal read from text (`1st`, `Week 2nd`, `1.`, `1. Runde`), or null. */
function readOrdinal(text: string): OrdinalCell | null {
	const dotted = dotOrdinalPattern.exec(text) ?? leadingDotOrdinalPattern.exec(text)
	if (dotted) {
		const rest = dotted[2] ?? ''
		return { value: Number(dotted[1]), shape: `.${rest}`, write: (n) => `${n}.${rest}` }
	}
	const found = [...text.matchAll(suffixOrdinalPattern)]
	// The ordinal must be the only number in the text, so a year or count beside it is left alone.
	if (found.length !== 1 || (text.match(/\d+/g)?.length ?? 0) !== 1) return null
	const [whole, digits, suffix] = found[0]
	const at = found[0].index!
	const before = text.slice(0, at)
	const after = text.slice(at + whole.length)
	const upper = suffix === suffix.toUpperCase()
	return {
		value: Number(digits),
		shape: `${before}#${after}`,
		write: (n) => `${before}${n}${upper ? ordinalSuffix(n).toUpperCase() : ordinalSuffix(n)}${after}`
	}
}

/**
 * Ordinals: `1st` → `2nd` → `3rd` (11th–13th included), `1.` → `2.`, `1. Runde` → `2. Runde`, the text
 * round the number the same in every cell. Null when the text isn't ordinals.
 */
export function ordinalSeries(texts: readonly string[]): Series | null {
	const cells: OrdinalCell[] = []
	for (const text of texts) {
		const cell = readOrdinal(text)
		if (!cell || cell.shape !== (cells[0] ?? cell).shape) return null
		cells.push(cell)
	}
	const step = integerStep(cells.map((cell) => cell.value))
	if (step === null) return null
	return (k) => cells[mod(k, cells.length)].write(cells[0].value + step * k)
}

/*
	──────────────────────────────
	   Text ending in a number
	──────────────────────────────
*/

/** Text ending in a number, the same text before it in every cell: counts on by the cells' step (1 for one cell). */
export function countingText(inputs: readonly string[]): Series | null {
	const parts = inputs.map((input) => /^(.*?)(\d+)$/s.exec(input))
	if (parts.some((p) => !p) || parts.some((p) => p![1] !== parts[0]![1])) return null
	const prefix = parts[0]![1]
	// A plain number is a number, not text (one number on its own is copied).
	if (!/\S/.test(prefix)) return null
	const numbers = parts.map((p) => Number(p![2]))
	const step = numbers.length === 1 ? 1 : (numbers[numbers.length - 1] - numbers[0]) / (numbers.length - 1)
	if (!Number.isInteger(step)) return null
	const width = parts[0]![2].startsWith('0') ? parts[0]![2].length : 0
	return (k) => {
		const n = numbers[0] + step * k
		return prefix + (n < 0 ? String(n) : String(n).padStart(width, '0'))
	}
}
