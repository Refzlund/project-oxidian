import { describe, expect, test } from 'bun:test'
import { localStoreName, MemoryStore, type DeviceInfo, type LocalStore, type SyncProgress } from '@oxidian/sync-client'
import { loadDevice, type DeviceState } from './device-store'

// ./index only after the stub: Bun resolves every static import before running any, so a static import here
// would get the real Sharing modal (see testing/no-sharing-view.ts).
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')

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
				list: async () => ({ files: [...disk.keys()].filter((k) => !k.includes('/')), folders: [] })
			}
		},
		workspace: { on: () => ({}), onLayoutReady: () => {}, getActiveFile: () => null, iterateAllLeaves: () => {} }
	}
	const plugin = {
		app,
		manifest: { id: 'project-oxidian', version: '0.1.1' },
		settings: { data: { sync: { displayName: '', color: '#f00', exclusions: '', deviceFiles: '' } } },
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
		expect(opened).toEqual([localStoreName(device)])
		// The failed start dropped the engine.
		expect(sync.engine).toBeNull()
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

describe('the status bar during a long sync', () => {
	test("the words beside the icon follow the engine's count, and a big download is told to listeners once", async () => {
		const { doc } = await import('../../testing/obsidian-dom')
		const env = obsidian()
		const el = doc.createElement('div')
		;(env.plugin as { addStatusBarItem: () => unknown }).addStatusBarItem = () => el
		const { sync } = withEnv(env, () => Object.assign(new StopAt(), { close: async () => {} }))
		env.local.set('oxidian-sync-device', { device, keys, deviceName: 'PC' })
		const idle: SyncProgress = {
			connected: true,
			state: 'syncing',
			scan: null,
			pull: null,
			log: { position: 0, head: 0 },
			current: null,
			uploaded: { files: 0, bytes: 0 },
			downloaded: { files: 0, bytes: 0 },
			synced: 0,
			lastSynced: null,
			lastError: null,
			incomplete: { failed: 0, notTried: 0, sample: [], pullFailed: null },
			conflictCap: null
		}
		let progress = idle
		sync.engine = { get progress() { return progress } } as never
		// The once-a-second refresh.
		const refresh = () => (sync as unknown as { showProgress(): void }).showProgress()
		const words = () => el.querySelector('.oxidian-sync-status-text')?.textContent
		let heard = 0
		sync.onChange(() => heard++)

		progress = { ...idle, pull: { done: 1234, total: 5000, bytesDone: 0, bytesTotal: 0, more: false } }
		refresh()
		expect(words()).toBe('Syncing: 1,234 of 5,000 files')
		expect(el.getAttribute('aria-label')).toBe('Syncing: 1,234 of 5,000 files')
		expect(sync.bigDownload).toBe(5000)
		expect(heard).toBe(1)

		// The next second: new words, and nothing for listeners (the download is the same).
		progress = { ...idle, pull: { done: 1300, total: 5000, bytesDone: 0, bytesTotal: 0, more: false } }
		refresh()
		expect(words()).toBe('Syncing: 1,300 of 5,000 files')
		expect(heard).toBe(1)

		// Done: the icon alone, and listeners told the download ended.
		progress = { ...idle, state: 'idle' }
		refresh()
		expect(words()).toBe('')
		expect(sync.bigDownload).toBeNull()
		expect(heard).toBe(2)
	})
})
