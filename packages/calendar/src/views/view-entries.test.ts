import { describe, expect, test } from 'bun:test'
import { readCalendarSettings } from '../calendars'
import { answeredSortValue, answeredValue, fileValue, formulaText, isFormulaId, readViewSetup, viewColorValue, viewEntries, withBroughtIn, type ViewNote } from './view-entries'

/** A note as the phone has it: its path and its properties as JSON, the path as its handle. */
const note = (path: string, properties: Record<string, unknown> | null): ViewNote<string> => ({ file: path, path, properties })

const settings = readCalendarSettings({ 'Color By': 'Project', 'Default Color': '123456' })

describe('the entries of a view, from plain data', () => {
	const birthdays = {
		type: 'oxidian-calendar',
		name: 'Birthdays',
		'properties:start': ['Date of Birth'],
		repeatAll: 'Every year',
		repeatUntil: 'note.Date of Passing',
		entryStyles: [{ conditions: [{ property: 'note.Nationality', operator: 'is', value: 'Danish' }], icons: ['🇩🇰'] }],
		entryReminders: [{ reminders: ['1 day before at 09:00'] }]
	}

	test('reads each .md note with a start, in order, through the view', () => {
		const notes = [
			note('People/Ada.md', { 'Date of Birth': '1990-03-14', Nationality: 'Danish', 'Date of Passing': '2040-01-01' }),
			note('People/Picture.png', { 'Date of Birth': '1990-03-14' }),
			note('People/No props.md', null),
			note('People/Unborn.md', { Nationality: 'Danish' }),
			note('People/Bo.md', { 'Date of Birth': '1985-07-01', Repeat: 'Every month' })
		]
		const entries = viewEntries(notes, readViewSetup(birthdays, settings), settings.colorBy)
		expect(entries.map((e) => e.file)).toEqual(['People/Ada.md', 'People/Bo.md'])
		const [ada, bo] = entries
		expect(ada.event.title).toBe('Ada')
		expect(ada.event.start).toBe('1990-03-14')
		expect(ada).toMatchObject({ pattern: 'Every year', style: { icons: ['🇩🇰'], prefix: '', color: null }, ruleReminders: [{ kind: 'dayAt', days: 1, at: 540 }] })
		expect(ada.event.until).toBe('2040-01-01')
		expect(ada.keys).toEqual({ start: 'Date of Birth' })
		expect(ada.properties.Start).toBe('1990-03-14')
		// A note's own Repeat wins over the view's pattern, and it isn't read-only.
		expect(bo.pattern).toBeUndefined()
		expect(bo.event.rule).toEqual({ freq: 'month', interval: 1 })
		expect(bo.style).toBeNull()
	})

	test("a note's title falls back to its name; a caller's own title wins", () => {
		const props = { Start: '2026-12-18' }
		const setup = readViewSetup({}, settings)
		expect(viewEntries([note('a/b.c.md', props)], setup, null)[0].event.title).toBe('b.c')
		expect(viewEntries([{ ...note('a/b.md', props), title: 'Shown' }], setup, null)[0].event.title).toBe('Shown')
	})

	test("file properties come from the path, unless the caller answers them as Bases would", () => {
		const setup = readViewSetup({ entryStyles: [{ conditions: [{ property: 'file.folder', operator: 'is', value: 'Work' }], prefix: '💼 ' }] }, settings)
		const props = { Start: '2026-12-18' }
		expect(viewEntries([note('Work/Meeting.md', props)], setup, null)[0].style?.prefix).toBe('💼 ')
		expect(viewEntries([note('Home/Meeting.md', props)], setup, null)[0].style).toBeNull()
		const bases = { ...note('Home/Meeting.md', props), throughBases: (id: string) => (id === 'file.folder' ? 'Work' : null) }
		expect(viewEntries([bases], setup, null)[0].style?.prefix).toBe('💼 ')
	})

	test('no rules: no style and no rule reminders', () => {
		const [entry] = viewEntries([note('a.md', { Start: '2026-12-18' })], readViewSetup({}, settings), null)
		expect(entry.style).toBeNull()
		expect(entry.ruleReminders).toEqual([])
		expect(entry.colorValue).toBeNull()
	})
})

describe('the value an entry is coloured by', () => {
	const props = { Project: ['[[Garden]]', 'House'], Area: 'Home' }
	const none = () => null

	test("the view's note property, else the vault's; a list gives its first item", () => {
		expect(viewColorValue('note.Area', 'Project', props, none)).toBe('Home')
		expect(viewColorValue(null, 'Project', props, none)).toBe('Garden')
		expect(viewColorValue(null, null, props, none)).toBeNull()
	})

	test("anything else through Bases, Bases' null as none", () => {
		expect(viewColorValue('file.folder', null, props, (id) => (id === 'file.folder' ? 'Work' : null))).toBe('Work')
		expect(viewColorValue('formula.x', 'Project', props, () => 'null')).toBeNull()
		expect(viewColorValue('formula.x', 'Project', props, none)).toBeNull()
	})
})

