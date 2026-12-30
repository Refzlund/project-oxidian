import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, onTestFinished, setDefaultTimeout, test } from 'bun:test'
import type { DeviceMode } from '@oxidian/sync-client'
import { online, until, World, type TestDevice } from '../../../../../server/tests/harness'
import { copyOf, databaseOf, newPhone, onScreen, PhoneObsidian, told, type Phone } from '../../../testing/phone-with-oxidian'
import { DialogStandIn, dialogs, pressEnter } from '../../../testing/dialog-stand-in'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { lend } from '../../../testing/shared-process'
import { workHeld } from '../../../shared/held-work'
import { useTestDom } from '../../maths-editor/test-dom'

/*
	What this device keeps, chosen before sync knows what is here, with the real controller, engine and server: nothing leaves before the person
	has answered. Sync knows of a file here once it has loaded (its database gives no answer until the test lets it), and of one it has never
	recorded only once it has got to it.
*/
setDefaultTimeout(30_000)

const FILES = { 'Trips/Rome.md': 'By train.\n', 'Trips/map.png': 'not really a picture', 'Trips/Diary.md': '---\nprivate: true\n---\nHers alone.\n' }

let world: World
let ann: TestDevice
/** The phone with all of it, closed. */
let kept: Phone
let phone: Phone
let obsidian: PhoneObsidian
let SharingFeature: typeof import('./register').SharingFeature
let end = () => {}
const { debug } = console

const onPhone = () => [...phone.disk.keys()].filter((path) => path.startsWith('Trips/')).sort()
const ALL = Object.keys(FILES).sort()
const YES = 'Remove from this device'
/** What the question says. */
const asked = () => dialogs[0].contentEl.textContent
const LOADING = 'Sync is still loading on this device. What you chose goes on once it has.'

async function join(obsidian: PhoneObsidian) {
	const code = await ann.engine.api.invite('device')
	await obsidian.sync.join(`obsidian://oxidian-invite?${new URLSearchParams({ server: world.server.url, vault: world.vault, code })}`, "Ann's phone")
}
/** Opens Obsidian on a phone, with the menus' way to choose. */
function open(on: Phone) {
	phone = on
	told.length = 0
	onScreen.clear()
	obsidian = new PhoneObsidian(phone)
	obsidian.sync.sharing = new SharingFeature(obsidian.plugin as never, obsidian.sync)
}
/** Puts a file there, as another program does. */
const put = (path: string, content: string) => phone.disk.set(path, { bytes: new TextEncoder().encode(content), mtime: Date.now() })
const choose = (mode: DeviceMode = 'skip', path = 'Trips') => obsidian.sync.sharing!.chooseDeviceMode(path, mode)
/** Obsidian's own way to make an element, for as long as a test runs. */
const lendCreateEl = () => onTestFinished(lend(document.head, { createEl: (tag: string) => document.createElement(tag) }))
/** Long enough for whatever would wrongly go on by itself. */
const aWhile = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms))

beforeAll(async () => {
	console.debug = () => {}
	world = new World()
	ann = await world.setup('Ann')
	await online(ann)
	for (const [path, content] of Object.entries(FILES)) ann.fs.put(path, content)
	await world.settle()
	end = PhoneObsidian.watch()
	const { Notice, Platform } = (await import('obsidian')) as unknown as Record<string, unknown>
	useTestDom()
	mock.module('obsidian', () => ({ ...obsidianStandIns, Notice, Platform, Modal: DialogStandIn }))
	;({ SharingFeature } = await import('./register'))
	kept = newPhone()
	const first = new PhoneObsidian(kept)
	await join(first)
	await first.synced()
	await first.close()
})
afterAll(async () => {
	end()
	console.debug = debug
	await world.stop()
})

afterEach(async () => {
	;[...dialogs].forEach((dialog) => dialog.close())
	await obsidian.close()
})

