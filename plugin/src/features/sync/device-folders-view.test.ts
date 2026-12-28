/*
	──────────────────────────────
	 Folders not kept here, rendered
	──────────────────────────────
	Mounts the settings' list on happy-dom and chooses in it as a person does. The choices are the real ones; what they do to the files
	is tested with a server (`device-folders-chosen.test.ts`).
*/

import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import type { DeviceMode, DeviceModeSetting, SyncProgress } from '@oxidian/sync-client'
import { pressEnter } from '../../testing/dialog-stand-in'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { SyncController } from './index'
import { standOf } from './stand'

useTestDom()
Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent, Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })

let view: CompiledComponent<{ sync: SyncController }>
beforeAll(async () => void (view = await compileComponent(import.meta.dir, 'DeviceFolders')), 60_000)
afterAll(() => view.remove())

let choices: DeviceModeSetting[]
/** Whether the person goes ahead when asked. */
let confirms: boolean
let connected: boolean
/** How often the server was asked for its list of files, and what is in it. */
let asked: number
let files: { path: string; size: number; kind: 'note' | 'blob'; deleted: boolean }[]
/** The files on demand that aren't downloaded. */
let empty: string[]
let changed: () => void
/** The files on this device, as far as sync knows. */
let onDisk: string[]
let starting: boolean
/** Sync has begun on this device, and why it couldn't. */
let hasEngine: boolean
let broken: string | null
/** Sync has gone through all files on this device. */
let counted: boolean
/** The server's list can't be had. */
let fails: boolean
/** How often something was chosen, and how long each takes. */
let chosen: number
let takes: number

/** The page's timers, ten times as fast, and those that are set. */
const SCALE = 10
const running = new Set<number>()
/** How often a timer of each length has run: what the page waits for, a busy machine may take long to give. */
const ran = new Map<number, number>()
/** Timers of this length wait until the test lets them run (`letRun`). */
let held: number | null = null
const nothing = () => {}
let letRun = nothing
const { setTimeout: setReal, clearTimeout: clearReal } = window
beforeAll(() => {
	const set = (run: () => void, ms = 0) => {
		const due = () => (running.delete(timer), ran.set(ms, (ran.get(ms) ?? 0) + 1), run())
		const timer = setReal.call(window, () => (ms === held ? (letRun = due) : due()), ms / SCALE) as unknown as number
		running.add(timer)
		return timer
	}
	const clear = (timer: number) => (running.delete(timer), clearReal.call(window, timer as never))
	Object.assign(window, { setTimeout: set, clearTimeout: clear })
})
afterAll(() => void Object.assign(window, { setTimeout: setReal, clearTimeout: clearReal }))
let target: HTMLElement
let unmount = () => {}
/** What the list was opened with. */
let given: SyncController
/** It listens to what sync says. */
let listening = false

/** Sync as far as the list needs it. A choice is dropped where it says what holds anyway, as the engine does. */
function sync(): SyncController {
	const chooseDeviceMode = async (path: string, mode: DeviceMode | null) => {
		chosen++
		await settle(takes)
		if (!confirms) return false
		choices = choices.filter((c) => c.path !== path)
		const around = choices.find((c) => path.startsWith(`${c.path}/`))?.mode ?? 'keep'
		if (mode && mode !== around) choices.push({ path, mode })
		if ((mode ?? around) === 'skip') onDisk = onDisk.filter((p) => !p.toLowerCase().startsWith(`${path.toLowerCase()}/`))
		return true
	}
	const inside = (paths: string[], path: string) => paths.filter((p) => p.toLowerCase().startsWith(`${path.toLowerCase()}/`))
	const engine = {
		get connected() {
			return connected
		},
		deviceModes: () => (starting ? [] : [...choices]),
		onDevice: (path: string) => ({ files: inside(onDisk, path).length, bytes: 0, isCounted: counted }),
		placeholders: () => empty,
		filesIn: (path: string) => ({ here: inside(onDisk, path).filter((p) => !empty.includes(p)).length, waiting: inside(empty, path).length, isCounted: counted }),
		api: {
			snapshot: async () => {
				asked++
				if (fails) throw new Error('no answer')
				return { files }
			}
		}
	}
	return {
		onChange: (run: () => void) => {
			changed = run
			listening = true
			return () => (listening = false)
		},
		get engine() {
			return hasEngine ? engine : null
		},
		get stand() {
			return standOf({ joined: true, note: null, held: null, starting, problem: broken, progress: hasEngine ? ({ connected, state: 'idle', incomplete: {} } as SyncProgress) : null })
		},
		onDemand: { downloadAll: async (path: string) => void (empty = empty.filter((p) => !p.startsWith(`${path}/`))) },
		get starting() {
			return starting
		},
		sharing: { configDir: '.obsidian', chooseDeviceMode }
	} as unknown as SyncController
}
async function open() {
	unmount()
	given = sync()
	unmount = view.mount(target, { sync: given })
	await settle()
}

