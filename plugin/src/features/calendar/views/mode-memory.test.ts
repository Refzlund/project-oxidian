import { describe, expect, test } from 'bun:test'
import { layoutFor, prune, readModes } from './mode-memory'

describe('the layout each tab was left on', () => {
	test('reads only real layouts, per tab and place', () => {
		const raw = {
			a: { 'Calendar.base||Main': 'week', 'x||y': 'year', z: 3 },
			b: 'nonsense',
			c: { p: 'schedule' }
		}
		expect(readModes(raw)).toEqual({
			a: { 'Calendar.base||Main': 'week' },
			c: { p: 'schedule' }
		})
		expect(readModes(null)).toEqual({})
		expect(readModes('week')).toEqual({})
	})

	test('a closed tab is forgotten, an open one kept', () => {
		const store = {
			open: { p: 'day' as const },
			closed: { p: 'month' as const }
		}
		expect(prune(store, new Set(['open']))).toEqual({ open: { p: 'day' } })
	})
})

describe('which layout a calendar shows', () => {
	const base = { chosenFor: null, at: 'leaf#Calendar.base||Calendar', opensOnChanged: false, remembered: null, opensOn: 'month' as const }

	test('nothing while Bases has not given the view its config', () => {
		expect(layoutFor({ ...base, at: null, remembered: 'week' })).toBeNull()
		expect(layoutFor({ ...base, at: null, opensOnChanged: true })).toBeNull()
	})

	test("at its first place, the tab's memory, even for a view with every option at its default", () => {
		expect(layoutFor({ ...base, remembered: 'week' })).toEqual({ mode: 'week', chosenFor: base.at })
		expect(layoutFor(base)).toEqual({ mode: 'month', chosenFor: base.at })
	})

	test('a data update at the same place leaves a switch the user just made alone', () => {
		expect(layoutFor({ ...base, chosenFor: base.at, remembered: 'week' })).toBeNull()
	})

	test("another view of the base in the same tab reads that view's memory, else its Opens on", () => {
		const home = 'leaf#Calendar.base||Home'
		expect(layoutFor({ ...base, chosenFor: base.at, at: home, opensOn: 'schedule' })).toEqual({ mode: 'schedule', chosenFor: home })
		expect(layoutFor({ ...base, chosenFor: base.at, at: home, remembered: 'day' })).toEqual({ mode: 'day', chosenFor: home })
	})

	test('a changed Opens on moves a tab that has not switched, not one that has', () => {
		expect(layoutFor({ ...base, chosenFor: base.at, opensOnChanged: true, opensOn: 'week' })?.mode).toBe('week')
		expect(layoutFor({ ...base, chosenFor: base.at, opensOnChanged: true, opensOn: 'week', remembered: 'day' })?.mode).toBe('day')
	})

	test('outside a tab (a hover preview) it follows Opens on, and a change to it', () => {
		expect(layoutFor({ ...base, at: '', opensOn: 'week' })).toEqual({ mode: 'week', chosenFor: '' })
		expect(layoutFor({ ...base, chosenFor: '', at: '', opensOn: 'week' })).toBeNull()
		expect(layoutFor({ ...base, chosenFor: '', at: '', opensOnChanged: true, opensOn: 'day' })?.mode).toBe('day')
	})
})
