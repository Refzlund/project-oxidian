import { describe, expect, test } from 'bun:test'
import { dateParts, dateSerial, weekdayIndex } from './engine/dates'
import { addMonths, addWorkdays, dateSeries, shiftDate, unitProgression, writeDate, type DateUnit } from './fill-dates'

/** A serial from `2026-01-31`. */
function serial(iso: string): number {
	const [year, month, day] = iso.split('-').map(Number)
	return dateSerial(year, month, day)
}

/** A serial as `2026-01-31`. */
const iso = (value: number) => writeDate(value, false)

/** The dates a series writes after its sources, `count` of them. */
function continued(dates: string[], unit: DateUnit | null, count = 4): string[] {
	const along = dateSeries(dates.map(serial), unit)
	return Array.from({ length: count }, (_, i) => iso(along(dates.length + i)))
}

describe('moving a date by months (EDATE / EOMONTH)', () => {
	test('the same day of the month, clamped to a shorter month', () => {
		expect(iso(addMonths(serial('2026-01-15'), 1))).toBe('2026-02-15')
		expect(iso(addMonths(serial('2026-01-31'), 1))).toBe('2026-02-28')
		expect(iso(addMonths(serial('2024-01-31'), 1))).toBe('2024-02-29')
		expect(iso(addMonths(serial('2026-03-31'), -1))).toBe('2026-02-28')
		expect(iso(addMonths(serial('2026-11-30'), 3))).toBe('2027-02-28')
		expect(iso(addMonths(serial('2026-01-10'), -13))).toBe('2024-12-10')
	})

	test('month-end mode lands on the last day', () => {
		expect(iso(addMonths(serial('2026-02-28'), 1, true))).toBe('2026-03-31')
		expect(iso(addMonths(serial('2026-02-28'), 1, false))).toBe('2026-03-28')
	})

	test('the time of day rides along', () => {
		expect(addMonths(serial('2026-01-31') + 0.25, 1) % 1).toBeCloseTo(0.25)
	})
})

describe('moving a date by working days (WORKDAY)', () => {
	const weekday = (value: number) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekdayIndex(value)]
	// 2026-12-11 is a Friday.
	const friday = serial('2026-12-11')

	test('Friday + 1 is Monday, Monday − 1 is Friday', () => {
		expect(iso(addWorkdays(friday, 1))).toBe('2026-12-14')
		expect(iso(addWorkdays(serial('2026-12-14'), -1))).toBe('2026-12-11')
	})

	test('a weekend start counts from the workday beyond it', () => {
		expect(iso(addWorkdays(serial('2026-12-12'), 1))).toBe('2026-12-14')
		expect(iso(addWorkdays(serial('2026-12-13'), 1))).toBe('2026-12-14')
		expect(iso(addWorkdays(serial('2026-12-12'), -1))).toBe('2026-12-11')
		expect(iso(addWorkdays(serial('2026-12-13'), -1))).toBe('2026-12-11')
	})

	test('every count from every weekday agrees with stepping one working day at a time', () => {
		for (let start = friday - 7; start < friday + 7; start++) {
			let walked = start
			for (let count = 1; count <= 23; count++) {
				do walked++
				while (weekdayIndex(walked) === 0 || weekdayIndex(walked) === 6)
				expect(addWorkdays(start, count)).toBe(walked)
				expect(['Sat', 'Sun']).not.toContain(weekday(addWorkdays(start, -count)))
			}
		}
	})

	test('zero working days is the date itself, weekend or not', () => {
		expect(addWorkdays(serial('2026-12-12'), 0)).toBe(serial('2026-12-12'))
	})
})

describe('a series of dates on its own (the guess)', () => {
	test('one date goes on a day at a time', () => {
		expect(continued(['2026-12-30'], null, 3)).toEqual(['2026-12-31', '2027-01-01', '2027-01-02'])
	})

	test('dates a month apart on the same day go on by months; a day apart, by days', () => {
		expect(continued(['2026-01-15', '2026-02-15'], null)).toEqual(['2026-03-15', '2026-04-15', '2026-05-15', '2026-06-15'])
		expect(continued(['2026-01-15', '2026-01-16'], null, 2)).toEqual(['2026-01-17', '2026-01-18'])
	})

	test('Jan 31 → Feb 28 → Mar 31: the clamp never sticks, as it counts from the first date', () => {
		expect(continued(['2026-01-31', '2026-03-31'], null, 3)).toEqual(['2026-05-31', '2026-07-31', '2026-09-30'])
		expect(continued(['2026-01-31', '2026-02-28'], null, 3)).toEqual(['2026-03-31', '2026-04-30', '2026-05-31'])
	})

	test('month-ends on different days stay month-ends; month-ends on the same day keep that day', () => {
		expect(continued(['2026-04-30', '2026-05-31'], null, 2)).toEqual(['2026-06-30', '2026-07-31'])
		expect(continued(['2026-04-30', '2026-06-30'], null, 2)).toEqual(['2026-08-30', '2026-10-30'])
	})

	test('neither the same day nor month-ends: a straight line by day, as before', () => {
		// Jan 30 and Feb 28 are 29 days apart; Jan 30 is no month-end.
		expect(continued(['2026-01-30', '2026-02-28'], null, 1)).toEqual(['2026-03-29'])
	})

	test('dates a year apart go on by years, through leap days', () => {
		expect(continued(['2026-03-01', '2027-03-01'], null, 2)).toEqual(['2028-03-01', '2029-03-01'])
		expect(continued(['2024-02-29', '2025-02-28'], null, 4)).toEqual(['2026-02-28', '2027-02-28', '2028-02-29', '2029-02-28'])
		expect(continued(['2024-02-29', '2028-02-29'], null, 1)).toEqual(['2032-02-29'])
	})

	test('uneven month steps, or the same date twice, are no month series', () => {
		expect(unitProgression(['2026-01-15', '2026-02-15', '2026-04-15'].map(serial), 'month')).toBeNull()
		expect(continued(['2026-01-15', '2026-01-15'], null, 1)).toEqual(['2026-01-15'])
	})

	test('differing times of day are no month series', () => {
		expect(unitProgression([serial('2026-01-15') + 0.5, serial('2026-02-15')], 'month')).toBeNull()
		expect(unitProgression([serial('2026-01-15') + 0.5, serial('2026-02-15') + 0.5], 'month')).toEqual({ step: 1, monthEnd: false })
	})

	test('filling up runs backwards by months too', () => {
		const along = dateSeries(['2026-03-31', '2026-04-30'].map(serial), null)
		expect(iso(along(-1))).toBe('2026-02-28')
		expect(iso(along(-2))).toBe('2026-01-31')
	})
})

