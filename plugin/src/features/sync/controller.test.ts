import { describe, expect, mock, test } from 'bun:test'
import { FOLDER_ID_FILE, folderIdIn, JOINED_CODE_HASH, localStoreName, MARKS_ITS_UPDATES, MemoryStore, STORE_FOLDER, SyncEngine, wasGiven, type DeviceInfo, type LocalStore, type SyncProgress } from '@oxidian/sync-client'
import { JOIN_FILE, PAIRED_FILE, seedCodeHash } from '@oxidian/protocol'
import { loadDevice, type DeviceState } from './device-store'
import { inviteLink } from './invite'
import { MarkdownView } from 'obsidian'
import { EditorState } from '@codemirror/state'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

/** What was said to the person, and for how long (0: until it's clicked away; undefined: Obsidian's own few seconds). */
const notices: [text: string, ms: number | undefined][] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Notice: class {
		constructor(text: string, ms?: number) {
			notices.push([text, ms])
		}
		hide() {}
	}
}))

// ./index only after the stub: Bun resolves every static import before running any, so a static import here
// would get the real Sharing modal (see testing/no-sharing-view.ts).
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')
const { SyncProgressNotice } = await import('./status')
type SyncProgressNotice = InstanceType<typeof SyncProgressNotice>

/*
	The controller's own lines around the engine's database: which name a new pairing gets, which one `start`
	opens, what unpairing deletes, and the folder check reaching the engine through it. Obsidian is a stand-in;
	the engine runs for real until its store stops it (`StopAt`), so nothing goes to a network.
*/

const device: DeviceInfo = { server: 'http://127.0.0.1:9', vault: 'family', personId: 'p1', deviceId: 'd1' }
const keys = { publicKey: 'AAAA' } as unknown as DeviceState['keys']

/** A store that refuses to be read past loading's first steps, so `start` stops before any network. */
class StopAt extends MemoryStore {
	override async get<T>(key: string): Promise<T | undefined> {
		if (key === 'position') throw new Error('stop here')
		return super.get<T>(key)
	}
}

/** Obsidian, as far as the controller reaches: local storage, a vault folder's files, a status bar, settings. */
function obsidian(files: Record<string, string> = {}) {
	const local = new Map<string, unknown>()
	const disk = new Map(Object.entries(files))
	const statusEl = { addClass() {}, setAttribute() {}, toggle() {}, empty() {}, setText() {}, createSpan: () => ({ setText() {}, toggle() {} }) }
	const app = {
		appId: 'app1',
		loadLocalStorage: (key: string) => local.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void (value === null ? local.delete(key) : local.set(key, structuredClone(value))),
		vault: {
			configDir: '.obsidian',
			getName: () => 'Family',
			getFileByPath: () => null,
			getAbstractFileByPath: () => null,
			on: () => ({}),
			adapter: {
				exists: async (p: string) => disk.has(p) || [...disk.keys()].some((k) => k.startsWith(p + '/')),
				stat: async (p: string) => (disk.has(p) ? { type: 'file', size: disk.get(p)!.length, mtime: 1, ctime: 1 } : null),
				read: async (p: string) => disk.get(p) ?? Promise.reject(new Error('missing')),
				write: async (p: string, text: string) => void disk.set(p, text),
				mkdir: async () => {},
				remove: async (p: string) => void disk.delete(p),
				list: async () => ({ files: [...disk.keys()].filter((k) => !k.includes('/')), folders: [] })
			}
		},
		workspace: { on: () => ({}), onLayoutReady: () => {}, getActiveFile: () => null, iterateAllLeaves: () => {} }
	}
	const plugin = {
		app,
		manifest: { id: 'project-oxidian', version: '0.1.1' },
		settings: { data: { sync: { displayName: '', color: '#ff0000', exclusions: '', deviceFiles: '' } } },
		addStatusBarItem: () => statusEl
	}
	return { app, plugin, local, disk }
}

