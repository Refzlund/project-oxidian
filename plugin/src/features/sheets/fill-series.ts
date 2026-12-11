/*
	──────────────────────────────
	    What a line of cells fills
	──────────────────────────────
	Decides the series one line of source cells continues (a column filled down, a row filled across), for
	the fill handle's guess or for a mode the user picks from the Fill options menu. `fill.ts` lays the
	lines out on the grid; this file only answers "what goes k steps along".

	The guess, first rule that fits:
	1. Ordinals written `1.` count on (`2.`), though the sheet reads them as numbers (see `fill-counting.ts`).
	2. Dates go on by what they show (`fill-dates.ts`): a day for one date, months or years when they are a
	   whole number of those apart, else their straight line by day.
	3. Two or more times, or two or more numbers, follow their straight line (least squares).
	4. Any other number (a lone `5`, `$5`, `9:00`) is copied.
	5. Text: the user's lists and month and day names (`fill-lists.ts`), then quarters, ordinals, and text
	   ending in a number (`fill-counting.ts`). Anything else is copied.

	→ KEY: an explicit mode that doesn't fit a line (Months on a column of text, Growth over a zero) falls
	  back to the guess for that line, so a mixed fill never loses the series its other columns show.
	→ NOTE: a series is written as typed input (`3`, `2026-12-12`, `Q3`), so the new cells read like
	  ones typed by hand, and their implied number format (a percent, a date) carries on.
*/

import { countingText, isDotOrdinal, ordinalSeries, quarterSeries } from './fill-counting'
import { dateSeries, writeDate, writeTime, type DateUnit } from './fill-dates'
import { listSeries, type ListOptions } from './fill-lists'
import { readLiteral, splitInput, unwrapEmphasis } from './engine/input'
import type { CellData } from './model'

/** A line's series: the input for any index along it (0 to length − 1 being the source itself, read inside its emphasis). */
export type Series = (k: number) => string

/**
 * How a fill writes its cells, the Fill options menu's choices:
 * - `series`: the guess (see this file's header); the fill handle's default
 * - `copy`: the source repeated, formulas shifted (Ctrl/Cmd+D and Ctrl/Cmd+R)
 * - `formatsOnly`: only the source's look (style, number format, emphasis), round the target's own content
 * - `withoutFormats`: the guessed series, in the target's own look
 * - `days` / `weekdays` / `months` / `years`: dates stepped by that unit (weekdays skip Saturday and Sunday)
 * - `linear`: numbers and dates along their straight line; one number steps by 1
 * - `growth`: numbers along their geometric curve (2, 4, 8 → 16)
 */
export type FillMode = 'series' | 'copy' | 'formatsOnly' | 'withoutFormats' | 'days' | 'weekdays' | 'months' | 'years' | 'linear' | 'growth'

/** The date unit behind each date mode. */
const dateUnits: Partial<Record<FillMode, DateUnit>> = { days: 'day', weekdays: 'weekday', months: 'month', years: 'year' }

/** One source cell read for a series: what it holds inside any emphasis, and as a value. */
interface Seed {
	/** The input inside its emphasis (`**Q1**` → `Q1`). */
	text: string
	value: unknown
	kind: string | undefined
}

/**
 * The series a line of source cells continues in a mode, or null when the line is copied (any cell empty
 * or a formula or template, or nothing to continue). `copy`, `formatsOnly` and `withoutFormats` read as
 * the guess here; laying out their looks is `fill.ts`'s.
 */
export function seriesOf(cells: readonly (CellData | undefined)[], mode: FillMode = 'series', options: ListOptions = {}): Series | null {
	const typed = cells.map((cell) => cell?.input)
	if (typed.some((input) => !input || splitInput(input).kind !== 'literal')) return null
	const seeds = typed.map((input) => readSeed(input!))
	const guess = () => guessedSeries(seeds, options)

	const unit = dateUnits[mode]
	if (unit) return allDates(seeds) ? datesBy(seeds, unit) : guess()
	if (mode === 'linear') {
		if (allDates(seeds)) return datesBy(seeds, 'day')
		if (allPlainNumbers(seeds) && !seeds.every((seed) => isDotOrdinal(seed.text))) return numbersAlong(seeds, straightLine(values(seeds), 1))
		return guess()
	}
	if (mode === 'growth') {
		const curve = allPlainNumbers(seeds) ? geometric(values(seeds)) : null
		return curve ? numbersAlong(seeds, curve) : guess()
	}
	return guess()
}

/** A source input read inside its emphasis. */
function readSeed(input: string): Seed {
	const { start, end } = unwrapEmphasis(input)
	const literal = readLiteral(input)
	return { text: input.slice(start, end), value: literal.value, kind: literal.format?.kind }
}

