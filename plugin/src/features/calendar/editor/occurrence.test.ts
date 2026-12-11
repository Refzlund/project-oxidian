import { describe, expect, test } from 'bun:test'
import { readEvent, toInstant } from '@oxidian/calendar'
import { firstOccurrence, nextOccurrence } from './occurrence'

const ZONE = 'Europe/Copenhagen'
const at = (day: string, hh: number) => toInstant(day, hh * 60, ZONE)

describe('nextOccurrence', () => {
	const gym = readEvent({ Start: '2026-12-15T18:00', End: '2026-12-15T19:00', Repeat: 'Every week on Tue and Thu' }, 'Gym')!

	test('the one happening now', () => {
		expect(nextOccurrence(gym, at('2026-12-17', 18), ZONE).start).toBe('2026-12-17')
	})

	test('once over, the next one', () => {
		expect(nextOccurrence(gym, at('2026-12-17', 20), ZONE).start).toBe('2026-12-22')
	})

	test('a past one-off opens at its start', () => {
		const once = readEvent({ Start: '2025-01-01' }, 'Old')!
		const o = nextOccurrence(once, at('2026-12-17', 12), ZONE)
		expect([o.start, o.first, o.allDay]).toEqual(['2025-01-01', true, true])
	})

	test('a paused first repetition still gives the start', () => {
		const paused = readEvent({ Start: '2026-12-15', Repeat: 'Every day', 'Repeat Pauses': ['2026-12-15'] }, 'x')!
		expect(firstOccurrence(paused, ZONE).original).toBe('2026-12-15')
	})
})