/** The controller with stand-in databases, recording which names were opened and removed. */
function controller(stores: (name: string) => LocalStore & { close(): Promise<void> } = () => Object.assign(new StopAt(), { close: async () => {} })) {
	const env = obsidian()
	return withEnv(env, stores)
}

function withEnv(env: ReturnType<typeof obsidian>, stores: (name: string) => LocalStore & { close(): Promise<void> }) {
	const opened: string[] = []
	const removed: string[] = []
	const sync = new SyncController(env.plugin as never, {
		open: (name) => {
			opened.push(name)
			return stores(name)
		},
		remove: async (name) => void removed.push(name)
	})
	return { sync, env, opened, removed }
}

/** Runs something with a `window`, whose timers the notices of what wasn't taken wait by. */
async function withWindow(run: () => Promise<void>): Promise<void> {
	const world = globalThis as { window?: unknown }
	const had = world.window
	world.window = globalThis
	try {
		await run()
	} finally {
		if (had === undefined) delete world.window
		else world.window = had
	}
}

const quietly = async (run: () => Promise<unknown>) => {
	const [error, warn] = [console.error, console.warn]
	console.error = console.warn = () => {}
	try {
		return await run().then(
			() => null,
			(e: unknown) => e
		)
	} finally {
		console.error = error
		console.warn = warn
	}
}

