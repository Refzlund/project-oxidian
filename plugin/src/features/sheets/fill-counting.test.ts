import { describe, expect, test } from 'bun:test'
import { countingText, integerStep, isDotOrdinal, ordinalSeries, ordinalSuffix, quarterSeries, unwrapCycle } from './fill-counting'
import type { Series } from './fill-series'

/** The next `count` values of a series after its sources, or null when there is none. */
function next(series: Series | null, sources: number, count = 4): string[] | null {
	return series && Array.from({ length: count }, (_, i) => series(sources + i))
}

describe('steps', () => {
	test('an even whole step, 1 for one value, none for uneven, fractional or zero steps', () => {
		expect(integerStep([5])).toBe(1)
		expect(integerStep([1, 3, 5])).toBe(2)
		expect(integerStep([5, 3])).toBe(-2)
		expect(integerStep([1, 3, 4])).toBeNull()
		expect(integerStep([1, 1.5])).toBeNull()
		expect(integerStep([2, 2])).toBeNull()
	})

	test('a cycle unwraps forward, so wrapping reads as going on', () => {
		expect(unwrapCycle([10, 0], 12)).toEqual([10, 12])
		expect(unwrapCycle([2, 0], 4)).toEqual([2, 4])
		expect(unwrapCycle([3, 3], 4)).toEqual([3, 3])
	})
})

describe('quarters wrap at 4', () => {
	test('Q1, Qtr 1, Quarter 1, any case, wrap', () => {
		expect(next(quarterSeries(['Q3']), 1)).toEqual(['Q4', 'Q1', 'Q2', 'Q3'])
		expect(next(quarterSeries(['Qtr 3']), 1, 2)).toEqual(['Qtr 4', 'Qtr 1'])
		expect(next(quarterSeries(['Qtr. 4']), 1, 1)).toEqual(['Qtr. 1'])
		expect(next(quarterSeries(['Quarter 4']), 1, 1)).toEqual(['Quarter 1'])
		expect(next(quarterSeries(['q4']), 1, 1)).toEqual(['q1'])
		expect(next(quarterSeries(['Kvartal 4']), 1, 1)).toEqual(['Kvartal 1'])
	})

	test('Q1 alone wraps; Q1 2026 runs into the next year', () => {
		expect(next(quarterSeries(['Q4']), 1, 1)).toEqual(['Q1'])
		expect(next(quarterSeries(['Q4 2026']), 1, 2)).toEqual(['Q1 2027', 'Q2 2027'])
		expect(next(quarterSeries(['Q4-2026']), 1, 1)).toEqual(['Q1-2027'])
		expect(next(quarterSeries(['2026 Q4']), 1, 1)).toEqual(['2027 Q1'])
		expect(next(quarterSeries(['2026-Q4']), 1, 1)).toEqual(['2027-Q1'])
	})

	test('two quarters set the step, through the wrap', () => {
		expect(next(quarterSeries(['Q1', 'Q3']), 2, 2)).toEqual(['Q1', 'Q3'])
		expect(next(quarterSeries(['Q3', 'Q1']), 2, 2)).toEqual(['Q3', 'Q1'])
		expect(next(quarterSeries(['Q4 2026', 'Q2 2027']), 2, 2)).toEqual(['Q4 2027', 'Q2 2028'])
		// Q3 then Q4 then Q1 is +1 each time.
		expect(next(quarterSeries(['Q3', 'Q4', 'Q1']), 3, 1)).toEqual(['Q2'])
	})

	test('backwards past Q1 wraps to Q4 of the year before', () => {
		const series = quarterSeries(['Q1 2026'])!
		expect(series(-1)).toBe('Q4 2025')
		expect(quarterSeries(['Q1'])!(-1)).toBe('Q4')
	})

	test('no quarter: Q5, Q0, mixed words, some with a year and some without, both years, the same quarter twice', () => {
		expect(quarterSeries(['Q5'])).toBeNull()
		expect(quarterSeries(['Q0'])).toBeNull()
		expect(quarterSeries(['Q1', 'Quarter 2'])).toBeNull()
		expect(quarterSeries(['Q1 2026', 'Q2'])).toBeNull()
		expect(quarterSeries(['2026 Q1 2027'])).toBeNull()
		expect(quarterSeries(['Q1', 'Q1'])).toBeNull()
		expect(quarterSeries(['Q1', 'Q2', 'Q4'])).toBeNull()
		expect(quarterSeries(['FAQ1'])).toBeNull()
	})

	test('each new cell is written the way the source it repeats was', () => {
		expect(next(quarterSeries(['Q1', 'q2']), 2, 2)).toEqual(['Q3', 'q4'])
	})
})