beforeEach(() => {
	choices = []
	confirms = connected = true
	asked = chosen = 0
	takes = 1
	starting = fails = false
	counted = hasEngine = true
	broken = null
	files = ['Site/.cache/a.bin', 'Site/.cache/b.bin', 'Archive/c.bin'].map((path) => ({ path, size: 1024, kind: 'blob', deleted: false }))
	onDisk = files.map((f) => f.path)
	empty = []
	target = document.createElement('div')
	document.body.append(target)
})
afterEach(() => {
	unmount()
	unmount = () => {}
	held = null
	letRun = nothing
	target.remove()
})

const input = () => target.querySelector('input')!
const says = () => target.querySelector('[role="status"]')!.textContent!
const row = (path: string) => [...target.querySelectorAll('.setting-item')].slice(1).find((el) => el.querySelector('.setting-item-name')!.textContent === path)
const rows = () => [...target.querySelectorAll('.setting-item-name')].slice(2).map((el) => el.textContent)
const button = (label: string, within: Element = target.querySelector('.oxidian-device-folder')!) => [...within.querySelectorAll('button')].find((b) => b.textContent === label)
const press = async (el: HTMLElement | undefined) => {
	el!.focus()
	await after(REST_MS, () => el!.click())
}
/** The view's own times: the pause in typing, how often it looks at what sync says, and the rest of the buttons after a choice. */
const PAUSE_MS = 400
const LOOK_MS = 500
const REST_MS = 600
const LONG_MS = 3_000
/** Does something, and waits until the page's next timer of that length has run and what came of it is shown. */
async function after(ms: number, act: () => void) {
	const before = ran.get(ms) ?? 0
	act()
	for (let i = 0; (ran.get(ms) ?? 0) === before; i++) {
		if (i > 1000) throw new Error(`the page set no timer of ${ms} ms`)
		await settle(3)
	}
	await settle(20)
}
/** Waits until something is so. */
async function until(isSo: () => boolean) {
	for (let i = 0; !isSo(); i++) {
		if (i > 1000) throw new Error('it never came')
		await settle(3)
	}
}
/** Sync says that something changed, and the list has taken it in. */
const news = () => after(LOOK_MS, () => changed())
/** Types a place. `pauses`: and waits until something is said of it. */
const type = async (text: string, pauses = true) => {
	const enter = () => {
		input().value = text
		input().dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
	}
	if (pauses) return after(PAUSE_MS, enter)
	enter()
	await settle(0)
}

