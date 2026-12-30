/*
	What Obsidian rings of the reminders that calendars' rules give, by what the person's phones say: the real service over
	entries as the views hand them over, in a stand-in Obsidian. `schedule.test.ts` has the decision alone.
*/

import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, setSystemTime, test } from 'bun:test'
import { CALENDARS_NOTE, DEFAULT_SETTINGS, parseReminder, type Reminder } from '@oxidian/calendar'
import { installDomGlobals } from '../../../testing/obsidian-dom'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { useTestDom } from '../../maths-editor/test-dom'
import type { AtServer } from '@oxidian/sync-client'
import type { RuleEntry } from '../views/rule-reminders'
import type { ReminderActions } from './notify'
import type { PhoneReminderStatus, Ring } from './schedule'

useTestDom()
beforeAll(installDomGlobals)

const shown: Ring[] = []
mock.module('obsidian', () => ({ ...obsidianStandIns, getLanguage: () => 'en' }))
/** The buttons of the last one shown. */
let buttons: ReminderActions | null = null
mock.module('./notify', () => ({ showReminder: async (ring: Ring, actions: ReminderActions) => (shown.push(ring), void (buttons = actions)) }))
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

/** What ends as Oxidian is switched off, and how often something was remembered. */
const ends: (() => void)[] = []
let saves = 0

/** What Obsidian rings of `entries`, with these phones known to the server. */
async function rung(entries: RuleEntry[], phones: Partial<PhoneReminderStatus>[] | null, { mode = 'phone-quiet', atServer = hasAll, changed = {} }: { mode?: string; atServer?: typeof hasAll; changed?: Record<string, number | undefined> } = {}, wait = 1): Promise<string[]> {
	/** When the server got the last change of each (`FilesAtAnswer`): yesterday, or as `changed` says, or not told. */
	const filesAt = async (paths: string[]) => ({ files: Object.fromEntries(paths.map((path) => [path, { kind: 'note', hash: '', ...(path in changed ? { changed: changed[path] } : { changed: now - 86_400_000 }) }])), none: [], later: [] })
	const app = {
		loadLocalStorage: (key: string) => (key.endsWith('remind-on-this-device') ? mode : null),
		saveLocalStorage: () => void saves++,
		workspace: { onLayoutReady: (fn: () => void) => fn() },
		vault: { getMarkdownFiles: () => [], on: () => {}, getFileByPath: (path: string) => (path === CALENDARS_NOTE && !(path in changed) ? null : { path }) },
		metadataCache: { getFileCache: () => null, on: () => {} }
	}
	const status = phones?.map((phone) => ({ deviceId: 'p', name: 'Phone', on: true, plannedUntil: now + 14 * 86_400_000, at: now, ...phone }))
	const plugin = {
		app,
		lanes: { onChange: () => () => {} },
		settings: { data: { calendar: { remindOnThisDevice: 'always', clock: 'auto', snoozeMinutes: 5 } }, onChange: () => () => {} },
		sync: { phoneReminderStatus: async () => (status ? { phones: status } : Promise.reject(new Error('offline'))), engine: { atServer, api: { filesAt } } },
		register: (end: () => void) => void ends.push(end),
		registerEvent() {},
		registerInterval: (id: number) => window.clearInterval(id),
		registerDomEvent() {}
	}
	const reminders = new Reminders(plugin as never, { get: () => ({ ...DEFAULT_SETTINGS }), onChange: () => () => {} } as never, () => entries)
	reminders.start()
	await Bun.sleep(wait)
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

test("what the server got since the phone's report, however old the file says it is: Obsidian rings it", async () => {
	const phones = [{ ruleViews: [birthdays], at: now - 60_000 }]
	// Written on a computer that was offline, or moved into the calendar's folder: the server's time of it alone counts.
	for (const path of ['People/Bo.md', birthdays.base, CALENDARS_NOTE]) {
		for (const [at, rings] of [[now - 59_999, ['Bo']], [now - 60_000, ['Bo']], [now - 60_001, []]] as const) {
			shown.length = 0
			expect([path, at, await rung([bo(birthdays)], phones, { changed: { [path]: at } })]).toEqual([path, at, [...rings]])
		}
		// A server that doesn't say.
		shown.length = 0
		expect([path, await rung([bo(birthdays)], phones, { changed: { [path]: undefined } })]).toEqual([path, ['Bo']])
	}
	// Another phone that has said so since is enough.
	shown.length = 0
	expect(await rung([bo(birthdays)], [...phones, { ruleViews: [birthdays] }], { changed: { 'People/Bo.md': now - 5 } })).toEqual([])
})

test("a server that doesn't answer holds a reminder up for ten seconds, not for ever", async () => {
	const wait = window.setTimeout
	const asked: number[] = []
	window.setTimeout = ((fn: () => void, ms: number) => {
		if (ms === 10_000) asked.push(ms)
		return wait(fn, ms === 10_000 ? 0 : ms)
	}) as never
	try {
		expect(await rung([bo(birthdays)], [{ ruleViews: [birthdays] }], { atServer: () => new Promise(() => {}) }, 20)).toEqual(['Bo'])
	} finally {
		window.setTimeout = wait
	}
	expect(asked.length).toBeGreaterThan(0)
})

test('Snooze on a reminder from before Oxidian was reloaded: it rings again by itself, and nothing else of the old plan does, as that is the next one\'s', async () => {
	const { setTimeout: real } = window
	const later: [run: () => void, ms: number][] = []
	expect(await rung([bo(birthdays)], [], { mode: 'always' })).toEqual(['Bo'])
	for (const end of ends.splice(0)) end()
	window.setTimeout = ((run: () => void, ms: number) => later.push([run, ms])) as never
	try {
		saves = 0
		buttons!.snooze(shown[0])
	} finally {
		window.setTimeout = real
	}
	expect([later.map(([, ms]) => ms), saves]).toEqual([[5 * 60_000], 0])
	later[0][0]()
	expect(shown.map((ring) => [ring.reminder.title, ring.missed])).toEqual([['Bo', false], ['Bo', false]])
})
