import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@oxidian/calendar'
import { entriesOf, occurrenceOf } from './entries'
import { draggedRange, inEventClock, planMove, shiftedByDays } from './moves'

const Z = 'Europe/Copenhagen'
const entryOf = (properties: Record<string, unknown>) => entriesOf([{ fileId: 'f1', path: 'Calendar/Call.md', properties }], DEFAULT_SETTINGS)[0]
// 10 March 2026: New York is on summer time (since 8 March), Copenhagen not yet (29 March): 5 hours apart, not 6.
const call = { Start: '2026-03-10T10:00', End: '2026-03-10T11:00', 'Time Zone': 'America/New_York' }

describe('where a drag puts an event', () => {
	test('a month drag moves the whole occurrence by whole days, keeping its times', () => {
		expect(shiftedByDays({ start: '2026-12-16', startMinutes: 600, end: '2026-12-17', endMinutes: 60 }, 3)).toEqual({ start: '2026-12-19', startMinutes: 600, end: '2026-12-20', endMinutes: 60 })
		expect(shiftedByDays({ start: '2026-12-16', startMinutes: null, end: '2026-12-16', endMinutes: null }, -2)).toEqual({ start: '2026-12-14', startMinutes: null, end: '2026-12-14', endMinutes: null })
	})

	test('a long press on empty hours makes an hour until the finger has moved ten minutes, then covers what it crossed', () => {
		expect(draggedRange(600, 600)).toEqual({ start: 600, end: 660 })
		// A pixel of jitter is still a press held still.
		expect(draggedRange(607, 609)).toEqual({ start: 600, end: 660 })
		// The end rounds UP to the grid, the start down, whichever way the finger went.
		expect(draggedRange(600, 727)).toEqual({ start: 600, end: 735 })
		expect(draggedRange(727, 600)).toEqual({ start: 600, end: 735 })
		// Near midnight the hour is kept by starting earlier.
		expect(draggedRange(1432, 1433)).toEqual({ start: 1380, end: 1440 })
	})

	test("a drop in the phone's clock is turned into the event's, across a summer-time switch only one zone has made", () => {
		const entry = entryOf(call)
		expect(inEventClock(entry.event, Z, { start: '2026-03-10', startMinutes: 16 * 60, end: '2026-03-10', endMinutes: 17 * 60 })).toEqual({ start: '2026-03-10', startMinutes: 11 * 60, end: '2026-03-10', endMinutes: 12 * 60 })
		const floating = entryOf({ Start: '2026-03-10T10:00' }).event
		const times = { start: '2026-03-10', startMinutes: 16 * 60, end: '2026-03-10', endMinutes: 17 * 60 }
		expect(inEventClock(floating, Z, times)).toEqual(times)
		const allDay = { start: '2026-03-11', startMinutes: null, end: '2026-03-11', endMinutes: null }
		expect(inEventClock(entry.event, Z, allDay)).toEqual(allDay)
	})

	test('dragging a zoned event an hour later writes its own clock an hour later, with an Undo that puts it back', () => {
		const entry = entryOf(call)
		const occ = occurrenceOf(entry.event, '2026-03-10', Z)!
		// Drawn at 15:00 in Copenhagen; dropped at 16:00.
		expect(occ.startMinutes).toBe(15 * 60)
		const plan = planMove({ entry, occ }, { start: '2026-03-10', startMinutes: 16 * 60, end: '2026-03-10', endMinutes: 17 * 60 }, 'all', Z)
		expect(plan.commands).toEqual([
			{ t: 'set-properties', fileId: 'f1', set: { Start: '2026-03-10T11:00', End: '2026-03-10T12:00' }, expect: { Start: '2026-03-10T10:00', End: '2026-03-10T11:00' } }
		])
		expect(plan.undo).toEqual({ t: 'set-properties', fileId: 'f1', set: { Start: '2026-03-10T10:00', End: '2026-03-10T11:00' }, expect: { Start: '2026-03-10T11:00', End: '2026-03-10T12:00' } })
	})

	test('one repetition moved: a change entry, undone item by item', () => {
		const entry = entryOf({ Start: '2026-12-01T08:00', End: '2026-12-01T09:00', Repeat: 'every day' })
		const occ = occurrenceOf(entry.event, '2026-12-10', Z)!
		const plan = planMove({ entry, occ }, shiftedByDays(occ, 1), 'one', Z)
		expect(plan.commands).toEqual([{ t: 'set-properties', fileId: 'f1', add: { 'Repeat Changes': ['2026-12-10 moved to 2026-12-11'] } }])
		expect(plan.undo).toEqual({ t: 'set-properties', fileId: 'f1', drop: { 'Repeat Changes': ['2026-12-10 moved to 2026-12-11'] } })
	})
})