test('a hidden folder is chosen by its place, listed in words, and kept again', async () => {
	await open()
	expect([rows(), button("Don't keep here")!.disabled, asked]).toEqual([[], true, 0])
	await type(' site\\.cache\\ ')
	// Spelled as the vault has it.
	expect(says()).toStartWith("In Site/.cache: 2 files (2.0 KB). Obsidian doesn't show this folder")
	expect(button('On demand')!.disabled).toBe(true)
	await press(button("Don't keep here"))
	expect(choices).toEqual([{ path: 'Site/.cache', mode: 'skip' }])
	expect([rows(), input().value, says()]).toEqual([['Site/.cache'], '', 'Site/.cache: not kept on this device.'])
	expect(row('Site/.cache')!.textContent).toContain('Not kept on this device. In it: 2 files (2.0 KB).')
	expect(button('On demand', row('Site/.cache'))).toBeUndefined()

	await press(button('Keep here', row('Site/.cache')))
	expect([choices, rows(), says()]).toEqual([[], [], 'Site/.cache: kept on this device.'])
})

test('what is no place is told once the typing pauses, and chooses nothing', async () => {
	await open()
	held = PAUSE_MS
	await type('.cache/*', false)
	await settle(60)
	expect([says(), button("Don't keep here")!.disabled, button('On demand')!.disabled]).toEqual(['', true, true])
	held = null
	await after(PAUSE_MS, letRun)
	expect([says().startsWith('A * can'), input().getAttribute('aria-invalid')]).toEqual([true, 'true'])
	await type('.obsidian/plugins')
	expect([says().startsWith('.obsidian holds'), button("Don't keep here")!.disabled]).toEqual([true, true])
	await type('Nowhere')
	expect([says().startsWith('No synced file is in Nowhere so far.'), button("Don't keep here")!.disabled, input().getAttribute('aria-invalid')]).toEqual([true, false, 'false'])
})

test('one that is in the list already is changed there', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	await type('archive/')
	expect([says(), button('On demand')!.disabled]).toEqual(['Archive is in the list below. Change it there.', true])
	await press(button('On demand', row('Archive')))
	expect(choices).toEqual([{ path: 'Archive', mode: 'demand' }])
})

test('a folder in one that is not kept can be, and a choice that changes nothing any more comes off the list', async () => {
	choices = [{ path: 'Site', mode: 'skip' }]
	await open()
	await type('Site/.cache')
	await press(button('Keep here'))
	expect(choices).toEqual([{ path: 'Site', mode: 'skip' }, { path: 'Site/.cache', mode: 'keep' }])
	expect(row('Site/.cache')!.textContent).toContain("Kept on this device, though Site isn't.")
	await press(button('Keep here', row('Site')))
	expect(row('Site/.cache')!.textContent).toContain('This choice changes nothing now.')
	await press(button('Take off the list', row('Site/.cache')))
	expect([choices, says()]).toEqual([[], 'Site/.cache is off the list.'])
})

test('not confirmed: nothing changes, and what was typed stays', async () => {
	await open()
	confirms = false
	await type('Archive')
	await press(button("Don't keep here"))
	expect([choices, input().value, says()]).toEqual([[], 'Archive', 'Archive: nothing was changed.'])
})

test('on demand says what waits, also for a hidden folder chosen elsewhere, and downloads it', async () => {
	choices = [{ path: 'Archive', mode: 'demand' }, { path: 'Site/.cache', mode: 'demand' }]
	empty = ['Archive/c.bin', 'Site/.cache/a.bin', 'Site/.cache/b.bin']
	await open()
	expect(row('Archive')!.textContent).toContain("1 file isn't downloaded.")
	expect(row('Site/.cache')!.textContent).toContain("Obsidian doesn't show this folder")
	await press(button('Download now', row('Site/.cache')))
	expect([empty, says(), button('Download now', row('Site/.cache'))]).toEqual([['Archive/c.bin'], 'Site/.cache: everything is downloaded.', undefined])
})

