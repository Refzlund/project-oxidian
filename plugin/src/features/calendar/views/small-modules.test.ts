import { describe, expect, test } from 'bun:test'
import { PROP, readCalendarSettings } from '@oxidian/calendar'
import { filterStrings, filterWarning, startComparison } from './filter-warning'
import { clockText, rangeTitle, timeText, weekHeading, whenText } from './format'
import { compareShown } from './occurrences'
import { daysForWidth, legacyProperty, optionSpecs, readOptions, sameOptions, VIEW_FIELDS, viewNames } from './options'
import { scheduleRows } from './schedule-rows'
import { one, shownOf } from './test-events'
import { monthInView, reanchorBy, rowAtTop, rowWindow, scrollTopFor, SPAN } from './virtual-weeks'
import { daysFrom, pageStart, pageStep, weekNumberOf, weekStartOf } from './weeks'

describe('weeks', () => {
	test('week starts for Monday, Sunday and Saturday', () => {
		expect(weekStartOf('2026-12-10', 1)).toBe('2026-12-07')
		expect(weekStartOf('2026-12-10', 7)).toBe('2026-12-06')
		expect(weekStartOf('2026-12-10', 6)).toBe('2026-12-05')
		expect(weekStartOf('2026-12-06', 7)).toBe('2026-12-06')
	})

	test('week numbers follow ISO, also for rows starting on Sunday', () => {
		expect(weekNumberOf('2026-12-07')).toBe(50)
		expect(weekNumberOf('2026-12-06')).toBe(50)
		expect(weekNumberOf('2026-12-28')).toBe(53)
	})

	test('pages of the week view', () => {
		expect(pageStart('2026-12-10', 7, 1)).toBe('2026-12-07')
		expect(pageStart('2026-12-10', 3, 1)).toBe('2026-12-10')
		expect(pageStep(5)).toBe(7)
		expect(pageStep(3)).toBe(3)
	})
})

describe('virtual weeks', () => {
	test('the window covers the screen and one screen either side', () => {
		const top = scrollTopFor(0, 100)
		expect(rowWindow(top, 500, 100, 1)).toEqual({ first: -5, last: 10 })
		expect(rowAtTop(top + 50, 100)).toEqual({ index: 0, fraction: 0.5 })
	})

	test('the window stays inside the range', () => {
		expect(rowWindow(0, 500, 100).first).toBe(-SPAN)
	})

	test('re-anchoring only near the ends', () => {
		expect(reanchorBy(10)).toBe(0)
		expect(reanchorBy(SPAN - 10)).toBe(SPAN - 10)
		expect(reanchorBy(-(SPAN - 10))).toBe(-(SPAN - 10))
	})

	test('the pinned month is the one with most days on screen', () => {
		const rows = ['2026-11-30', '2026-12-07', '2026-12-14']
		expect(monthInView(rows, (start) => daysFrom(start, 7))).toBe('2026-12')
		expect(monthInView(['2026-11-23', '2026-11-30'], (start) => daysFrom(start, 7))).toBe('2026-11')
	})
})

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

describe('format', () => {
	test('24- and 12-hour clocks', () => {
		expect(clockText(19 * 60 + 24, false)).toBe('19:24')
		expect(clockText(19 * 60 + 24, true)).toBe('7:24 PM')
		expect(clockText(0, true)).toBe('12 AM')
		expect(clockText(12 * 60, true)).toBe('12 PM')
		expect(clockText(1440, false)).toBe('00:00')
	})

	test('times on a row, and in the preview', () => {
		const night = one('Night', { Start: '2026-12-10T22:00', End: '2026-12-12T02:00' }).occurrence
		expect(timeText(night, false)).toBe('From 22:00')
		expect(timeText(night, false, '2026-12-11')).toBe('All day')
		expect(timeText(night, false, '2026-12-12')).toBe('Until 02:00')
		const lunch = one('Lunch', { Start: '2026-12-10T12:00' }).occurrence
		expect(timeText(lunch, false)).toBe('12:00 – 13:00')
		expect(whenText(lunch, false)).toBe('Thursday 10 December 2026 · 12:00 – 13:00')
		expect(whenText(one('Trip', { Start: '2026-12-24', End: '2026-12-26' }).occurrence, false)).toBe('Thu 24 Dec – Sat 26 Dec 2026 · 3 days')
	})

	test('titles and headings', () => {
		expect(rangeTitle('2026-12-07', '2026-12-13')).toBe('December 2026')
		expect(rangeTitle('2026-11-30', '2026-12-06')).toBe('Nov – Dec 2026')
		expect(rangeTitle('2026-12-28', '2027-01-03')).toBe('Dec 2026 – Jan 2027')
		expect(weekHeading('2026-12-14')).toBe('Week 51 of 2026')
	})
})

