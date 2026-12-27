import { expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, promises, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { removeSetupBackup, setupBackupFolder, type SetupBackupPorts } from './setup-backup'

// ./index only after the stub: Bun resolves every static import before running any, so a static import here
// would get the real Sharing modal (see testing/no-sharing-view.ts).
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')

/** Obsidian's localStorage, as far as this reads it. */
function storage(items: Record<string, string> = {}) {
	const map = new Map(Object.entries(items))
	return { map, getItem: (key: string) => map.get(key) ?? null, removeItem: (key: string) => void map.delete(key) }
}

/** A temp `%APPDATA%` holding setup's copy and Obsidian's own database beside it. */
function appDataWithCopy(): { appData: string; copy: string; database: string } {
	const appData = mkdtempSync(join(tmpdir(), 'oxidian-setup-backup-'))
	const storageDir = join(appData, 'obsidian', 'Local Storage')
	const copy = join(storageDir, 'leveldb-before-oxidian-setup')
	const database = join(storageDir, 'leveldb')
	for (const dir of [copy, database]) {
		mkdirSync(dir, { recursive: true })
		writeFileSync(join(dir, 'CURRENT'), 'MANIFEST-000001\n')
	}
	return { appData, copy, database }
}

/** Node's own. (The path is a Windows one, whatever the tests run on.) */
const rm: SetupBackupPorts['rm'] = (path, options) => promises.rm(path.replaceAll('\\', sep), options)

test("setup's copy is under Obsidian's localStorage on Windows only", () => {
	expect(setupBackupFolder('win32', 'C:\\Users\\a\\AppData\\Roaming')).toBe('C:\\Users\\a\\AppData\\Roaming\\obsidian\\Local Storage\\leveldb-before-oxidian-setup')
	expect(setupBackupFolder('darwin', '/Users/a')).toBeNull()
	expect(setupBackupFolder('win32', undefined)).toBeNull()
	expect(setupBackupFolder('win32', '')).toBeNull()
})

test("setup's item read back: the copy goes, nothing beside it, then the item", async () => {
	const { appData, copy, database } = appDataWithCopy()
	try {
		const items = storage({ 'oxidian-setup-backup': '1797118904344', other: 'kept' })
		await removeSetupBackup({ platform: 'win32', appData, storage: items, rm })
		expect(existsSync(copy)).toBe(false)
		expect(existsSync(join(database, 'CURRENT'))).toBe(true)
		expect([...items.map.keys()]).toEqual(['other'])
	} finally {
		rmSync(appData, { recursive: true })
	}
})

test("without setup's item the copy stays: the batch with the answer may not have survived", async () => {
	const { appData, copy } = appDataWithCopy()
	try {
		await removeSetupBackup({ platform: 'win32', appData, storage: storage(), rm })
		expect(existsSync(join(copy, 'CURRENT'))).toBe(true)
	} finally {
		rmSync(appData, { recursive: true })
	}
})

test('a copy that can\'t be removed keeps the item, so the next start tries again', async () => {
	const items = storage({ 'oxidian-setup-backup': '1' })
	const failing: SetupBackupPorts['rm'] = async () => {
		throw new Error('in use')
	}
	await expect(removeSetupBackup({ platform: 'win32', appData: 'C:\\AppData', storage: items, rm: failing })).rejects.toThrow('in use')
	expect(items.map.has('oxidian-setup-backup')).toBe(true)
})

test('nothing is removed where setup never runs', async () => {
	const removed: string[] = []
	const record: SetupBackupPorts['rm'] = async (path) => void removed.push(path)
	await removeSetupBackup({ platform: 'linux', appData: '/home/a', storage: storage({ 'oxidian-setup-backup': '1' }), rm: record })
	await removeSetupBackup({ platform: 'win32', appData: undefined, storage: storage({ 'oxidian-setup-backup': '1' }), rm: record })
	expect(removed).toEqual([])
})

/*
	──────────────────────────────
	   Through Obsidian's start
	──────────────────────────────
	`SyncController.register` as Oxidian's onload runs it, with a stand-in Obsidian whose layout is ready at
	once: what happens to setup's copy at a start is decided there, not only in `removeSetupBackup`.
*/

/** The plugin, as far as `register` reaches it; no join file and no pairing, so only the layout-ready steps run. */
function obsidianPlugin() {
	const statusEl = { addClass() {}, setAttribute() {}, toggle() {}, empty() {}, setText() {} }
	const app = {
		appId: 'app1',
		loadLocalStorage: () => null,
		saveLocalStorage: () => {},
		vault: { configDir: '.obsidian', on: () => ({}), adapter: { exists: async () => false } },
		workspace: { on: () => ({}), onLayoutReady: (run: () => void) => run(), getActiveFile: () => null }
	}
	return {
		app,
		manifest: { id: 'project-oxidian', version: '0.1.0' },
		settings: {
			data: { sync: { displayName: '', color: '#ff0000', exclusions: '', deviceFiles: '' } },
			// `register` sends the sync colour to the server when the settings change (comments).
			onChange: () => () => {}
		},
		register: () => {},
		addStatusBarItem: () => statusEl,
		registerEditorExtension: () => {},
		registerEvent: () => {},
		registerDomEvent: () => {},
		addCommand: () => {},
		// Each interval is stopped at once: the test needs none of them.
		registerInterval: (id: number) => clearInterval(id),
		registerObsidianProtocolHandler: () => {}
	}
}

test("on the desktop the controller removes through Node's fs and the window's localStorage; elsewhere through nothing", async () => {
	const { Platform } = (await import('obsidian')) as unknown as { Platform: { isDesktopApp?: boolean } }
	const stand = globalThis as { window?: unknown }
	const hadWindow = 'window' in globalThis
	const removed: string[] = []
	const localStorage = storage()
	// Node's fs as Electron's `require` gives it, recording instead of removing: no real folder is touched.
	const fakeWindow = { localStorage, require: () => ({ promises: { rm: async (path: string) => void removed.push(path) } }) }
	const wasDesktop = Platform.isDesktopApp
	const previous = stand.window
	stand.window = fakeWindow
	try {
		const sync = new SyncController(obsidianPlugin() as never)
		Platform.isDesktopApp = false
		expect(sync.setupBackupPorts()).toBeNull()

		Platform.isDesktopApp = true
		const ports = sync.setupBackupPorts()
		expect(ports?.platform).toBe(process.platform)
		expect(ports?.appData).toBe(process.env.APPDATA)
		expect(ports?.storage).toBe(localStorage)
		await ports?.rm('C:\\nowhere', { recursive: true, force: true })
		expect(removed).toEqual(['C:\\nowhere'])
	} finally {
		Platform.isDesktopApp = wasDesktop
		if (hadWindow) stand.window = previous
		else delete stand.window
	}
})

test("a start reads setup's item and removes the copy only when it is there", async () => {
	const hadWindow = 'window' in globalThis
	// `register` sets its intervals on `window`, which Obsidian has and this runtime doesn't.
	if (!hadWindow) (globalThis as { window?: unknown }).window = globalThis
	try {
		for (const marked of [true, false]) {
			const removed: string[] = []
			const items = storage(marked ? { 'oxidian-setup-backup': '1797118904344' } : {})
			const sync = new SyncController(obsidianPlugin() as never)
			sync.setupBackupPorts = () => ({ platform: 'win32', appData: 'C:\\AppData', storage: items, rm: async (path) => void removed.push(path) })
			sync.register()
			await new Promise((done) => setTimeout(done, 20))
			expect(removed).toEqual(marked ? ['C:\\AppData\\obsidian\\Local Storage\\leveldb-before-oxidian-setup'] : [])
			expect(items.map.has('oxidian-setup-backup')).toBe(false)
		}
	} finally {
		if (!hadWindow) delete (globalThis as { window?: unknown }).window
	}
})

test('a tidy-up that throws never stops sync from starting or the join file from being used', async () => {
	const hadWindow = 'window' in globalThis
	if (!hadWindow) (globalThis as { window?: unknown }).window = globalThis
	try {
		const ran: string[] = []
		const sync = new SyncController(obsidianPlugin() as never)
		// As it did in the load check's stand-in Obsidian, which has no Electron `require`.
		sync.setupBackupPorts = () => {
			throw new TypeError('window.require is not a function')
		}
		sync.begin = async () => void ran.push('sync, or the join file')
		const errors = spyOn(console, 'error').mockImplementation(() => {})
		try {
			sync.register()
			await new Promise((done) => setTimeout(done, 20))
			expect(ran).toEqual(['sync, or the join file'])
			expect(errors.mock.calls.some(([text]) => String(text).includes("setup's copy"))).toBe(true)
		} finally {
			errors.mockRestore()
		}
	} finally {
		if (!hadWindow) delete (globalThis as { window?: unknown }).window
	}
})
