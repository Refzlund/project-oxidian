import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, setDefaultTimeout, test } from 'bun:test'
import { online, sentText, until, World, type TestDevice } from '../../../../server/tests/harness'
import { newPhone, onScreen, PhoneObsidian, told, type Phone } from '../../testing/phone-with-oxidian'
import { DialogStandIn, dialogs } from '../../testing/dialog-stand-in'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { SyncController } from './index'

/*
	A hidden folder chosen in the settings' list, on a phone with the real controller, engine and server: its files leave this phone and
	nobody else's. Ann has the phone and a laptop, Ben a laptop of his own. One file of the folder is Ann's alone.
*/
setDefaultTimeout(60_000)

const SHARED = { 'Site/.cache/Log.md': 'What was done.\n', 'Site/.cache/plot.png': 'not really a picture', 'Site/.cache/deep/data.txt': 'one\ntwo\n' }
const ONLY_ANN = 'Site/.cache/Diary.md'
const HERS = { ...SHARED, [ONLY_ANN]: '---\nprivate: true\n---\nonly-for-ann\n' }
const BESIDE = { 'Site/Plan.md': 'The plan.\n' }

let world: World
let ann: TestDevice
let ben: TestDevice
let phone: Phone
let obsidian: PhoneObsidian
let view: CompiledComponent<{ sync: SyncController }>
let target: HTMLElement
let unmount = () => {}
let end = () => {}

const under = (paths: Iterable<string>) => [...paths].filter((path) => path.startsWith('Site/')).sort()
const has = (d: TestDevice) => Object.fromEntries(under(d.fs.files.keys()).map((path) => [path, d.fs.text(path)]))
const onPhone = () => Object.fromEntries(under(phone.disk.keys()).map((path) => [path, new TextDecoder().decode(phone.disk.get(path)!.bytes)]))
const button = (label: string, within: Element = target) => [...within.querySelectorAll('button')].find((b) => b.textContent === label && !b.disabled)
/** Presses a button of the list, once it may be pressed. */
async function press(label: string) {
	await until(() => !!button(label))
	button(label)!.click()
}
const says = () => target.querySelector('[role="status"]')!.textContent!
async function everywhere() {
	for (let i = 0; i < 3; i++) {
		await world.settle(1)
		await obsidian.sync.engine?.syncNow()
	}
}

const { debug } = console
beforeAll(async () => {
	console.debug = () => {}
	world = new World()
	ann = await world.setup('Ann')
	await online(ann)
	for (const [path, content] of Object.entries({ ...HERS, ...BESIDE })) ann.fs.put(path, content)
	await world.settle()
	ben = await world.join(await ann.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben')
	await online(ben)
	await world.settle()

	end = PhoneObsidian.watch()
	const { Notice, Platform } = (await import('obsidian')) as unknown as Record<string, unknown>
	useTestDom()
	Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })
	mock.module('obsidian', () => ({ ...obsidianStandIns, Notice, Platform, Modal: DialogStandIn }))
	const { SharingFeature } = await import('./sharing/register')
	const { OnDemand } = await import('./on-demand')

	phone = newPhone()
	obsidian = new PhoneObsidian(phone)
	const { sync } = obsidian
	sync.sharing = new SharingFeature(obsidian.plugin as never, sync)
	sync.onDemand = new OnDemand(obsidian.plugin as never, sync)
	const code = await ann.engine.api.invite('device')
	await sync.join(`obsidian://oxidian-invite?${new URLSearchParams({ server: world.server.url, vault: world.vault, code })}`, "Ann's phone")
	await obsidian.synced()

	view = await compileComponent(import.meta.dir, 'DeviceFolders')
	target = document.createElement('div')
	document.body.append(target)
	unmount = view.mount(target, { sync })
})
afterAll(async () => {
	unmount()
	target?.remove()
	view?.remove()
	await obsidian?.close()
	end()
	console.debug = debug
	await world.stop()
})

const type = async (text: string) => {
	const input = target.querySelector('input')!
	input.value = text
	input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
	await until(() => says().startsWith('In Site'))
}

