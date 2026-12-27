import { describe, expect, test } from 'bun:test'
import type { Occurrence } from '@oxidian/calendar'
import { emptyMemory, LATE_MS, phoneWillRing, PHONE_REPORT_MAX_AGE_MS, MISSED_WINDOW_MS, nextRing, onceEach, readMemory, reminderBody, reminderKey, ringsHere, snooze, takeDue, type DueReminder, type PhoneReminderStatus } from './schedule'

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
	const in10 = { at: T0 + 10 * MIN }

	test('quiet while a phone with reminders on, reported lately, has planned past the reminder', () => {
		expect(phoneWillRing([phone], in10, T0)).toBe(true)
	})

	test('rings when the phone is off, stale, not planned far enough, or unknown', () => {
		expect(phoneWillRing([{ ...phone, on: false }], in10, T0)).toBe(false)
		expect(phoneWillRing([{ ...phone, at: T0 - PHONE_REPORT_MAX_AGE_MS - 1 }], in10, T0)).toBe(false)
		expect(phoneWillRing([{ ...phone, plannedUntil: T0 + 10 * MIN }], in10, T0)).toBe(false)
		expect(phoneWillRing([{ ...phone, plannedUntil: null }], in10, T0)).toBe(false)
		expect(phoneWillRing([], in10, T0)).toBe(false)
		expect(phoneWillRing(null, in10, T0)).toBe(false)
	})

	test('any one phone that will ring is enough', () => {
		expect(phoneWillRing([{ ...phone, on: false }, phone], in10, T0)).toBe(true)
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

	test('a snoozed one always rings here', () => {
		expect(ringsHere({ reminder: due(), missed: false, snoozed: true }, phone, now)).toBe(true)
	})
})

describe("a rule's reminder, by old and new phone apps, servers and Obsidian", () => {
	const now = 1_000_000
	const birthdays = { base: 'People/Family.base', view: 'Birthdays' }
	const reminder: DueReminder = { key: 'Bo.md|2026-12-23|1', at: now, path: 'Bo.md', title: 'Bo', body: '', ruleViews: [birthdays] }
	const phone = (over: Partial<PhoneReminderStatus> = {}): PhoneReminderStatus => ({ deviceId: 'p', name: 'Phone', on: true, at: now, plannedUntil: now + 86_400_000, ...over })
	const rings = (phones: PhoneReminderStatus[] | null, over: Partial<DueReminder> = {}) => ringsHere({ reminder: { ...reminder, ...over }, missed: false, snoozed: false }, phones, now)

	test('stays quiet once a phone says it rings that view', () => {
		expect(rings([phone({ ruleViews: [birthdays] })])).toBe(false)
		expect(rings([phone(), phone({ ruleViews: [{ base: 'Work.base', view: 'All' }, birthdays] })])).toBe(false)
	})

	test("rings when the phone app or the server is from before that, or the phone can't tell", () => {
		// An older app says nothing, an older server drops what a newer one says: the same report either way.
		expect(rings([phone()])).toBe(true)
		expect(rings([phone({ ruleViews: [] })])).toBe(true)
		expect(rings(null)).toBe(true)
		// The notes' own reminders are as they were.
		expect(rings([phone()], { ruleViews: undefined })).toBe(false)
	})

	test('rings when the phone rings another view, of the same base or by the same name', () => {
		expect(rings([phone({ ruleViews: [{ ...birthdays, view: 'Name days' }, { ...birthdays, base: 'Work.base' }] })])).toBe(true)
	})

	test('rings when the phone naming the view is off, silent for long, or not planned that far, whatever another phone does', () => {
		const ruleViews = [birthdays]
		for (const over of [{ on: false }, { at: now - PHONE_REPORT_MAX_AGE_MS - 1 }, { plannedUntil: now }, { plannedUntil: null }]) {
			expect(rings([phone({ ruleViews, ...over }), phone()])).toBe(true)
		}
	})

	test('one that several views give stays quiet when the phone rings any of them', () => {
		const ruleViews = [{ base: 'Calendar.base', view: 'All' }, birthdays]
		expect(rings([phone({ ruleViews: [birthdays] })], { ruleViews })).toBe(false)
	})
})

describe('one reminder given twice', () => {
	const own = (key: string): DueReminder => ({ key, at: 1, path: 'a.md', title: 'A', body: '' })
	const ruled = (key: string, view: string): DueReminder => ({ ...own(key), ruleViews: [{ base: 'a.base', view }] })

	test("is kept once, as the note's own when the note gives it", () => {
		expect(onceEach([own('a'), own('b'), ruled('a', 'One'), ruled('c', 'One')])).toEqual([own('a'), own('b'), ruled('c', 'One')])
		expect(onceEach([ruled('a', 'One'), own('a')])).toEqual([own('a')])
	})

	test('by the rules of several views, is kept once with each of them', () => {
		expect(onceEach([ruled('a', 'One'), ruled('a', 'Two')])).toEqual([{ ...own('a'), ruleViews: [{ base: 'a.base', view: 'One' }, { base: 'a.base', view: 'Two' }] }])
	})
})