describe('a series by a chosen unit (Fill options)', () => {
	test('weekdays skip Saturday and Sunday, from any start', () => {
		expect(continued(['2026-12-10'], 'weekday', 4)).toEqual(['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16'])
		expect(continued(['2026-12-12'], 'weekday', 2)).toEqual(['2026-12-14', '2026-12-15'])
	})

	test('weekdays two working days apart keep that step', () => {
		// Mon, Wed → Fri, Tue.
		expect(continued(['2026-12-07', '2026-12-09'], 'weekday', 2)).toEqual(['2026-12-11', '2026-12-15'])
	})

	test('months and years from one date: same day, clamped', () => {
		expect(continued(['2026-01-31'], 'month', 3)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30'])
		expect(continued(['2024-02-29'], 'year', 4)).toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'])
	})

	test('a unit series keeps the sources step in that unit, else goes on one unit from the last', () => {
		expect(continued(['2026-01-01', '2026-03-01'], 'month', 2)).toEqual(['2026-05-01', '2026-07-01'])
		expect(continued(['2026-01-01', '2026-01-02'], 'month', 2)).toEqual(['2026-02-02', '2026-03-02'])
		expect(continued(['2026-01-01', '2026-01-04'], 'day', 2)).toEqual(['2026-01-07', '2026-01-10'])
		expect(continued(['2026-01-01', '2026-01-02', '2026-01-04'], 'day', 2)).toEqual(['2026-01-05', '2026-01-06'])
	})

	test('years need whole twelves of months; days by months is no year step', () => {
		expect(unitProgression(['2026-01-01', '2026-07-01'].map(serial), 'year')).toBeNull()
		expect(unitProgression(['2026-01-01', '2028-01-01'].map(serial), 'year')).toEqual({ step: 2, monthEnd: false })
	})

	test('filling back from the first source by a unit', () => {
		const along = dateSeries(['2026-12-14', '2026-12-16'].map(serial), 'weekday')
		expect(iso(along(-1))).toBe('2026-12-10')
		const months = dateSeries([serial('2026-03-31')], 'month')
		expect(iso(months(-1))).toBe('2026-02-28')
	})

	test('shiftDate goes by each unit', () => {
		const start = serial('2026-12-11')
		expect(iso(shiftDate(start, 'day', 3))).toBe('2026-12-14')
		expect(iso(shiftDate(start, 'weekday', 3))).toBe('2026-12-16')
		expect(iso(shiftDate(start, 'month', 3))).toBe('2027-03-11')
		expect(iso(shiftDate(start, 'year', 3))).toBe('2029-12-11')
		expect(dateParts(shiftDate(start, 'year', -1)).year).toBe(2025)
	})
})

describe('weekdays shown by the examples', () => {
	const serial = (iso: string) => {
		const [year, month, day] = iso.split('-').map(Number)
		return dateSerial(year, month, day)
	}
	const written = (dates: string[], count: number) => {
		const along = dateSeries(dates.map(serial), null)
		return Array.from({ length: count }, (_, k) => writeDate(along(dates.length + k), false))
	}

	test('three or more weekdays whose day steps only a weekend explains go on by weekdays', () => {
		expect(written(['2026-12-10', '2026-12-11', '2026-12-14'], 2)).toEqual(['2026-12-15', '2026-12-16'])
		// (Two working days each: Fri 11, Tue 15, Thu 17 → Mon 21.)
		expect(written(['2026-12-11', '2026-12-15', '2026-12-17'], 1)).toEqual(['2026-12-21'])
	})

	test('two dates go on by their step in days, as in Excel and Sheets: Fri 11, Mon 14 → Thu 17, Sun 20', () => {
		expect(written(['2026-12-11', '2026-12-14'], 2)).toEqual(['2026-12-17', '2026-12-20'])
	})

	test('even day steps go on by days, though every date is a weekday', () => {
		expect(written(['2026-12-08', '2026-12-09', '2026-12-10'], 3)).toEqual(['2026-12-11', '2026-12-12', '2026-12-13'])
		expect(written(['2026-12-07', '2026-12-14', '2026-12-21'], 1)).toEqual(['2026-12-28'])
	})

	test('a weekend date among them: by days', () => {
		expect(written(['2026-12-12', '2026-12-14'], 1)).toEqual(['2026-12-16'])
	})
})
