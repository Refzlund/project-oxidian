import { describe, expect, test } from 'bun:test';
import { applyPatch, deleteOccurrence, moveOccurrence, splitOff } from './edits'
import { pickSplitName } from './names'
import { colorFor, colorOf, colorValue, DEFAULT_COLOR, readCalendarSettings } from './calendars';
import { readEvent } from './event';
import { expand } from './expand';

const ZONE = 'Europe/Copenhagen';
const base = (): Record<string, unknown> => ({
	Start: '2026-12-15T08:00',
	End: '2026-12-15T15:00',
	Repeat: 'Every week on Tue, Wed and Thu',
	'Repeat Pauses': ['2026-12-31'],
	Reminders: ['10 minutes before']
});

/** Applies an edit to a copy of `props` and returns the occurrences in a window. */
function after(props: Record<string, unknown>, patch: Parameters<typeof applyPatch>[1], from: string, to: string) {
	const next = structuredClone(props);
	applyPatch(next, patch);
	return { props: next, shown: expand(readEvent(next, 'Work')!, from, to, ZONE).map((o) => `${o.start}T${o.startMinutes}-${o.end}T${o.endMinutes}`) };
}

const occurrenceOn = (props: Record<string, unknown>, day: string) => expand(readEvent(props, 'Work')!, day, day, ZONE)[0];

describe('only this one', () => {
	test('"went home at 13 instead of 15" adds one change', () => {
		const props = base();
		const occ = occurrenceOn(props, '2026-12-16');
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-16', startMinutes: 480, end: '2026-12-16', endMinutes: 780 }, 'one');
		expect(r.create).toBeNull();
		const { props: next, shown } = after(props, r.patch, '2026-12-16', '2026-12-16');
		expect(next['Repeat Changes']).toEqual(['2026-12-16 08:00-13:00']);
		expect(shown).toEqual(['2026-12-16T480-2026-12-16T780']);
	});

	test('moving it again replaces the earlier change rather than adding a second', () => {
		const props = { ...base(), 'Repeat Changes': ['2026-12-16 08:00-13:00'] };
		const occ = occurrenceOn(props, '2026-12-16');
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-18', startMinutes: 480, end: '2026-12-18', endMinutes: 900 }, 'one');
		const { props: next } = after(props, r.patch, '2026-12-14', '2026-12-20');
		expect(next['Repeat Changes']).toEqual(['2026-12-16 moved to 2026-12-18']);
	});

	test('moving it back where it belongs removes the change', () => {
		const props = { ...base(), 'Repeat Changes': ['2026-12-16 moved to 2026-12-18'] };
		const occ = expand(readEvent(props, 'Work')!, '2026-12-18', '2026-12-18', ZONE)[0];
		expect(occ.original).toBe('2026-12-16');
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-16', startMinutes: 480, end: '2026-12-16', endMinutes: 900 }, 'one');
		const { props: next } = after(props, r.patch, '2026-12-14', '2026-12-20');
		expect(next['Repeat Changes']).toBeUndefined();
	});
});

describe('all of them', () => {
	test('moving one repetition a day later moves the whole rule a day later', () => {
		const props = base();
		const occ = occurrenceOn(props, '2026-12-16');
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-17', startMinutes: 480, end: '2026-12-17', endMinutes: 900 }, 'all');
		const { props: next } = after(props, r.patch, '2026-12-14', '2026-12-20');
		expect(next.Repeat).toBe('Every week on Wed, Thu and Fri');
		expect(next.Start).toBe('2026-12-16T08:00');
	});

	test('a new time changes every repetition', () => {
		const props = base();
		const occ = occurrenceOn(props, '2026-12-17');
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-17', startMinutes: 540, end: '2026-12-17', endMinutes: 960 }, 'all');
		const { shown } = after(props, r.patch, '2026-12-15', '2026-12-15');
		expect(shown).toEqual(['2026-12-15T540-2026-12-15T960']);
	});
});

