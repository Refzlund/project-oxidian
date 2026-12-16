import { describe, expect, test } from 'bun:test'
import { colorFor, DEFAULT_NAMES, DEFAULT_SETTINGS, doneValueFor, PROP, propertyNames, readEvent, readEventIn, toInstant, type CalendarSettings } from '@oxidian/calendar'
import { cardSummary, overdueBanner } from './card-summary'
import { editInNoteNames } from '../editor/apply'

/** An event read from frontmatter, as a note would have it. */
function eventOf(frontmatter: Record<string, unknown>) {
	const read = readEventIn(frontmatter, 'Note', DEFAULT_NAMES)
	if (!read) throw new Error('not an event')
	return read.event
}

const settings: CalendarSettings = { ...DEFAULT_SETTINGS, colorBy: 'Calendar', defaultColor: '#123456' }

describe('the Event card', () => {
	test('a one-off timed event: when, its default reminders marked as such, no repeat lines', () => {
		const props = { Start: '2027-01-05T10:00', End: '2027-01-05T15:00' }
		const card = cardSummary(eventOf(props), props, settings, 'UTC', false, [])
		expect(card.when).toBe('Tuesday 5 January 2027 · 10:00 – 15:00')
		expect(card.repeat).toBeNull()
		expect(card.paused).toBeNull()
		expect(card.changed).toBeNull()
		expect(card.reminders).toBe('10 minutes before (default)')
		expect(card.calendar).toBeNull()
		expect(card.color).toBe('#123456')
	})

	test('a repeating event: from when, the rule with its end, pauses and changes', () => {
		const props = {
			Start: '2027-01-05T10:00',
			End: '2027-01-05T15:00',
			Repeat: 'Every week on Tue, Wed and Thu',
			'Repeat Until': '2027-12-31',
			'Repeat Pauses': ['2027-07-01 to 2027-08-01', '2027-03-03'],
			Reminders: ['None'],
			Calendar: 'Main'
		}
		const card = cardSummary(eventOf(props), props, settings, 'UTC', false, [])
		expect(card.when).toBe('From Tuesday 5 January 2027 · 10:00 – 15:00')
		expect(card.repeat).toBe('Every week on Tue, Wed and Thu, until Friday 31 December 2027')
		expect(card.paused).toBe('Paused Wed 3 Mar 2027, Thu 1 Jul – Sun 1 Aug 2027')
		// The note says None itself, so it isn't the default.
		expect(card.reminders).toBe('None')
		expect(card.calendar).toBe('Main')
	})

	test('changed repetitions are counted, and pauses read in date order', () => {
		const props = {
			Start: '2027-01-05',
			Repeat: 'Every week on Tue',
			'Repeat Pauses': ['2027-09-07', '2027-02-02'],
			'Repeat Changes': ['2027-01-12 moved to 2027-01-13', '2027-01-19 10:00-11:00']
		}
		const card = cardSummary(eventOf(props), props, settings, 'UTC', false, [])
		expect(card.changed).toBe('2 repetitions changed')
		expect(card.paused).toBe('Paused Tue 2 Feb 2027, Tue 7 Sep 2027')
	})

	test('an event without its own colour takes its calendar\'s, read as the views read it', () => {
		const plain = { Start: '2027-01-05', Calendar: 'Work' }
		const linked = { Start: '2027-01-05', Calendar: '[[Work|Job]]' }
		const a = cardSummary(eventOf(plain), plain, settings, 'UTC', false, [])
		const b = cardSummary(eventOf(linked), linked, settings, 'UTC', false, [])
		expect(a.color).toBe(colorFor('Work'))
		expect(a.color).not.toBe(settings.defaultColor)
		// A link's alias is not the calendar's name; the same calendar gets the same colour.
		expect(b.calendar).toBe('Work')
		expect(b.color).toBe(a.color)
	})

	test("the event's own colour wins over its calendar's", () => {
		const props = { Start: '2027-01-05', Color: '0b8043', Calendar: 'Main' }
		expect(cardSummary(eventOf(props), props, settings, 'UTC', false, []).color).toBe('#0b8043')
	})

	test('handwriting has no reminders line', () => {
		const props = { Start: '2027-01-05', Ink: true }
		const event = { ...eventOf(props), ink: true }
		expect(cardSummary(event, props, settings, 'UTC', false, []).reminders).toBeNull()
	})
})

describe('overdueBanner', () => {
	const zone = 'Europe/Copenhagen'
	const now = toInstant('2026-12-16', 12 * 60, zone)

	test('an overdue deadline says how late, when it was due and when its lead-up began', () => {
		const event = readEvent({ Start: '2026-12-14', Deadline: 7 }, 'Tax')!
		expect(overdueBanner(event, now, zone)).toEqual({ late: '2d late', due: 'Was due Mon 14 Dec', leadUp: 'The lead-up started Mon 7 Dec' })
	})

	test('no banner when done, upcoming, ending, or not a deadline', () => {
		for (const props of [
			{ Start: '2026-12-14', Deadline: 7, Done: true },
			{ Start: '2026-12-18', Deadline: 7 },
			{ Start: '2026-12-10', End: '2026-12-12', Deadline: 7 },
			{ Start: '2026-12-14' }
		])
			expect(overdueBanner(readEvent(props, 'X')!, now, zone)).toBeNull()
	})
})

describe('marking done', () => {
	test('writes the word into the property the lists name for Done (even a missing one), a tick into a new Done', () => {
		const names = propertyNames({ done: ['Status'] })
		const status: Record<string, unknown> = { Start: '2026-12-14', Status: 'In progress' }
		editInNoteNames(status, names, (p) => (p[PROP.done] = doneValueFor(p[PROP.done])))
		expect(status).toEqual({ Start: '2026-12-14', Status: 'Done' })
		const noStatus: Record<string, unknown> = { Start: '2026-12-14' }
		editInNoteNames(noStatus, names, (p) => (p[PROP.done] = doneValueFor(p[PROP.done], true)))
		expect(noStatus).toEqual({ Start: '2026-12-14', Status: 'Done' })
		const plain: Record<string, unknown> = { Start: '2026-12-14' }
		editInNoteNames(plain, propertyNames(), (p) => (p[PROP.done] = doneValueFor(p[PROP.done])))
		expect(plain).toEqual({ Start: '2026-12-14', Done: true })
	})
})
