import { describe, expect, test } from 'bun:test'
import type { Occurrence } from '@oxidian/calendar'
import { emptyMemory, firstOfEachKey, LATE_MS, phoneWillRing, PHONE_REPORT_MAX_AGE_MS, MISSED_WINDOW_MS, nextRing, readMemory, reminderBody, reminderKey, ringsHere, snooze, takeDue, type DueReminder, type PhoneReminderStatus } from './schedule'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 16, 9, 0)

const reminder = (path: string, at: number): DueReminder => ({ key: reminderKey(path, '2026-12-16', at), at, path, title: path, body: '' })

describe('the reminder queue, on a fake clock', () => {
	const plan = [reminder('a.md', T0), reminder('b.md', T0 + 10 * MIN), reminder('c.md', T0 + 60 * MIN)]

	test('nothing rings early; the timer is set for the first', () => {
		const { ring } = takeDue(plan, emptyMemory(), T0 - 1)
		expect(ring).toEqual([])
		expect(nextRing(plan, emptyMemory(), T0 - 1)).toBe(T0)
	})

	test('rings once, on time, and the next one is next', () => {
		const first = takeDue(plan, emptyMemory(), T0 + 20_000)
		expect(first.ring.map((r) => [r.reminder.path, r.missed])).toEqual([['a.md', false]])
		expect(nextRing(plan, first.memory, T0 + 20_000)).toBe(T0 + 10 * MIN)
		// A reload (or a second check) never repeats it.
		expect(takeDue(plan, readMemory(JSON.parse(JSON.stringify(first.memory))), T0 + 30_000).ring).toEqual([])
	})

	test('missed by up to an hour: shown once, marked missed; older: dropped silently', () => {
		const late = takeDue(plan, emptyMemory(), T0 + 65 * MIN)
		expect(late.ring.map((r) => [r.reminder.path, r.missed])).toEqual([
			['b.md', true],
			['c.md', true]
		])
		// a.md was 65 minutes late: dropped, and remembered so it never shows.
		expect(Object.keys(late.memory.fired)).toContain(plan[0].key)
		expect(takeDue(plan, late.memory, T0 + 66 * MIN).ring).toEqual([])
	})

	test('a little late is not "missed"', () => {
		expect(takeDue(plan, emptyMemory(), T0 + LATE_MS).ring[0].missed).toBe(false)
		expect(takeDue(plan, emptyMemory(), T0 + LATE_MS + 1).ring[0].missed).toBe(true)
		expect(takeDue([plan[0]], emptyMemory(), T0 + MISSED_WINDOW_MS + 1).ring).toEqual([])
	})

	test('a moved event rings again at its new time (a new key)', () => {
		const first = takeDue([reminder('a.md', T0)], emptyMemory(), T0)
		const moved = [reminder('a.md', T0 + 30 * MIN)]
		expect(takeDue(moved, first.memory, T0 + 30 * MIN).ring).toHaveLength(1)
	})

	test('snooze rings again after the snooze, once', () => {
		const shown = takeDue(plan, emptyMemory(), T0)
		const snoozed = snooze(shown.memory, shown.ring[0].reminder, T0 + MIN, 5)
		expect(nextRing(plan, snoozed, T0 + MIN)).toBe(T0 + 6 * MIN)
		expect(takeDue(plan, snoozed, T0 + 5 * MIN).ring).toEqual([])
		const again = takeDue(plan, snoozed, T0 + 6 * MIN)
		expect(again.ring.map((r) => [r.reminder.path, r.missed, r.snoozed])).toEqual([['a.md', false, true]])
		expect(takeDue(plan, again.memory, T0 + 7 * MIN).ring).toEqual([])
	})

	test('remembered keys are forgotten after a few days', () => {
		const shown = takeDue(plan, emptyMemory(), T0)
		const later = takeDue([], shown.memory, T0 + 4 * 86_400_000)
		expect(later.memory.fired).toEqual({})
	})

	test('a malformed memory is read as empty parts', () => {
		expect(readMemory('nonsense')).toEqual(emptyMemory())
		expect(readMemory({ fired: { a: 'x', b: 5 }, snoozed: { k: { at: 1 }, j: { at: 2, path: 'p', title: 't' } } })).toEqual({
			fired: { b: 5 },
			snoozed: { j: { key: 'j', at: 2, path: 'p', title: 't', body: '' } }
		})
	})
})

