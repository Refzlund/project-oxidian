import { describe, expect, test } from 'bun:test'
import { planNote, renameKeys, setUpBase } from './plan'

describe('Convert calendar properties', () => {
	test('lists the renames of notes in Calendar/', () => {
		expect(planNote('Calendar/Entries/Move address in Borger.dk.md', { 'Start Date': '2027-01-01', tags: ['x'] })).toEqual({
			path: 'Calendar/Entries/Move address in Borger.dk.md',
			renames: [{ from: 'Start Date', to: 'Start', value: '2027-01-01' }],
			skipped: []
		})
	})

	test('leaves notes outside Calendar/, and notes with nothing to convert', () => {
		expect(planNote('Notes/Plan.md', { 'Start Date': '2027-01-01' })).toBeNull()
		expect(planNote('Calendar/x.md', { Start: '2027-01-01' })).toBeNull()
		expect(planNote('Calendar/x.md', undefined)).toBeNull()
	})

	test('any capitals; a note that already has the new name is listed but skipped', () => {
		const plan = planNote('Calendar/x.md', { 'start date': '2027-01-01', 'END DATE': '2027-01-02', End: '2027-01-03' })
		expect(plan?.renames).toEqual([{ from: 'start date', to: 'Start', value: '2027-01-01' }])
		expect(plan?.skipped).toEqual(['END DATE: the note already has End'])
	})

	test('renames in place, keeping the order, and back again (undo)', () => {
		const fm: Record<string, unknown> = { a: 1, 'Start Date': '2027-01-01', b: 2, 'End Date': '2027-01-02' }
		const done = renameKeys(fm, [
			{ from: 'Start Date', to: 'Start' },
			{ from: 'End Date', to: 'End' }
		])
		expect(Object.entries(fm)).toEqual([
			['a', 1],
			['Start', '2027-01-01'],
			['b', 2],
			['End', '2027-01-02']
		])
		renameKeys(fm, done.map(({ from, to }) => ({ from: to, to: from })))
		expect(Object.keys(fm)).toEqual(['a', 'Start Date', 'b', 'End Date'])
	})

	test('never overwrites a property that appeared meanwhile', () => {
		const fm: Record<string, unknown> = { 'Start Date': '2027-01-01', Start: '2028-01-01' }
		expect(renameKeys(fm, [{ from: 'Start Date', to: 'Start' }])).toEqual([])
		expect(fm).toEqual({ 'Start Date': '2027-01-01', Start: '2028-01-01' })
	})
})

describe('Set up calendar base', () => {
	// This vault's base today.
	const vaultBase = {
		model: { version: 1, kind: 'Table', columns: [] },
		pluginVersion: '1.0.0',
		views: [{ type: 'calendar', name: 'View', startDate: 'note.start date' }]
	}

	test('adds the filter and a Calendar view, keeping everything else', () => {
		const { base, changes } = setUpBase(vaultBase)
		expect(base).toEqual({
			model: { version: 1, kind: 'Table', columns: [] },
			pluginVersion: '1.0.0',
			views: [
				{ type: 'calendar', name: 'View', startDate: 'note.start date' },
				{ type: 'oxidian-calendar', name: 'Calendar' }
			],
			filters: { and: ['file.inFolder("Calendar")', 'file.hasProperty("Start")'] }
		})
		expect(changes).toHaveLength(2)
	})

	test('adds no Calendar view to a base that still has an old calendar view', () => {
		const { base } = setUpBase({ views: [{ type: 'oxidian-calendar-week', name: 'Week' }] })
		expect(base.views).toEqual([{ type: 'oxidian-calendar-week', name: 'Week' }])
	})

	test('running it twice changes nothing', () => {
		const once = setUpBase(vaultBase).base
		const twice = setUpBase(once)
		expect(twice.base).toEqual(once)
		expect(twice.changes).toEqual([])
	})

	test('an existing filter is kept inside the and', () => {
		expect(setUpBase({ filters: { or: ['a', 'b'] } }).base.filters).toEqual({ and: [{ or: ['a', 'b'] }, 'file.inFolder("Calendar")', 'file.hasProperty("Start")'] })
		expect(setUpBase({ filters: { and: ['file.inFolder("Calendar")'] } }).base.filters).toEqual({ and: ['file.inFolder("Calendar")', 'file.hasProperty("Start")'] })
	})

	test('an empty file gets a whole base; a view name in use gets a number', () => {
		expect(setUpBase(null).base.views).toHaveLength(1)
		const named = setUpBase({ views: [{ type: 'table', name: 'Calendar' }] }).base.views as { name: string }[]
		expect(named.map((v) => v.name)).toEqual(['Calendar', 'Calendar 2'])
	})
})

describe('the start filter follows the vault’s Start list', () => {
	test('one name gives one hasProperty; aliases give an or, and an existing or is not added twice', () => {
		expect(setUpBase(null).base.filters).toEqual({ and: ['file.inFolder("Calendar")', 'file.hasProperty("Start")'] })
		const aliased = setUpBase(null, ['Start Date', 'Start']).base
		expect(aliased.filters).toEqual({ and: ['file.inFolder("Calendar")', { or: ['file.hasProperty("Start Date")', 'file.hasProperty("Start")'] }] })
		expect(setUpBase(aliased, ['Start Date', 'Start']).changes).toEqual([])
	})
})

describe('re-running Set up calendar base after the Start list grows', () => {
	test('the old hasProperty("Start") is replaced, so it no longer hides Start Date notes; other filters stay', () => {
		const old = setUpBase(null).base
		old.filters = { and: [...(old.filters as { and: unknown[] }).and, 'Status != "done"'] }
		const { base, changes } = setUpBase(old, ['Start Date', 'Start'])
		expect(base.filters).toEqual({ and: ['file.inFolder("Calendar")', 'Status != "done"', { or: ['file.hasProperty("Start Date")', 'file.hasProperty("Start")'] }] })
		expect(changes).toEqual(['Filter: file.hasProperty("Start Date") or file.hasProperty("Start")'])
	})

	test('a hasProperty on a property that is not in the Start list is kept', () => {
		const { base } = setUpBase({ filters: { and: ['file.inFolder("Calendar")', 'file.hasProperty("Due")'] } }, ['Start Date', 'Start'])
		expect((base.filters as { and: unknown[] }).and).toContain('file.hasProperty("Due")')
	})
})
