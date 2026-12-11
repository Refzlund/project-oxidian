import { describe, expect, test } from 'bun:test'
import { draggedRange, inEventClock, movedInGrid, resizedInGrid, sameTimes, shiftedByDays } from './moves'
import { one } from './test-events'

describe('month drag', () => {
	test('moves by whole days, keeping times', () => {
		const o = one('Lunch', { Start: '2026-12-10T12:00', End: '2026-12-10T13:30' }).occurrence
		expect(shiftedByDays(o, 3)).toEqual({ start: '2026-12-13', startMinutes: 720, end: '2026-12-13', endMinutes: 810 })
		const trip = one('Trip', { Start: '2026-12-30', End: '2027-01-02' }).occurrence
		expect(shiftedByDays(trip, -1)).toEqual({ start: '2026-12-29', startMinutes: null, end: '2027-01-01', endMinutes: null })
	})
})

describe('hours drag', () => {
	const o = one('Meeting', { Start: '2026-12-10T09:00', End: '2026-12-10T10:00' }).occurrence

	test('moves by days and minutes, snapping the new start to 15 minutes', () => {
		expect(movedInGrid(o, 1, 37, true)).toEqual({ start: '2026-12-11', startMinutes: 570, end: '2026-12-11', endMinutes: 630 })
		expect(movedInGrid(o, 1, 38, true)).toMatchObject({ startMinutes: 585 })
		expect(movedInGrid(o, 0, 37, false)).toEqual({ start: '2026-12-10', startMinutes: 577, end: '2026-12-10', endMinutes: 637 })
	})

	test('moving past midnight carries into the next day', () => {
		expect(movedInGrid(o, 0, 15 * 60, true)).toEqual({ start: '2026-12-11', startMinutes: 0, end: '2026-12-11', endMinutes: 60 })
	})

	test('resizing changes the end, never shorter than 15 minutes, and may cross days', () => {
		expect(resizedInGrid(o, '2026-12-10', 652, true)).toMatchObject({ end: '2026-12-10', endMinutes: 645 })
		expect(resizedInGrid(o, '2026-12-10', 500, true)).toMatchObject({ end: '2026-12-10', endMinutes: 555 })
		expect(resizedInGrid(o, '2026-12-11', 60, true)).toMatchObject({ end: '2026-12-11', endMinutes: 60 })
	})

	test('a drag over empty hours, and a plain click', () => {
		expect(draggedRange(605, 548, true)).toEqual({ start: 540, end: 615 })
		expect(draggedRange(600, 602, true)).toEqual({ start: 600, end: 660 })
		expect(draggedRange(1430, 1431, true)).toEqual({ start: 1380, end: 1440 })
	})

	test('sameTimes spots a drag that came back', () => {
		expect(sameTimes(o, movedInGrid(o, 0, 4, true))).toBe(true)
		expect(sameTimes(o, movedInGrid(o, 0, 8, true))).toBe(false)
	})
})

describe('time zones', () => {
	test('a dropped time goes back into the event zone', () => {
		const event = { zone: 'Asia/Tokyo', allDay: false }
		// 10:00 in Copenhagen (UTC+1 in December) is 18:00 in Tokyo.
		const times = { start: '2026-12-10', startMinutes: 600, end: '2026-12-10', endMinutes: 660 }
		expect(inEventClock(event, 'Europe/Copenhagen', times)).toEqual({ start: '2026-12-10', startMinutes: 1080, end: '2026-12-10', endMinutes: 1140 })
		expect(inEventClock({ zone: null, allDay: false }, 'Europe/Copenhagen', times)).toBe(times)
		const allDay = { start: '2026-12-10', startMinutes: null, end: '2026-12-10', endMinutes: null }
		expect(inEventClock(event, 'Europe/Copenhagen', allDay)).toBe(allDay)
	})
})
