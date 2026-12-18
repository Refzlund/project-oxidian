import { describe, expect, test } from 'bun:test'
import { addDays } from '@oxidian/calendar'
import { anchorOf, dominantMonth, indexOfDay, scrollTopOf, visibleWeeks, weekDay, weekNumberOf, weekStartOf } from './month-window'

describe('weeks of the month scroll', () => {
	test('a week starts on Monday or Sunday as chosen', () => {
		// 2026-12-11 is a Friday.
		expect(weekStartOf('2026-12-11', 1)).toBe('2026-12-07')
		expect(weekStartOf('2026-12-11', 7)).toBe('2026-12-06')
		expect(weekStartOf('2026-12-07', 1)).toBe('2026-12-07')
		expect(weekStartOf('2026-12-06', 7)).toBe('2026-12-06')
	})

	test('week 0 holds the 1st of the current month, so that month shows first', () => {
		// 2026-12-01 is a Tuesday.
		expect(anchorOf('2026-12-11', 1)).toBe('2026-11-30')
		expect(anchorOf('2026-12-31', 7)).toBe('2026-11-29')
	})

	test('index and day round-trip, also before week 0 and across a year', () => {
		const anchor = anchorOf('2026-12-11', 1)
		for (const index of [-60, -1, 0, 1, 5, 53]) {
			const first = weekDay(anchor, index)
			expect(indexOfDay(anchor, first)).toBe(index)
			expect(indexOfDay(anchor, addDays(first, 6))).toBe(index)
		}
		expect(indexOfDay(anchor, '2026-11-29')).toBe(-1)
		expect(indexOfDay(anchor, '2027-01-04')).toBe(5)
	})

	test('only the rows on screen plus the overscan are rendered, clamped to the list', () => {
		// 520 weeks either side; 80 px rows; 400 px viewport; 2 rows overscan.
		const top = scrollTopOf(0, 80, -520)
		expect(top).toBe(520 * 80)
		expect(visibleWeeks(top, 400, 80, 2, -520, 520)).toEqual({ first: -2, last: 6 })
		expect(visibleWeeks(top + 40, 400, 80, 2, -520, 520)).toEqual({ first: -2, last: 7 })
		expect(visibleWeeks(0, 400, 80, 2, -520, 520)).toEqual({ first: -520, last: -514 })
		expect(visibleWeeks(1_000_000, 400, 80, 2, -520, 520).last).toBe(520)
		expect(visibleWeeks(-50, 400, 80, 0, -520, 520).first).toBe(-520)
	})

	test('the pinned month is the one with most days on screen', () => {
		const anchor = anchorOf('2026-12-11', 1)
		// Weeks 0–4 from 2026-11-30: 1 day of November, 34 of December.
		expect(dominantMonth(anchor, 0, 5)).toEqual({ y: 2026, m: 12 })
		// Week 5 starts 2027-01-04: all January.
		expect(dominantMonth(anchor, 5, 3)).toEqual({ y: 2027, m: 1 })
		// One week split 2 Nov / 5 Dec days would pick December.
		expect(dominantMonth(anchor, -1, 1)).toEqual({ y: 2026, m: 11 })
	})
})

describe('the week number beside a month row (ISO, as the desktop draws it)', () => {
	test('a Monday row shows its ISO week, across a year end where the week belongs to the next year', () => {
		expect(weekNumberOf('2026-12-14')).toBe(51)
		// 2026-12-28 to 2027-01-03: the week holding 31 December 2026, which has a Thursday in 2026 → week 53.
		expect(weekNumberOf('2026-12-28')).toBe(53)
		// 2027-01-04 is week 1 of 2027.
		expect(weekNumberOf('2027-01-04')).toBe(1)
	})

	test('a Sunday row shows the week its Monday-to-Friday days belong to, not the Sunday’s own', () => {
		// Sunday 2026-12-13 belongs to ISO week 50; its row's weekdays (14–18 December) are week 51.
		expect(weekNumberOf('2026-12-13')).toBe(51)
		expect(weekNumberOf(weekStartOf('2026-12-16', 7))).toBe(weekNumberOf(weekStartOf('2026-12-16', 1)))
	})
})
