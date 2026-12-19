import { describe, expect, test } from 'bun:test'
import { compareEntrySort, readCalendarSettings, readViewSetup, viewEntries } from '@oxidian/calendar'
import type { Value } from 'obsidian'
import { basesSortValue } from './bases-sort-value'

/*
	Bases' values as Obsidian 1.15.1 builds them (app.js): each kind's class carries its public `type`, a
	primitive's text is `String(data)`, a date's text is local ISO, a duration's text is humanized.
*/

/** A Bases value of one kind, as far as the Sort reads it. */
class StandIn {
	static type = 'Any'
	constructor(readonly data: unknown) {}
	toString() {
		return String(this.data)
	}
	isTruthy() {
		return !!this.data
	}
}
class NumberStandIn extends StandIn {
	static override type = 'Number'
}
class BooleanStandIn extends StandIn {
	static override type = 'Boolean'
}
class DateStandIn extends StandIn {
	static override type = 'Date'
}
class NullStandIn extends StandIn {
	static override type = 'Null'
	override toString() {
		return 'null'
	}
}
class DurationStandIn extends StandIn {
	static override type = 'Duration'
	override toString() {
		return 'a day'
	}
	getMilliseconds() {
		return this.data as number
	}
}
const value = (kind: typeof StandIn, data: unknown) => new kind(data) as unknown as Value

describe("a Bases value, for the calendar view's Sort", () => {
	test('is the plain value of its kind: a number as a number, a date as its local ISO text', () => {
		expect(basesSortValue(value(NumberStandIn, 2.25))).toBe(2.25)
		expect(basesSortValue(value(BooleanStandIn, false))).toBe(false)
		expect(basesSortValue(value(DateStandIn, '2026-12-03T09:00:00'))).toBe('2026-12-03T09:00:00')
		expect(basesSortValue(value(DurationStandIn, 86_400_000))).toBe(86_400_000)
		expect(basesSortValue(value(StandIn, 'Room 9'))).toBe('Room 9')
		expect(basesSortValue(value(NullStandIn, null))).toBeNull()
		expect(basesSortValue(null)).toBeNull()
		expect(basesSortValue(undefined)).toBeNull()
	})

	test('so a formula sorts by size: 2.25 before 2.5 (as text 2.5 would come first)', () => {
		const scores: Record<string, number> = { 'A.md': 2.5, 'B.md': 2.25, 'C.md': 10 }
		const settings = readCalendarSettings(null)
		const view = { type: 'oxidian-calendar', name: 'Scored', sort: [{ property: 'formula.score', direction: 'ASC' }] }
		const notes = Object.keys(scores).map((path) => ({
			file: path,
			path,
			properties: { Start: '2026-12-15T09:00' },
			throughBases: (id: string) => (id === 'formula.score' ? String(scores[path]) : null),
			sortThroughBases: (id: string) => basesSortValue(id === 'formula.score' ? value(NumberStandIn, scores[path]) : null)
		}))
		const entries = viewEntries(notes, readViewSetup(view, settings), settings.colorBy)
		expect([...entries].sort((a, b) => compareEntrySort(a.sort, b.sort)).map((entry) => entry.file)).toEqual(['B.md', 'A.md', 'C.md'])
		// Without the typed value the text would decide, the very order this fixes.
		const asText = viewEntries(notes.map(({ sortThroughBases: _, ...note }) => note), readViewSetup(view, settings), settings.colorBy)
		expect([...asText].sort((a, b) => compareEntrySort(a.sort, b.sort)).map((entry) => entry.file)).toEqual(['A.md', 'B.md', 'C.md'])
	})
})