/** The fill handle's guess (see this file's header). */
function guessedSeries(seeds: readonly Seed[], options: ListOptions): Series | null {
	if (seeds.every((seed) => isDotOrdinal(seed.text))) return ordinalSeries(seeds.map((seed) => seed.text))
	if (allDates(seeds)) {
		const datetime = seeds.some((seed) => seed.kind === 'datetime')
		const along = dateSeries(values(seeds), null)
		return (k) => writeDate(clean(along(k)), datetime)
	}
	if (seeds.length > 1 && seeds.every((seed) => typeof seed.value === 'number' && seed.kind === 'time')) {
		const along = straightLine(values(seeds), null)
		return (k) => writeTime(clean(along(k)))
	}
	if (seeds.length > 1 && allPlainNumbers(seeds)) return numbersAlong(seeds, straightLine(values(seeds), null))
	// Numbers (`1.5`, `-3`, `$5`, `9:00`) on their own are copied; only text counts on.
	if (seeds.some((seed) => typeof seed.value === 'number')) return null
	const texts = seeds.map((seed) => seed.text)
	return listSeries(texts, options) ?? quarterSeries(texts) ?? ordinalSeries(texts) ?? countingText(texts)
}

/** Dates stepped by a unit, written as typed dates (with their time when any source had one). */
function datesBy(seeds: readonly Seed[], unit: DateUnit): Series {
	const datetime = seeds.some((seed) => seed.kind === 'datetime')
	const along = dateSeries(values(seeds), unit)
	return (k) => writeDate(clean(along(k)), datetime)
}

/** Every seed a date or a date with a time. */
function allDates(seeds: readonly Seed[]): boolean {
	return seeds.every((seed) => typeof seed.value === 'number' && (seed.kind === 'date' || seed.kind === 'datetime'))
}

/** Every seed a number that isn't a date, a time of day or forced text (percents, currency and durations count, as before). */
function allPlainNumbers(seeds: readonly Seed[]): boolean {
	return seeds.every((seed) => typeof seed.value === 'number' && !['date', 'datetime', 'time', 'text'].includes(seed.kind ?? ''))
}

/** The seeds' values, which the caller has checked are numbers. */
function values(seeds: readonly Seed[]): number[] {
	return seeds.map((seed) => seed.value as number)
}

/** Numbers along a curve, written the way the first one was typed. */
function numbersAlong(seeds: readonly Seed[], along: (k: number) => number): Series {
	const write = numberWriter(seeds[0].text, seeds[0].kind)
	return (k) => write(clean(along(k)))
}

/**
 * The best straight line through some values (least squares), or, with a `single` step, that step on from
 * a lone value.
 * @param single - the step for one value on its own; null keeps it where it is
 */
export function straightLine(values: readonly number[], single: number | null): (k: number) => number {
	const n = values.length
	if (n === 1) return (k) => values[0] + (single ?? 0) * k
	const meanK = (n - 1) / 2
	const meanV = values.reduce((a, b) => a + b, 0) / n
	let num = 0
	let den = 0
	values.forEach((v, k) => {
		num += (k - meanK) * (v - meanV)
		den += (k - meanK) ** 2
	})
	const slope = den === 0 ? 0 : num / den
	return (k) => meanV + slope * (k - meanK)
}

/**
 * The geometric curve through some values, as Excel's Growth trend: an exact ratio when there is one
 * (2, 4, 8 → 16; 1, −2 → 4), else the least-squares fit of their logarithm (GROWTH). Null for one value
 * (no ratio to go on), or when a zero or a change of sign leaves no curve through them.
 */
export function geometric(values: readonly number[]): ((k: number) => number) | null {
	if (values.length < 2 || values.some((v) => v === 0)) return null
	const ratio = values[1] / values[0]
	if (values.every((v, k) => Math.abs(v - values[0] * ratio ** k) <= 1e-9 * Math.abs(v))) return (k) => values[0] * ratio ** k
	const sign = Math.sign(values[0])
	if (values.some((v) => Math.sign(v) !== sign)) return null
	const logs = straightLine(
		values.map((v) => Math.log(Math.abs(v))),
		null
	)
	return (k) => sign * Math.exp(logs(k))
}

/** How to write a number of a numeric series, following how the first one was typed (`12%`, `$5`, `1,200`). */
export function numberWriter(first: string, kind: string | undefined): (value: number) => string {
	if (kind === 'percent') return (value) => `${clean(value * 100)}%`
	const symbol = /^[-+]?([$€£])/.exec(first.trim())?.[1]
	if (kind === 'currency' && symbol) return (value) => (value < 0 ? `-${symbol}${clean(-value)}` : `${symbol}${clean(value)}`)
	return (value) => String(clean(value))
}

/** A number without binary noise (`0.1 * 3` is 0.3). */
export function clean(value: number): number {
	return Number(value.toPrecision(12))
}
