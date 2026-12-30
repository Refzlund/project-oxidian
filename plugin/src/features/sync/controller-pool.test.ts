import { afterEach, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { localStoreName, MemoryStore, SyncEngine, type DeviceInfo } from '@oxidian/sync-client'
import type { DeviceState } from './device-store'

// ./index only after the stub: Bun resolves every static import before running any, so a static import here
// would get the real Sharing modal (see testing/no-sharing-view.ts).
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')
const { Notice, Platform } = (await import('obsidian')) as unknown as { Notice: { prototype: { hide?: () => void } }; Platform: { isMobile?: boolean; isDesktopApp?: boolean } }

/*
	What the engine is made with on a phone, and on a computer.
	- How many files it syncs at once: two on a phone, four on a computer. A phone reads each file whole (its adapter
	  has no streams), so four at once would hold four whole files in memory.
	- Whose changes to Oxidian's own code go to the vault: on a phone only its updater's, as the phone app puts files back
	  there too, perhaps older than the vault's; on a computer everybody's, as that is how a build made there gets around.
	Obsidian is a stand-in, and the engine's own start is replaced by a recorder, so nothing reaches a store or a network.
*/

const device: DeviceInfo = { server: 'http://127.0.0.1:9', vault: 'family', personId: 'p1', deviceId: 'd1' }
const keys = { publicKey: 'AAAA' } as unknown as DeviceState['keys']

/** Obsidian, as far as the controller's `start` reaches before the engine starts: local storage, a vault, a status bar. */
function obsidian() {
	const local = new Map<string, unknown>()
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
				exists: async () => false,
				stat: async () => null,
				read: async () => Promise.reject(new Error('missing')),
				write: async () => {},
				mkdir: async () => {},
				list: async () => ({ files: [], folders: [] })
			}
		},
		workspace: { on: () => ({}), onLayoutReady: () => {}, getActiveFile: () => null, iterateAllLeaves: () => {}, getLeavesOfType: () => [] }
	}
	const plugin = {
		app,
		manifest: { id: 'project-oxidian', version: '0.1.1' },
		settings: { data: { sync: { displayName: '', color: '#ff0000', exclusions: '', deviceFiles: '' } } },
		addStatusBarItem: () => statusEl
	}
	local.set('oxidian-sync-device', { device, keys, deviceName: 'PC', store: localStoreName(device) })
	return plugin
}

const realStart = SyncEngine.prototype.start
const { isMobile, isDesktopApp } = Platform
afterEach(() => {
	SyncEngine.prototype.start = realStart
	Object.assign(Platform, { isMobile, isDesktopApp })
})

/** What the engine was made with. */
interface Made {
	/** The size of the pool it syncs files with. */
	pool: number
	ownCodeByUpdaterOnly: boolean | undefined
}

/**
 * @description Starts sync through the controller on a phone or a computer, and records what the engine it made is
 *   made with (its start stops there, before any store or network).
 * @param mobile - whether Obsidian says it's its phone app while sync starts
 */
async function madeOn(mobile: boolean): Promise<Made> {
	Object.assign(Platform, { isMobile: mobile, isDesktopApp: !mobile })
	const made: Made[] = []
	SyncEngine.prototype.start = async function (this: SyncEngine) {
		const { pool, ports } = this as unknown as { pool: { size: number }; ports: { ownCodeByUpdaterOnly?: boolean } }
		made.push({ pool: pool.size, ownCodeByUpdaterOnly: ports.ownCodeByUpdaterOnly })
		throw new Error('stop here')
	}
	const sync = new SyncController(obsidian() as never, { open: () => Object.assign(new MemoryStore(), { close: async () => {} }), remove: async () => {} })
	const error = console.error
	console.error = () => {}
	try {
		await expect(sync.start()).rejects.toThrow('stop here')
	} finally {
		console.error = error
		// What its start made before the engine's start (the engine, plugin sync, their timers) goes: left running, it
		// slowed a later file's timing test past its bound in the same run.
		await sync.stop()
	}
	expect(made).toHaveLength(1)
	return made[0]
}

test('a phone syncs two files at once, a computer four', async () => {
	// Premise: the two sizes differ, so the two cases tell the platforms apart.
	expect(LIMITS.transfersMobile).toBe(2)
	expect(LIMITS.transfersDesktop).toBe(4)
	expect((await madeOn(true)).pool).toBe(LIMITS.transfersMobile)
	expect((await madeOn(false)).pool).toBe(LIMITS.transfersDesktop)
})

test("a phone sends only what Oxidian's updater wrote of its own code, a computer every change", async () => {
	expect((await madeOn(true)).ownCodeByUpdaterOnly).toBe(true)
	expect((await madeOn(false)).ownCodeByUpdaterOnly).toBe(false)
})

test('what starts a build by itself is told of the one that sync put in place, and of how sync stands', async () => {
	const told: string[] = []
	const byItself = { inPlace: (version: string | null) => void told.push(`in place: ${version}`), look: () => void told.push('look'), over: () => {} }
	SyncEngine.prototype.start = async function (this: SyncEngine) {
		const { events } = this as unknown as { events: { emit(event: string, value: unknown): void } }
		events.emit('self-updated', { version: '0.2.0' })
		events.emit('status', { state: 'syncing', connected: true })
	}
	// (The tests' notice has nothing to hide.)
	const notice = Notice.prototype
	const { hide } = notice
	notice.hide = () => {}
	globalThis.createFragment ??= (() => ({ createSpan() {}, createEl: () => ({ addEventListener() {} }) })) as never
	const sync = new SyncController({ ...obsidian(), updates: { byItself } } as never, { open: () => Object.assign(new MemoryStore(), { close: async () => {} }), remove: async () => {} })
	try {
		await sync.start()
		expect(told).toEqual(['in place: 0.2.0', 'look'])
	} finally {
		await sync.stop()
		notice.hide = hide
	}
})
