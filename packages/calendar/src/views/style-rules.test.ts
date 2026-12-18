import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '../calendars'
import { readEvent } from '../event'
import { eventColor } from './view-entries'
import { applies, holds, readRules, styleFor, valuesOf, type Condition, type StyleRule } from './style-rules'

/** A person's values, as a view reads them. */
const person = (values: Record<string, string[]>) => (property: string) => values[property] ?? []

const rule = (over: Partial<StyleRule>): StyleRule => ({ match: 'all', conditions: [], icons: [], prefix: '', color: '', ...over })
const when = (property: string, operator: Condition['operator'], value = ''): Condition => ({ property, operator, value })

describe('a condition', () => {
	const ada = person({ 'note.Nationality': ['[[Denmark]]', 'Poland'], 'file.name': ['Ada Lovelace'] })

	test('compares as text, capitals ignored, links by their target, lists by any item', () => {
		expect(holds(when('note.Nationality', 'is', 'denmark'), ada)).toBe(true)
		expect(holds(when('note.Nationality', 'is', 'Poland'), ada)).toBe(true)
		expect(holds(when('note.Nationality', 'is', 'Sweden'), ada)).toBe(false)
		expect(holds(when('note.Nationality', 'is not', 'Sweden'), ada)).toBe(true)
		expect(holds(when('note.Nationality', 'is not', 'Poland'), ada)).toBe(false)
		expect(holds(when('file.name', 'contains', 'love'), ada)).toBe(true)
		expect(holds(when('file.name', 'does not contain', 'love'), ada)).toBe(false)
	})

	test('empty means no value at all; an unfinished condition holds for nothing', () => {
		expect(holds(when('note.Date of Passing', 'is empty'), ada)).toBe(true)
		expect(holds(when('note.Nationality', 'is not empty'), ada)).toBe(true)
		expect(holds(when('note.Blank', 'is not empty'), person({ 'note.Blank': ['  '] }))).toBe(false)
		expect(holds(when('', 'is empty'), ada)).toBe(false)
	})
})

describe('a rule', () => {
	const ada = person({ 'note.Nationality': ['Danish'], 'note.Group': ['Family'] })

	test('with no conditions applies to every entry', () => {
		expect(applies(rule({}), ada)).toBe(true)
	})

	test('needs all its conditions, or any one', () => {
		const both = [when('note.Nationality', 'is', 'Danish'), when('note.Group', 'is', 'Work')]
		expect(applies(rule({ conditions: both }), ada)).toBe(false)
		expect(applies(rule({ match: 'any', conditions: both }), ada)).toBe(true)
	})
})

describe('the style of an entry', () => {
	const flags = [
		rule({ conditions: [when('note.Nationality', 'is', 'Danish')], icons: ['🇩🇰'] }),
		rule({ conditions: [when('note.Nationality', 'is', 'Polish')], icons: ['🇵🇱'] }),
		rule({ color: '#c8102e' }),
		rule({ conditions: [when('note.Group', 'is', 'Family')], prefix: '♥ ', color: '#e8710a' })
	]

	test('adds up every matching rule in order; the last colour wins', () => {
		const both = styleFor(flags, person({ 'note.Nationality': ['Danish', 'Polish'], 'note.Group': ['Family'] }))
		expect(both).toEqual({ icons: ['🇩🇰', '🇵🇱'], prefix: '♥ ', color: '#e8710a' })
		expect(styleFor(flags, person({ 'note.Nationality': ['Polish'] }))).toEqual({ icons: ['🇵🇱'], prefix: '', color: '#c8102e' })
	})

	test('is null when no rule does anything to it', () => {
		expect(styleFor([rule({ conditions: [when('note.Nationality', 'is', 'Danish')], icons: ['🇩🇰'] })], person({}))).toBeNull()
		expect(styleFor([rule({})], person({}))).toBeNull()
	})
})

describe('saved rules', () => {
	test('are read leniently: junk dropped, parts defaulted, unknown comparisons read as "is"', () => {
		const saved = [
			'junk',
			null,
			{ match: 'any', conditions: [{ property: ' note.Nationality ', operator: 'is', value: 'Danish' }, { property: 'note.X', operator: 'resembles' }, 7], icons: ['🇩🇰', 3, ''], color: ' #fff ' },
			{}
		]
		expect(readRules(saved)).toEqual([
			{ match: 'any', conditions: [{ property: 'note.Nationality', operator: 'is', value: 'Danish' }, { property: 'note.X', operator: 'is', value: '' }], icons: ['🇩🇰', '3'], prefix: '', color: '#fff' },
			{ match: 'all', conditions: [], icons: [], prefix: '', color: '' }
		])
		expect(readRules(undefined)).toEqual([])
	})
})

/** A note's event, as far as its colour goes. */
const entry = (name: string, properties: Record<string, unknown>) => {
	const event = readEvent(properties, name)
	if (!event) throw new Error(`fixture "${name}" has no readable Start`)
	return { event }
}

describe('a style colour', () => {
	const settings = { ...DEFAULT_SETTINGS, defaultColor: '#123456' }
	const style = { icons: [], prefix: '', color: '#c8102e' }

	test("beats Colour by and the default, but not the note's own Color", () => {
		expect(eventColor(settings, { ...entry('Ada', { Start: '2026-03-14' }), colorValue: 'Family', style })).toBe('#c8102e')
		expect(eventColor(settings, { ...entry('Ada', { Start: '2026-03-14', Color: '0b8043' }), style })).toBe('#0b8043')
		expect(eventColor(settings, entry('Ada', { Start: '2026-03-14' }))).toBe('#123456')
	})
})

describe("a note's values, as conditions compare them", () => {
	const frontmatter = { Nationality: ['Danish', '[[Poland]]'], Group: 'Family', Empty: null }
	const bases = (id: string) => (id === 'file.name' ? 'Ada Lovelace' : id === 'formula.missing' ? 'null' : null)

	test('a note property from the note itself, each item on its own; a bare name works too', () => {
		expect(valuesOf(frontmatter, 'note.Nationality', bases)).toEqual(['Danish', '[[Poland]]'])
		expect(valuesOf(frontmatter, 'Group', bases)).toEqual(['Family'])
		expect(valuesOf(frontmatter, 'note.Empty', bases)).toEqual([])
	})

	test("a file property or formula through Bases, Bases' null as no value", () => {
		expect(valuesOf(frontmatter, 'file.name', bases)).toEqual(['Ada Lovelace'])
		expect(valuesOf(frontmatter, 'formula.missing', bases)).toEqual([])
		expect(valuesOf(frontmatter, 'formula.none', bases)).toEqual([])
	})
})