describe('while sync loads', () => {
	let load: () => void
	/** From here on the database fails instead. */
	let fails: boolean
	beforeEach(async () => {
		const on = copyOf(kept)
		const database = databaseOf(on)
		const { keys } = database
		const loading = new Promise<void>((resolve) => (load = resolve))
		fails = false
		database.keys = async (prefix) => {
			await loading
			if (fails) throw new Error('the database is broken')
			return keys.call(database, prefix)
		}
		open(on)
		await until(() => obsidian.sync.engine !== null)
	})
	afterEach(() => load())

	test('the question comes once it has, and no answer means that everything stays', async () => {
		const chosen = choose()
		await aWhile()
		expect([dialogs.length, onPhone(), told]).toEqual([0, ALL, []])
		// (Only in memory until then: an update that starts by itself waits for it.)
		expect(workHeld()).toEqual(['a choice of what this device keeps'])
		load()
		await until(() => dialogs.length === 1)
		expect(asked()).toMatch(/^This removes (at least )?3 files in Trips from this device/)
		await aWhile()
		expect(onPhone()).toEqual(ALL)
		dialogs[0].press('Cancel')
		expect([await chosen, onPhone(), obsidian.sync.engine!.deviceModes()]).toEqual([false, ALL, []])
		expect(workHeld()).toEqual([])

		await obsidian.synced()
		const again = choose()
		await until(() => dialogs.length === 1)
		expect([asked()!.startsWith('This removes 3 files in Trips from this device'), document.activeElement!.textContent]).toEqual([true, YES])
		dialogs[0].press(YES)
		expect([await again, onPhone(), ann.fs.text('Trips/Diary.md')]).toEqual([true, [], FILES['Trips/Diary.md']])
	})

	test('a question that comes late takes no Enter that was meant for something else', async () => {
		const note = document.createElement('textarea')
		document.body.append(note)
		const chosen = choose()
		note.focus()
		load()
		await until(() => dialogs.length === 1)
		pressEnter()
		expect([await chosen, dialogs.length, onPhone()]).toEqual([false, 0, ALL])
		note.remove()
	})

	test('when it takes long the person is told why nothing happens yet, until it goes on', async () => {
		const { sync } = obsidian
		const { onChange } = sync
		let listening = 0
		sync.onChange = (fn) => {
			const off = onChange.call(sync, fn)
			listening++
			return () => (listening--, off())
		}
		const chosen = choose()
		await until(() => onScreen.has(LOADING))
		expect(listening).toBe(1)
		load()
		await until(() => dialogs.length === 1)
		expect([onScreen.has(LOADING), listening]).toEqual([false, 0])
		dialogs[0].press('Cancel')
		expect(await chosen).toBe(false)
	})

	test('pressed again and again: one notice, and only the last choice for a folder counts', async () => {
		const choices = [choose(), choose(), choose('demand', 'Trips/map.png'), choose()]
		expect(await Promise.all(choices.slice(0, 2))).toEqual([false, false])
		await until(() => onScreen.has(LOADING))
		await aWhile()
		expect([told, dialogs.length]).toEqual([[LOADING], 0])
		load()
		await until(() => dialogs.length === 1)
		expect(await choices[2]).toBe(true)
		await aWhile()
		expect([dialogs.length, onScreen.has(LOADING)]).toEqual([1, false])
		dialogs[0].press('Cancel')
		expect([await choices[3], onPhone()]).toEqual([false, ALL])
	})

	test('sync could not start after all: the choice ends unasked, and the person is told', async () => {
		const chosen = choose()
		await until(() => onScreen.has(LOADING))
		fails = true
		load()
		expect([await chosen, onScreen.has(LOADING), dialogs.length, onPhone()]).toEqual([false, false, 0, ALL])
		expect(told).toContain('Trips: sync was stopped or started again before it had loaded, so nothing was changed.')
	})

	test('Oxidian is switched off meanwhile: the choice ends with it, unasked, and nothing changes', async () => {
		lendCreateEl()
		obsidian.sync.sharing!.register()
		const chosen = choose()
		await until(() => onScreen.has(LOADING))
		const closed = obsidian.close()
		expect([await chosen, onScreen.has(LOADING)]).toEqual([false, false])
		load()
		await closed
		await aWhile()
		expect([dialogs.length, onPhone()]).toEqual([0, ALL])
	})

	test('sync turned off while the question stands there: a yes then changes nothing', async () => {
		load()
		await until(() => !obsidian.sync.starting)
		const chosen = choose()
		await until(() => dialogs.length === 1)
		await obsidian.sync.stop()
		dialogs[0].press(YES)
		expect([await chosen, onPhone(), told.at(-1)]).toEqual([false, ALL, 'Sync was stopped or started again before you answered, so nothing was changed.'])
	})
})

