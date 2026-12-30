import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { PROTOCOL_VERSION } from '@oxidian/protocol'
import type { EngineEvents, SyncProgress } from '@oxidian/sync-client'
import { handClock } from '../../testing/hand-clock'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

/*
	A build that sync put in place, on a device where nobody presses Reload: from sync's word of it to the reload, with what
	`Updates` asks of sync, the settings and the page on the way. When it goes is `by-itself.test.ts`, what counts as somebody
	using Obsidian `shared/in-use.test.ts`, and the offer to the person `sync/self-update.test.ts`.
*/

const Platform = { isDesktopApp: true, isMobile: false }
let notices: { text: string; press?: () => void }[] = []
class Pane {
	dirty = false
}
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Platform,
	TextFileView: Pane,
	Notice: class {
		private readonly shown: (typeof notices)[number]
		constructor(content: string | { text: string; press?: () => void }) {
			this.shown = typeof content === 'string' ? { text: content } : content
			notices.push(this.shown)
		}
		hide() {
			notices = notices.filter((notice) => notice !== this.shown)
		}
	},
	requestUrl: async () => ({ json: { tag_name: '0.2.0', assets: [] } })
}))
const { Updates } = await import('./index')
const { offerSelfUpdates } = await import('../sync/self-update')
const { saveOnQuit } = await import('../../shared/quit-saves')
const { holdsWork } = await import('../../shared/held-work')
const { BUSY_MS, LOOK_MS, QUIET_MS } = await import('./by-itself')

const HOUR = 60 * 60_000
const OFFER = 'Oxidian was updated to 0.2.0. Reload to use it. '
const globals = globalThis as unknown as Record<string, unknown>
const before = { window: globals.window, createFragment: globals.createFragment, now: Date.now }
let clock = handClock()
let page: Window
beforeEach(() => {
	Object.assign(Platform, { isDesktopApp: true, isMobile: false })
	notices = []
	clock = handClock()
	page = new Window()
	const timers = new Map<number, () => unknown>()
	const set = (run: () => void, ms: number) => timers.set(timers.size + 1, clock.later(run, ms) as () => unknown).size
	Object.assign(page, {
		setTimeout: set,
		clearTimeout: (id: number) => timers.get(id)?.(),
		setInterval: (run: () => void, ms: number) => {
			const id = set(function next() {
				timers.set(id, clock.later(next, ms) as () => unknown)
				run()
			}, ms)
			return id
		},
		clearInterval: (id: number) => timers.get(id)?.()
	})
	globals.window = page
	Date.now = () => clock.now()
	globals.createFragment = () => {
		const offer: { text: string; press?: () => void } = { text: '' }
		return Object.assign(offer, {
			createSpan: ({ text }: { text: string }) => void (offer.text += text),
			createEl: () => ({ addEventListener: (_: string, run: (event: object) => void) => (offer.press = () => run({ stopPropagation() {} })) })
		})
	}
})
afterEach(async () => {
	Object.assign(globals, { window: before.window, createFragment: before.createFragment })
	Date.now = before.now
	await page.happyDOM.close()
})

/** What was begun meanwhile comes to its end. */
const settled = () => Bun.sleep(1)

