import { expect, test } from 'bun:test'
import { manifestProtocol, MOBILE_DATA_DEFAULTS, PROTOCOL_VERSION } from '@oxidian/protocol'
import type { EngineEvents, SyncProgress } from '@oxidian/sync-client'
import rootManifest from '../../../../manifest.json' with { type: 'json' }
import pluginManifest from '../../../manifest.json' with { type: 'json' }
import { offline, online, World } from '../../../../server/tests/harness'
import { heldText, isInPlace, offerSelfUpdates, reloadBlocker, tooNewText, updatedText, waitingText, type ReloadProgress, type SelfUpdateEngine, type SelfUpdateUi } from './self-update'

/** How sync stands: nothing failed, but for `more`. */
const stands = (state: SyncProgress['state'], more: Partial<ReloadProgress['incomplete']> = {}): ReloadProgress => ({ state, incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null, ...more } })

/** A stand-in engine: tests fire its events and set its state. */
function fakeEngine() {
	const handlers = new Map<string, Set<(value: unknown) => void>>()
	const engine = {
		progress: stands('idle'),
		on(event: string, fn: (value: unknown) => void) {
			const set = handlers.get(event) ?? new Set()
			set.add(fn)
			handlers.set(event, set)
			return () => void set.delete(fn)
		},
		fire<K extends keyof EngineEvents>(event: K, value: EngineEvents[K]) {
			for (const fn of handlers.get(event) ?? []) fn(value)
		},
		listeners: () => [...handlers.values()].reduce((n, set) => n + set.size, 0)
	}
	return engine
}

/** A stand-in UI: the messages on screen, in order, every message ever shown, and how many reloads happened. */
function fakeUi() {
	const shown: { text: string; reload?: () => void }[] = []
	const ever: string[] = []
	let reloads = 0
	let needs: () => string | null = () => null
	/** Whether a version is on the disk. */
	let isThere: (version: string | null) => Promise<boolean> = async () => true
	const ui: SelfUpdateUi = {
		show(text, onReload) {
			const entry = { text, reload: onReload }
			shown.push(entry)
			ever.push(text)
			return { hide: () => void shown.splice(shown.indexOf(entry), 1) }
		},
		reload: () => void reloads++,
		needs: async () => needs(),
		isInPlace: (version) => isThere(version)
	}
	return { ui, shown, ever, reloads: () => reloads, needsObsidian: (answer: () => string | null) => (needs = answer), disk: (answer: typeof isThere) => (isThere = answer) }
}

/** What waits to reload by itself: only what it was told. */
function fakeByItself() {
	const told: string[] = []
	return { told, inPlace: (version: string | null) => void told.push(`in place: ${version}`), look: () => void told.push('look'), over: () => void told.push('over') }
}

const oxidian = { app: {}, manifest: { id: 'project-oxidian', version: '0.1.0' } } as never

function setup() {
	const engine = fakeEngine()
	const screen = fakeUi()
	const byItself = fakeByItself()
	const off = offerSelfUpdates(engine as unknown as SelfUpdateEngine, oxidian, byItself, screen.ui)
	return { engine, screen, byItself, off }
}

/** The Reload of the notice that is shown is pressed, and what that begins is over. */
async function press(screen: ReturnType<typeof fakeUi>): Promise<void> {
	screen.shown[0].reload!()
	await Bun.sleep(0)
}

/** Sync says how it stands, and what that begins is over. */
async function says(engine: ReturnType<typeof fakeEngine>, state: SyncProgress['state']): Promise<void> {
	engine.fire('status', { state, connected: true })
	await Bun.sleep(0)
}

test('every build of Oxidian says the protocol it speaks, in both of its manifests', () => {
	for (const manifest of [rootManifest, pluginManifest]) expect(manifestProtocol(JSON.stringify(manifest))).toBe(PROTOCOL_VERSION)
})