describe('options', () => {
	const settings = readCalendarSettings({})

	test('defaults when the base says nothing', () => {
		const o = readOptions(() => undefined, settings, false)
		expect(o).toMatchObject({ weekStart: 1, weekNumbers: true, hour12: false, days: null, firstHour: 7, weekHeadings: false, colorBy: null })
	})

	test('saved choices are read back, Colour by as the property id Bases saved', () => {
		const saved: Record<string, unknown> = { weekStart: 'sunday', weekNumbers: false, clock: '12', days: '3', firstHour: 9, colorBy: 'note.Project' }
		const o = readOptions((k) => saved[k], settings, false)
		expect(o).toMatchObject({ weekStart: 7, weekNumbers: false, hour12: true, days: 3, firstHour: 9, colorBy: 'note.Project' })
	})

	test('each view offers its own options and Colour by, and no calendars to hide', () => {
		const specs = (kind: 'month' | 'week' | 'schedule') => optionSpecs(kind).flatMap((s) => (s.type === 'group' ? s.items : [s]))
		const keys = (kind: 'month' | 'week' | 'schedule') => specs(kind).map((s) => s.key)
		expect(keys('week')).toContain('days')
		expect(keys('month')).not.toContain('days')
		expect(keys('schedule')).toContain('weekHeadings')
		expect(specs('month').find((s) => s.key === 'colorBy')?.type).toBe('property')
		expect(keys('month').some((k) => k.startsWith('showCalendar:'))).toBe(false)
	})

	test('re-reading unchanged options gives the same options', () => {
		const saved: Record<string, unknown> = { colorBy: 'note.Project' }
		const a = readOptions((k) => saved[k], settings, false)
		expect(sameOptions(a, readOptions((k) => saved[k], settings, false))).toBe(true)
		expect(sameOptions(a, readOptions(() => undefined, settings, false))).toBe(false)
		expect(sameOptions(a, readOptions((k) => saved[k], settings, true))).toBe(false)
	})

	test('every view offers a Properties group, one list per overridable field, empty by default', () => {
		const group = optionSpecs('month').find((s) => s.type === 'group' && s.displayName === 'Properties')
		expect(group?.type === 'group' && group.items.map((i) => [i.key, i.type, i.displayName])).toEqual(
			VIEW_FIELDS.map((f) => [`properties:${f}`, 'multitext', PROP[f]])
		)
		expect(VIEW_FIELDS).toEqual(expect.arrayContaining(['start', 'end', 'title', 'repeat', 'location', 'reminders']))
	})

	test('property lists: the view\'s own over the vault\'s, the standard name always last', () => {
		const vault = readCalendarSettings({ Calendars: ['Main, 4f6bed'], 'Property Names': ['Start: Start, Start Date', 'Location: Place'] })
		// Nothing set on the view: the vault's lists.
		const plain = viewNames(() => undefined, vault)
		expect(plain.start).toEqual(['Start', 'Start Date'])
		expect(plain.location).toEqual(['Place', 'Location'])
		expect(plain.end).toEqual(['End'])
		// The view's list replaces the vault's for that field only; an empty list keeps the vault's.
		const saved: Record<string, unknown> = { 'properties:start': ['Due'], 'properties:location': [], 'properties:repeat': 'Recurrence, Repeat Rule' }
		const view = viewNames((k) => saved[k], vault)
		expect(view.start).toEqual(['Due', 'Start'])
		expect(view.location).toEqual(['Place', 'Location'])
		expect(view.repeat).toEqual(['Recurrence', 'Repeat Rule', 'Repeat'])
		expect(readOptions((k) => saved[k], vault, false).names).toEqual(view)
	})

	test('Calendar Bases\' startDate/endDate are the Start and End lists when the view sets none', () => {
		// This vault's base: `startDate: note.start date`.
		const legacy: Record<string, unknown> = { startDate: 'note.start date', endDate: 'end date' }
		const names = viewNames((k) => legacy[k], settings)
		expect(names.start).toEqual(['start date', 'Start'])
		expect(names.end).toEqual(['end date', 'End'])
		// The view's own Start list wins over the old key; End still comes from it.
		const both = viewNames((k) => ({ ...legacy, 'properties:start': ['Begin'] })[k], settings)
		expect(both.start).toEqual(['Begin', 'Start'])
		expect(both.end).toEqual(['end date', 'End'])
		expect(legacyProperty('note.Start Date')).toBe('Start Date')
		expect(legacyProperty('file.ctime')).toBeNull()
		expect(legacyProperty('formula.when')).toBeNull()
		expect(legacyProperty('')).toBeNull()
	})

	test('changed property lists are a change of options', () => {
		const a = readOptions(() => undefined, settings, false)
		const saved: Record<string, unknown> = { 'properties:start': ['Due'] }
		expect(sameOptions(a, readOptions((k) => saved[k], settings, false))).toBe(false)
		expect(sameOptions(readOptions((k) => saved[k], settings, false), readOptions((k) => saved[k], settings, false))).toBe(true)
	})

	test('narrow panes default to fewer days', () => {
		expect(daysForWidth(360)).toBe(1)
		expect(daysForWidth(600)).toBe(3)
		expect(daysForWidth(1200)).toBe(7)
	})
})