describe("a formula as the server answers it (0.1.36+, in the note's properties)", () => {
	test('reads as Bases prints it: a list joined, nothing for null or an empty list', () => {
		expect(formulaText('Grandparent')).toBe('Grandparent')
		expect(formulaText(36)).toBe('36')
		expect(formulaText(2.5)).toBe('2.5')
		expect(formulaText(false)).toBe('false')
		expect(formulaText('2026-12-09T18:30:00')).toBe('2026-12-09T18:30:00')
		expect(formulaText(['[[Ada]]', 2, true, null])).toBe('[[Ada]], 2, true')
		expect(formulaText(null)).toBeNull()
		expect(formulaText([])).toBeNull()
		expect(formulaText({ a: 1 })).toBeNull()
		expect(formulaText(Number.NaN)).toBeNull()
	})

	test("is read from the note's properties; a file property from the path; a formula not answered has no value", () => {
		const props = { Start: '2026-12-01', 'formula.age': 36, 'formula.unsure': null }
		expect(answeredValue(props, 'People/Ada.md', 'formula.age')).toBe('36')
		expect(answeredValue(props, 'People/Ada.md', 'formula.unsure')).toBeNull()
		// An older server answers none.
		expect(answeredValue(props, 'People/Ada.md', 'formula.missing')).toBeNull()
		expect(answeredValue(props, 'People/Ada.md', 'file.folder')).toBe('People')
		expect(answeredValue(props, 'People/Ada.md', 'Start')).toBeNull()
	})

	test('a Sort reads it as the server sent it: a number stays a number, a date is its text', () => {
		const props = { 'formula.score': 2.25, 'formula.due': '2026-12-03', 'formula.unsure': null }
		expect(answeredSortValue(props, 'People/Ada.md', 'formula.score')).toBe(2.25)
		expect(answeredSortValue(props, 'People/Ada.md', 'formula.due')).toBe('2026-12-03')
		expect(answeredSortValue(props, 'People/Ada.md', 'formula.unsure')).toBeNull()
		expect(answeredSortValue(props, 'People/Ada.md', 'formula.missing')).toBeNull()
		expect(answeredSortValue(props, 'People/Ada.md', 'file.folder')).toBe('People')
	})

	test('only a lower-case formula id is a formula, as the server reads it', () => {
		expect(isFormulaId('formula.age')).toBe(true)
		expect(isFormulaId('formula.')).toBe(false)
		expect(isFormulaId('Formula.age')).toBe(false)
	})

	test("the view's Sort, rules, Colour by and chosen Properties read it", () => {
		const view = {
			type: 'oxidian-calendar',
			name: 'Plans',
			colorBy: 'formula.stage',
			sort: [{ property: 'formula.score', direction: 'DESC' }],
			order: ['formula.score'],
			entryStyles: [{ conditions: [{ property: 'formula.stage', operator: 'is', value: 'late' }], icons: ['⏰'] }],
			entryReminders: [{ conditions: [{ property: 'formula.score', operator: 'is not empty' }], reminders: ['1 day before at 09:00'] }]
		}
		const entries = viewEntries(
			[
				note('Calendar/A.md', { Start: '2026-12-15', 'formula.score': 2, 'formula.stage': 'late' }),
				note('Calendar/B.md', { Start: '2026-12-15', 'formula.score': 10, 'formula.stage': null })
			],
			readViewSetup(view, settings),
			settings.colorBy
		)
		const [a, b] = entries
		// The Sort keeps the server's numbers as numbers; a rule and Colour by read the text Bases prints.
		expect(a!.sort?.values).toEqual([2])
		expect(b!.sort?.values).toEqual([10])
		expect(a!.colorValue).toBe('late')
		expect(b!.colorValue).toBeNull()
		expect(a!.style?.icons).toEqual(['⏰'])
		expect(b!.style).toBeNull()
		expect(a!.ruleReminders.length).toBe(1)
		expect(a!.propertyRows?.map((row) => row.value)).toEqual(['2'])
		// A caller with Bases (the plugin) answers it itself.
		const own = viewEntries([{ ...note('Calendar/A.md', { Start: '2026-12-15', 'formula.stage': 'late' }), throughBases: () => 'early' }], readViewSetup(view, settings), null)
		expect(own[0]!.colorValue).toBe('early')
	})
})

describe('file properties from a path', () => {
	test("as Obsidian 1.15 and the server's lenient subscriptions read them", () => {
		expect(fileValue('Info/People/Ada.md', 'file.name')).toBe('Ada')
		// Only a note drops its extension from its name; the full name always keeps it.
		expect(fileValue('Info/cat.png', 'file.name')).toBe('cat.png')
		expect(fileValue('Info/People/Ada.md', 'file.fullname')).toBe('Ada.md')
		expect(fileValue('Info/People/Ada.md', 'File.Name')).toBe('Ada')
		expect(fileValue('Info/People/Ada.md', 'file.basename')).toBe('Ada')
		expect(fileValue('Info/People/Ada.md', 'file.path')).toBe('Info/People/Ada.md')
		expect(fileValue('Info/People/Ada.md', 'file.folder')).toBe('Info/People')
		// The vault's root folder is `/`.
		expect(fileValue('Ada.md', 'file.folder')).toBe('/')
		expect(fileValue('Info/People/Ada.md', 'file.ext')).toBe('md')
		expect(fileValue('Info/.hidden', 'file.ext')).toBe('')
		expect(fileValue('Info/People/Ada.md', 'file.mtime')).toBeNull()
		expect(fileValue('Info/People/Ada.md', 'note.Name')).toBeNull()
	})
})

describe('brought-in calendars', () => {
	test("come after the view's own, in order; a note already shown keeps its first appearance", () => {
		const own = [{ path: 'a.md', from: 'own' }]
		const birthdays = [
			{ path: 'b.md', from: 'Birthdays' },
			{ path: 'a.md', from: 'Birthdays' }
		]
		const holidays = [
			{ path: 'b.md', from: 'Holidays' },
			{ path: 'c.md', from: 'Holidays' }
		]
		expect(withBroughtIn(own, [birthdays, holidays], (e) => e.path)).toEqual([
			{ path: 'a.md', from: 'own' },
			{ path: 'b.md', from: 'Birthdays' },
			{ path: 'c.md', from: 'Holidays' }
		])
		expect(own).toHaveLength(1)
	})
})