test('new code that needs a newer Obsidian: said without a button, and nothing waits to start it; not once a newer build is there, or the engine stopped', async () => {
	const { engine, screen, byItself, off } = setup()
	screen.needsObsidian(() => '1.17.0')
	engine.fire('self-updated', { version: '0.2.0' })
	await Bun.sleep(0)
	expect(screen.shown).toEqual([{ text: tooNewText('0.2.0', '1.17.0', '0.1.0'), reload: undefined }])
	expect(byItself.told).toEqual(['in place: 0.2.0', 'over'])
	engine.fire('status', { state: 'idle', connected: true })
	expect(screen.shown).toHaveLength(1)

	engine.fire('self-updated', { version: '0.3.0' })
	screen.needsObsidian(() => {
		throw new Error('no such file')
	})
	engine.fire('self-updated', { version: '0.4.0' })
	await Bun.sleep(0)
	expect(screen.shown.map((m) => m.text)).toEqual([updatedText('0.4.0')])
	screen.needsObsidian(() => '1.17.0')
	engine.fire('self-updated', { version: '0.5.0' })
	off()
	await Bun.sleep(0)
	expect(screen.shown).toEqual([])
})

test('Oxidian may reload only while sync is idle, or has nothing left but files the server hasn\'t given yet', () => {
	expect(reloadBlocker(stands('idle'))).toBeNull()
	for (const state of ['syncing', 'offline', 'paused'] as const) expect(reloadBlocker(stands(state, { toCome: 1 }))).toEqual(expect.any(String))
	for (const toCome of [20, null]) {
		expect(reloadBlocker(stands('incomplete', { toCome }))).toBeNull()
		for (const wrong of [{ failed: 1 }, { notTried: 1 }, { pullFailed: 'No answer' }, { lookFailed: 'No folder' }]) expect(reloadBlocker(stands('incomplete', { toCome, ...wrong }))).toEqual(expect.any(String))
		expect(reloadBlocker({ ...stands('incomplete', { toCome }), first: true })).toEqual(expect.any(String))
		expect(reloadBlocker({ ...stands('incomplete', { toCome }), unseen: [{ files: 3 }] as never })).toEqual(expect.any(String))
	}
})

test('new code in place: a lasting offer to reload, which reloads at once while sync is idle', async () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	expect(screen.shown.map((m) => m.text)).toEqual(['Oxidian was updated to 0.2.0. Reload to use it.'])
	await press(screen)
	expect(screen.reloads()).toBe(1)
	expect(screen.shown).toEqual([])
})

test('Reload pressed while edits wait to sync: not reloaded, said why, and offered again once sync is idle', async () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.progress.state = 'offline'
	await press(screen)
	expect(screen.reloads()).toBe(0)
	expect(screen.shown.map((m) => [m.text, !!m.reload])).toEqual([[waitingText('0.2.0', reloadBlocker(stands('offline'))!), false]])

	// Still not idle: nothing new.
	engine.progress.state = 'syncing'
	await says(engine, 'syncing')
	expect(screen.shown.map((m) => m.text)).toEqual([waitingText('0.2.0', reloadBlocker(stands('offline'))!)])

	// Idle: the offer comes back once, with its button, and now reloads.
	engine.progress.state = 'idle'
	await says(engine, 'idle')
	await says(engine, 'idle')
	expect(screen.shown.map((m) => [m.text, !!m.reload])).toEqual([[updatedText('0.2.0'), true]])
	expect(screen.ever.filter((t) => t === updatedText('0.2.0'))).toHaveLength(2)
	await press(screen)
	expect(screen.reloads()).toBe(1)
})

const GONE = "its files aren't all on this device just now (see Settings → Oxidian → Sync → Status)"

test('Reload pressed after another program took its files away, or while they come down again: not reloaded, or it would be off, until they are there', async () => {
	for (const [state, more] of [['idle', {}], ['incomplete', { toCome: 3 }]] as const) {
		const { engine, screen } = setup()
		const asked: unknown[] = []
		engine.fire('self-updated', { version: '0.2.0' })
		engine.progress = stands(state, more)
		screen.disk(async (version) => (asked.push(version), false))
		await press(screen)
		expect([screen.reloads(), screen.shown.map((m) => [m.text, !!m.reload])]).toEqual([0, [[waitingText('0.2.0', GONE), false]]])
		await says(engine, state)
		expect([asked, screen.shown.map((m) => !!m.reload)]).toEqual([['0.2.0', '0.2.0'], [false]])
		// The disk gives no answer.
		screen.disk(async () => Promise.reject(new Error('EIO')))
		await says(engine, state)
		expect(screen.shown.map((m) => !!m.reload)).toEqual([false])

		screen.disk(async () => true)
		await says(engine, state)
		await press(screen)
		expect(screen.reloads()).toBe(1)
	}
})