describe("the controller and the engine's database", () => {
	test('a new pairing is saved with a database of its own, and starting opens exactly that one', async () => {
		const { sync, env, opened } = controller()
		const failed = await quietly(() => (sync as unknown as { paired(s: DeviceState): Promise<void> }).paired({ device, keys, deviceName: 'PC', joined: true }))
		// It got as far as loading from the database it opened.
		expect((failed as Error).message).toBe('stop here')
		expect(loadDevice(env.app)?.store).toBe(localStoreName(device))
		// (Opened before, too, to record which folder it is for.)
		expect(opened).toEqual([localStoreName(device), localStoreName(device)])
		// The failed start dropped the engine.
		expect(sync.engine).toBeNull()
	})

	test("Oxidian's updater waits for sync's start, and goes ahead without it once that failed: then the next start decides anew whose build it is", async () => {
		const store = Object.assign(new StopAt(), { close: async () => {} })
		const { sync, env } = controller(() => store)
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		await store.set(MARKS_ITS_UPDATES, {})
		const ran: boolean[] = []
		const manifest = '.obsidian/plugins/project-oxidian/manifest.json'
		// (No build is on its way, and none is to come: an empty folder means that Oxidian was uninstalled.)
		const update = (text = 'the new build', asked = false) => sync.changeOwnCode(async (coming, isExpected) => (ran.push(coming || isExpected()), void env.disk.set(manifest, text)), asked)
		env.disk.set(manifest, 'the old')
		expect(((await quietly(update)) as Error).message).toBe("Sync isn't running on this device yet.")
		expect(ran).toEqual([])

		expect(((await quietly(() => sync.start())) as Error).message).toBe('stop here')
		expect(sync.stand).toEqual({ kind: 'not-started', problem: 'stop here' })
		// It found nothing to install: what sync knows still holds.
		await update('the old')
		expect(await store.get(MARKS_ITS_UPDATES)).toEqual({})
		await update()
		expect(ran).toEqual([false, false])
		expect(await store.get(MARKS_ITS_UPDATES)).toBeUndefined()
		// Only what the person asked for is kept as theirs, where sync would take the vault's (plugin-code.ts).
		expect(await store.get('own-code-to-compare')).toBeUndefined()
		await update('a build that is newer still', true)
		expect(await store.get<boolean>('own-code-to-compare')).toBe(true)
		ran.pop()

		// Oxidian was switched off: its next instance may be syncing, so this one writes nothing any more.
		await sync.stop()
		expect(((await quietly(update)) as Error).message).toBe("Sync isn't running on this device yet.")
		expect(ran).toEqual([false, false])
	})

	test('switched off while a start waits for an update to be written, it starts nothing: its next instance may be at work', async () => {
		const { sync, env, opened } = controller()
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		env.disk.set('.obsidian/plugins/project-oxidian/manifest.json', 'the old')
		await quietly(() => sync.start())
		let written = () => {}
		const update = sync.changeOwnCode(() => new Promise<void>((resolve) => (written = resolve)))
		const start = sync.start()
		await sync.stop()
		const before = opened.length
		await Bun.sleep(5)
		written()
		expect(await quietly(() => Promise.all([update, start]))).toBeNull()
		expect([sync.engine, opened.length]).toEqual([null, before])
	})

	test("a database that can't be opened doesn't keep the update that may mend it out", async () => {
		const { sync, env } = controller(() => {
			throw new Error('no database')
		})
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		expect(((await quietly(() => sync.start())) as Error).message).toBe('no database')
		let ran = false
		env.disk.set('.obsidian/plugins/project-oxidian/manifest.json', 'the old')
		const update = async () => {
			env.disk.set('.obsidian/plugins/project-oxidian/manifest.json', 'new')
			ran = true
		}
		expect(await quietly(() => sync.changeOwnCode(update))).toBeNull()
		expect(ran).toBe(true)
	})

	test('a device paired before pairings had their own keeps its old database', async () => {
		const { sync, env, opened } = controller()
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		expect(((await quietly(() => sync.start())) as Error).message).toBe('stop here')
		expect(opened).toEqual(['oxidian-sync/family/p1'])
	})

	test("an old shared database another device took first: this pairing moves to its own", async () => {
		const shared = Object.assign(new MemoryStore(), { close: async () => {} })
		await shared.set('store-device', 'd0')
		await shared.set('device-modes', [{ path: 'Archive', mode: 'skip' }])
		await shared.set('device-demand-days', 30)
		const own = Object.assign(new StopAt(), { close: async () => {} })
		const { sync, env, opened } = controller((name) => (name === 'oxidian-sync/family/p1' ? shared : own))
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		expect(((await quietly(() => sync.start())) as Error).message).toBe('stop here')
		expect(opened.slice(0, 2)).toEqual(['oxidian-sync/family/p1', localStoreName(device)])
		expect(loadDevice(env.app)?.store).toBe(localStoreName(device))
		expect(await shared.get('store-device')).toBe('d0')
		// The new database starts with this device's own choices from the shared one (opened again to read them).
		expect(opened).toHaveLength(3)
		expect(opened[2]).toBe('oxidian-sync/family/p1')
		expect(await own.get('device-modes')).toEqual([{ path: 'Archive', mode: 'skip' }])
		expect(await own.get('device-demand-days')).toBe(30)
	})

	test("unpairing deletes the pairing's own database, never an old shared one", async () => {
		const own = controller()
		own.env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC', store: localStoreName(device) })
		await own.sync.unpair()
		expect(own.removed).toEqual([localStoreName(device)])
		expect(loadDevice(own.env.app)).toBeNull()

		const old = controller()
		old.env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		await old.sync.unpair()
		expect(old.removed).toEqual([])
	})

	test("unpairing leaves no way back by itself: a join file goes, whoever it is for, and the folder isn't the old pairing's any more should that be found again", async () => {
		const env = obsidian({ [FOLDER_ID_FILE]: 'ThisFolder12345', [JOIN_FILE]: 'a link for somebody else', 'Notes/a.md': 'a note' })
		const { sync } = withEnv(env, () => Object.assign(new StopAt(), { close: async () => {} }))
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC', store: localStoreName(device) })
		await sync.unpair()
		const id = folderIdIn(env.disk.get(FOLDER_ID_FILE)!)
		expect([env.disk.has(JOIN_FILE), env.disk.has('Notes/a.md'), id === 'ThisFolder12345', wasGiven(id!)]).toEqual([false, true, false, true])

		// A folder that can't be written is no reason to stay paired.
		const locked = controller()
		locked.env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		locked.env.app.vault.adapter.write = async () => Promise.reject(new Error('EROFS'))
		expect(await quietly(() => locked.sync.unpair())).toBeNull()
		expect(loadDevice(locked.env.app)).toBeNull()
	})

	test("a database listing another folder is started over, through the controller's own start", async () => {
		const env = obsidian({ '.oxidian/folder-id': 'ThisFolder12345' })
		const store = Object.assign(new StopAt(), { close: async () => {} })
		await store.set('store-device', device.deviceId)
		await store.set('store-folder', 'OtherFolder1234')
		await store.set('tree:Notes/a.md', { path: 'Notes/a.md', fileId: 'f1', kind: 'note', version: 1, hash: 'h', size: 1, mtime: 1 })
		await store.set('device-modes', [{ path: 'Archive', mode: 'skip' }])
		const { sync } = withEnv(env, () => store)
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC', store: localStoreName(device) })
		expect(((await quietly(() => sync.start())) as Error).message).toBe('stop here')
		expect(await store.keys('tree:')).toEqual([])
		expect(await store.get('store-folder')).toBe('ThisFolder12345')
		expect(await store.get('device-modes')).toEqual([{ path: 'Archive', mode: 'skip' }])
	})
})

