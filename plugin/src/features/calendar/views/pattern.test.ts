import { describe, expect, test } from 'bun:test'
import { expand, propertyNames, readCalendarSettings } from '@oxidian/calendar'
import { BRING_IN_GROUP, BRING_IN_LABEL, includeText, optionSpecs, readIncludes, readIncludeText, readOptions } from './options'
import { notePropertyOf, readPattern, withPattern } from './pattern'
import { entry } from './test-events'

/** A person's note, read with Start from `Date of Birth`, as a birthday view reads it. */
const person = (properties: Record<string, unknown>) => entry('Ada', properties, propertyNames({ start: ['Date of Birth'] }))

describe("a calendar's own pattern", () => {
	const yearly = readPattern('Every year', 'note.Date of Passing')

	test('reads the rule and the property it stops at; nothing chosen is no pattern', () => {
		expect(yearly?.rule).toEqual({ freq: 'year', interval: 1 })
		expect(yearly?.until).toBe('note.Date of Passing')
		expect(readPattern('', 'note.Date of Passing')).toBeNull()
		expect(readPattern(undefined, undefined)).toBeNull()
		expect(readPattern('every now and then', null)).toBeNull()
		expect(readPattern('Every year', '  ')?.until).toBeNull()
	})

	test('repeats a birthday every year until the date of passing, and marks it read-only', () => {
		const props = { 'Date of Birth': '1990-03-14', 'Date of Passing': '1993-05-01' }
		const shown = withPattern(person(props), yearly, props)
		expect(shown.pattern).toBe('Every year')
		expect(shown.event.until).toBe('1993-05-01')
		const days = expand(shown.event, '1989-01-01', '2000-12-31', 'UTC').map((o) => o.start)
		expect(days).toEqual(['1990-03-14', '1991-03-14', '1992-03-14', '1993-03-14'])
	})

	test('without a date of passing it never stops', () => {
		const props = { 'Date of Birth': '1990-03-14' }
		const shown = withPattern(person(props), yearly, props)
		expect(shown.event.until).toBeNull()
		expect(expand(shown.event, '2030-01-01', '2030-12-31', 'UTC').map((o) => o.start)).toEqual(['2030-03-14'])
	})

	test("a note's own Repeat wins, and no pattern leaves the entry as it is", () => {
		const own = { 'Date of Birth': '1990-03-14', Repeat: 'Every month' }
		const kept = person(own)
		expect(withPattern(kept, yearly, own)).toBe(kept)
		const plain = { 'Date of Birth': '1990-03-14' }
		const untouched = person(plain)
		expect(withPattern(untouched, null, plain)).toBe(untouched)
	})

	test('only a note property can say when it stops', () => {
		expect(notePropertyOf('note.Date of Passing')).toBe('Date of Passing')
		expect(notePropertyOf('Date of Passing')).toBe('Date of Passing')
		expect(notePropertyOf('file.mtime')).toBeNull()
		expect(notePropertyOf('formula.end')).toBeNull()
	})
})

describe('the view options for patterns and brought-in calendars', () => {
	const settings = readCalendarSettings({})

	test('are read back from the base', () => {
		const saved: Record<string, unknown> = { repeatAll: 'Every year', repeatUntil: 'note.Date of Passing', bringIn: ['People/Family.base#Birthdays', 'Holidays.base'] }
		const o = readOptions((k) => saved[k], settings, false)
		expect(o.pattern?.text).toBe('Every year')
		expect(o.includes).toEqual([
			{ base: 'People/Family.base', view: 'Birthdays' },
			{ base: 'Holidays.base', view: '' }
		])
		expect(readOptions(() => undefined, settings, false)).toMatchObject({ pattern: null, includes: [] })
	})

	test("each list item is a base and, after the last #, its view; blanks and repeats are dropped", () => {
		expect(readIncludeText('A#b/Family.base#Name days')).toEqual({ base: 'A#b/Family.base', view: 'Name days' })
		expect(readIncludeText('[[Holidays]]')).toEqual({ base: 'Holidays', view: '' })
		expect(readIncludeText('  ')).toBeNull()
		expect(readIncludeText('#Birthdays')).toBeNull()
		expect(readIncludes(['Holidays.base', 'Holidays.base', '', 3], undefined, undefined)).toEqual([{ base: 'Holidays.base', view: '' }])
		for (const item of ['People/Family.base#Birthdays', 'Holidays.base']) expect(includeText(readIncludeText(item)!)).toBe(item)
	})

	test("the first version's single choice is still brought in, after the list, once", () => {
		const legacy = readIncludes(['Holidays.base'], 'People/Family.base', 'Birthdays')
		expect(legacy).toEqual([
			{ base: 'Holidays.base', view: '' },
			{ base: 'People/Family.base', view: 'Birthdays' }
		])
		expect(readIncludes(['People/Family.base#Birthdays'], 'People/Family.base', 'Birthdays')).toHaveLength(1)
		expect(readIncludes(undefined, '', 'Birthdays')).toEqual([])
	})

	test('every view offers both groups, the calendars as one list', () => {
		for (const kind of ['month', 'week', 'schedule'] as const) {
			const groups = optionSpecs(kind).filter((s) => s.type === 'group').map((s) => s.displayName)
			expect(groups).toContain('Repeat every entry')
			expect(groups).toContain(BRING_IN_GROUP)
		}
		const items = optionSpecs('month').flatMap((s) => (s.type === 'group' ? s.items : [s]))
		expect(items.find((s) => s.key === 'bringIn')).toMatchObject({ type: 'multitext', displayName: BRING_IN_LABEL })
		const repeat = items.find((s) => s.key === 'repeatAll')
		// Every choice offered is a rule the engine reads (or "Don't").
		if (repeat?.type !== 'dropdown') throw new Error('Repeat should be a dropdown')
		for (const value of Object.keys(repeat.options)) expect(value === '' || readPattern(value, null) !== null).toBe(true)
	})
})
