import { describe, expect, test } from 'bun:test'
import { layoutRow } from './month-layout'
import { compareShown, type Shown } from './occurrences'
import { one } from './test-events'
import { daysFrom } from './weeks'

const week = daysFrom('2026-12-07', 7)
const sorted = (list: Shown[]) => [...list].sort(compareShown)
const title = (s: Shown) => s.entry.event.title

describe('layoutRow', () => {
	test('bars stretch across days in one lane; timed events take the lanes left', () => {
		const trip = one('Trip', { Start: '2026-12-08', End: '2026-12-10' })
		const lunch = one('Lunch', { Start: '2026-12-09T12:00' })
		const dinner = one('Dinner', { Start: '2026-12-11T19:00' })
		const row = layoutRow(week, sorted([trip, lunch, dinner]), 4)
		expect(row.bars).toHaveLength(1)
		expect(row.bars[0]).toMatchObject({ lane: 0, startCol: 1, endCol: 3, continuesBefore: false, continuesAfter: false })
		expect(row.items.map((i) => [title(i.shown), i.col, i.lane])).toEqual([
			['Lunch', 2, 1],
			['Dinner', 4, 0]
		])
		expect(row.more).toEqual([0, 0, 0, 0, 0, 0, 0])
	})

	test('a bar crossing the row ends is open on both sides and clipped to the row', () => {
		const long = one('Long', { Start: '2026-12-01', End: '2026-12-20' })
		const row = layoutRow(week, [long], 3)
		expect(row.bars[0]).toMatchObject({ startCol: 0, endCol: 6, continuesBefore: true, continuesAfter: true })
	})

	test('overlapping bars stack; longer and earlier first', () => {
		const a = one('A', { Start: '2026-12-08', End: '2026-12-09' })
		const b = one('B', { Start: '2026-12-07', End: '2026-12-12' })
		const c = one('C', { Start: '2026-12-10', End: '2026-12-11' })
		const row = layoutRow(week, sorted([a, b, c]), 5)
		const lanes = Object.fromEntries(row.bars.map((s) => [title(s.shown), s.lane]))
		expect(lanes).toEqual({ B: 0, A: 1, C: 1 })
	})

	test('a full day shows "+N more" in its last lane and cuts bars that run under it', () => {
		const bar = one('Bar', { Start: '2026-12-07', End: '2026-12-09' })
		const items = ['08:00', '09:00', '10:00'].map((t, i) => one(`E${i}`, { Start: `2026-12-08T${t}` }))
		const row = layoutRow(week, sorted([bar, ...items]), 3)
		// Tuesday wants 4 lanes, has 3: two drawn, "+2 more".
		expect(row.visibleLanes[1]).toBe(2)
		expect(row.more[1]).toBe(2)
		expect(row.items.filter((i) => i.col === 1).map((i) => title(i.shown))).toEqual(['E0'])
		// The bar sits in lane 0, which stays visible everywhere, so it isn't cut.
		expect(row.bars).toHaveLength(1)

		const squeezed = layoutRow(week, sorted([bar, ...items]), 1)
		// With one lane, Tuesday shows only "+N more": the bar is cut into Monday and Wednesday.
		expect(squeezed.bars.map((s) => [s.startCol, s.endCol, s.continuesBefore, s.continuesAfter])).toEqual([
			[0, 0, false, true],
			[2, 2, true, false]
		])
		expect(squeezed.more[1]).toBe(4)
	})

	test('handwriting never takes a lane', () => {
		const ink = one('Ink', { Start: '2026-12-10', Ink: true })
		const row = layoutRow(week, [ink], 3)
		expect(row.bars).toEqual([])
		expect(row.ink[3].map(title)).toEqual(['Ink'])
	})

	test('the all-day row of the week view leaves timed events out and reports the lanes it needs', () => {
		const a = one('A', { Start: '2026-12-08' })
		const b = one('B', { Start: '2026-12-08' })
		const t = one('T', { Start: '2026-12-08T09:00' })
		const row = layoutRow(week, sorted([a, b, t]), Infinity, false)
		expect(row.items).toEqual([])
		expect(row.lanesWanted).toBe(2)
	})
})
