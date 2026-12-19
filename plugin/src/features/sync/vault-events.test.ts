import { expect, test } from 'bun:test'
import { TFile } from 'obsidian'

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
		settings: { data: { sync: { displayName: '', color: '#f00', exclusions: '', deviceFiles: '' } }, onChange: () => () => {} },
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

/** A vault file as Obsidian reports it in an event. */
const fileOf = (path: string, size: number) => Object.assign(new TFile(), { path, stat: { size, mtime: 1, ctime: 1 } })

test("a file's create event tells the engine its size as made; a change event doesn't", async () => {
	const hadWindow = 'window' in globalThis
	// `register` sets its intervals on `window`, which Obsidian has and this runtime doesn't.
	if (!hadWindow) (globalThis as { window?: unknown }).window = globalThis
	try {
		const { plugin, fire } = obsidianPlugin()
		const sync = new SyncController(plugin as never)
		sync.setupBackupPorts = () => ({ platform: 'linux', appData: '', storage: { getItem: () => null, removeItem: () => {} }, rm: async () => {} })
		sync.start = async () => {}
		sync.joinFromFile = async () => {}
		sync.register()
		const told: string[] = []
		sync.engine = {
			fileCreated: (path: string, size: number) => void told.push(`created ${path} ${size}`),
			fileChanged: (path: string) => void told.push(`changed ${path}`)
		} as never
		// Other features hear the same events (a save's editor binding, On-demand): only what reaches the engine counts.
		;(sync as unknown as { bindings: { fileSaved(path: string): void } }).bindings.fileSaved = () => {}

		fire('create', fileOf('Untitled.md', 0))
		fire('create', fileOf('Drawing.md', 42))
		fire('modify', fileOf('Untitled.md', 12))
		expect(told).toEqual(['created Untitled.md 0', 'created Drawing.md 42', 'changed Untitled.md'])
		// What `register` set going stops (left running, its timers land in a later file's hand-driven timers).
		sync.engine = null
		await sync.stop()
	} finally {
		if (!hadWindow) delete (globalThis as { window?: unknown }).window
	}
})
