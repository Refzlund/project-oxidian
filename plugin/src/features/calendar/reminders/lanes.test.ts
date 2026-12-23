/*
	Which notes remind when a Calendar Folder has folders named as an AI access's lanes: the real service over the real record,
	in a stand-in Obsidian.
*/

import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { DEFAULT_SETTINGS } from '@oxidian/calendar'
import { installDomGlobals } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { useTestDom } from '../../maths-editor/test-dom'
import { LaneRecord } from '../../sync/agents/lane-record'

useTestDom()
beforeAll(installDomGlobals)

class File {
	extension = 'md'
	basename: string
	constructor(readonly path: string) {
		this.basename = path.split('/').at(-1)!.replace('.md', '')
	}
}
mock.module('obsidian', () => ({ ...obsidianStandIns, TFile: File, getLanguage: () => 'en' }))
// What it shows and the editor it opens are no part of this.
mock.module('./notify', () => ({ showReminder: async () => {} }))
mock.module('../editor/calendar-host', () => ({ deviceZone: () => 'UTC' }))
afterAll(() => mock.restore())
const { Reminders } = await import('./index')

test('a person’s own folder with a lane’s name reminds as soon as the server has said it’s none; a lane doesn’t', () => {
	const files = ['Calendar/Gym.md', 'Calendar/Lanes/Bowling club/Final.md', 'Calendar/Lanes/plan the week x7Qa/Gym.md'].map((path) => new File(path))
	const app = {
		loadLocalStorage: () => null,
		saveLocalStorage: () => {},
		workspace: { onLayoutReady: (fn: () => void) => fn() },
		vault: { getMarkdownFiles: () => files, on: () => {} },
		metadataCache: { getFileCache: () => ({ frontmatter: { Start: '2026-12-24 10:00' } }), on: () => {} }
	}
	const lanes = new LaneRecord(app as never)
	lanes.askWith(() => {})
	const plugin = {
		app,
		lanes,
		settings: { data: { calendar: { remindOnThisDevice: 'never', clock: 'auto' } }, onChange: () => () => {} },
		register() {},
		registerEvent() {},
		registerInterval: (id: number) => window.clearInterval(id),
		registerDomEvent() {}
	}
	const reminders = new Reminders(plugin as never, { get: () => ({ ...DEFAULT_SETTINGS, folders: ['Calendar'] }), onChange: () => () => {} } as never)
	reminders.start()
	const paths = () => reminders.notes().map((event) => event.path)
	expect(paths()).toEqual(['Calendar/Gym.md'])
	lanes.answered(['Calendar/Lanes/plan the week x7Qa'], [], lanes.unknown())
	expect(paths()).toEqual(['Calendar/Gym.md', 'Calendar/Lanes/Bowling club/Final.md'])
})
