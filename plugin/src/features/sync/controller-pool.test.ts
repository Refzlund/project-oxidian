import { afterEach, expect, test } from 'bun:test'
import { LIMITS } from '@oxidian/protocol'
import { localStoreName, MemoryStore, SyncEngine, type DeviceInfo } from '@oxidian/sync-client'
import type { DeviceState } from './device-store'

// ./index only after the stub: Bun resolves every static import before running any, so a static import here
// would get the real Sharing modal (see testing/no-sharing-view.ts).
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')
const { Platform } = (await import('obsidian')) as unknown as { Platform: { isMobile?: boolean } }

/*
	How many files the engine sync starts syncs at once: two on a phone, four on a computer. A phone reads each file
	whole (its adapter has no streams), so four at once would hold four whole files in memory. Obsidian is a
	stand-in, and the engine's own start is replaced by a recorder, so nothing reaches a store or a network.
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
		settings: { data: { sync: { displayName: '', color: '#f00', exclusions: '', deviceFiles: '' } } },
		addStatusBarItem: () => statusEl
	}
	local.set('oxidian-sync-device', { device, keys, deviceName: 'PC', store: localStoreName(device) })
	return plugin
}

const realStart = SyncEngine.prototype.start
const wasMobile = Platform.isMobile
afterEach(() => {
	SyncEngine.prototype.start = realStart
	Platform.isMobile = wasMobile
})

/**
 * @description Starts sync through the controller on a phone or a computer, and records the size of the pool the
 *   engine it made syncs files with (its start stops there, before any store or network).
 * @param mobile - what Obsidian's `Platform.isMobile` says while sync starts
 * @returns the engine's pool size
 */
async function poolOn(mobile: boolean): Promise<number> {
	Platform.isMobile = mobile
	const sizes: number[] = []
	SyncEngine.prototype.start = async function (this: SyncEngine) {
		sizes.push((this as unknown as { pool: { size: number } }).pool.size)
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
	expect(sizes).toHaveLength(1)
	return sizes[0]
}

test('a phone syncs two files at once, a computer four', async () => {
	// Premise: the two sizes differ, so the two cases tell the platforms apart.
	expect(LIMITS.transfersMobile).toBe(2)
	expect(LIMITS.transfersDesktop).toBe(4)
	expect(await poolOn(true)).toBe(LIMITS.transfersMobile)
	expect(await poolOn(false)).toBe(LIMITS.transfersDesktop)
})