describe('joining with a code', () => {
	test("keeps the code's hash in the pairing's new database before the engine first reads it, and nothing else of the code", async () => {
		// What the database held when the engine first read it (`claimStore`, the first step of every start).
		const atFirstRead: string[][] = []
		class Watched extends StopAt {
			override async get<T>(key: string): Promise<T | undefined> {
				if (key === 'store-device' && !atFirstRead.length) atFirstRead.push(await this.keys(''))
				return super.get<T>(key)
			}
		}
		const db = Object.assign(new Watched(), { close: async () => {} })
		const joining = Object.assign(new MemoryStore(), { close: async () => {} })
		const { sync, env, opened } = controller((name) => (name === 'oxidian-joining' ? joining : db))
		const code = 'AbCd1234-_efGH'
		const claims: string[] = []
		const realFetch = globalThis.fetch
		// The server's answer to the claim; the engine's own start never reaches the network (`StopAt`).
		globalThis.fetch = (async (url: string | URL | Request) => {
			claims.push(String(url))
			return new Response(JSON.stringify({ personId: device.personId, deviceId: device.deviceId }), { headers: { 'content-type': 'application/json' } })
		}) as typeof fetch
		try {
			// The join form's and a join link's way in; the join file's goes through the same `join` (`joinFilePorts`).
			const failed = await quietly(() => sync.join(inviteLink(device.server, device.vault, code), 'PC'))
			expect((failed as Error).message).toBe('stop here')
		} finally {
			globalThis.fetch = realFetch
		}
		expect(claims).toEqual([`${device.server}/api/vaults/${device.vault}/claim`])
		// (And which folder the pairing is for: from here on, that is what says so.)
		expect(atFirstRead.map((keys) => keys.sort())).toEqual([[JOINED_CODE_HASH, STORE_FOLDER].sort()])
		expect(await db.get(JOINED_CODE_HASH)).toBe(await seedCodeHash(code))
		expect(await db.get(STORE_FOLDER)).toBe(env.disk.get(FOLDER_ID_FILE)!)
		// Written into the pairing's own database, which `start` then opened; before that, the keys were kept.
		expect(opened).toEqual(['oxidian-joining', localStoreName(device), localStoreName(device)])
		expect(await sync.joinKeys.unsettledFor(loadDevice(env.app)!.keys)).toBeGreaterThan(0)
		// The code itself is kept nowhere: not in the databases, not with the pairing.
		for (const kept of [db, joining]) expect(JSON.stringify([...kept.data])).not.toContain(code)
		expect(JSON.stringify([...env.local.values()])).not.toContain(code)
	})

	test("a join by the vault's join file whose sync can't start is told as that, and the page says it too", async () => {
		const env = obsidian({ [JOIN_FILE]: JSON.stringify({ server: 'https://s.example', vault: 'family', code: 'AbCd1234-_efGH', vaultName: 'Family' }) })
		const { sync } = withEnv(env, () => Object.assign(new StopAt(), { close: async () => {} }))
		const realFetch = globalThis.fetch
		const answers: Record<string, object> = { info: { kind: 'device', by: 'Arthur', vaultName: 'Family', expires: 0 }, claim: { personId: 'p1', deviceId: 'd1' } }
		globalThis.fetch = (async (url: string) => new Response(JSON.stringify(answers[url.split('/').at(-1)!]), { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
		try {
			expect(await quietly(() => sync.begin())).toBeNull()
		} finally {
			globalThis.fetch = realFetch
		}
		expect(Reflect.get(sync, 'joinNote')).toContain("joined the vault \"Family\", but sync couldn't start (stop here)")
		expect(sync.stand).toEqual({ kind: 'not-started', problem: 'stop here' })
		expect(loadDevice(env.app)?.device.deviceId).toBe('d1')
	})

	test('a code that was another device’s is forgotten with its keys; one that wasn’t answered for keeps them, for the next try', async () => {
		const answers = [() => Promise.reject(new TypeError('Failed to fetch')), async () => new Response('{"error":"invite-used"}', { status: 409, headers: { 'content-type': 'application/json' } })]
		const joining = Object.assign(new MemoryStore(), { close: async () => {} })
		const { sync, env } = controller((name) => (name === 'oxidian-joining' ? joining : Object.assign(new StopAt(), { close: async () => {} })))
		const realFetch = globalThis.fetch
		const asked: string[] = []
		try {
			for (const [i, answer] of answers.entries()) {
				globalThis.fetch = (async (_url: string, init: RequestInit) => (asked.push((JSON.parse(String(init.body)) as { publicKey: string }).publicKey), answer())) as unknown as typeof fetch
				expect(await quietly(() => sync.join(inviteLink(device.server, device.vault, 'AbCd1234-_efGH'), 'PC'))).toBeInstanceOf(Error)
				expect([joining.data.size, loadDevice(env.app)]).toEqual([i === 0 ? 1 : 0, null])
			}
		} finally {
			globalThis.fetch = realFetch
		}
		expect(asked).toHaveLength(2)
		expect(asked[0]).toBe(asked[1])
	})

	test('a vault set up here (no join code) keeps no hash', async () => {
		const db = Object.assign(new StopAt(), { close: async () => {} })
		const { sync } = controller(() => db)
		await quietly(() => (sync as unknown as { paired(s: DeviceState): Promise<void> }).paired({ device, keys, deviceName: 'PC' }))
		expect(await db.get(JOINED_CODE_HASH)).toBeUndefined()
	})
})

describe('the first start of a pairing the setup program made', () => {
	/**
	 * A controller whose engine starts for real on an empty store (offline: its server can't be reached), with its
	 * welcome recorded rather than shown.
	 */
	async function started(takeFrom?: string) {
		const env = obsidian()
		;(env.app.workspace as unknown as { getLeavesOfType: () => unknown[] }).getLeavesOfType = () => []
		const stores = new Map<string, MemoryStore & { close(): Promise<void> }>()
		const { sync } = withEnv(env, (name) => {
			const store = stores.get(name) ?? Object.assign(new MemoryStore(), { close: async () => {} })
			stores.set(name, store)
			return store
		})
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC', joined: true, store: localStoreName(device) })
		const welcomed: string[] = []
		;(sync as unknown as { welcomeSetupPairing: (e: unknown, s: DeviceState) => Promise<void> }).welcomeSetupPairing = async (_e, s) =>
			void welcomed.push(s.deviceName)
		await quietly(() => sync.start(takeFrom))
		return { sync, welcomed, env }
	}

	test("writes this folder's pairing for a phone app (paired-file.ts) once sync has started", async () => {
		const { sync, env } = await started()
		try {
			// Written without being awaited by `start`: give its few adapter calls their turn.
			for (let i = 0; i < 20 && !env.disk.has(PAIRED_FILE); i++) await new Promise((done) => setTimeout(done, 0))
			expect(env.disk.get(PAIRED_FILE)).toBe('{"server":"http://127.0.0.1:9","vault":"family","person":"p1"}\n')
		} finally {
			await sync.stop()
		}
	})

	test('is welcomed once; a store moved off a shared one is not a new pairing', async () => {
		const first = await started()
		expect(first.welcomed).toEqual(['PC'])
		await first.sync.stop()
		const moved = await started('oxidian-sync/family/p1')
		expect(moved.welcomed).toEqual([])
		await moved.sync.stop()
	})

	test('sync started again after a stop opens the note of an editor already open', async () => {
		const { sync, env } = await started()
		await sync.stop()
		env.disk.set('N.md', 'one\n')
		const cm = { state: EditorState.create({ doc: 'one\n' }) }
		const view = Object.assign(Object.create(MarkdownView.prototype), { file: { path: 'N.md' }, editor: { cm }, getMode: () => 'source' })
		;(env.app.workspace as unknown as { getLeavesOfType: () => unknown[] }).getLeavesOfType = () => [{ view }]
		const opened: string[] = []
		const openNote = SyncEngine.prototype.openNote
		SyncEngine.prototype.openNote = async function (path: string) {
			opened.push(path)
			return null
		}
		try {
			await quietly(() => sync.start())
			expect(opened).toEqual(['N.md'])
		} finally {
			SyncEngine.prototype.openNote = openNote
			await sync.stop()
		}
	})

	test("features' merges reach every engine sync starts, the same ones after a stop and start", async () => {
		const { sync } = await started()
		const mergesOf = () => (sync.engine as unknown as { ctx: { merges: unknown } }).ctx.merges
		expect(mergesOf()).toBe(sync.merges)
		await sync.stop()
		await quietly(() => sync.start())
		try {
			expect(mergesOf()).toBe(sync.merges)
		} finally {
			await sync.stop()
		}
	})

	test('editors waiting for their note bind again when sync connects, once per connection', async () => {
		const { sync } = await started()
		let refreshed = 0
		sync.bindings.refresh = async () => void refreshed++
		let waiting = true
		Object.defineProperty(sync.bindings, 'waiting', { get: () => waiting })
		const emit = (connected: boolean) => sync.engine!.events.emit('status', { state: connected ? 'idle' : 'offline', connected })
		emit(true)
		emit(true)
		expect(refreshed).toBe(1)
		emit(false)
		emit(true)
		expect(refreshed).toBe(2)
		waiting = false
		emit(false)
		emit(true)
		expect(refreshed).toBe(2)
		await sync.stop()
	})

	test("a note's read-only level changing brings a refresh, so an editor not bound follows it at once", async () => {
		const { sync } = await started()
		let refreshed = 0
		sync.bindings.refresh = async () => void refreshed++
		sync.engine!.events.emit('read-only', { path: 'N.md', readOnly: true })
		expect(refreshed).toBe(1)
		sync.engine!.events.emit('read-only', { path: 'N.md', readOnly: false })
		expect(refreshed).toBe(2)
		await sync.stop()
	})

	test('a change that wasn’t taken: the notice stays, names what this device knows, and the ones for a file that goes are as they were', () =>
		withWindow(async () => {
			const { sync } = await started()
			const engine = sync.engine!
			engine.mayOnlyRead = (path) => path === 'read.md'
			notices.length = 0
			engine.events.emit('unsaved', { path: 'read.md', copy: '.oxidian/unsaved/read.md' })
			engine.events.emit('refused', { path: 'gone.md', code: 'forbidden' })
			engine.events.emit('unsaved', { path: 'closed.md', copy: '.oxidian/unsaved/closed.md' })
			engine.events.emit('file-removed', { path: 'closed.md', reason: 'hidden' })
			engine.events.emit('file-removed', { path: 'b.md', reason: 'hidden' })
			engine.events.emit('file-removed', { path: 'c.md', reason: 'deleted' })
			expect(notices.splice(0)).toEqual([
				['b.md is no longer shared with you.', undefined],
				['c.md was deleted.', undefined]
			])
			;(Reflect.get(sync, 'notTaken') as { end(): void }).end()
			expect(notices).toEqual([
				['Sync: you may only read read.md, so it stays as it is for everyone else. If you need to change it, ask its owner. Your version is kept in .oxidian/unsaved/read.md.', 0],
				['Sync: you may only read gone.md, so it stays as it is for everyone else. If you need to change it, ask its owner.', undefined],
				['Sync: you no longer have access to closed.md. You had made changes there that weren’t sent yet. Your version is kept in .oxidian/unsaved/closed.md.', 0]
			])
			await sync.stop()
		}))

	test('what is refused while sync stops is told too, and stays: nobody may be there, as when an update starts by itself', () =>
		withWindow(async () => {
			const { sync } = await started()
			const engine = sync.engine!
			const stop = engine.stop.bind(engine)
			engine.stop = async () => {
				await stop()
				engine.events.emit('refused', { path: 'late.md', code: 'forbidden', copy: '.oxidian/unsaved/late.md' })
			}
			notices.length = 0
			engine.events.emit('refused', { path: 'before.md', code: 'forbidden', copy: '.oxidian/unsaved/before.md' })
			const stopped = sync.stop()
			// (At once, as a window that closes waits for nothing.)
			expect(notices.map(([text, ms]) => [text.includes('before.md'), ms])).toEqual([[true, 0]])
			await stopped
			expect(notices.map(([text, ms]) => [text.includes('late.md'), ms]).slice(1)).toEqual([[true, 0]])
			engine.events.emit('file-removed', { path: 'after.md', reason: 'hidden' })
			expect(notices).toHaveLength(2)
		}))

})

describe('the status bar during a long sync', () => {
	const idle: SyncProgress = {
		connected: true,
		state: 'syncing',
		scan: null,
		pull: null,
		log: { position: 0, head: 0 },
		current: null,
		file: null,
		uploaded: { files: 0, bytes: 0 },
		downloaded: { files: 0, bytes: 0 },
		synced: 0,
		lastSynced: null,
		lastError: null,
		incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null },
		conflictCap: null
	}
	const pulling = (done: number, total: number): SyncProgress => ({ ...idle, pull: { done, total, bytesDone: 0, bytesTotal: 0, more: false } })

	/** A paired controller over an engine whose progress the test sets, with its status bar on a test page. */
	async function running() {
		const { doc } = await import('../../testing/obsidian-dom')
		const env = obsidian()
		const el = doc.createElement('div')
		;(env.plugin as { addStatusBarItem: () => unknown }).addStatusBarItem = () => el
		const { sync } = withEnv(env, () => Object.assign(new StopAt(), { close: async () => {} }))
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		const engine = { progress: idle, stop: async () => {} }
		sync.engine = engine as never
		const inside = sync as unknown as { showProgress(): void; setState(state: string): void; progressNotice: SyncProgressNotice }
		let heard = 0
		sync.onChange(() => heard++)
		return {
			sync,
			el,
			engine,
			inside,
			// The once-a-second refresh.
			refresh: () => inside.showProgress(),
			words: () => el.querySelector('.oxidian-sync-status-text')?.textContent,
			heard: () => heard
		}
	}

	test("the words beside the icon follow the engine's count, and a big download is told to listeners once", async () => {
		const { sync, el, engine, refresh, words, heard } = await running()
		engine.progress = pulling(1234, 5000)
		refresh()
		expect(words()).toBe('Syncing: 1,234 of 5,000 files')
		expect(el.getAttribute('aria-label')).toBe('Syncing: 1,234 of 5,000 files')
		expect(sync.bigDownload).toBe(5000)
		expect(heard()).toBe(1)

		// The next second, with a file made meanwhile joining the total: new words, nothing for listeners (the
		// download is the same one, still told by its size as it started).
		engine.progress = pulling(1300, 5001)
		refresh()
		expect(words()).toBe('Syncing: 1,300 of 5,001 files')
		expect(sync.bigDownload).toBe(5000)
		expect(heard()).toBe(1)

		// Done: the icon alone, and listeners told the download ended.
		engine.progress = { ...idle, state: 'idle' }
		refresh()
		expect(words()).toBe('')
		expect(sync.bigDownload).toBeNull()
		expect(heard()).toBe(2)
	})

	test("a change of state keeps the words; sync stopping mid-download ends the download for listeners", async () => {
		const { sync, engine, inside, refresh, words, heard } = await running()
		engine.progress = pulling(10, 300)
		refresh()
		expect(words()).toBe('Syncing: 10 of 300 files')
		// The engine says it's syncing again (each pass does): the words stay, not blanked until the next second.
		inside.setState('syncing')
		expect(words()).toBe('Syncing: 10 of 300 files')
		const before = heard()
		// The engine gone (sync stopped, unpaired): no download any more, and listeners hear it.
		sync.engine = null
		refresh()
		expect(sync.bigDownload).toBeNull()
		expect(heard()).toBe(before + 1)
	})

	test('a phone shows a big download in one notice: changed in place, kept through pauses, closed when over', async () => {
		const { sync, engine, inside, refresh } = await running()
		const said: string[] = []
		inside.progressNotice = new SyncProgressNotice((words) => {
			said.push(`open: ${words}`)
			return { setMessage: (m: string) => said.push(`now: ${m}`), hide: () => said.push('closed') }
		})
		sync.isMobile = true
		// A small download: nothing.
		engine.progress = pulling(1, 30)
		refresh()
		expect(said).toEqual([])
		engine.progress = pulling(10, 300)
		refresh()
		refresh()
		// One notice on a phone: the drawings' and spreadsheets' pill isn't told of the download.
		expect(sync.bigDownload).toBeNull()
		engine.progress = pulling(11, 300)
		refresh()
		// Paused between retries (offline, then the server's limits): the same notice says so, none closes or
		// opens, so one tapped away stays away until the download is over.
		engine.progress = { ...idle, connected: false, state: 'offline' }
		refresh()
		engine.progress = { ...idle, state: 'incomplete', incomplete: { ...idle.incomplete, pullFailed: 'Too many requests' } }
		refresh()
		engine.progress = pulling(12, 300)
		refresh()
		engine.progress = { ...idle, state: 'idle' }
		refresh()
		expect(said).toEqual([
			'open: Syncing: 10 of 300 files',
			'now: Syncing: 11 of 300 files',
			'now: Offline: changes are kept and sent when back online',
			"now: Sync incomplete: couldn't fetch changes from the server (Too many requests)",
			'now: Syncing: 12 of 300 files',
			'closed'
		])

		// Sync stopping (the plugin unloading, or updating itself) closes it at once.
		said.length = 0
		engine.progress = pulling(10, 300)
		refresh()
		await sync.stop()
		expect(said).toEqual(['open: Syncing: 10 of 300 files', 'closed'])

		// On a computer, the status bar says it: no notice, and the pill is told.
		sync.engine = engine as never
		sync.isMobile = false
		said.length = 0
		engine.progress = pulling(10, 300)
		refresh()
		expect(said).toEqual([])
		expect(sync.bigDownload).toBe(300)
	})
})
