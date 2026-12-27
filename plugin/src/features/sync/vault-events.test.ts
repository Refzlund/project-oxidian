import type { DeletedBy } from '@oxidian/sync-client'
import { expect, spyOn, test } from 'bun:test'
import { Platform, TFile } from 'obsidian'
import { personColor } from '../../shared/person-color'
import { PRIORITY_EVERY_MS } from './own-priority'
import { syncRenames } from './vault-fs'

// ./index only after the stub: Bun resolves every static import before running any, so a static import here
// would get the real Sharing modal (see testing/no-sharing-view.ts).
await import('../../testing/no-sharing-view')
const { SyncController } = await import('./index')

/*
	What the vault's events tell the engine. The one that matters here: a file's create event carries its size as
	Obsidian made it, so a note made empty ("New note") is held from others while it's typed, even when the engine
	reads it only after the first words are in (see MadeEmpty in sync-client).
*/

/** Obsidian, as far as `register` reaches, with the vault's event handlers kept by name. */
function obsidianPlugin() {
	const handlers = new Map<string, ((...args: unknown[]) => void)[]>()
	/** Runs every handler registered for `name`, as Obsidian does. */
	const fire = (name: string, ...args: unknown[]) => (handlers.get(name) ?? []).forEach((fn) => fn(...args))
	const statusEl = { addClass() {}, setAttribute() {}, toggle() {}, empty() {}, setText() {}, createSpan: () => ({ setText() {}, toggle() {} }) }
	const app = {
		appId: 'app1',
		loadLocalStorage: () => null,
		saveLocalStorage: () => {},
		vault: {
			configDir: '.obsidian',
			on: (name: string, fn: (...args: unknown[]) => void) => {
				handlers.set(name, [...(handlers.get(name) ?? []), fn])
				return {}
			},
			adapter: { exists: async () => false }
		},
		workspace: { on: () => ({}), onLayoutReady: (run: () => void) => run(), getActiveFile: () => null, iterateAllLeaves: () => {} }
	}
	const plugin = {
		app,
		manifest: { id: 'project-oxidian', version: '0.1.0' },
		settings: { data: { sync: { displayName: '', color: '#ff0000', exclusions: '', deviceFiles: '' } }, onChange: () => () => {} },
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
	return { plugin, fire }
}

/** The controller, registered with this plugin, telling `engine` of the vault's events while `run` lasts. */
async function listening(plugin: unknown, engineOf: (sync: InstanceType<typeof SyncController>) => Record<string, unknown>, run: () => Promise<void>): Promise<void> {
	const hadWindow = 'window' in globalThis
	// `register` sets its intervals on `window`, which Obsidian has and this runtime doesn't.
	if (!hadWindow) (globalThis as { window?: unknown }).window = globalThis
	try {
		const sync = new SyncController(plugin as never)
		sync.setupBackupPorts = () => ({ platform: 'linux', appData: '', storage: { getItem: () => null, removeItem: () => {} }, rm: async () => {} })
		sync.begin = async () => {}
		sync.register()
		sync.engine = engineOf(sync) as never
		// Other features hear the same events (a save's editor binding, On-demand): only what reaches the engine counts.
		;(sync as unknown as { bindings: { fileSaved(path: string): void } }).bindings.fileSaved = () => {}
		await run()
		// What `register` set going stops (left running, its timers land in a later file's hand-driven timers).
		sync.engine = null
		await sync.stop()
	} finally {
		if (!hadWindow) delete (globalThis as { window?: unknown }).window
	}
}

/** A vault file as Obsidian reports it in an event. */
const fileOf = (path: string, size: number) => Object.assign(new TFile(), { path, stat: { size, mtime: 1, ctime: 1 } })

test("a file's create event tells the engine its size as made; a change event doesn't", async () => {
	const { plugin, fire } = obsidianPlugin()
	const told: string[] = []
	const engine = () => ({
		fileCreated: (path: string, size: number) => void told.push(`created ${path} ${size}`),
		fileChanged: (path: string) => void told.push(`changed ${path}`)
	})
	await listening(plugin, engine, async () => {
		fire('create', fileOf('Untitled.md', 0))
		fire('create', fileOf('Drawing.md', 42))
		fire('modify', fileOf('Untitled.md', 12))
		expect(told).toEqual(['created Untitled.md 0', 'created Drawing.md 42', 'changed Untitled.md'])
	})
})

test('Obsidian closing tells the engine, by its own event and by its window going; put away or in front again, it doesn’t', async () => {
	const { plugin } = obsidianPlugin()
	const heard = new Map<string, () => void>()
	const on = (name: string, fn: () => void) => (heard.set(name, fn), {})
	const registerDomEvent = (_: unknown, name: string, fn: () => void) => void heard.set(name, fn)
	const world = globalThis as { document?: unknown }
	// (Only where no other test file has put one there.)
	const hadDocument = 'document' in globalThis
	if (!hadDocument) world.document = { visibilityState: 'hidden' }
	let gone = 0
	const listens = { ...plugin, registerDomEvent, app: { ...plugin.app, workspace: { ...plugin.app.workspace, on } } }
	try {
		await listening(listens, () => ({ goingAway: () => void gone++, nudge() {} }), async () => {
			heard.get('visibilitychange')!()
			heard.get('online')!()
			expect(gone).toBe(0)
			heard.get('quit')!()
			expect(gone).toBe(1)
			heard.get('pagehide')!()
			expect(gone).toBe(2)
		})
		// (Without sync there is nobody to tell.)
		heard.get('quit')!()
		expect(gone).toBe(2)
	} finally {
		if (!hadDocument) delete world.document
	}
})

test('a cursor colour taken back reaches the others as the one that is this person’s own', async () => {
	const { plugin } = obsidianPlugin()
	const settings = { data: { sync: { ...plugin.settings.data.sync, color: '#123abc' } }, onChange: (fn: () => void) => ((changed = fn), () => {}) }
	let changed = () => {}
	const sent: string[] = []
	const paired = { ...plugin.app, loadLocalStorage: () => ({ device: { deviceId: 'd1', personId: 'p1' }, keys: { publicKey: 'k' } }) }
	await listening({ ...plugin, settings, app: paired }, () => ({ setColor: (color: string) => void sent.push(color) }), async () => {
		settings.data.sync.color = ''
		changed()
		// (Sent once the colour picker has settled, a second later.)
		await Bun.sleep(1100)
	})
	expect(sent).toEqual([personColor('', 'p1')])
})

test('as a delete is told of, it’s known whether Obsidian does it or another program, or that nobody can say', async () => {
	const { plugin, fire } = obsidianPlugin()
	const told: [string, DeletedBy | null][] = []
	const engine = (sync: InstanceType<typeof SyncController>) => ({ fileDeleted: (path: string) => void told.push([path, sync.deletedBy(path)]) })
	// An Obsidian without the calls that delete, as far as this plugin knows them.
	await listening(plugin, engine, async () => fire('delete', fileOf('a.md', 1)))
	expect(told.splice(0)).toEqual([['a.md', null]])

	const deletes = async (path: string) => fire('delete', fileOf(path, 1))
	const adapter = { ...plugin.app.vault.adapter, trashSystem: deletes, trashLocal: deletes, rmdir: deletes, remove: deletes }
	const unload: (() => void)[] = []
	const vault = { ...plugin.app.vault, adapter, delete: deletes, trash: deletes }
	await listening({ ...plugin, register: (fn: () => void) => void unload.push(fn), app: { ...plugin.app, vault, fileManager: { trashFile: deletes } } }, engine, async () => {
		await adapter.remove('b.md')
		fire('delete', fileOf('c.md', 1))
	})
	expect(told).toEqual([['b.md', 'under way'], ['c.md', 'another']])
	expect(adapter.remove).not.toBe(deletes)
	unload.forEach((fn) => fn())
	expect([adapter.remove, vault.delete]).toEqual([deletes, deletes])
})

test('a delete or a move, of a folder too, makes what the server says to it news to the person; one of sync’s own doesn’t', async () => {
	const { plugin, fire } = obsidianPlugin()
	const changed: string[] = []
	const engine = (sync: InstanceType<typeof SyncController>) => {
		Reflect.set(sync, 'notTaken', { changed: (path: string) => void changed.push(path), end: () => {} })
		return { fileCreated: () => {}, fileChanged: () => {}, fileDeleted: () => {} }
	}
	await listening(plugin, engine, async () => {
		fire('create', fileOf('new.md', 1))
		fire('modify', fileOf('new.md', 2))
		fire('delete', fileOf('a.md', 1))
		fire('delete', { path: 'Folder' })
		fire('rename', { path: 'To' }, 'From')
		syncRenames.add('There')
		fire('rename', { path: 'There' }, 'Here')
		syncRenames.delete('There')
	})
	expect(changed).toEqual(['a.md', 'Folder', 'From', 'To'])
})

test('on Windows alone, and only with sync on, a hidden Obsidian gets its ordinary priority back; the look ends with the plugin', async () => {
	const own = { priority: 19, getPriority: () => own.priority, setPriority: (_: number, to: number) => void (own.priority = to) }
	const world = globalThis as { window?: unknown; require?: unknown }
	const had = { window: world.window, require: world.require }
	// (Whatever another test file left there: `register` finds its timers and Node's modules on it.)
	world.window = globalThis
	world.require = (name: string) => (name === 'os' ? own : {})
	const platform = { ...Platform }
	const every = spyOn(globalThis, 'setInterval')
	/** Registers sync on such a computer, and runs once what it does every so often about the priority. */
	const looksOnce = async (on: { isDesktopApp: boolean; isWin: boolean }, paired: boolean) => {
		own.priority = 19
		Object.assign(Platform, on)
		every.mockClear()
		const { plugin } = obsidianPlugin()
		const endsWithPlugin: unknown[] = []
		const sync = new SyncController({ ...plugin, registerInterval: (id: number) => (endsWithPlugin.push(id), clearInterval(id)) } as never)
		sync.setupBackupPorts = () => ({ platform: 'linux', appData: '', storage: { getItem: () => null, removeItem: () => {} }, rm: async () => {} })
		sync.begin = async () => {}
		sync.register()
		if (paired) sync.engine = {} as never
		let looks = 0
		for (const [i, [look, ms]] of every.mock.calls.entries()) {
			if (ms !== PRIORITY_EVERY_MS) continue
			looks++
			expect(endsWithPlugin).toContain(every.mock.results[i]!.value)
			;(look as () => void)()
		}
		sync.engine = null
		await sync.stop()
		return { looks, priority: own.priority }
	}
	try {
		expect(await looksOnce({ isDesktopApp: true, isWin: true }, true)).toEqual({ looks: 1, priority: 0 })
		expect(await looksOnce({ isDesktopApp: true, isWin: true }, false)).toEqual({ looks: 1, priority: 19 })
		expect(await looksOnce({ isDesktopApp: true, isWin: false }, true)).toEqual({ looks: 0, priority: 19 })
		expect(await looksOnce({ isDesktopApp: false, isWin: false }, true)).toEqual({ looks: 0, priority: 19 })
	} finally {
		every.mockRestore()
		for (const key of Object.keys(Platform)) delete (Platform as unknown as Record<string, unknown>)[key]
		Object.assign(Platform, platform)
		for (const name of ['window', 'require'] as const) {
			if (had[name] === undefined) delete world[name]
			else world[name] = had[name]
		}
	}
})