describe('this and the following', () => {
	test('ends this note the day before and starts a new note with later pauses', () => {
		const props = base();
		const occ = occurrenceOn(props, '2026-12-22');
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-22', startMinutes: 540, end: '2026-12-22', endMinutes: 960 }, 'following');
		const { props: next, shown } = after(props, r.patch, '2026-12-14', '2027-01-07');
		expect(next['Repeat Until']).toBe('2026-12-21');
		expect(next['Repeat Pauses']).toBeUndefined();
		expect(shown.length).toBe(3);
		expect(r.create!.name).toBe('Work 2026-12-22');
		expect(r.create!.properties['Repeat Of']).toBe('[[Work]]');
		expect(r.create!.properties['Repeat Pauses']).toEqual(['2026-12-31']);
		const copy = readEvent(r.create!.properties, r.create!.name)!;
		expect(copy.title).toBe('Work');
		expect(expand(copy, '2026-12-22', '2026-12-24', ZONE).map((o) => o.startMinutes)).toEqual([540, 540, 540]);
	});
});

describe('deleting and splitting off', () => {
	test('deleting a moved repetition pauses its original day, not the day it moved to', () => {
		const props = { ...base(), 'Repeat Changes': ['2026-12-16 moved to 2026-12-17'] };
		const occ = expand(readEvent(props, 'Work')!, '2026-12-17', '2026-12-17', ZONE).find((o) => o.changed)!;
		const { props: next, shown } = after(props, deleteOccurrence(props, occ).patch, '2026-12-14', '2026-12-20');
		expect(next['Repeat Pauses']).toEqual(['2026-12-31', '2026-12-16']);
		expect(next['Repeat Changes']).toBeUndefined();
		// The regular Thursday the 17th is still there.
		expect(shown).toEqual(['2026-12-15T480-2026-12-15T900', '2026-12-17T480-2026-12-17T900']);
	});

	test('splitting off makes a one-off note and pauses the day', () => {
		const props = base();
		const occ = occurrenceOn(props, '2026-12-17');
		const r = splitOff(readEvent(props, 'Work')!, props, 'Work', occ);
		expect(r.create!.properties.Start).toBe('2026-12-17T08:00');
		expect(r.create!.properties.Repeat).toBeUndefined();
		expect(r.create!.properties['Repeat Pauses']).toBeUndefined();
		expect(r.create!.properties.Reminders).toEqual(['10 minutes before']);
		const { shown } = after(props, r.patch, '2026-12-17', '2026-12-17');
		expect(shown).toEqual([]);
	});

	test('two devices splitting the same repetition name the new note the same', () => {
		const props = base();
		const occ = occurrenceOn(props, '2026-12-17');
		const a = splitOff(readEvent(props, 'Work')!, props, 'Work', occ);
		const b = splitOff(readEvent(props, 'Work')!, props, 'Work', occ);
		expect(a.create!.name).toBe(b.create!.name);
	});
});

describe('the event keeps its own clock', () => {
	test('splitting off a Time Zone event writes its own time, not the viewer\u2019s', () => {
		const props = { Start: '2026-12-15T10:00', End: '2026-12-15T11:00', Repeat: 'Every week on Tue', 'Time Zone': 'America/New_York' }
		const occ = expand(readEvent(props, 'Call')!, '2026-12-22', '2026-12-22', ZONE)[0]
		// Seen from Copenhagen it's 16:00…
		expect(occ.startMinutes).toBe(16 * 60)
		const r = splitOff(readEvent(props, 'Call')!, props, 'Call', occ)
		// …but the note says 10:00 New York time.
		expect(r.create!.properties.Start).toBe('2026-12-22T10:00')
		expect(r.create!.properties.End).toBe('2026-12-22T11:00')
		expect(r.create!.properties['Time Zone']).toBe('America/New_York')
	})

	test('"all of them" on a moved repetition shifts the series by the drag, not by the old move', () => {
		const props = { ...base(), 'Repeat Changes': ['2026-12-15 moved to 2026-12-16'] }
		const occ = expand(readEvent(props, 'Work')!, '2026-12-16', '2026-12-16', ZONE).find((o) => o.changed)!
		expect(occ.original).toBe('2026-12-15')
		// Dragged one hour later on the same day it was moved to.
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-16', startMinutes: 540, end: '2026-12-16', endMinutes: 960 }, 'all')
		const { props: next } = after(props, r.patch, '2026-12-14', '2026-12-20')
		expect(next.Repeat).toBe('Every week on Tue, Wed and Thu')
		expect(next.Start).toBe('2026-12-15T09:00')
		expect(next['Repeat Changes']).toBeUndefined()
	})
})

