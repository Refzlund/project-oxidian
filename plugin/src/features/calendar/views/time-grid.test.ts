import { describe, expect, test } from 'bun:test'
import { packColumns, segmentsOn, snap, minutesAtY } from './time-grid'
import { layoutRow } from './month-layout'
import { lastsADay } from '@oxidian/calendar'
import { shownOf } from './test-events'
import { daysFrom } from './weeks'
import { one } from './test-events'

describe('segmentsOn', () => {
	test('cuts an overnight event at midnight on both days', () => {
		const night = one('Night', { Start: '2026-12-10T22:00', End: '2026-12-11T02:00' })
		expect(segmentsOn('2026-12-10', [night])).toMatchObject([{ start: 1320, end: 1440, fromBefore: false, intoAfter: true }])
		expect(segmentsOn('2026-12-11', [night])).toMatchObject([{ start: 0, end: 120, fromBefore: true, intoAfter: false }])
	})

	test('an event ending at the next midnight is drawn on its own day only, with a resize handle', () => {
		const late = one('Late', { Start: '2026-12-10T22:00', End: '2026-12-11T00:00' })
		expect(segmentsOn('2026-12-10', [late])).toMatchObject([{ start: 1320, end: 1440, intoAfter: false }])
		expect(segmentsOn('2026-12-11', [late])).toEqual([])
	})

	test('all-day events and handwriting are not in the hours', () => {
		expect(segmentsOn('2026-12-10', [one('A', { Start: '2026-12-10' }), one('I', { Start: '2026-12-10T10:00', Ink: true })])).toEqual([])
	})
})

describe('packColumns', () => {
	const seg = (start: number, end: number, name = `${start}`) => ({
		...segmentsOn('2026-12-10', [one(name, { Start: '2026-12-10T00:00', End: '2026-12-10T01:00' })])[0],
		start,
		end
	})

	test('events that do not overlap take the whole width', () => {
		const placed = packColumns([seg(540, 600), seg(600, 660)])
		expect(placed.map((p) => [p.left, p.width])).toEqual([
			[0, 1],
			[0, 1]
		])
	})

	test('overlapping events sit side by side', () => {
		const placed = packColumns([seg(540, 660, 'a'), seg(570, 630, 'b'), seg(600, 720, 'c')])
		expect(placed.map((p) => [p.start, p.left, p.width])).toEqual([
			[540, 0, 1 / 3],
			[570, 1 / 3, 1 / 3],
			[600, 2 / 3, 1 / 3]
		])
	})

	test('an event does not widen into a column still in use', () => {
		// a and b overlap (2 columns); c follows b only and may not widen into a's column while a runs.
		const placed = packColumns([seg(540, 720, 'a'), seg(540, 600, 'b'), seg(600, 660, 'c'), seg(720, 780, 'd')])
		const byStart = Object.fromEntries(placed.map((p) => [`${p.start}-${p.end}`, [p.left, p.width]]))
		expect(byStart['540-720']).toEqual([0, 0.5])
		expect(byStart['540-600']).toEqual([0.5, 0.5])
		expect(byStart['600-660']).toEqual([0.5, 0.5])
		// d starts a new cluster.
		expect(byStart['720-780']).toEqual([0, 1])
	})

	test('a later event widens into a column that has emptied', () => {
		// a, b and c start together (3 columns); d follows b and c, so it takes b's column and c's too.
		const placed = packColumns([seg(540, 720, 'a'), seg(540, 600, 'b'), seg(540, 600, 'c'), seg(600, 660, 'd')])
		const d = placed.find((p) => p.start === 600)
		expect([d?.left, d?.width]).toEqual([1 / 3, 2 / 3])
	})

	test('a zero-length event still takes room', () => {
		const placed = packColumns([seg(600, 600, 'z'), seg(605, 660, 'y')])
		expect(placed.map((p) => p.width)).toEqual([0.5, 0.5])
	})
})

describe('snapping', () => {
	test('15-minute steps, or whole minutes with Shift', () => {
		expect(snap(607)).toBe(600)
		expect(snap(608)).toBe(615)
		expect(snap(607.4, 15, false)).toBe(607)
		expect(minutesAtY(96, 48)).toBe(120)
	})
})

describe('entries lasting a day or more (Arthur, 2026-12-17)', () => {
	test('a timed entry of 24 hours or more is only in the all-day row; a shorter one over midnight stays in the hours', () => {
		const trip = shownOf('Trip', { Start: '2026-12-25T03:00', End: '2027-01-01T11:00' }, '2026-12-21', '2027-01-03')[0]
		const overnight = shownOf('Night', { Start: '2026-12-21T22:00', End: '2026-12-22T20:00' }, '2026-12-21', '2027-01-03')[0]
		const exactlyADay = shownOf('Day', { Start: '2026-12-23T09:00', End: '2026-12-24T09:00' }, '2026-12-21', '2027-01-03')[0]

		expect(lastsADay(trip.occurrence)).toBe(true)
		expect(lastsADay(exactlyADay.occurrence)).toBe(true)
		expect(lastsADay(overnight.occurrence)).toBe(false)
		for (const day of ['2026-12-25', '2026-12-28', '2027-01-01']) expect(segmentsOn(day, [trip])).toEqual([])
		expect(segmentsOn('2026-12-22', [overnight])).toMatchObject([{ start: 0, end: 1200, fromBefore: true }])

		const week = daysFrom('2026-12-21', 7)
		const row = layoutRow(week, [overnight, exactlyADay, trip], 3, false)
		expect(row.bars.map((b) => [b.shown.entry.event.title, b.startCol, b.endCol])).toEqual([
			['Day', 2, 3],
			['Trip', 4, 6]
		])
		// The month view keeps every entry over midnight as a bar.
		expect(layoutRow(week, [overnight, trip], 3).bars.map((b) => b.shown.entry.event.title)).toEqual(['Night', 'Trip'])
	})
})
