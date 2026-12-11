/*
	──────────────────────────────
	   Scales, ticks and labels
	──────────────────────────────
	The numbers behind an axis, and the size of the words around it. Text is measured WITHOUT a DOM
	(characters × font size × an average glyph width), so a layout is the same in a test, in a picture
	and on screen, and a chart can be laid out before it is mounted.

	→ NOTE: the estimate is deliberately a little wide (0.6 em per character, where the interface font
	  averages ~0.55), so labels thinned by it never touch on screen.
*/

import { extent } from 'd3-array'
import { scaleLinear, type ScaleLinear } from 'd3-scale'

/** The average width of one character, in ems. */
export const charWidth = 0.6

/**
 * The width a line of text will take, estimated from its length.
 * @param text - one line
 * @param fontSize - in px
 */
export function textWidth(text: string, fontSize: number): number {
	return [...text].length * fontSize * charWidth
}

/**
 * Shortens text with an ellipsis so it fits a width.
 * @param maxWidth - in px; text that already fits is returned unchanged
 * @returns the text, or as much of it as fits followed by `…` (at least one character and the ellipsis)
 */
export function truncateText(text: string, maxWidth: number, fontSize: number): string {
	if (textWidth(text, fontSize) <= maxWidth) return text
	const chars = [...text]
	const fits = Math.max(1, Math.floor(maxWidth / (fontSize * charWidth)) - 1)
	return chars.slice(0, fits).join('').trimEnd() + '…'
}

/**
 * Breaks text into lines that fit a width, at spaces (a word longer than a line is cut with `…`).
 * @param maxWidth - in px
 */
export function wrapText(text: string, maxWidth: number, fontSize: number): string[] {
	const lines: string[] = []
	let line = ''
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const next = line ? `${line} ${word}` : word
		if (textWidth(next, fontSize) <= maxWidth || !line) {
			line = next
			continue
		}
		lines.push(line)
		line = word
	}
	if (line) lines.push(line)
	return lines.map((l) => truncateText(l, maxWidth, fontSize))
}

/**
 * A number as plain text with thousands grouping (`12,345.6` in English, `12.345,6` in Danish).
 * @param digits - the most decimals to show; trailing zeros are dropped
 * @param locale - a BCP 47 tag; absent: the system's
 */
export function formatNumber(value: number, digits = 2, locale?: string): string {
	// `-0` would print as "-0".
	const shown = Object.is(value, -0) ? 0 : value
	return new Intl.NumberFormat(locale, { maximumFractionDigits: Math.max(0, Math.min(20, digits)), useGrouping: true }).format(shown)
}

/**
 * How many decimals tick labels need so neighbouring ticks don't print alike.
 * @param step - the distance between ticks
 * @example stepDigits(0.25) // 2
 */
export function stepDigits(step: number): number {
	if (!(step > 0) || !Number.isFinite(step)) return 0
	for (let digits = 0; digits < 12; digits++) {
		const scaled = step * 10 ** digits
		// (Relative tolerance: 0.1 × 10 is 1.0000000000000002 in floating point.)
		if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(1, scaled)) return digits
	}
	return 12
}

/**
 * The span a value axis covers before rounding to nice ticks.
 * @param values - every value the axis must show (gaps already removed)
 * @param includeZero - bars, columns and areas grow from zero, so zero must be on their axis
 * @returns a span that is never empty: a single value `v` gives `[0, v]` (or `[v - 1, v + 1]` for zero)
 */
export function valueDomain(values: number[], includeZero: boolean): [number, number] {
	let [low, high] = extent(values) as [number | undefined, number | undefined]
	if (low === undefined || high === undefined) return [0, 1]
	if (includeZero) {
		low = Math.min(low, 0)
		high = Math.max(high, 0)
	}
	if (low === high) {
		if (low === 0) return [-1, 1]
		return low > 0 ? [0, low] : [low, 0]
	}
	return [low, high]
}

/** A linear scale with its rounded ticks. */
export interface ValueScale {
	scale: ScaleLinear<number, number>
	ticks: number[]
	/** The decimals the tick labels need. */
	digits: number
}

/**
 * A linear scale over a domain, rounded outward to nice tick values.
 * @param domain - from `valueDomain`
 * @param range - pixel positions of the domain's low and high ends (high-to-low for a y axis)
 * @param count - roughly how many ticks fit
 */
export function valueScale(domain: [number, number], range: [number, number], count: number): ValueScale {
	const scale = scaleLinear().domain(domain).range(range).nice(Math.max(2, count))
	const ticks = scale.ticks(Math.max(2, count))
	const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1
	return { scale, ticks, digits: stepDigits(step) }
}

/**
 * How many ticks fit along an axis.
 * @param length - the axis' length in px
 * @param spacing - the least room each tick should have, in px
 */
export function tickCount(length: number, spacing: number): number {
	return Math.max(2, Math.floor(length / spacing))
}

/**
 * Which labels to keep along an axis so none overlap: every k-th, for the smallest k that leaves a gap
 * between each pair of neighbours. Thinning by a fixed step keeps the kept labels evenly spaced.
 * @param centres - each label's centre along the axis, in px, in order
 * @param sizes - each label's size along the axis (its width on an x axis, its height on a y axis)
 * @param gap - the least room between two labels, in px
 * @returns the indexes (into `centres`) to show
 * @example thinLabels([0, 10, 20, 30], [15, 15, 15, 15], 4) // [0, 2]
 */
export function thinLabels(centres: number[], sizes: number[], gap: number): number[] {
	const n = centres.length
	for (let step = 1; step <= n; step++) {
		let fits = true
		for (let i = 0; i + step < n && fits; i += step) {
			const room = Math.abs(centres[i + step] - centres[i])
			fits = room >= (sizes[i] + sizes[i + step]) / 2 + gap
		}
		if (fits) {
			const kept: number[] = []
			for (let i = 0; i < n; i += step) kept.push(i)
			return kept
		}
	}
	return n > 0 ? [0] : []
}
