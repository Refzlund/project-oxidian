import { describe, expect, mock, test } from 'bun:test'
import { CALENDARS_NOTE, readCalendarSettings } from '@oxidian/calendar'

// Obsidian's file class, as a plain stand-in, and a YAML writer that quotes as Obsidian's does.
class FakeFile {
	constructor(public path: string) {}
}
mock.module('obsidian', () => ({
	normalizePath: (path: string) => path,
	stringifyYaml: (value: unknown) => Bun.YAML.stringify(value, null, 2),
	Notice: class {},
	TFile: FakeFile,
	TFolder: class {}
}))

const { writeCalendarsNote } = await import('./calendars-io')
const { setNames } = await import('./calendars-note')

/** A vault holding at most the Calendars note: its frontmatter, and the text it was created with. */
function fakeApp(frontmatter: Record<string, unknown> | null) {
	const note = frontmatter ? { file: new FakeFile(CALENDARS_NOTE), frontmatter, text: '' } : null
	const state = { note, created: '' }
	const app = {
		vault: {
			getAbstractFileByPath: (path: string) => (path === CALENDARS_NOTE ? (state.note?.file ?? null) : null),
			getFileByPath: () => null,
			getFolderByPath: () => ({ children: [] }),
			getRoot: () => ({ children: [] }),
			createFolder: async () => {},
			create: async (path: string, text: string) => {
				state.created = text
				return new FakeFile(path)
			}
		},
		fileManager: {
			processFrontMatter: async (_file: unknown, fn: (fm: Record<string, unknown>) => void) => fn(state.note!.frontmatter)
		}
	}
	return { app: app as never, state }
}

describe('writing Property Names to the Calendars note', () => {
	test('a new Calendars note gets each entry quoted', async () => {
		const { app, state } = fakeApp(null)
		await writeCalendarsNote(app, setNames(readCalendarSettings(null), 'start', 'Start, Start Date'))
		expect(state.created).toContain('- "Start: Start, Start Date"')
	})

	test('an existing note: entries replaced, other properties and unreadable entries kept, a cleared list removed', async () => {
		const frontmatter: Record<string, unknown> = { Calendars: ['Main, 4f6bed'], 'property names': ['Start: Due', 'Venue: Hall'], Mine: 'kept' }
		const { app } = fakeApp(frontmatter)
		const settings = setNames(readCalendarSettings(frontmatter), 'start', 'Start Date')
		await writeCalendarsNote(app, settings)
		// Written to the key the note already uses (any capitals).
		expect(frontmatter['property names']).toEqual(['Start: Start Date', 'Venue: Hall'])
		expect(frontmatter.Mine).toBe('kept')

		frontmatter['property names'] = ['Start: Start Date']
		await writeCalendarsNote(app, setNames(settings, 'start', ''))
		expect(Object.keys(frontmatter).some((k) => k.toLowerCase() === 'property names')).toBe(false)
		expect(frontmatter.Calendars).toEqual(['Main, 4f6bed'])
	})
})
