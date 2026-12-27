/*
	What Obsidian rings of the reminders that calendars' rules give, by what the person's phones say: the real service over
	entries as the views hand them over, in a stand-in Obsidian. `schedule.test.ts` has the decision alone.
*/

import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, setSystemTime, test } from 'bun:test'
import { DEFAULT_SETTINGS, parseReminder, type Reminder } from '@oxidian/calendar'
import { installDomGlobals } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { useTestDom } from '../../maths-editor/test-dom'
import type { AtServer } from '@oxidian/sync-client'
import type { RuleEntry } from '../views/rule-reminders'
import type { PhoneReminderStatus, Ring } from './schedule'

useTestDom()
beforeAll(installDomGlobals)

const shown: Ring[] = []
mock.module('obsidian', () => ({ ...obsidianStandIns, getLanguage: () => 'en' }))
mock.module('./notify', () => ({ showReminder: async (ring: Ring) => void shown.push(ring) }))
mock.module('../editor/calendar-host', () => ({ deviceZone: () => 'UTC' }))
afterAll(() => mock.restore())
const { Reminders } = await import('./index')

const now = Date.UTC(2026, 11, 22, 9, 0)
beforeEach(() => {
	shown.length = 0
	setSystemTime(new Date(now))
})
afterEach(() => void setSystemTime())

const birthdays = { base: 'People/Family.base', view: 'Birthdays' }
const everything = { base: 'Calendar/Calendar.base', view: 'Calendar' }

/** Bo's birthday tomorrow, as the view `by` hands it over with its rule's reminder: due now. */
const bo = (by: RuleEntry['by'], reminder = parseReminder('1 day before at 09:00') as Reminder): RuleEntry => ({
	by,
	entry: { file: { path: 'People/Bo.md' }, event: { title: 'Bo', start: '2026-12-23', startMinutes: null, length: null, rule: null, until: null, pauses: [], changes: [], reminders: [] }, ruleReminders: [reminder] } as never
})

/** What the server says of a path it's asked about (`SyncEngine.atServer`): it has all, as they are here. */
const hasAll = async (paths: readonly string[]) => new Map<string, AtServer>(paths.map((path) => [path, path.endsWith('.md') ? { state: 'refused', reason: 'not-exact' } : { state: 'synced', hash: '' }]))

/** What Obsidian rings of `entries`, with these phones known to the server. */
async function rung(entries: RuleEntry[], phones: Partial<PhoneReminderStatus>[] | null, { mode = 'phone-quiet', atServer = hasAll }: { mode?: string; atServer?: typeof hasAll } = {}): Promise<string[]> {
	const app = {
		loadLocalStorage: (key: string) => (key.endsWith('remind-on-this-device') ? mode : null),
		saveLocalStorage: () => {},
		workspace: { onLayoutReady: (fn: () => void) => fn() },
		vault: { getMarkdownFiles: () => [], on: () => {} },
		metadataCache: { getFileCache: () => null, on: () => {} }
	}
	const status = phones?.map((phone) => ({ deviceId: 'p', name: 'Phone', on: true, plannedUntil: now + 14 * 86_400_000, at: now, ...phone }))
	const plugin = {
		app,
		lanes: { onChange: () => () => {} },
		settings: { data: { calendar: { remindOnThisDevice: 'always', clock: 'auto', snoozeMinutes: 5 } }, onChange: () => () => {} },
		sync: { phoneReminderStatus: async () => (status ? { phones: status } : Promise.reject(new Error('offline'))), engine: { atServer } },
		register() {},
		registerEvent() {},
		registerInterval: (id: number) => window.clearInterval(id),
		registerDomEvent() {}
	}
	const reminders = new Reminders(plugin as never, { get: () => ({ ...DEFAULT_SETTINGS }), onChange: () => () => {} } as never, () => entries)
	reminders.start()
	await Bun.sleep(1)
	return shown.map((ring) => ring.reminder.title)
}

test('new phone app, server and Obsidian: it rings on the phone alone', async () => {
	expect(await rung([bo(birthdays)], [{ ruleViews: [birthdays] }])).toEqual([])
})

test("a phone app or server from before that says nothing of rules, so Obsidian rings them", async () => {
	expect(await rung([bo(birthdays)], [{}])).toEqual(['Bo'])
})

test('no phone, no answer, or a phone that shows another calendar: Obsidian rings it', async () => {
	expect(await rung([bo(birthdays)], [])).toEqual(['Bo'])
	shown.length = 0
	expect(await rung([bo(birthdays)], null)).toEqual(['Bo'])
	shown.length = 0
	expect(await rung([bo(birthdays)], [{ ruleViews: [everything] }])).toEqual(['Bo'])
})

test('two calendars whose rules give the same reminder: rung once, and not at all when the phone rings either', async () => {
	const both = [bo(everything), bo(birthdays)]
	expect(await rung(both, [{ ruleViews: [] }])).toEqual(['Bo'])
	shown.length = 0
	expect(await rung(both, [{ ruleViews: [birthdays] }])).toEqual([])
})

test('a device set to always remind rings whatever the phone says', async () => {
	expect(await rung([bo(birthdays)], [{ ruleViews: [birthdays] }], { mode: 'always' })).toEqual(['Bo'])
})

test("a note or a calendar the server hasn't as it is here is none the phone can ring: Obsidian rings it", async () => {
	const phones = [{ ruleViews: [birthdays] }]
	const answers: AtServer[] = [{ state: 'refused', reason: 'not-synced' }, { state: 'refused', reason: 'too-large' }, { state: 'waiting' }, { state: 'missing' }, { state: 'unknown', reason: 'offline' }]
	for (const path of ['People/Bo.md', birthdays.base]) {
		for (const answer of answers) {
			shown.length = 0
			const atServer: typeof hasAll = async (paths) => (await hasAll(paths)).set(path, answer)
			expect([path, answer, await rung([bo(birthdays)], phones, { atServer })]).toEqual([path, answer, ['Bo']])
		}
	}
	shown.length = 0
	expect(await rung([bo(birthdays)], phones, { atServer: async () => new Map() })).toEqual(['Bo'])
	shown.length = 0
	expect(await rung([bo(birthdays)], phones, { atServer: () => Promise.reject(new Error('gone')) })).toEqual(['Bo'])
})