test("a hidden folder chosen by its place leaves this device and nobody else's, and comes back whole", async () => {
	expect([onPhone(), has(ann), has(ben)]).toEqual([{ ...HERS, ...BESIDE }, { ...HERS, ...BESIDE }, { ...SHARED, ...BESIDE }])
	await type('site\\.CACHE')
	expect(says()).toStartWith('In Site/.cache: 2 notes and 2 other files (')

	// Asked first, as in the menu: "Cancel" changes nothing.
	await press("Don't keep here")
	await until(() => dialogs.length === 1)
	expect([dialogs[0].title, dialogs[0].contentEl.textContent!.includes('This removes 4 files in Site/.cache from this device')]).toEqual(["Don't keep on this device?", true])
	dialogs[0].press('Cancel')
	await until(() => says() === 'Site/.cache: nothing was changed.')
	expect(onPhone()).toEqual({ ...HERS, ...BESIDE })

	await press("Don't keep here")
	await until(() => dialogs.length === 1)
	dialogs[0].press('Remove from this device')
	await until(() => says() === 'Site/.cache: not kept on this device.')
	expect(onPhone()).toEqual(BESIDE)
	await everywhere()
	expect([onPhone(), has(ann), has(ben)]).toEqual([BESIDE, { ...HERS, ...BESIDE }, { ...SHARED, ...BESIDE }])

	// What comes there later doesn't come here.
	ann.fs.put('Site/.cache/later.txt', 'later\n')
	await everywhere()
	expect([onPhone(), ben.fs.text('Site/.cache/later.txt')]).toEqual([BESIDE, 'later\n'])

	await press('Keep here')
	await until(() => says() === 'Site/.cache: kept on this device.')
	await everywhere()
	const now = { ...BESIDE, 'Site/.cache/later.txt': 'later\n' }
	expect([onPhone(), has(ann), has(ben)]).toEqual([{ ...HERS, ...now }, { ...HERS, ...now }, { ...SHARED, ...now }])
	await settle()
	expect([target.querySelectorAll('.oxidian-device-folder-row').length, sentText(world, ben).includes('only-for-ann')]).toEqual([0, false])
})

test('a folder that follows the one around it again is asked for too, when that one is not kept here', async () => {
	const { engine, sharing } = obsidian.sync
	await engine!.setDeviceMode('Site/.cache', 'keep')
	await engine!.setDeviceMode('Site', 'skip')
	await engine!.setDeviceMode('Site/.cache', 'keep')
	await everywhere()
	const before = onPhone()
	expect(before[ONLY_ANN]).toBe(HERS[ONLY_ANN])

	const chosen = sharing!.chooseDeviceMode('Site/.cache', null)
	await until(() => dialogs.length === 1)
	dialogs[0].press('Cancel')
	expect([await chosen, onPhone()]).toEqual([false, before])

	const again = sharing!.chooseDeviceMode('Site/.cache', null)
	await until(() => dialogs.length === 1)
	dialogs[0].press('Remove from this device')
	expect([await again, onPhone()]).toEqual([true, {}])
	await everywhere()
	expect([has(ann)[ONLY_ANN], Object.keys(has(ben)).length]).toEqual([HERS[ONLY_ANN], 5])
})

test('a file made in the folder that had not synced yet stays, and the list says that it is here', async () => {
	const { engine } = obsidian.sync
	await engine!.setDeviceMode('Site', 'keep')
	await everywhere()
	expect(engine!.onDevice('Site/.cache').files).toBe(5)
	phone.disk.set('Site/.cache/new.txt', { bytes: new TextEncoder().encode('new\n'), mtime: Date.now() })
	await engine!.setDeviceMode('Site/.cache', 'skip')
	await everywhere()
	expect([Object.keys(onPhone()).filter((path) => path.includes('.cache')), ben.fs.text('Site/.cache/new.txt')]).toEqual([['Site/.cache/new.txt'], 'new\n'])
	unmount()
	unmount = view.mount(target, { sync: obsidian.sync })
	await until(() => target.textContent!.includes('. 1 file is still here'))

	// Sync has gone through all files here, so it can be said that there is none.
	const input = target.querySelector('input')!
	input.value = 'Bare'
	input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
	await until(() => says().startsWith('No synced file is in Bare so far.'))
})

