import { describe, expect, test } from 'bun:test'
import { phoneFolderChoices } from './phone-folders'

describe('folders offered when pairing a phone', () => {
	test('the default Calendars note ticks Calendar only (the Ink Folder is inside it)', () => {
		expect(phoneFolderChoices(['Calendar', 'Notes'], { folders: ['Calendar'], inkFolder: 'Calendar/Ink' })).toEqual({ offered: ['Calendar', 'Notes'], preselected: ['Calendar'] })
	})

	test('Calendar Folders and an Ink Folder elsewhere are ticked, and nested ones are offered', () => {
		const choices = phoneFolderChoices(['Calendar', 'Notes', 'Work'], { folders: ['Calendar', 'Work/Shifts'], inkFolder: 'Journal/Ink' })
		expect(choices.preselected).toEqual(['Calendar', 'Work/Shifts', 'Journal/Ink'])
		expect(choices.offered).toEqual(['Calendar', 'Journal/Ink', 'Notes', 'Work', 'Work/Shifts'])
	})

	test('a folder the server would refuse is left out, and capitals do not make a second copy', () => {
		const choices = phoneFolderChoices(['Calendar'], { folders: ['/calendar/', '../Secret', 'Work/.hidden', 'Work//x'], inkFolder: './Ink' })
		expect(choices).toEqual({ offered: ['Calendar'], preselected: ['Calendar'] })
	})
})