describe('review fixes', () => {
	test('a split never reuses an unrelated note that happens to have its name', () => {
		const existing = new Map<string, 'same' | 'other'>([['Gym 2026-12-17', 'other']])
		expect(pickSplitName('Gym', '2026-12-17', (n) => existing.get(n) ?? 'free')).toEqual({ name: 'Gym 2026-12-17 2', title: 'Gym', reuse: false })
		existing.set('Gym 2026-12-17 2', 'same')
		expect(pickSplitName('Gym', '2026-12-17', (n) => existing.get(n) ?? 'free')).toEqual({ name: 'Gym 2026-12-17 2', title: 'Gym', reuse: true })
	})

	test('"all of them" moves a fixed day of the month', () => {
		const props: Record<string, unknown> = { Start: '2026-12-15', Repeat: 'Every month on the 15th' }
		const occ = expand(readEvent(props, 'Rent')!, '2027-02-15', '2027-02-15', ZONE)[0]
		const r = moveOccurrence(readEvent(props, 'Rent')!, props, 'Rent', occ, { start: '2027-02-16', startMinutes: null, end: '2027-02-16', endMinutes: null }, 'all')
		const { props: next, shown } = after(props, r.patch, '2027-03-01', '2027-03-31')
		expect(next.Repeat).toBe('Every month on the 16th')
		expect(next.Start).toBe('2026-12-16')
		expect(shown).toEqual(['2027-03-16Tnull-2027-03-16Tnull'])
	})

	test('"all of them" moves the 2nd Tuesday to the landed weekday and position', () => {
		const props: Record<string, unknown> = { Start: '2027-01-12T17:00', Repeat: 'Every month on the 2nd Tuesday' }
		const occ = expand(readEvent(props, 'Club')!, '2027-02-09', '2027-02-09', ZONE)[0]
		const r = moveOccurrence(readEvent(props, 'Club')!, props, 'Club', occ, { start: '2027-02-10', startMinutes: 1020, end: '2027-02-10', endMinutes: 1080 }, 'all')
		const { props: next } = after(props, r.patch, '2027-03-01', '2027-03-31')
		expect(next.Repeat).toBe('Every month on the 2nd Wednesday')
	})

	test('"this and the following" on a changed repetition uses the drag, not the old change', () => {
		const props: Record<string, unknown> = { ...base(), 'Repeat Changes': ['2026-12-16 08:00-13:00', '2026-12-23 09:00-10:00'] }
		const occ = expand(readEvent(props, 'Work')!, '2026-12-16', '2026-12-16', ZONE)[0]
		const r = moveOccurrence(readEvent(props, 'Work')!, props, 'Work', occ, { start: '2026-12-16', startMinutes: 600, end: '2026-12-16', endMinutes: 900 }, 'following')
		expect(r.create!.properties['Repeat Changes']).toEqual(['2026-12-23 09:00-10:00'])
		const copy = readEvent(r.create!.properties, r.create!.name)!
		expect(expand(copy, '2026-12-16', '2026-12-16', ZONE)[0].startMinutes).toBe(600)
		const { props: next } = after(props, r.patch, '2026-12-14', '2026-12-20')
		expect(next['Repeat Changes']).toBeUndefined()
	})
})

