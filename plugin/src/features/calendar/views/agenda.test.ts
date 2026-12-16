import { describe, expect, test } from 'bun:test'
import { readEvent } from '@oxidian/calendar'
import { agendaFor, type AgendaNote } from './agenda'
import { deadlineOfShown, deadlinesByEntry } from './deadlines'
import type { CalendarEntry } from '../host'
import type { Shown } from './occurrences'

const zone = 'Europe/Copenhagen'
const note = (path: string, props: Record<string, unknown>): AgendaNote => ({ ...readEvent(props, path)!, path })

describe('agendaFor', () => {
	const notes = [
		note('Trip', { Start: '2026-12-21', End: '2026-12-23', Deadline: 7, Color: '#00aa00' }),
		note('Tax', { Start: '2026-12-14', Deadline: 30 }),
		note('Gym', { Start: '2026-12-16T18:00', Repeat: 'Every day' }),
		note('Far', { Start: '2027-02-01', Deadline: 7 })
	]
	const agenda = agendaFor(notes, '2026-12-16', 12 * 60, zone, 14, '#4a90d9')

	test('deadlines present now, overdue first, with the note colour or the default', () => {
		expect(agenda.deadlines.map((d) => [d.path, d.state.countdown, d.color])).toEqual([
			['Tax', '2d late', '#4a90d9'],
			['Trip', '5d', '#00aa00']
		])
	})

	test('days list today always, each entry on every day it covers, a deadline on its due day with its state', () => {
		const trip = agenda.days.filter((d) => d.items.some((i) => i.path === 'Trip')).map((d) => d.day)
		expect(trip).toEqual(['2026-12-21', '2026-12-22', '2026-12-23'])
		expect(agenda.days[0].day).toBe('2026-12-16')
		expect(agenda.days.find((d) => d.day === '2026-12-21')!.items.find((i) => i.path === 'Trip')!.deadline?.stage).toBe('soon')
		expect(agenda.days.find((d) => d.day === '2026-12-17')!.items.map((i) => i.path)).toEqual(['Gym'])
	})

	test('an empty today still shows', () => {
		expect(agendaFor([], '2026-12-16', 0, zone, 14, '#000000').days).toEqual([{ day: '2026-12-16', items: [] }])
	})
})

describe('deadlineOfShown', () => {
	test('only the due occurrence of a present deadline is a tag; the draft never is', () => {
		// Weekly from Tue 1 Dec with a 3-day lead-up: on Wed 16 Dec the next, Tue 22 Dec, isn't present yet.
		const entry = { event: readEvent({ Start: '2026-12-01', Repeat: 'Every week', Deadline: 3 }, 'Weekly')! } as CalendarEntry
		expect(deadlinesByEntry([entry], '2026-12-16', 12 * 60, zone).size).toBe(0)
		// On Sun 20 Dec it is (2 days left): only the 22nd is the tag, not the 15th or the 29th.
		const byEntry = deadlinesByEntry([entry], '2026-12-20', 12 * 60, zone)
		const shownOn = (day: string, draft = false) => ({ key: day, entry, color: '#000', occurrence: { original: day }, ...(draft ? { draft } : {}) }) as unknown as Shown
		expect(deadlineOfShown(byEntry, shownOn('2026-12-22'))?.countdown).toBe('2d')
		expect(deadlineOfShown(byEntry, shownOn('2026-12-15'))).toBeNull()
		expect(deadlineOfShown(byEntry, shownOn('2026-12-29'))).toBeNull()
		expect(deadlineOfShown(byEntry, shownOn('2026-12-22', true))).toBeNull()
		const soon = { event: readEvent({ Start: '2026-12-17', Deadline: 3 }, 'Soon')! } as CalendarEntry
		const map = deadlinesByEntry([soon], '2026-12-16', 12 * 60, zone)
		const shown = { key: 'x', entry: soon, color: '#000', occurrence: { original: '2026-12-17' } } as unknown as Shown
		expect(deadlineOfShown(map, shown)?.countdown).toBe('Tomorrow')
		expect(deadlineOfShown(map, { ...shown, draft: true })).toBeNull()
	})
})
