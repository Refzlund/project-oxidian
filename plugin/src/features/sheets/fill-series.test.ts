import { describe, expect, test } from 'bun:test'
import { geometric, seriesOf, straightLine, type FillMode } from './fill-series'
import type { ListOptions } from './fill-lists'

/** The next `count` inputs a line of typed inputs continues to in a mode, or null when it is copied. */
function next(inputs: string[], mode: FillMode = 'series', count = 3, options: ListOptions = {}): string[] | null {
	const series = seriesOf(
		inputs.map((input) => ({ sheet: 's1', cell: 'A1', input })),
		mode,
		options
	)
	return series && Array.from({ length: count }, (_, i) => series(inputs.length + i))
}

describe('the guess (the fill handle’s default)', () => {
	test('one number is copied; two follow their line; percent and currency keep their look', () => {
		expect(next(['5'])).toBeNull()
		expect(next(['1', '3'])).toEqual(['5', '7', '9'])
		expect(next(['10%', '20%'], 'series', 1)).toEqual(['30%'])
		expect(next(['$5', '$7'], 'series', 1)).toEqual(['$9'])
	})

	test('a bare `1.` is an ordinal and counts on; `1` and `1.5` stay numbers', () => {
		expect(next(['1.'])).toEqual(['2.', '3.', '4.'])
		expect(next(['1.', '2.'], 'series', 1)).toEqual(['3.'])
		expect(next(['1'])).toBeNull()
		expect(next(['1.5'])).toBeNull()
		expect(next(['1.', '2'], 'series', 1)).toEqual(['3'])
	})

	test('dates by what they show; times by their line', () => {
		expect(next(['2026-01-31', '2026-02-28'], 'series', 2)).toEqual(['2026-03-31', '2026-04-30'])
		expect(next(['2026-01-31'], 'series', 1)).toEqual(['2026-02-01'])
		expect(next(['2026-01-15 09:30', '2026-02-15 09:30'], 'series', 1)).toEqual(['2026-03-15 09:30'])
		expect(next(['9:00', '9:30'], 'series', 1)).toEqual(['10:00'])
	})

	test('text: lists and names, then quarters, ordinals, text ending in a number', () => {
		expect(next(['Mon'], 'series', 1)).toEqual(['Tue'])
		expect(next(['Q4 2026'], 'series', 1)).toEqual(['Q1 2027'])
		expect(next(['2nd'], 'series', 1)).toEqual(['3rd'])
		expect(next(['Item 9'], 'series', 1)).toEqual(['Item 10'])
		expect(next(['Low'], 'series', 1, { lists: [['Low', 'High']] })).toEqual(['High'])
		expect(next(['hello'])).toBeNull()
	})

	test('empty cells and formulas copy the line', () => {
		expect(seriesOf([{ sheet: 's1', cell: 'A1', input: 'Jan' }, undefined])).toBeNull()
		expect(next(['=A1'])).toBeNull()
	})

	test('a series reads inside emphasis', () => {
		expect(next(['**Q1**'], 'series', 1)).toEqual(['Q2'])
		expect(next(['*jan.*'], 'series', 1)).toEqual(['feb.'])
	})
})

describe('explicit modes', () => {
	test('days, weekdays, months, years on dates', () => {
		// 2026-12-11 is a Friday.
		expect(next(['2026-12-11'], 'days', 2)).toEqual(['2026-12-12', '2026-12-13'])
		expect(next(['2026-12-11'], 'weekdays', 2)).toEqual(['2026-12-14', '2026-12-15'])
		expect(next(['2026-01-31'], 'months', 2)).toEqual(['2026-02-28', '2026-03-31'])
		expect(next(['2024-02-29'], 'years', 1)).toEqual(['2025-02-28'])
		expect(next(['2026-12-11 08:00'], 'weekdays', 1)).toEqual(['2026-12-14 08:00'])
	})

	test('a date mode on a line of no dates falls back to the guess', () => {
		expect(next(['Q1'], 'months', 1)).toEqual(['Q2'])
		expect(next(['5'], 'weekdays')).toBeNull()
		expect(next(['1', '2'], 'days', 1)).toEqual(['3'])
	})

	test('linear: one number steps by 1; dates by days', () => {
		expect(next(['5'], 'linear')).toEqual(['6', '7', '8'])
		expect(next(['1', '2', '4'], 'linear', 1)).toEqual(['5.33333333333'])
		expect(next(['2026-01-15', '2026-02-15'], 'linear', 1)).toEqual(['2026-03-18'])
		expect(next(['2026-01-15'], 'linear', 1)).toEqual(['2026-01-16'])
		expect(next(['1.'], 'linear', 1)).toEqual(['2.'])
		expect(next(['Jan'], 'linear', 1)).toEqual(['Feb'])
	})

	test('growth: 2, 4, 8 → 16; percent stays percent; up runs backwards', () => {
		expect(next(['2', '4', '8'], 'growth', 2)).toEqual(['16', '32'])
		expect(next(['1', '-2'], 'growth', 2)).toEqual(['4', '-8'])
		expect(next(['10%', '20%'], 'growth', 1)).toEqual(['40%'])
		const series = seriesOf(['2', '4'].map((input) => ({ sheet: 's1', cell: 'A1', input })), 'growth')!
		expect(series(-1)).toBe('1')
	})

	test('growth that isn’t: one number is copied; a zero or a change of sign falls back to the line', () => {
		expect(next(['2'], 'growth')).toBeNull()
		expect(next(['0', '2'], 'growth', 1)).toEqual(['4'])
		expect(next(['2026-01-01', '2026-01-02'], 'growth', 1)).toEqual(['2026-01-03'])
	})
})

describe('the curves', () => {
	test('a straight line: least squares, or a single value’s step', () => {
		expect(straightLine([1, 2, 4], null)(3)).toBeCloseTo(16 / 3)
		expect(straightLine([7], 2)(3)).toBe(13)
		expect(straightLine([7], null)(3)).toBe(7)
	})

	test('a geometric curve: exact ratios, else the fit of the logarithm', () => {
		expect(geometric([3, 6, 12])!(3)).toBe(24)
		expect(geometric([-1, -10, -100])!(3)).toBeCloseTo(-1000)
		expect(geometric([1, 2, 5])!(3)).toBeGreaterThan(5)
		expect(geometric([1, -2, 5])).toBeNull()
		expect(geometric([5])).toBeNull()
	})
})