test('by keyboard: Enter goes to the buttons and chooses nothing, and the focus is never lost, nor on a button that acts', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'skip' }]
	await open()
	await type('Notes', false)
	input().focus()
	const enter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event
	// (One that ends a word of a Japanese keyboard, say, isn't for the field.)
	input().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }) as unknown as Event)
	await settle()
	expect(document.activeElement === input()).toBe(true)
	input().dispatchEvent(enter)
	await settle()
	// (Not prevented, a browser gives the same press to the button.)
	expect(enter.defaultPrevented).toBe(true)
	expect([document.activeElement?.textContent, choices.length]).toEqual(["Don't keep here", 2])

	const group = (path: string) => row(path)!.querySelector('[role="group"]')
	await press(button('On demand', row('Archive')))
	expect(document.activeElement === group('Archive')).toBe(true)
	await press(button('Keep here', row('Archive')))
	expect(document.activeElement === group('Site')).toBe(true)
	await press(button('Keep here', row('Site')))
	expect(document.activeElement === target.querySelector('[role="status"]')).toBe(true)
	expect(input().getAttribute('aria-describedby')).toBe(target.querySelector('[role="status"]')!.id)
	expect(target.querySelector('label')!.getAttribute('for')).toBe(input().id)
})

test('a held Enter goes from the field to the button, and no further', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	await type('Site')
	input().focus()
	pressEnter()
	for (let i = 0; i < 5; i++) pressEnter(true)
	expect([document.activeElement?.textContent, chosen]).toEqual(["Don't keep here", 0])
	button('On demand', row('Archive'))!.focus()
	for (let i = 0; i < 5; i++) pressEnter(true)
	await settle(20)
	expect(chosen).toBe(0)
	// (Still held as the focus is in the field: that isn't a press either.)
	input().focus()
	pressEnter(true)
	expect(document.activeElement === input()).toBe(true)
})

test('two quick clicks choose once, and the second hits no button that has moved there', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'demand' }]
	takes = 5
	held = REST_MS
	await open()
	const keep = button('Keep here', row('Archive'))!
	keep.click()
	keep.click()
	await settle(0)
	expect(button('Keep here', row('Site'))!.disabled).toBe(true)
	await settle(100)
	// The row is gone and the next one is in its place: its buttons still rest.
	expect([rows(), button('Keep here', row('Site'))!.disabled, chosen]).toEqual([['Site'], true, 1])
	button('Keep here', row('Site'))!.click()
	held = null
	await after(REST_MS, letRun)
	expect([chosen, choices.length, button('Keep here', row('Site'))!.disabled]).toEqual([1, 1, false])
})

test('while sync is loading nothing can be chosen, and the list comes once it has', async () => {
	starting = true
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	await type('Site')
	button("Don't keep here")!.click()
	expect([rows(), says(), button("Don't keep here")!.disabled, chosen, asked]).toEqual([[], 'Sync is still loading on this device. The list comes once it has.', true, 0, 0])
	starting = false
	await news()
	expect([rows(), says().startsWith('In Site:'), button("Don't keep here")!.disabled]).toEqual([['Archive'], true, false])
	expect(row('Archive')!.textContent).toContain('1 file is still here')
})

test('files still here in a folder that is not kept are told of', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'skip' }]
	onDisk = ['Archive/open.md']
	await open()
	await settle(30)
	expect(row('Archive')!.textContent).toContain('1 file is still here')
	expect(row('Site')!.textContent).not.toContain('still here')
})

test('until sync has gone through all files here, no number is said to be all of them, and then it is, though sync says nothing', async () => {
	counted = false
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Empty', mode: 'skip' }]
	onDisk = ['Archive/open.md', 'New/a.bin']
	await open()
	await settle(30)
	expect(row('Archive')!.textContent).toContain('At least 1 file is still here')
	expect(row('Empty')!.textContent).not.toContain('No synced file')
	await type('New')
	expect(says()).toStartWith('In New: at least 1 file on this device.')
	await type('Bare')
	expect(says()).toStartWith('Sync knows of no file in Bare so far, but')
	await after(2000, () => {})
	expect(says()).toStartWith('Sync knows of no file in Bare so far, but')
	counted = true
	await after(2000, () => {})
	expect(says()).toStartWith('No synced file is in Bare so far.')
	await after(10_000, () => {})
	await settle(30)
	expect([row('Archive')!.textContent!.includes('. 1 file is still here'), row('Empty')!.textContent!.includes('No synced file is in it so far.')]).toEqual([true, true])
	// Nothing is looked at any more once it's counted.
	const looks = ran.get(2000)
	await settle(300)
	expect(ran.get(2000)).toBe(looks)
	counted = false
	await type('Bare2')
	await press(button("Don't keep here"))
	expect(says()).toBe('Bare2: not kept on this device.')
})