test('Reload pressed, and before the disk has answered: pressed again, it is one reload; sync goes on, or it ends, or yet another build comes, it is none', async () => {
	const { engine, screen, off } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	screen.shown[0].reload!()
	await press(screen)
	expect(screen.reloads()).toBe(1)

	engine.fire('self-updated', { version: '0.3.0' })
	screen.shown[0].reload!()
	engine.progress.state = 'syncing'
	await Bun.sleep(0)
	expect(screen.reloads()).toBe(1)
	engine.progress.state = 'idle'
	await says(engine, 'idle')
	screen.shown[0].reload!()
	engine.fire('self-updated', { version: '0.4.0' })
	await Bun.sleep(0)
	expect([screen.reloads(), screen.shown.map((m) => m.text)]).toEqual([1, [updatedText('0.4.0')]])

	// (Held back, and offered again: the same.)
	engine.progress.state = 'offline'
	await press(screen)
	engine.progress.state = 'idle'
	engine.fire('status', { state: 'idle', connected: true })
	engine.fire('self-updated', { version: '0.5.0' })
	await Bun.sleep(0)
	expect(screen.shown.map((m) => m.text)).toEqual([updatedText('0.5.0')])
	screen.shown[0].reload!()
	off()
	await Bun.sleep(0)
	expect([screen.reloads(), screen.shown]).toEqual([1, []])
})

test('in place is a version whose main.js and manifest.json are there, unless that one is older than the one offered', async () => {
	const disk: Record<string, string> = {}
	const at = (dir: string | undefined) => ({ app: { vault: { configDir: '.obsidian', adapter: { exists: async (path: string) => path in disk, read: async (path: string) => disk[path] } } }, manifest: { id: 'project-oxidian', version: '0.1.0', dir } }) as never
	for (const dir of [undefined, '.obsidian/plugins/oxidian-here']) {
		const own = dir ?? '.obsidian/plugins/project-oxidian'
		const put = (version?: string) => Object.assign(disk, { [`${own}/main.js`]: 'code', [`${own}/manifest.json`]: JSON.stringify({ version }) })
		expect(await isInPlace(at(dir), '0.2.0')).toBe(false)
		for (const missing of ['main.js', 'manifest.json']) {
			put('0.2.0')
			delete disk[`${own}/${missing}`]
			expect(await isInPlace(at(dir), '0.2.0')).toBe(false)
		}
		for (const [there, offered, is] of [['0.2.0', '0.2.0', true], ['0.3.0', '0.2.0', true], ['0.1.9', '0.2.0', false], ['0.1.9', null, true], [undefined, '0.2.0', true]] as const) {
			put(there)
			expect([there, offered, await isInPlace(at(dir), offered)]).toEqual([there, offered, is])
		}
	}
})