describe('the notification text', () => {
	const occurrence = (o: Partial<Occurrence>): Occurrence => ({ original: '2026-12-16', start: '2026-12-16', startMinutes: 600, end: '2026-12-16', endMinutes: 660, allDay: false, changed: false, first: true, ...o })

	test('says when and where', () => {
		expect(reminderBody(occurrence({}), 'Café Ny', '2026-12-16', false)).toBe('Today 10:00–11:00 · Café Ny')
		expect(reminderBody(occurrence({}), null, '2026-12-15', true)).toBe('Tomorrow 10:00 AM–11:00 AM')
		expect(reminderBody(occurrence({ allDay: true, startMinutes: null, endMinutes: null }), null, '2026-12-01', false)).toBe('Wed 16 Dec, all day')
	})
})

describe('only when my phone is not reminding me', () => {
	const phone = { deviceId: 'p', name: 'Phone', on: true, plannedUntil: T0 + 60 * MIN, at: T0 - MIN }

	test('quiet while a phone with reminders on, reported lately, has planned past the reminder', () => {
		expect(phoneWillRing([phone], T0 + 10 * MIN, T0)).toBe(true)
	})

	test('rings when the phone is off, stale, not planned far enough, or unknown', () => {
		expect(phoneWillRing([{ ...phone, on: false }], T0 + 10 * MIN, T0)).toBe(false)
		expect(phoneWillRing([{ ...phone, at: T0 - PHONE_REPORT_MAX_AGE_MS - 1 }], T0 + 10 * MIN, T0)).toBe(false)
		expect(phoneWillRing([{ ...phone, plannedUntil: T0 + 10 * MIN }], T0 + 10 * MIN, T0)).toBe(false)
		expect(phoneWillRing([{ ...phone, plannedUntil: null }], T0 + 10 * MIN, T0)).toBe(false)
		expect(phoneWillRing([], T0, T0)).toBe(false)
		expect(phoneWillRing(null, T0, T0)).toBe(false)
	})

	test('any one phone that will ring is enough', () => {
		expect(phoneWillRing([{ ...phone, on: false }, phone], T0 + 10 * MIN, T0)).toBe(true)
	})
})

describe('which reminders ring on this device when the phone reminds too', () => {
	const now = 1_000_000
	const phone = [{ on: true, at: now, plannedUntil: now + 86_400_000 }] as PhoneReminderStatus[]
	const due = (over: Partial<DueReminder> = {}): DueReminder => ({ key: 'a|2026-12-16|1', at: now - 1000, path: 'a.md', title: 'A', body: '', ...over })

	test("a note's reminder the phone will ring stays quiet here; without the phone it rings", () => {
		expect(ringsHere({ reminder: due(), missed: false, snoozed: false }, phone, now)).toBe(false)
		expect(ringsHere({ reminder: due(), missed: false, snoozed: false }, null, now)).toBe(true)
	})

	test("a rule's reminder (the phone never sees it) and a snoozed one always ring here", () => {
		expect(ringsHere({ reminder: due({ fromRule: true }), missed: false, snoozed: false }, phone, now)).toBe(true)
		expect(ringsHere({ reminder: due(), missed: false, snoozed: true }, phone, now)).toBe(true)
	})
})

describe('one reminder given twice', () => {
	test('is kept once, the first given: the note’s own before a rule’s', () => {
		const planned = [
			{ key: 'a|1', from: 'note' },
			{ key: 'b|1', from: 'note' },
			{ key: 'a|1', from: 'rule' },
			{ key: 'c|1', from: 'rule' }
		]
		expect(firstOfEachKey(planned, (p) => p.key)).toEqual([planned[0], planned[1], planned[3]])
	})
})