test('a file that came since the vault was counted is not said to be missing, and the vault is counted again', async () => {
	await open()
	await type('New')
	expect([says().startsWith('No synced file is in New so far.'), asked]).toEqual([true, 1])
	const { now } = Date
	Date.now = () => now() + 20_000
	try {
		onDisk = ['New/a.bin', 'New/b.bin']
		files = [...files, ...onDisk.map((path) => ({ path, size: 1024, kind: 'blob' as const, deleted: false }))]
		await type('new')
		expect([says().startsWith('In New: 2 files (2.0 KB).'), asked]).toEqual([true, 2])
		for (let i = 0; i < 3; i++) {
			await news()
		}
		expect(asked).toBe(2)
		// (Not for a place that has no file here either.)
		Date.now = () => now() + 40_000
		await type('Nowhere')
		expect(asked).toBe(2)
		await type('new')
		// A choice counts again too, and after a while so does whatever sync says.
		Date.now = () => now() + 40_000
		await press(button("Don't keep here"))
		expect([asked, rows()]).toEqual([3, ['New']])
		Date.now = () => now() + 6 * 60_000
		await news()
		expect(asked).toBe(4)
		// One that never gets into the vault's list is asked about once, however long its folder stands in the field.
		onDisk = ['Apart/x.bin']
		await type('Apart')
		expect([says().startsWith('In Apart: 1 file on this device.'), asked]).toEqual([true, 4])
		for (let i = 1; i <= 3; i++) {
			Date.now = () => now() + 6 * 60_000 + i * 20_000
			await news()
		}
		expect(asked).toBe(4)
	} finally {
		Date.now = now
	}
})

test('without a connection a mistyped folder is told apart, an accent stored apart from its letter is found, and nothing is promised', async () => {
	connected = false
	const apart = 'Caf\u00e9'.normalize('NFD')
	onDisk = [`${apart}/.cache/a.bin`]
	await open()
	await type('Cafe/.cache')
	expect(says()).toStartWith("This device has no synced file in Cafe/.cache. Whether your other devices have it can't be told")
	await press(button("Don't keep here"))
	expect(says()).toBe('Cafe/.cache: not kept on this device. It had no synced file here.')
	await press(button('Keep here', row('Cafe/.cache')))
	expect(says()).toBe("Cafe/.cache: kept on this device. What isn't here yet comes once sync is connected.")
	await type('Caf\u00e9/.cache')
	expect(says()).toStartWith(`In ${apart}/.cache: 1 file on this device.`)
	await press(button("Don't keep here"))
	expect([choices, onDisk]).toEqual([[{ path: `${apart}/.cache`, mode: 'skip' }], []])
})

test('when the list of files fails it is asked for again by itself', async () => {
	fails = true
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	await news()
	// (Not with everything that sync says.)
	expect(asked).toBe(1)
	fails = false
	await after(15_000, () => {})
	expect([asked, row('Archive')!.textContent!.includes('In it: 1 file')]).toEqual([2, true])
})

test('a choice that holds though something failed on the way is not told as undone', async () => {
	await open()
	await type('Archive')
	const { sharing } = given
	given.sharing = { ...sharing, chooseDeviceMode: async (path: string, mode: DeviceMode) => (choices.push({ path, mode }), false) } as never
	await press(button("Don't keep here"))
	expect(says()).toBe('Archive: not kept on this device.')
})