test('sync stopped while files are being downloaded: they are not said to be here', async () => {
	const { sync } = obsidian
	await sync.engine!.setDeviceMode('Photos', 'demand')
	for (let i = 0; i < 5; i++) ann.fs.put(`Photos/${i}.jpg`, `picture ${i}`)
	await everywhere()
	unmount()
	unmount = view.mount(target, { sync })
	const { downloadNow } = sync.engine!
	let asked = 0
	sync.engine!.downloadNow = async function (path) {
		if (asked++ === 2) {
			obsidian.offline = true
			await sync.stop()
		}
		return downloadNow.call(this, path)
	}
	await press('Download now')
	await until(() => says().startsWith('Photos:') && !says().includes('downloading…'))
	expect(says()).toStartWith('Photos: sync was stopped or started again meanwhile, so some of it may not be downloaded yet.')
	obsidian.offline = false
	await sync.start()
	await obsidian.synced()
	expect(sync.engine!.placeholdersIn('Photos').length).toBe(3)
	await sync.engine!.setDeviceMode('Photos', 'keep')
})

test('without a connection, files of a folder are told of also where one inside it has a choice of its own', async () => {
	const { engine } = obsidian.sync
	for (const path of ['Work/Big/a.bin', 'Work/Big/b.bin', 'Work/one.txt', 'Work/two.txt', 'Deep/In/x.txt']) ann.fs.put(path, path)
	await engine!.setDeviceMode('Work/Big', 'demand')
	await everywhere()
	await engine!.setDeviceMode('Deep', 'skip')
	await engine!.setDeviceMode('Deep/In', 'keep')
	await engine!.setDeviceMode('Deep', 'keep')
	await everywhere()
	unmount()
	Object.defineProperty(engine, 'connected', { configurable: true, get: () => false })
	unmount = view.mount(target, { sync: obsidian.sync })
	const input = target.querySelector('input')!
	const said: string[] = []
	for (const place of ['Work', 'Deep']) {
		input.value = place
		input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
		await until(() => says().includes(` ${place}`))
		said.push(says().split('. ')[0])
	}
	delete (engine as unknown as { connected?: boolean }).connected
	expect([said, phone.disk.has('Deep/In/x.txt')]).toEqual([["In Work: 2 files on this device and 2 files that aren't downloaded", 'In Deep: 1 file on this device'], true])
	await engine!.setDeviceMode('Work/Big', 'keep')
	await engine!.setDeviceMode('Deep/In', null)
})

