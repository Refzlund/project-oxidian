import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, eventColor, readCalendarSettings } from '@oxidian/calendar'
import { byDay, compareShown, lastDayOf, OccurrenceIndex, spansDays, textOn } from './occurrences'
import { entry, one } from './test-events'

const settings = readCalendarSettings({ 'Default Color': '4f6bed' })

describe('colours', () => {
	test("an event's own Color wins (with or without #); else its Colour by value's colour; else the default", () => {
		const own = entry('c', { Start: '2026-12-10', Color: 'e8710a' })
		expect(eventColor(settings, { ...own, colorValue: 'Work' })).toBe('#e8710a')
		expect(eventColor(settings, entry('t', { Start: '2026-12-10', Color: 'tomato' }))).toBe('tomato')
		const plain = entry('b', { Start: '2026-12-10', Calendar: 'Work' })
		// A Calendar property is ordinary metadata: it colours nothing by itself.
		expect(eventColor(settings, plain)).toBe('#4f6bed')
		const byWork = eventColor(settings, { ...plain, colorValue: 'Work' })
		expect(byWork).not.toBe('#4f6bed')
		// The same value has the same colour, whatever its capitals.
		expect(eventColor(settings, { ...plain, colorValue: 'work' })).toBe(byWork)
	})

	test('bar text is dark on light colours and white on dark ones', () => {
		expect(textOn('#ffeb3b')).toBe('#1a1a1a')
		expect(textOn('#3949ab')).toBe('#ffffff')
		expect(textOn('#fff')).toBe('#1a1a1a')
		expect(textOn('rebeccapurple')).toBe('#ffffff')
	})
})

describe('spans', () => {
	test('a timed event ending at midnight ends the day before', () => {
		const o = one('late', { Start: '2026-12-10T22:00', End: '2026-12-11T00:00' }).occurrence
		expect(lastDayOf(o)).toBe('2026-12-10')
		expect(spansDays(o)).toBe(false)
		expect(spansDays(one('night', { Start: '2026-12-10T22:00', End: '2026-12-11T02:00' }).occurrence)).toBe(true)
		expect(spansDays(one('trip', { Start: '2026-12-10', End: '2026-12-12' }).occurrence)).toBe(true)
	})
})

describe('OccurrenceIndex', () => {
	const weekly = entry('Gym', { Start: '2026-12-01T18:00', Repeat: 'Every week on Tue and Thu' })
	const trip = entry('Trip', { Start: '2026-12-26', End: '2027-01-03' })
	const work = entry('Standup', { Start: '2026-12-01T09:00', Repeat: 'Every weekday', Calendar: 'Work' })

	test('lists repetitions in a range, once each, sorted', () => {
		const index = new OccurrenceIndex([weekly, trip], settings, 'Europe/Copenhagen')
		const shown = index.between('2026-12-07', '2026-12-13')
		expect(shown.map((s) => s.occurrence.start)).toEqual(['2026-12-08', '2026-12-10'])
		const across = index.between('2026-12-20', '2027-01-10')
		// The trip crosses a block boundary but is listed once.
		expect(across.filter((s) => s.entry === trip)).toHaveLength(1)
	})

	test('caches blocks: asking again expands nothing new', () => {
		const index = new OccurrenceIndex([weekly], settings, 'Europe/Copenhagen')
		index.between('2026-12-01', '2026-12-31')
		const blocks = index.expandedBlocks
		index.between('2026-12-05', '2026-12-20')
		expect(index.expandedBlocks).toBe(blocks)
	})

	test('nothing is hidden by a Calendar property: which notes show is the base filter', () => {
		const all = new OccurrenceIndex([weekly, work], DEFAULT_SETTINGS, 'Europe/Copenhagen')
		const paths = new Set(all.between('2026-12-07', '2026-12-13').map((s) => s.entry.file.path))
		expect(paths.size).toBe(2)
	})

	test('a range ending before it starts is empty', () => {
		expect(new OccurrenceIndex([weekly], settings, 'UTC').between('2026-12-10', '2026-12-09')).toEqual([])
	})
})

describe('byDay and order', () => {
	test('a multi-day event is listed on every day it covers, first; then all-day, then by time', () => {
		const trip = one('Trip', { Start: '2026-12-09', End: '2026-12-11' })
		const lunch = one('Lunch', { Start: '2026-12-10T12:00' })
		const breakfast = one('Breakfast', { Start: '2026-12-10T08:00' })
		const holiday = one('Holiday', { Start: '2026-12-10' })
		const sorted = [lunch, holiday, breakfast, trip].sort(compareShown)
		const days = byDay(sorted, '2026-12-01', '2026-12-31')
		expect(days.get('2026-12-10')?.map((s) => s.entry.event.title)).toEqual(['Trip', 'Holiday', 'Breakfast', 'Lunch'])
		expect(days.get('2026-12-11')?.map((s) => s.entry.event.title)).toEqual(['Trip'])
		expect(days.has('2026-12-12')).toBe(false)
	})

	test('the view’s Sort (Bases’ toolbar) decides between entries starting at the same moment, before the title', () => {
		const keys = [{ property: 'note.Priority', direction: 'DESC' as const }]
		/** One occurrence with its place in a Sort by Priority, high first. */
		const ranked = (name: string, start: string, priority: number | null) => {
			const s = one(name, { Start: start })
			return { ...s, entry: { ...s.entry, sort: { keys, values: [priority] } } }
		}
		const list = [ranked('A', '2026-12-10T09:00', 1), ranked('B', '2026-12-10T09:00', 5), ranked('C', '2026-12-10T09:00', null), ranked('D', '2026-12-10T08:00', 0), ranked('E', '2026-12-10', 1), ranked('F', '2026-12-10', 2)]
		expect([...list].sort(compareShown).map((s) => s.entry.event.title)).toEqual(['F', 'E', 'D', 'B', 'A', 'C'])
	})
})