test('what is typed while a choice is at work stays, and is told of beside what came of that choice', async () => {
	await open()
	await type('Archive')
	const { chooseDeviceMode } = given.sharing!
	let goOn = () => {}
	given.sharing = { ...given.sharing, chooseDeviceMode: async (path: string, mode: DeviceMode) => (await new Promise<void>((resolve) => (goOn = resolve)), chooseDeviceMode(path, mode)) } as never
	button('On demand')!.click()
	await settle(5)
	expect(says()).toBe('Archive: working on it…')
	await type('Site/.cache')
	expect(says()).toStartWith('In Site/.cache: 2 files')
	await after(REST_MS, () => goOn())
	expect([choices, input().value, says().startsWith('Archive: on demand on this device. In Site/.cache: 2 files')]).toEqual([[{ path: 'Archive', mode: 'demand' }], 'Site/.cache', true])
	await after(REST_MS, () => (button("Don't keep here")!.click(), goOn()))
	expect([choices.length, input().value, says()]).toEqual([2, '', 'Site/.cache: not kept on this device.'])
})

test('a choice that takes long says why the other buttons rest, and no more than that', async () => {
	choices = [{ path: 'Work', mode: 'skip' }]
	await open()
	const { chooseDeviceMode } = given.sharing!
	let goOn = () => {}
	given.sharing = { ...given.sharing, chooseDeviceMode: async (path: string, mode: DeviceMode) => (await new Promise<void>((resolve) => (goOn = resolve)), chooseDeviceMode(path, mode)) } as never
	held = LONG_MS
	button('Keep here', row('Work'))!.click()
	await until(() => letRun !== nothing)
	expect(says()).toBe('Work: working on it…')
	await after(LONG_MS, letRun)
	expect(says()).toBe('Work: working on it… Other folders can be changed once Work is done.')
	// Also beside what is said of a folder that is typed meanwhile, whose buttons rest as well.
	await type('Archive')
	expect([button("Don't keep here")!.disabled, says()]).toEqual([true, expect.stringMatching(/^Other folders can be changed once Work is done\. .*Archive/)])
	await after(REST_MS, () => goOn())
	expect(says()).toStartWith('Work: kept on this device. ')

	// One that is over sooner is only told of as done.
	held = null
	await after(REST_MS, () => (button("Don't keep here")!.click(), goOn()))
	await settle((LONG_MS / SCALE) * 1.5)
	expect(says()).toBe('Archive: not kept on this device.')
})

test('where sync does not run, that and why is said, and the list comes once it runs', async () => {
	hasEngine = false
	broken = 'the database is broken'
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	expect([rows(), says()]).toEqual([[], "Off: sync couldn't start on this device (the database is broken), so nothing is sent from it or comes to it. It tries again when Obsidian next starts. The list comes once sync runs."])
	broken = null
	hasEngine = true
	await news()
	expect([rows(), says()]).toEqual([['Archive'], ''])
	// Stopped, with the answer to the last choice still there.
	await press(button('On demand', row('Archive')))
	hasEngine = false
	await news()
	expect([rows(), says()]).toEqual([[], "Archive: on demand on this device. Sync isn't running on this device now. The list comes once sync runs."])
})

test('a choice that was not made, as sync began again meanwhile, is not told as made', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	given.sharing = { chooseDeviceMode: async () => ((starting = true), false) } as never
	await press(button('Keep here', row('Archive')))
	expect(says()).toBe('Archive: sync was stopped or started again meanwhile, so see in the list what holds now. Sync is still loading on this device. The list comes once it has.')
	starting = false
	await news()
	expect([rows(), says()]).toEqual([['Archive'], 'Archive: sync was stopped or started again meanwhile, so see in the list what holds now.'])
})

test('a choice taken back that stays, as the folder around it was chosen away meanwhile, is not said to be off the list', async () => {
	choices = [{ path: 'Site/.cache', mode: 'keep' }]
	await open()
	given.sharing = { chooseDeviceMode: async () => ((choices = [{ path: 'Site', mode: 'skip' }, ...choices]), true) } as never
	await press(button('Take off the list', row('Site/.cache')))
	expect([rows(), says()]).toEqual([['Site', 'Site/.cache'], 'Site/.cache: kept on this device.'])
})