/** A device running 0.1.0 in a vault that syncs, with `panes` open. `kept`: its local storage, as an Oxidian before left it. */
function device({ auto = true, panes = [] as Pane[], kept = new Map<string, unknown>(), starts = true } = {}) {
	const did: string[] = []
	const sent = { done: true }
	const handlers = new Map<string, Set<(value: unknown) => void>>()
	const engine = {
		progress: { state: 'idle', incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null } } as Pick<
			SyncProgress,
			'state' | 'incomplete' | 'first' | 'unseen'
		>,
		on: (event: string, run: (value: unknown) => void) => {
			handlers.set(event, (handlers.get(event) ?? new Set()).add(run))
			return () => void handlers.get(event)?.delete(run)
		},
		fire<K extends keyof EngineEvents>(event: K, value: EngineEvents[K]) {
			for (const run of handlers.get(event) ?? []) run(value)
		}
	}
	const ends: (() => void)[] = []
	const unload = () => {
		for (const end of ends.splice(0).reverse()) end()
	}
	const settings = { data: { updates: { auto } } }
	const disk: Record<string, string> = { 'main.js': 'code', 'manifest.json': JSON.stringify({ id: 'project-oxidian', version: '0.2.0', oxidianProtocol: PROTOCOL_VERSION }) }
	/** The manifest of the build in place says this too. */
	const says = (more: object) => (disk['manifest.json'] = JSON.stringify({ ...JSON.parse(disk['manifest.json']), ...more }))
	const app = {
		plugins: {
			manifests: {},
			loadManifests: async () => {},
			disablePlugin: async () => (did.push('stop'), unload()),
			enablePlugin: async () => (did.push('start'), starts)
		},
		vault: { configDir: '.obsidian', adapter: { exists: async (path: string) => path.split('/').pop()! in disk, read: async (path: string) => disk[path.split('/').pop()!] ?? '' } },
		workspace: {
			on: () => ({}),
			onLayoutReady: () => {},
			iterateAllLeaves: (each: (leaf: { view: unknown }) => void) =>
				panes.forEach((view) => each({ view: Object.assign(view, { containerEl: { ownerDocument: page.document } }) }))
		},
		loadLocalStorage: (key: string) => kept.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void (value === null ? kept.delete(key) : kept.set(key, value))
	}
	let off = () => {}
	const plugin = {
		app,
		manifest: { id: 'project-oxidian', version: '0.1.0' },
		settings,
		sync: {
			device: { device: {} } as object | null,
			progress: engine.progress as typeof engine.progress | null,
			engine: { flush: async () => (did.push('sync sends all'), { done: sent.done }) },
			whoAmI: async () => null,
			stop: async () => (did.push('sync stops'), off())
		},
		registerEvent() {},
		registerInterval: (id: number) => ends.push(() => page.clearInterval(id as never)),
		register: (end: () => void) => ends.push(end)
	}
	const updates = new Updates(plugin as never)
	updates.register()
	off = offerSelfUpdates(engine as never, plugin as never, updates.byItself)
	return {
		did,
		sent,
		engine,
		settings,
		kept,
		plugin,
		updates,
		unload,
		disk,
		says,
		arrives(version = '0.2.0') {
			says({ version })
			engine.fire('self-updated', { version })
		},
		touch: () => page.document.body.dispatchEvent(new page.Event('keydown'))
	}
}

/** Time passes in steps of a minute, with what was begun in each. */
async function pass(ms: number): Promise<void> {
	for (let gone = 0; gone < ms; gone += LOOK_MS) {
		clock.advance(LOOK_MS)
		await Promise.resolve()
	}
	await settled()
	clock.advance(1)
	await settled()
}

test('nobody is there: offered at first, then it reloads by itself, sync stopped before, and says what an own update says', async () => {
	const { did, arrives, kept } = device()
	await pass(HOUR)
	arrives()
	expect(notices.map(({ text }) => text)).toEqual([OFFER])
	await pass(HOUR)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
	expect(notices.map(({ text }) => text)).toEqual(['Project Oxidian updated to 0.2.0.'])

	// Obsidian is started again, and it is the old code once more that runs: the offer alone from now on.
	notices = []
	const again = device({ kept })
	again.arrives()
	await pass(HOUR)
	expect(again.did).toEqual([])
	expect(notices.map(({ text }) => text)).toEqual([OFFER])
	again.arrives('0.3.0')
	await pass(HOUR)
	expect(again.did).toEqual(['sync stops', 'stop', 'start'])
})