describe('schedule rows', () => {
	const shown = [
		...shownOf('Gym', { Start: '2026-12-01T18:00', Repeat: 'Every week on Tue' }, '2026-12-10', '2026-12-31'),
		one('Lunch', { Start: '2026-12-10T12:00' }),
		one('Breakfast', { Start: '2026-12-10T08:00' })
	].sort(compareShown)

	test('days with events, today always, the now-line among today\'s events', () => {
		const rows = scheduleRows(shown, '2026-12-10', '2026-12-20', '2026-12-10', 10 * 60, false, 1)
		expect(rows.map((r) => (r.kind === 'day' ? r.day : r.start))).toEqual(['2026-12-10', '2026-12-15'])
		const today = rows[0]
		expect(today.kind === 'day' && today.nowAt).toBe(1)
	})

	test('an empty today still shows, with the line at the top', () => {
		const rows = scheduleRows([], '2026-12-10', '2026-12-12', '2026-12-10', 600, false, 1)
		expect(rows).toEqual([{ kind: 'day', key: 'd2026-12-10', day: '2026-12-10', items: [], nowAt: 0 }])
	})

	test('week headings for every week, quiet ones included', () => {
		const rows = scheduleRows(shown, '2026-12-10', '2026-12-31', '2026-12-10', 600, true, 1)
		expect(rows.filter((r) => r.kind === 'week').map((r) => (r.kind === 'week' ? r.start : ''))).toEqual(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'])
	})
})

describe('the filter warning follows the view’s Start list', () => {
	test('a comparison on an alias warns; a name that is only a prefix does not', async () => {
		const { startComparison } = await import('./filter-warning')
		expect(startComparison({ and: ['note["Start Date"] >= today()'] }, ['Start Date', 'Start'])).toBe('note["Start Date"] >= today()')
		expect(startComparison({ and: ['Due > date("2026-01-01")'] }, ['Due', 'Start'])).toBe('Due > date("2026-01-01")')
		expect(startComparison({ and: ['Due > date("2026-01-01")'] }, ['Start'])).toBeNull()
		expect(startComparison({ and: ['Start >= today()'] })).toBe('Start >= today()')
	})
})

describe('the line saying reminders and the phone read only the vault list', () => {
	test('a view reading Start Date while the vault reads Start says so; once the vault lists it, nothing', async () => {
		const { vaultListWarning } = await import('./filter-warning')
		expect(vaultListWarning(['Start Date', 'Start'], ['Start'])).toBe('Reminders and the phone don\'t read "Start Date": add it under Settings → Project Oxidian → Calendar → Property names.')
		expect(vaultListWarning(['start date', 'Start'], ['Start Date', 'Start'])).toBeNull()
		expect(vaultListWarning(['Start'], ['Start Date', 'Start'])).toBeNull()
	})
})

describe('wheel scrolling by weeks', () => {
	test('a mouse notch is one week; small trackpad deltas add up to weeks, keeping the rest', async () => {
		const { wheelWeeks, TRACKPAD_STEP } = await import('./week-wheel')
		expect(wheelWeeks(100, 0)).toEqual({ weeks: 1, carried: 0 })
		expect(wheelWeeks(-120, 25)).toEqual({ weeks: -1, carried: 0 })
		// Under a notch each, these only add up: 30 + 35 = 65 crosses one step of 60, 5 carried.
		const first = wheelWeeks(30, 0)
		expect(first).toEqual({ weeks: 0, carried: 30 })
		expect(wheelWeeks(35, first.carried)).toEqual({ weeks: 1, carried: 65 - TRACKPAD_STEP })
	})

	test('the glide eases toward the target, faster from further away, and lands exactly', async () => {
		const { glideStep } = await import('./week-wheel')
		const near = glideStep(0, 100, 16) - 0
		const far = glideStep(0, 1000, 16) - 0
		expect(near).toBeGreaterThan(0)
		expect(far).toBeGreaterThan(near * 5)
		expect(glideStep(99.7, 100, 16)).toBe(100)
		expect(glideStep(500, 400, 16)).toBeLessThan(500)
	})
})

describe('the glide never crawls', () => {
	test('every frame moves at least a pixel, and the last pixel lands on the target', async () => {
		const { glideStep } = await import('./week-wheel')
		expect(glideStep(95, 100, 1)).toBe(96)
		expect(glideStep(105, 100, 1)).toBe(104)
		expect(glideStep(99.2, 100, 16)).toBe(100)
		let pos = 0
		let frames = 0
		while (pos !== 600 && frames < 200) {
			pos = glideStep(pos, 600, 16)
			frames++
		}
		// A week of 600px settles within about half a second of 16ms frames.
		expect(frames).toBeLessThan(40)
	})
})

describe('the editor draft in the views', () => {
	test('a multi-day draft settles in the top lane of a full week, ahead of earlier bars', async () => {
		const { layoutRow } = await import('./month-layout')
		const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']
		const bar = (key: string, start: string, end: string, draft = false) =>
			({
				key,
				entry: { file: { path: key }, event: { title: key, ink: false } },
				occurrence: { start, end, allDay: true, startMinutes: null, endMinutes: null, original: start, changed: false },
				color: '#4f6bed',
				...(draft ? { draft: true } : {})
			}) as never
		const shown = [bar('a', '2026-12-14', '2026-12-20'), bar('b', '2026-12-14', '2026-12-20'), bar('draft', '2026-12-16', '2026-12-18', true)]
		const layout = layoutRow(days, shown, 2)
		const draft = layout.bars.find((s: { shown: { key: string } }) => s.shown.key === 'draft') as { lane: number } | undefined
		expect(draft?.lane).toBe(0)
	})
})

describe('a timed one-day draft on a busy day', () => {
	const days = daysFrom('2026-12-14', 7)
	const holiday = one('Holiday', { Start: '2026-12-16' })
	const meeting = one('Meeting', { Start: '2026-12-16T09:00' })
	const draft = one('New event', { Start: '2026-12-16T10:00', End: '2026-12-16T11:00' })

	test('is drawn on its day, ahead of the all-day event and the earlier meeting, with "+2 more"', async () => {
		const { layoutRow } = await import('./month-layout')
		const { withDraft } = await import('./occurrences')
		// Capacity 2 is the wide month's at its smallest (92 px) row.
		const layout = layoutRow(days, withDraft([holiday, meeting], [draft], null), 2)
		expect(layout.items.map((i) => [i.shown.entry.event.title, i.col, i.lane, !!i.shown.draft])).toEqual([['New event', 2, 0, true]])
		expect(layout.more[2]).toBe(2)
	})

	test('still drawn when a day has room for only one lane', async () => {
		const { layoutRow } = await import('./month-layout')
		const { withDraft } = await import('./occurrences')
		const layout = layoutRow(days, withDraft([holiday, meeting], [draft], null), 1)
		expect(layout.items.map((i) => i.shown.entry.event.title)).toEqual(['New event'])
		expect(layout.more[2]).toBe(2)
	})
})

describe('the draft sorted in among the real events', () => {
	const breakfast = one('Breakfast', { Start: '2026-12-10T08:00' })
	const lunch = one('Lunch', { Start: '2026-12-10T12:00' })
	const draft = one('Coffee', { Start: '2026-12-10T10:00' })

	test('a 10:00 draft is listed between the 08:00 and 12:00 events, and the now-line stays below the past one', async () => {
		const { withDraft } = await import('./occurrences')
		const shown = withDraft([breakfast, lunch], [draft], null)
		expect(shown.map((s) => s.entry.event.title)).toEqual(['Breakfast', 'Coffee', 'Lunch'])
		expect(shown.map((s) => !!s.draft)).toEqual([false, true, false])
		// At 09:00 breakfast is over: the line goes below it, not above everything.
		const [today] = scheduleRows(shown, '2026-12-10', '2026-12-10', '2026-12-10', 9 * 60, false, 1)
		expect(today.kind === 'day' && today.nowAt).toBe(1)
	})

	test('the note being edited is left out', async () => {
		const { withDraft } = await import('./occurrences')
		const shown = withDraft([breakfast, lunch], [{ ...lunch, key: 'draft' }], lunch.entry.file.path)
		expect(shown.map((s) => [s.key, !!s.draft])).toEqual([
			[breakfast.key, false],
			['draft', true]
		])
	})
})
