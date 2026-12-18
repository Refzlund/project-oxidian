import { describe, expect, test } from 'bun:test'
import { filterStrings, filterWarning, startComparison } from './filter-warning'

describe('filter warning', () => {
	test('finds a comparison on Start anywhere in the filters', () => {
		const filters = { and: ['file.inFolder("Calendar")', { or: ['Start >= today()', 'Start.isEmpty()'] }] }
		expect(filterStrings(filters)).toHaveLength(3)
		expect(startComparison(filters)).toBe('Start >= today()')
		expect(startComparison('note.start > date("2026-01-01")')).toBe('note.start > date("2026-01-01")')
		expect(startComparison('note["Start"] < now()')).toBe('note["Start"] < now()')
	})

	test('ignores filters that cannot hide repetitions', () => {
		expect(startComparison({ and: ['Start.isEmpty() == false', 'file.inFolder("Calendar")'] })).toBe('Start.isEmpty() == false')
		expect(startComparison({ and: ['!Start.isEmpty()', 'file.inFolder("Calendar")'] })).toBeNull()
		expect(startComparison('file.ctime > today()')).toBeNull()
		expect(filterWarning({})).toBeNull()
	})

	test('mentions the limit', () => {
		expect(filterWarning({ limit: 50 })).toContain('limit of 50')
		expect(filterWarning({ baseFilters: 'Start >= today()', limit: 10 })).toContain('Start >= today()')
	})
})

describe('the filter warning follows the view’s Start list', () => {
	test('a comparison on an alias warns; a name that is only a prefix does not', () => {
		expect(startComparison({ and: ['note["Start Date"] >= today()'] }, ['Start Date', 'Start'])).toBe('note["Start Date"] >= today()')
		expect(startComparison({ and: ['Due > date("2026-01-01")'] }, ['Due', 'Start'])).toBe('Due > date("2026-01-01")')
		expect(startComparison({ and: ['Due > date("2026-01-01")'] }, ['Start'])).toBeNull()
		expect(startComparison({ and: ['Start >= today()'] })).toBe('Start >= today()')
	})
})