describe('chosen while sync is still at work', () => {
	const CACHE = 'Site/.cache'
	const inCache = () => Object.keys(onPhone()).filter((path) => path.startsWith(CACHE)).length
	const row = (path: string) => target.querySelector(`[role="group"][aria-label="${path}"]`)!
	/** Lets the engine go on with what is queued in it. */
	let goOn = () => {}
	/** How many files are in the hidden folder. */
	let all = 0
	const pressIn = async (path: string, label: string) => {
		await until(() => !!button(label, row(path)))
		button(label, row(path))!.click()
	}
	/** Long enough for whatever would wrongly go on by itself. */
	const aWhile = () => settle(50)

	// The folder is chosen to be kept, and so is the one around it: its own choice changes nothing. Then the engine is busy.
	beforeEach(async () => {
		const { engine } = obsidian.sync
		await engine!.setDeviceMode('Site', 'skip')
		await engine!.setDeviceMode(CACHE, 'keep')
		await engine!.setDeviceMode('Site', 'keep')
		await everywhere()
		await until(() => target.textContent!.includes('This choice changes nothing now.'))
		all = inCache()
		expect([engine!.deviceModes(), all > 3]).toEqual([[{ path: CACHE, mode: 'keep' }], true])
		void (engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => new Promise((resolve) => (goOn = resolve)))
	})
	afterEach(async () => {
		goOn()
		;[...dialogs].forEach((dialog) => dialog.close())
		await everywhere()
	})

	test('a choice taken off the list, right after the folder around it was chosen away, asks before its files leave', async () => {
		const site = obsidian.sync.sharing!.chooseDeviceMode('Site', 'skip')
		await until(() => dialogs.length === 1)
		dialogs[0].press('Remove from this device')
		await pressIn(CACHE, 'Take off the list')
		await aWhile()
		// (What it does isn't known before the other one is through.)
		expect([dialogs.length, says()]).toEqual([0, `${CACHE}: working on it…`])
		goOn()
		expect(await site).toBe(true)
		await until(() => dialogs.length === 1)
		expect([dialogs[0].contentEl.textContent!.includes(`${all} files in ${CACHE}`), document.activeElement!.textContent, inCache()]).toEqual([true, 'Cancel', all])
		dialogs[0].press('Cancel')
		await until(() => says() === `${CACHE}: nothing was changed.`)
		await everywhere()
		expect(inCache()).toBe(all)
	})

	test('a folder chosen away, right after a choice inside it was taken back, is asked about with the files in there', async () => {
		await pressIn(CACHE, 'Take off the list')
		const site = obsidian.sync.sharing!.chooseDeviceMode('Site', 'skip')
		await aWhile()
		expect(dialogs.length).toBe(0)
		goOn()
		await until(() => dialogs.length === 1)
		expect(dialogs[0].contentEl.textContent).toContain(`${all + 1} files in Site from this device`)
		dialogs[0].press('Cancel')
		expect([await site, inCache()]).toEqual([false, all])
		await until(() => says() === `${CACHE} is off the list.`)
	})

	test('whatever else is chosen for the folder around it meanwhile, a choice taken back takes no file away unasked, and the list says what holds', async () => {
		const { engine } = obsidian.sync
		const site = engine!.setDeviceMode('Site', 'skip')
		await pressIn(CACHE, 'Take off the list')
		await aWhile()
		goOn()
		await site
		await until(() => says() === `${CACHE}: kept on this device.`)
		await everywhere()
		expect([dialogs.length, inCache(), engine!.deviceModes()]).toEqual([0, all, [{ path: 'Site', mode: 'skip' }, { path: CACHE, mode: 'keep' }]])
	})

	test('one that waits says for what, one elsewhere does not wait, and of several for a folder the last one counts', async () => {
		const WAITS = 'What you chose before is still being done on this device. This goes on after it.'
		const { sharing } = obsidian.sync
		const first = sharing!.chooseDeviceMode('Site', 'demand')
		told.length = 0
		const waiting = [sharing!.chooseDeviceMode(CACHE, 'skip'), sharing!.chooseDeviceMode(CACHE, 'keep')]
		expect(await waiting[0]).toBe(false)
		await until(() => onScreen.has(WAITS))
		// (A name that only begins alike is another folder.)
		const elsewhere = sharing!.chooseDeviceMode('Sit', 'skip')
		await until(() => dialogs.length === 1)
		dialogs[0].press('Cancel')
		expect([await elsewhere, told]).toEqual([false, [WAITS]])
		goOn()
		expect([await first, await waiting[1], onScreen.has(WAITS), dialogs.length]).toEqual([true, true, false, 0])
		expect(obsidian.sync.engine!.deviceModes()).toEqual([{ path: 'Site', mode: 'demand' }, { path: CACHE, mode: 'keep' }])
	})

	test('sync stopped while the one before stands as a question: one that waits for it ends unasked, and the person is told', async () => {
		const { sync } = obsidian
		goOn()
		const first = sync.sharing!.chooseDeviceMode('Site', 'skip')
		await until(() => dialogs.length === 1)
		const second = sync.sharing!.chooseDeviceMode(CACHE, 'skip')
		await sync.stop()
		expect([await second, dialogs.length]).toEqual([false, 1])
		expect(told).toContain(`${CACHE}: sync was stopped or started again before this had its turn, so nothing was changed.`)
		// Begun anew, nothing waits for a question from before.
		await sync.start()
		expect(await sync.sharing!.chooseDeviceMode(CACHE, 'keep')).toBe(true)
		dialogs[0].press('Remove from this device')
		expect([await first, inCache()]).toEqual([false, all])
	})
})
