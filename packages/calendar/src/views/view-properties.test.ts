import { describe, expect, test } from 'bun:test'
import { readCalendarSettings } from '../calendars'
import { propertyNames } from '../property-names'
import { readViewSetup, viewEntries } from './view-entries'
import { displayNameOf, displayNamesOf, propertyRows, readChosenProperties } from './view-properties'

const names = propertyNames({ start: ['Date of Birth'] })
/** Bases' answers for this test's note: its folder, and no formula. */
const throughBases = (id: string) => (id === 'file.folder' ? 'People' : id === 'file.name' ? 'Ada' : null)

describe('the names Bases shows for properties', () => {
	test('the base’s own name, else Obsidian’s for a file property, else the id without its prefix', () => {
		const own = displayNamesOf({ properties: { 'note.Side of Family': { displayName: 'Side' }, Nationality: { displayName: 'Nation' }, 'file.folder': {} } })
		expect(own).toEqual({ 'note.Side of Family': 'Side', 'note.Nationality': 'Nation' })
		expect(displayNameOf('note.Side of Family', own)).toBe('Side')
		expect(displayNameOf('file.folder', own)).toBe('folder')
		expect(displayNameOf('file.mtime')).toBe('modified time')
		expect(displayNameOf('formula.age')).toBe('age')
		expect(displayNameOf('note.Nickname')).toBe('Nickname')
	})

	test('the chosen properties: a bare name is a note property; no `order` is Obsidian’s default, the file name', () => {
		expect(readChosenProperties(['Nationality', 'file.folder'], { 'note.Nationality': 'Nation' })).toEqual([
			{ id: 'note.Nationality', label: 'Nation' },
			{ id: 'file.folder', label: 'folder' }
		])
		expect(readChosenProperties(undefined)).toEqual([{ id: 'file.name', label: 'file name' }])
	})
})

describe('the rows an event’s pop-up shows', () => {
	const chosen = readChosenProperties(['file.name', 'note.Date of Birth', 'Nationality', 'Partner', 'Alive', 'Nickname', 'file.folder', 'formula.age'])
	const properties = { 'Date of Birth': '1990-03-14', nationality: ['Danish', 'German'], Partner: '[[Bo Berg|Bo]]', Alive: true, Nickname: '' }

	test('in the chosen order, worded as text; those the pop-up shows already, and those without a value, left out', () => {
		expect(propertyRows(chosen, properties, throughBases, names)).toEqual([
			{ id: 'note.Nationality', label: 'Nationality', value: 'Danish, German' },
			{ id: 'note.Partner', label: 'Partner', value: 'Bo' },
			{ id: 'note.Alive', label: 'Alive', value: 'Yes' },
			{ id: 'file.folder', label: 'folder', value: 'People' }
		])
	})

	test('viewEntries gives each entry its rows, names from the base; a view whose Properties were never touched adds none', () => {
		const settings = readCalendarSettings(null)
		const view = { type: 'oxidian-calendar', 'properties:start': ['Date of Birth'], order: ['file.name', 'Nationality'] }
		const notes = [{ file: 'People/Ada.md', path: 'People/Ada.md', properties }]
		const [ada] = viewEntries(notes, readViewSetup(view, settings, { 'note.Nationality': 'Nation' }), null)
		expect(ada.propertyRows).toEqual([{ id: 'note.Nationality', label: 'Nation', value: 'Danish, German' }])
		const [plain] = viewEntries(notes, readViewSetup({ type: 'oxidian-calendar', 'properties:start': ['Date of Birth'] }, settings), null)
		expect(plain.propertyRows).toBeUndefined()
	})
})