test('the menu of the whole vault offers no choice for this device, that of a folder does', async () => {
	open(copyOf(kept))
	await obsidian.synced()
	const { workspace } = obsidian.plugin.app as { workspace: { on: unknown } }
	let fill = (_menu: object, _file: object) => {}
	workspace.on = (type: string, run: typeof fill) => (type === 'file-menu' && (fill = run), {})
	lendCreateEl()
	obsidian.sync.sharing!.register()
	const titles = (path: string) => {
		const found: string[] = []
		const item = { setTitle: (title: string) => (found.push(title), item), setIcon: () => item, setSection: () => item, onClick: () => item }
		fill({ addItem: (make: (to: typeof item) => void) => make(item) }, { path })
		return found
	}
	expect([titles('/'), titles('Trips')]).toEqual([['Sharing and Sync settings…'], ['Sharing and Sync settings…', 'On demand on this device', "Don't keep on this device"]])
})

describe('before sync has got to every file here', () => {
	/** Lets the requests go that are held. */
	let letGo: () => void
	/** Holds every request that begins so, as soon as one is made. */
	const hold = (what: RegExp) => {
		const gone = new Promise<void>((resolve) => (letGo = resolve))
		obsidian.beforeRequest = (request) => (what.test(request) ? gone : undefined)
	}
	const isHeld = (what: RegExp) => until(() => obsidian.requests.some((request) => what.test(request)))
	afterEach(() => letGo())

	/** A phone that joins with files in its folder: two that the vault has too, and one of its own. */
	async function joinFilled(held: RegExp) {
		open(newPhone())
		put('Trips/Rome.md', FILES['Trips/Rome.md'])
		put('Trips/map.png', FILES['Trips/map.png'])
		put('Trips/own.png', `only on this phone: ${held}`)
		hold(held)
		await join(obsidian)
		await isHeld(held)
		await until(() => !obsidian.sync.starting)
	}

	test('its first sync has not begun to record them: it asks without a number, and nothing leaves until there is an answer', async () => {
		const CHANGES = /^GET .*\/changes$/
		await joinFilled(CHANGES)
		expect(obsidian.sync.engine!.onDevice('Trips')).toEqual({ files: 0, bytes: 0, isCounted: false })
		const before = onPhone()
		const chosen = choose()
		await until(() => dialogs.length === 1)
		expect(asked()).toStartWith("This removes what sync has of Trips from this device. Sync may not know of everything there yet, so it can't say how much that is.")
		letGo()
		await obsidian.synced()
		expect(onPhone()).toEqual([...new Set([...before, ...ALL])].sort())
		dialogs[0].press(YES)
		expect([await chosen, onPhone(), obsidian.sync.engine!.onDevice('Trips').isCounted]).toEqual([true, [], false])
		await world.settle()
		expect(Object.keys(FILES).every((path) => ann.fs.text(path) === FILES[path as keyof typeof FILES])).toBe(true)
	})

	test('halfway through its first sync: it says that it may be more', async () => {
		await joinFilled(/^POST .*\/commit$/)
		const chosen = choose()
		await until(() => dialogs.length === 1)
		expect(asked()).toMatch(/^This removes at least \d+ files? in Trips from this device .* so it may be more\./)
		dialogs[0].press('Cancel')
		expect(await chosen).toBe(false)
		letGo()
		await obsidian.synced()
		expect(obsidian.sync.engine!.onDevice('Trips').isCounted).toBe(true)
	})

	test('files put here just now, which sync is still sending', async () => {
		open(copyOf(kept))
		await obsidian.synced()
		expect(obsidian.sync.engine!.onDevice('New')).toEqual({ files: 0, bytes: 0, isCounted: true })
		const COMMIT = /^POST .*\/commit$/
		hold(COMMIT)
		put('New/one.png', 'one')
		obsidian.sync.engine!.fileChanged('New/one.png')
		const chosen = choose('skip', 'New')
		await until(() => dialogs.length === 1)
		dialogs[0].press('Cancel')
		letGo()
		expect([await chosen, phone.disk.has('New/one.png')]).toEqual([false, true])
	})

	test('opened without a connection, it has not gone through them either', async () => {
		letGo = () => {}
		open(copyOf(kept))
		obsidian.offline = true
		await until(() => obsidian.sync.engine?.progress.state === 'offline')
		const chosen = choose()
		await until(() => dialogs.length === 1)
		expect(asked()).toStartWith('This removes at least 3 files in Trips from this device')
		dialogs[0].press('Cancel')
		expect([await chosen, onPhone()]).toEqual([false, ALL])
		// (A file it knows of is one, whatever else is here.)
		const ofOne = choose('skip', 'Trips/Rome.md')
		await until(() => dialogs.length === 1)
		expect(asked()).toStartWith('This removes its copy in Trips/Rome.md from this device (10 B). They stay')
		dialogs[0].press('Cancel')
		expect(await ofOne).toBe(false)
	})
})