test('a folder in one that is not kept, whose accent is stored apart from its letter, can be kept, with a connection and without', async () => {
	const apart = 'Caf\u00e9'.normalize('NFD')
	files = [{ path: `${apart}/Site/a.bin`, size: 1, kind: 'blob', deleted: false }]
	onDisk = []
	for (connected of [true, false]) {
		choices = [{ path: apart, mode: 'skip' }]
		await open()
		await type('Caf\u00e9/Site')
		expect(says()).toContain('Keep here brings its files to this device.')
		await press(button('Keep here'))
		expect(choices).toEqual([{ path: apart, mode: 'skip' }, { path: `${apart}/Site`, mode: 'keep' }])
	}
})

test('without a connection, files on demand that are not downloaded are not said to be here', async () => {
	connected = false
	choices = [{ path: 'Photos', mode: 'demand' }]
	onDisk = ['Photos/2024/a.jpg', 'Photos/2024/b.jpg']
	empty = ['Photos/2024/a.jpg']
	await open()
	await type('Photos/2024')
	expect(says()).toStartWith("In Photos/2024: 1 file on this device and 1 file that isn't downloaded.")
})

test('how much is in a folder has its line before it is known, so that nothing moves as it comes', async () => {
	connected = false
	choices = [{ path: 'Archive', mode: 'demand' }]
	await open()
	const lines = () => [...row('Archive')!.querySelectorAll('.setting-item-description')].map((el) => el.textContent)
	expect(lines()).toEqual(['On demand: files download when you open them.', '\u00a0'])
	connected = true
	await news()
	expect(lines()).toEqual(['On demand: files download when you open them.', 'In it: 1 file (1.0 KB).'])
})

test('a press just after the list has moved chooses nothing, unless it was by a key', async () => {
	const { ResizeObserver } = globalThis
	let resized = () => {}
	let watched: Element | null = null
	globalThis.ResizeObserver = class {
		constructor(run: () => void) {
			resized = run
		}
		observe(el: Element) {
			watched = el
		}
		disconnect() {
			watched = null
		}
	} as never
	try {
		choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'skip' }]
		await open()
		expect([watched!.contains(input()), watched!.contains(row('Site')!)]).toEqual([true, true])
		const click = (path: string, detail: number) => button('Keep here', row(path))!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail }) as unknown as Event)
		held = REST_MS
		resized()
		click('Archive', 1)
		await settle(20)
		expect(chosen).toBe(0)
		await until(() => letRun !== nothing)
		letRun()
		held = null
		await after(REST_MS, () => click('Archive', 1))
		expect([chosen, rows()]).toEqual([1, ['Site']])
		resized()
		await after(REST_MS, () => click('Site', 0))
		expect([chosen, rows()]).toEqual([2, []])
		// (The buttons at the field stay where they are while the list below moves.)
		await type('Notes')
		resized()
		await after(REST_MS, () => button("Don't keep here")!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }) as unknown as Event))
		expect([chosen, rows()]).toEqual([3, ['Notes']])
		unmount()
		unmount = () => {}
		expect(watched).toBeNull()
	} finally {
		globalThis.ResizeObserver = ResizeObserver
	}
})

test('when a choice ends the page stays where it is, and somebody who has gone on in it is not called back', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'skip' }]
	await open()
	const focus = spyOn(window.HTMLElement.prototype, 'focus')
	try {
		button('On demand', row('Archive'))!.focus()
		focus.mockClear()
		await after(REST_MS, () => button('On demand', row('Archive'))!.click())
		expect(focus.mock.calls as unknown[][]).toEqual([[{ preventScroll: true }]])
		for (const sign of ['pointerdown', 'wheel', 'touchmove']) {
			choices = [{ path: 'Archive', mode: 'skip' }]
			await news()
			takes = 20
			button('On demand', row('Archive'))!.focus()
			focus.mockClear()
			await after(REST_MS, () => {
				button('On demand', row('Archive'))!.click()
				target.dispatchEvent(new window.Event(sign, { bubbles: true }) as unknown as Event)
			})
			expect([sign, choices[0].mode, focus.mock.calls.length]).toEqual([sign, 'demand', 0])
		}
	} finally {
		focus.mockRestore()
	}
})