describe('ordinals', () => {
	test('English suffixes, 11th to 13th, 21st, 111th', () => {
		expect(next(ordinalSeries(['1st']), 1, 4)).toEqual(['2nd', '3rd', '4th', '5th'])
		expect(next(ordinalSeries(['10th']), 1, 4)).toEqual(['11th', '12th', '13th', '14th'])
		expect(next(ordinalSeries(['20th']), 1, 4)).toEqual(['21st', '22nd', '23rd', '24th'])
		expect(next(ordinalSeries(['110th']), 1, 4)).toEqual(['111th', '112th', '113th', '114th'])
		expect(ordinalSuffix(101)).toBe('st')
		expect(ordinalSuffix(0)).toBe('th')
	})

	test('text round the ordinal stays; capital suffixes stay capital', () => {
		expect(next(ordinalSeries(['1st Period']), 1, 2)).toEqual(['2nd Period', '3rd Period'])
		expect(next(ordinalSeries(['Round 1st']), 1, 1)).toEqual(['Round 2nd'])
		expect(next(ordinalSeries(['1ST']), 1, 2)).toEqual(['2ND', '3RD'])
	})

	test('two ordinals set the step', () => {
		expect(next(ordinalSeries(['1st', '3rd']), 2, 2)).toEqual(['5th', '7th'])
		expect(ordinalSeries(['1st', '1st'])).toBeNull()
		expect(ordinalSeries(['1st', '2nd', '4th'])).toBeNull()
	})

	test('dotted ordinals: `1.` and `1. Runde`', () => {
		expect(next(ordinalSeries(['1.']), 1, 3)).toEqual(['2.', '3.', '4.'])
		expect(next(ordinalSeries(['1.', '3.']), 2, 2)).toEqual(['5.', '7.'])
		expect(next(ordinalSeries(['1. Runde']), 1, 2)).toEqual(['2. Runde', '3. Runde'])
		expect(next(ordinalSeries(['2. Quartal']), 1, 1)).toEqual(['3. Quartal'])
	})

	test('what a dotted ordinal is not: a decimal, a leading zero, a sign, a date, a number after it', () => {
		for (const text of ['1.5', '1.000', '01.', '-1.', '+1.', '1.2.', '1. 5', '1..']) expect(isDotOrdinal(text)).toBe(false)
		expect(isDotOrdinal('12.')).toBe(true)
		expect(ordinalSeries(['1. Runde 2'])).toBeNull()
		expect(ordinalSeries(['1.5'])).toBeNull()
	})

	test('an ordinal must be the only number, and the shape must match in every cell', () => {
		expect(ordinalSeries(['1st Quarter 2026'])).toBeNull()
		expect(ordinalSeries(['1st', '2.'])).toBeNull()
		expect(ordinalSeries(['1st Period', '2nd Round'])).toBeNull()
		expect(ordinalSeries(['first'])).toBeNull()
		expect(ordinalSeries(['1stly'])).toBeNull()
		expect(ordinalSeries(['v1.2nd'])).toBeNull()
	})
})

describe('text ending in a number (unchanged)', () => {
	test('counts on, keeping leading zeros; a bare number is no text', () => {
		expect(next(countingText(['Item 09']), 1, 2)).toEqual(['Item 10', 'Item 11'])
		expect(countingText(['12'])).toBeNull()
		expect(countingText(['A1', 'B2'])).toBeNull()
	})
})