describe('the Calendars note without named calendars', () => {
	test('default reminders per kind, a default colour and the property to colour by', () => {
		const s = readCalendarSettings({ 'Default Reminders': ['15 minutes before'], 'Default All-Day Reminders': 'None', 'Default Color': '2e7d32', 'Color By': 'Project' })
		expect(s.defaultReminders).toEqual({ timed: [{ kind: 'before', minutes: 15 }], allDay: [] })
		expect(s.defaultColor).toBe('#2e7d32')
		expect(s.colorBy).toBe('Project')
	})

	test("a note set up with named calendars keeps its first calendar's colour and reminders as the defaults", () => {
		const s = readCalendarSettings({ Calendars: ['Main, 4f6bed, 10 minutes before'] })
		expect(s.defaultReminders).toEqual({ timed: [{ kind: 'before', minutes: 10 }], allDay: [{ kind: 'before', minutes: 10 }] })
		expect(s.defaultColor).toBe('#4f6bed')
		expect(readCalendarSettings({ Calendars: ['Main, 4f6bed'] }).defaultReminders).toEqual({ timed: null, allDay: null })
		// Its own defaults, once written, win over the old list.
		expect(readCalendarSettings({ Calendars: ['Main, 4f6bed, 10 minutes before'], 'Default Reminders': [] }).defaultReminders).toEqual({ timed: [], allDay: null })
		expect(readCalendarSettings({}).defaultColor).toBe(DEFAULT_COLOR)
	})

	test('named calendars that differed in reminders leave only those every calendar had: none is ever added', () => {
		// "Work" rang for nothing: its events must not start ringing 10 minutes before, as "Main" did.
		const s = readCalendarSettings({ Calendars: ['Main, 4f6bed, 10 minutes before', 'Work, 2e7d32, None'] })
		expect(s.defaultReminders).toEqual({ timed: [], allDay: [] })
		expect(s.defaultColor).toBe('#4f6bed')
		// A calendar naming none had the built-in ones: 10 minutes before (timed), on the day at 09:00 (all-day).
		const shared = readCalendarSettings({ Calendars: ['Main, 4f6bed, 10 minutes before, 1 hour before', 'Birthdays, e8710a'] })
		expect(shared.defaultReminders).toEqual({ timed: [{ kind: 'before', minutes: 10 }], allDay: [] })
		// Calendars that agree keep their list.
		const same = readCalendarSettings({ Calendars: ['Main, 10 minutes before', 'Work, 10 minutes before'] })
		expect(same.defaultReminders).toEqual({ timed: [{ kind: 'before', minutes: 10 }], allDay: [{ kind: 'before', minutes: 10 }] })
	})

	test('a default colour made only of digits, which YAML reads as a number, is still read', () => {
		expect(readCalendarSettings({ 'Default Color': 123456 }).defaultColor).toBe('#123456')
		// `012345` unquoted is the number 12345: its leading zero comes back.
		expect(readCalendarSettings({ 'Default Color': 12345 }).defaultColor).toBe('#012345')
		expect(readCalendarSettings({ 'Default Color': 1234567 }).defaultColor).toBe(DEFAULT_COLOR)
		expect(readCalendarSettings({ 'Default Color': 1.5 }).defaultColor).toBe(DEFAULT_COLOR)
	})

	test("colour: the note's own, else its value's steady colour, else the default", () => {
		expect(colorOf('F6BF26', 'Work', '#000000')).toBe('#f6bf26')
		expect(colorOf(null, 'Work', '#000000')).toBe(colorFor('work'))
		expect(colorOf(null, null, '#000000')).toBe('#000000')
		expect(colorValue(['[[Projects/Garden|Garden]]', 'x'])).toBe('Projects/Garden')
		expect(colorValue('#work')).toBe('work')
		expect(colorValue([])).toBeNull()
		expect(colorValue(null)).toBeNull()
	})
})