test("a build that needs a newer Obsidian: the notice says so, without a Reload, and it isn't started, however long nobody is there. The next one that doesn't is", async () => {
	const { did, says, arrives, updates, kept } = device()
	says({ minAppVersion: '1.17.0' })
	arrives()
	await settled()
	const told = 'Oxidian 0.2.0 is here, but it needs Obsidian 1.17.0 or newer, and this is Obsidian 1.15.1. Oxidian 0.1.0 goes on until you quit Obsidian. Open Obsidian again then, in case it has already downloaded its update. If it hasn’t, install the newest Obsidian.'.replace('’', "'")
	expect(notices.map(({ text, press }) => [text, press])).toEqual([[told, undefined]])
	// (Told of it by the check for updates too, which finds it on the disk.)
	expect(await updates.check(false)).toEqual({ kind: 'available', version: '0.2.0', reason: 'It is on this device already, but needs Obsidian 1.17.0 or newer.' })
	expect((await updates.check(true)).kind).toBe('available')
	updates.byItself!.inPlace('0.2.0')
	await pass(24 * HOUR)
	expect([did, kept.has('oxidian-updates-started-by-themselves')]).toEqual([[], false])

	says({ version: '0.3.0', minAppVersion: '1.15.1' })
	arrives('0.3.0')
	await pass(QUIET_MS)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test("a build that speaks another protocol than the vault's server, put there past sync: it isn't started, or sync would end here", async () => {
	const { did, says, plugin, updates } = device()
	says({ oxidianProtocol: PROTOCOL_VERSION + 1 })
	updates.byItself!.inPlace('0.2.0')
	await pass(HOUR)
	expect(did).toEqual([])
	plugin.sync.device = null
	updates.byItself!.inPlace('0.2.0')
	await pass(HOUR)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test("a build whose main.js isn't there, or that an older one has taken the place of: it isn't started, until it's told of again and is there", async () => {
	const { did, disk, says, arrives } = device()
	arrives()
	delete disk['main.js']
	await pass(HOUR)
	expect(did).toEqual([])
	disk['main.js'] = 'code'
	arrives()
	says({ version: '0.1.0' })
	await pass(HOUR)
	expect(did).toEqual([])
	arrives()
	await pass(HOUR)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test('sync is never idle when the minute comes round, only in between: it goes in between', async () => {
	const { did, engine, arrives } = device()
	arrives()
	engine.progress.state = 'syncing'
	await pass(BUSY_MS - LOOK_MS)
	expect(did).toEqual([])
	engine.progress.state = 'idle'
	engine.fire('status', { state: 'idle', connected: true })
	await Promise.resolve()
	engine.progress.state = 'syncing'
	await settled()
	clock.advance(1)
	await settled()
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test("sync is never idle: after two hours it goes once the server has everything. Not in a first sync, nor while something doesn't get through", async () => {
	const { did, sent, engine, arrives } = device()
	arrives()
	engine.progress.state = 'syncing'
	engine.progress.first = true
	await pass(3 * HOUR)
	delete engine.progress.first
	engine.progress.unseen = [{ files: 3 }] as never
	await pass(HOUR)
	engine.progress.unseen = [{ files: 0 }] as never
	for (const wrong of [{ failed: 1 }, { notTried: 1 }, { pullFailed: 'No answer' }, { lookFailed: 'No folder' }]) {
		engine.progress.incomplete = { failed: 0, notTried: 0, sample: [], pullFailed: null, ...wrong }
		await pass(HOUR)
	}
	expect(did).toEqual([])
	engine.progress.incomplete = { failed: 0, notTried: 0, sample: [], pullFailed: null }
	sent.done = false
	await pass(LOOK_MS)
	expect(did.splice(0)).toEqual(['sync sends all'])
	sent.done = true
	await pass(QUIET_MS + LOOK_MS)
	expect(did).toEqual(['sync sends all', 'sync stops', 'stop', 'start'])
})

test("sync is never idle, and files are still to come that the server doesn't give: after two hours it goes all the same", async () => {
	for (const toCome of [1, null]) {
		const { did, engine, arrives } = device()
		arrives()
		engine.progress.state = 'syncing'
		engine.progress.incomplete.toCome = toCome
		await pass(BUSY_MS - LOOK_MS)
		expect(did).toEqual([])
		await pass(LOOK_MS)
		expect(did).toEqual(['sync sends all', 'sync stops', 'stop', 'start'])
	}
})

for (const state of ['offline', 'paused', 'incomplete'] as const)
	test(`sync is ${state}: it waits, for as long as that takes`, async () => {
		const { did, engine, arrives } = device()
		arrives()
		engine.progress.state = state
		if (state === 'incomplete') engine.progress.incomplete.failed = 1
		await pass(HOUR)
		expect(did).toEqual([])
		engine.progress.state = 'idle'
		await pass(LOOK_MS)
		expect(did).toEqual(['sync stops', 'stop', 'start'])
	})

test("files are still to come that the server doesn't give: it goes all the same, or one that never comes would keep this device on the old version", async () => {
	for (const toCome of [1, null]) {
		const { did, engine, arrives } = device()
		arrives()
		engine.progress.state = 'incomplete'
		engine.progress.incomplete.toCome = toCome
		await pass(HOUR)
		expect(did).toEqual(['sync stops', 'stop', 'start'])
	}
})

test("this device has joined, but sync doesn't run: it waits. Without sync there is nothing to wait for", async () => {
	const { did, plugin, updates } = device()
	plugin.sync.progress = null
	updates.byItself!.inPlace('0.2.0')
	await pass(HOUR)
	expect(did).toEqual([])
	plugin.sync.device = null
	await pass(LOOK_MS)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test('somebody types, or has a dialog open: it waits until they are gone', async () => {
	const { did, arrives, touch } = device()
	arrives()
	for (let i = 0; i < 10; i++) {
		await pass(QUIET_MS / 2)
		touch()
	}
	expect(did).toEqual([])
	page.document.body.innerHTML = '<div class="modal-container"></div>'
	await pass(HOUR)
	expect(did).toEqual([])
	page.document.body.innerHTML = ''
	await pass(LOOK_MS)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test('something is not saved, in a pane, in what Oxidian has open inside a note, or held in memory: it waits', async () => {
	const pane = new Pane()
	const { did, arrives } = device({ panes: [new Pane(), pane] })
	let waits = true
	const saved = saveOnQuit(
		async () => {},
		() => waits
	)
	arrives()
	await pass(HOUR)
	expect(did).toEqual([])
	waits = false
	pane.dirty = true
	await pass(HOUR)
	expect(did).toEqual([])
	pane.dirty = false
	const closed = saveOnQuit(async () => {})
	await pass(HOUR)
	expect(did).toEqual([])
	closed()
	const applied = holdsWork('pages moved about')
	await pass(HOUR)
	expect(did).toEqual([])
	applied()
	await pass(LOOK_MS)
	saved()
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test('the server is being updated from here: it waits, as a reload would lose how that went', async () => {
	const { did, updates, arrives } = device()
	arrives()
	;(updates as unknown as { serverRun: unknown }).serverRun = new Promise(() => {})
	await pass(HOUR)
	expect(did).toEqual([])
	;(updates as unknown as { serverRun: unknown }).serverRun = null
	await pass(LOOK_MS)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test('Oxidian is being updated from here just now: it waits, as that reloads it too', async () => {
	const { did, updates, arrives } = device()
	arrives()
	const under = updates as unknown as { checking: unknown }
	under.checking = { who: { asked: false }, result: new Promise(() => {}) }
	await pass(HOUR)
	expect(did).toEqual([])
	under.checking = null
	await pass(LOOK_MS)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})

test("the new version doesn't start: that alone is said, not that Oxidian was updated", async () => {
	const said = console.error
	console.error = () => {}
	try {
		const { did, arrives } = device({ starts: false })
		arrives()
		await pass(HOUR)
		expect(did).toEqual(['sync stops', 'stop', 'start'])
		expect(notices.map(({ text }) => text)).toEqual(["Oxidian couldn't reload itself after its update. Restart Obsidian to use the new version."])
	} finally {
		console.error = said
	}
})

test('switched off by the person while sync was stopping: it stays off', async () => {
	const { did, plugin, arrives, unload } = device()
	const stop = Promise.withResolvers<void>()
	plugin.sync.stop = async () => (did.push('sync stops'), stop.promise as never)
	arrives()
	await pass(QUIET_MS)
	expect(did).toEqual(['sync stops'])
	unload()
	stop.resolve()
	await settled()
	clock.advance(1)
	await settled()
	expect(did).toEqual(['sync stops'])
})

test('automatic updates are off, or it is a phone: the offer alone', async () => {
	for (const phone of [false, true]) {
		notices = []
		Object.assign(Platform, { isDesktopApp: !phone, isMobile: phone })
		const { did, arrives } = device({ auto: phone })
		arrives()
		await pass(24 * HOUR)
		expect(did).toEqual([])
		expect(notices.map(({ text }) => text)).toEqual([OFFER])
	}
})

test('Reload pressed: at once, and not once more by itself', async () => {
	const { did, arrives, kept } = device()
	arrives()
	notices[0].press!()
	await pass(24 * HOUR)
	expect(did).toEqual(['stop', 'start'])
	expect(kept.has('oxidian-updates-started-by-themselves')).toBe(false)
})

test('Oxidian is switched off: nothing reloads it any more', async () => {
	const { did, arrives, unload } = device()
	arrives()
	unload()
	await pass(24 * HOUR)
	expect(did).toEqual([])
})

test('the check every six hours finds a build in place that nobody was told of: it is started just so', async () => {
	const { did, updates } = device()
	expect(await updates.check(false)).toMatchObject({ kind: 'available', version: '0.2.0' })
	await pass(HOUR)
	expect(did).toEqual(['sync stops', 'stop', 'start'])
})