test('a name of any script reads as it is, whichever way the page and the sentences around it go', async () => {
	choices = [{ path: 'ملاحظات', mode: 'skip' }]
	await open()
	await type('.cache')
	const ways = [row('ملاحظات')!.querySelector('.setting-item-name')!, ...row('ملاحظات')!.querySelectorAll('.setting-item-description'), target.querySelector('[role="status"]')!].map((el) => [el.firstElementChild!.tagName, el.firstElementChild!.getAttribute('dir'), el.textContent === el.firstElementChild!.textContent])
	expect([input().dir, ...ways]).toEqual(['auto', ['BDI', null, true], ['BDI', 'ltr', true], ['BDI', 'ltr', true], ['BDI', 'ltr', true]])
})

test("a folder's group is described by what holds for it now", async () => {
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'keep' }]
	await open()
	await press(button('On demand', row('Archive')))
	const group = document.activeElement!
	const ids = group.getAttribute('aria-describedby')!.split(' ')
	expect([group.getAttribute('aria-label'), ids.map((id) => document.getElementById(id)!.textContent)]).toEqual(['Archive', ['On demand: files download when you open them.', 'In it: 1 file (1.0 KB).']])
	const all = [...target.querySelectorAll('[id]')].map((el) => el.id)
	expect(new Set(all).size).toBe(all.length)
})

test('closed, it leaves nothing running, also in the middle of a choice', async () => {
	choices = [{ path: 'Archive', mode: 'skip' }, { path: 'Site', mode: 'demand' }]
	takes = 30
	await open()
	await type('Notes', false)
	changed()
	button('Keep here', row('Site'))!.click()
	expect(running.size).toBeGreaterThan(1)
	unmount()
	unmount = () => {}
	expect([running.size, listening]).toEqual([0, false])
	await settle(60)
	expect(running.size).toBe(0)
})

test('without a connection it says what each choice does, and how much once there is one', async () => {
	connected = false
	choices = [{ path: 'Archive', mode: 'skip' }]
	await open()
	expect([asked, row('Archive')!.textContent!.includes('Not kept on this device.'), row('Archive')!.textContent!.includes('In it')]).toEqual([0, true, false])
	connected = true
	await news()
	expect([asked, row('Archive')!.textContent!.includes('In it: 1 file (1.0 KB).')]).toEqual([1, true])
})

test('fifty choices in a vault of 20,000 files: the list is asked for and counted once, whatever is typed and however busy sync is', async () => {
	let read = 0
	files = Array.from({ length: 20_000 }, (_, i) => ({ get path() { return read++, `Area ${i % 40}/Project ${i % 400}/${i}.bin` }, size: 1024, kind: 'blob' as const, deleted: false }))
	choices = Array.from({ length: 50 }, (_, i) => ({ path: `Area ${i % 40}/Project ${i}`, mode: i % 2 ? 'demand' : 'skip' }))
	empty = files.slice(0, 5000).map((f) => f.path)
	read = 0
	await open()
	await settle(50)
	expect(rows().length).toBe(50)
	const once = read
	const started = performance.now()
	for (let i = 1; i <= 20; i++) await type('Area 1/Project 1/abc'.slice(0, i), false)
	await after(LOOK_MS, () => {
		for (let i = 0; i < 200; i++) changed()
	})
	expect([asked, read - once]).toEqual([1, 0])
	expect(performance.now() - started).toBeLessThan(5000)
})
