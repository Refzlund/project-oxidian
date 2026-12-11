import { describe, expect, test } from 'bun:test'
import type { Occurrence } from '@oxidian/calendar'
import type { Placed } from './entries'
import { layoutDay, snapMinutes } from './time-grid'

const occ = (start: string, startMinutes: number | null, end: string, endMinutes: number | null): Occurrence => ({
	original: start,
	start,
	startMinutes,
	end,
	endMinutes,
	allDay: startMinutes === null,
	changed: false,
	first: true
})
const placed = (title: string, o: Occurrence) => ({ entry: { event: { title } }, occ: o }) as unknown as Placed
const D = '2026-12-11'

describe('one day of the time grid', () => {
	test('blocks that do not overlap each take the whole width', () => {
		const blocks = layoutDay([placed('a', occ(D, 480, D, 540)), placed('b', occ(D, 600, D, 660))], D)
		expect(blocks.map((b) => [b.top, b.bottom, b.column, b.columns])).toEqual([
			[480, 540, 0, 1],
			[600, 660, 0, 1]
		])
	})

	test('overlapping blocks sit side by side, and a free column is reused', () => {
		const blocks = layoutDay(
			[placed('long', occ(D, 480, D, 720)), placed('mid', occ(D, 540, D, 600)), placed('late', occ(D, 615, D, 700)), placed('after', occ(D, 780, D, 840))],
			D
		)
		const by = Object.fromEntries(blocks.map((b) => [b.placed.entry.event.title, [b.column, b.columns]]))
		expect(by).toEqual({ long: [0, 2], mid: [1, 2], late: [1, 2], after: [0, 1] })
	})

	test('a short event still claims its drawn height, so the next one does not hide under it', () => {
		const blocks = layoutDay([placed('5 min', occ(D, 600, D, 605)), placed('next', occ(D, 610, D, 640))], D)
		expect(blocks.map((b) => b.columns)).toEqual([2, 2])
	})

	test('events across midnight are clipped to the day and say they continue', () => {
		const night = placed('night', occ('2026-12-10', 1320, D, 120))
		const [today] = layoutDay([night], D)
		expect([today.top, today.bottom, today.continuesBefore, today.continuesAfter]).toEqual([0, 120, true, false])
		const [yesterday] = layoutDay([night], '2026-12-10')
		expect([yesterday.top, yesterday.bottom, yesterday.continuesAfter]).toEqual([1320, 1440, true])
	})

	test('all-day occurrences are not blocks', () => {
		expect(layoutDay([placed('holiday', occ(D, null, D, null))], D)).toEqual([])
	})

	test('dragging snaps to 15 minutes within the day', () => {
		expect(snapMinutes(487)).toBe(480)
		expect(snapMinutes(488)).toBe(495)
		expect(snapMinutes(-20)).toBe(0)
		expect(snapMinutes(1500)).toBe(1440)
	})
})