test("the version offered is in place, and the next one waits for Wi-Fi: the Reload still goes into the one offered", async () => {
	const world = new World()
	try {
		const own = '.obsidian/plugins/project-oxidian'
		const ada = await world.setup('Ada')
		await online(ada)
		const put = (version: string, size: number) => {
			ada.fs.put(`${own}/main.js`, `main ${version}`.padEnd(size))
			ada.fs.put(`${own}/manifest.json`, JSON.stringify({ id: 'project-oxidian', version, oxidianProtocol: PROTOCOL_VERSION }))
		}
		put('0.1.0', 100)
		await ada.engine.syncNow()
		const phone = await world.join(await ada.engine.api.invite('device'), 'Ada', 'Phone', undefined, {
			network: () => ({ mobile: true, roaming: false }),
			mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 200, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } })
		})
		await online(phone)
		const plugin = { app: { vault: { configDir: '.obsidian', adapter: { exists: async (path: string) => phone.fs.files.has(path), read: async (path: string) => phone.fs.text(path) } } }, manifest: { id: 'project-oxidian', version: '0.1.0' } } as never
		const screen = fakeUi()
		screen.disk((version) => isInPlace(plugin, version))
		const off = offerSelfUpdates(phone.engine, plugin, null, screen.ui)
		for (const [version, size] of [['0.2.0', 100], ['0.3.0', 500]] as const) {
			put(version, size)
			await ada.engine.syncNow()
			await phone.engine.syncNow()
		}
		// Premise: it's held back, whole, and nothing else is.
		expect([phone.fs.text(`${own}/main.js`)!.trim(), phone.engine.progress.state, phone.engine.waitingUnder(own)]).toEqual(['main 0.2.0', 'idle', true])
		expect(screen.shown.map((m) => m.text)).toEqual([updatedText('0.2.0')])
		await press(screen)
		expect(screen.reloads()).toBe(1)
		off()
		await offline(phone)
	} finally {
		await world.stop()
	}
}, 30_000)

test("sync going idle doesn't offer a reload nobody asked to wait for", () => {
	const { engine, screen } = setup()
	engine.fire('status', { state: 'idle', connected: true })
	expect(screen.shown).toEqual([])
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('status', { state: 'idle', connected: true })
	expect(screen.ever).toEqual([updatedText('0.2.0')])
})

test('a newer update replaces the offer for the older one; a build without a version is still offered', () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('self-updated', { version: null })
	expect(screen.shown.map((m) => m.text)).toEqual(['Oxidian was updated. Reload to use it.'])
})

test('an update held back is said with its reason, without a button, and leaves a pending offer up', () => {
	const { engine, screen } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('self-update-held', { version: '0.3.0', protocol: 2, serverProtocol: 1 })
	expect(screen.shown.map((m) => [m.text, !!m.reload])).toEqual([
		[updatedText('0.2.0'), true],
		["Oxidian 0.3.0 arrived from another device but isn't put in place here: it needs a newer server than this vault runs. This device keeps running Oxidian 0.1.0.", false]
	])
	expect(heldText({ version: '0.0.9', protocol: 0, serverProtocol: 1 }, '0.1.0')).toContain("it's too old for this vault's server")
	expect(heldText({ version: null, protocol: null, serverProtocol: 1 }, '0.1.0')).toBe(
		"Oxidian arrived from another device but isn't put in place here: its manifest.json can't be read, so there's no telling whether it can sync. This device keeps running Oxidian 0.1.0."
	)
})

test('what reloads by itself hears of the build, and of how sync stands each time that is said', async () => {
	const { engine, byItself, off } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('status', { state: 'idle', connected: true })
	// (Not within sync's own step: whatever goes wrong there would stop sync.)
	expect(byItself.told).toEqual(['in place: 0.2.0'])
	await Promise.resolve()
	expect(byItself.told).toEqual(['in place: 0.2.0', 'look'])
	// The engine ends, as when sync starts over: what waits goes on waiting.
	off()
	expect(byItself.told).toEqual(['in place: 0.2.0', 'look'])
})

test('Reload pressed: nothing reloads by itself any more. Held back, it still does, should nobody press again', async () => {
	const { engine, screen, byItself } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.progress.state = 'syncing'
	await press(screen)
	expect(byItself.told).toEqual(['in place: 0.2.0'])
	expect(screen.reloads()).toBe(0)

	engine.progress.state = 'idle'
	await says(engine, 'idle')
	await press(screen)
	expect(byItself.told).toEqual(['in place: 0.2.0', 'look', 'over'])
	expect(screen.reloads()).toBe(1)
})

test('stopping takes the notices down and stops listening', () => {
	const { engine, screen, off } = setup()
	engine.fire('self-updated', { version: '0.2.0' })
	engine.fire('self-update-held', { version: '0.3.0', protocol: 2, serverProtocol: 1 })
	off()
	expect(screen.shown).toEqual([])
	expect(engine.listeners()).toBe(0)
	engine.fire('self-updated', { version: '0.4.0' })
	expect(screen.shown).toEqual([])
})
