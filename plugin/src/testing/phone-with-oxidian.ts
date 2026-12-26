/*
	──────────────────────────────
	   Obsidian on a phone, with Oxidian's sync
	──────────────────────────────
	Runs the real `SyncController` as Obsidian runs it (`register`, then the layout is ready), over the phone's own vault adapter
	(`phone-adapter.ts`) and against a real server. What outlives Obsidian (`Phone`) is kept apart from an Obsidian that is open, so a test can
	close it, open it again, reload Oxidian in it, or have it die right after any one of its changes.

	→ KEY: import this BEFORE anything that imports `features/sync/index`: it stands in for the Sharing view.
	→ GOTCHA: a phone that died goes on running in the test. Nothing it does from then on has any effect, and nothing answers it.
	→ GOTCHA: `watch` puts its own `fetch` in place of the global one, and a phone's `obsidian` in place of the tests' own, until it's ended.
	  Make the other devices of the test first: they keep the real `fetch`.
*/

import { mock } from 'bun:test'
import { MemoryStore, SyncEngine } from '@oxidian/sync-client'
import { until } from '../../../server/tests/harness'
import { loadDevice, storeOf, type DeviceState } from '../features/sync/device-store'
import { JOIN_SETTLES_MS } from '../features/sync/join-keys'
import { obsidianStandIns } from './obsidian-stand-ins'
import { phoneAdapter, type PhoneDisk } from './phone-adapter'

/** What Oxidian told the person in notices, newest last. */
export const told: string[] = []
/** The notices that stay on the screen until they're closed, and nothing has closed yet. */
export const onScreen = new Set<string>()

/** Oxidian's newest release on GitHub, its files by their names. */
export const published: { version: string; files: Record<string, string> } = { version: '0.0.0', files: {} }

const onPhone = {
	requestUrl: async ({ url }: { url: string }) =>
		url.startsWith('https://api.github.com/')
			? { json: { tag_name: published.version, assets: Object.keys(published.files).map((name) => ({ name, browser_download_url: `https://dl/${name}` })) } }
			: { text: published.files[url.slice('https://dl/'.length)] },
	Platform: { isMobile: true, isMobileApp: true, isAndroidApp: true },
	Notice: class {
		constructor(
			private readonly message: string,
			duration?: number
		) {
			told.push(String(message))
			if (duration === 0) onScreen.add(message)
		}
		setMessage() {}
		hide() {
			onScreen.delete(this.message)
		}
	}
}
await import('./no-sharing-view')
const { SyncController } = await import('../features/sync/index')

/** What outlives Obsidian on the phone, each kept by the folder's path. */
export interface Phone {
	/** Obsidian's own id of the vault, by which it keeps the localStorage. The same for whatever folder is at that path. */
	vault: string
	disk: PhoneDisk
	/** Obsidian's localStorage of this folder. */
	local: Map<string, unknown>
	/** IndexedDB, by the databases' names. */
	databases: Map<string, MemoryStore>
}

export const newPhone = (): Phone => ({ vault: 'vault-1', disk: new Map(), local: new Map(), databases: new Map() })

/** @description A phone just like this one, to go on from the same state more than once. */
export const copyOf = ({ vault, disk, local, databases }: Phone): Phone => ({
	vault,
	disk: new Map(disk),
	local: structuredClone(local),
	databases: new Map([...databases].map(([name, store]) => [name, Object.assign(new MemoryStore(), { data: structuredClone(store.data) })]))
})

/** @description A copy of the vault's folder beside it, for the same Obsidian: a vault of its own, whose localStorage is empty. IndexedDB is one for all of them. */
export const folderCopied = ({ disk, databases }: Phone): Phone => ({ vault: 'vault-2', disk: new Map(disk), local: new Map(), databases })

/** The pairing that Oxidian finds on the phone. */
export const pairingOf = (phone: Phone): DeviceState | null => loadDevice({ loadLocalStorage: (key: string) => phone.local.get(key) ?? null } as never)

/** The database of that pairing. */
export const databaseOf = (phone: Phone): MemoryStore => phone.databases.get(storeOf(pairingOf(phone)!))!

/** The engines that are at work now, from their start to the end of their stop, and the most there were at once. */
export const engines = { atWork: new Set<SyncEngine>(), most: 0 }

/** The network as it is, for what the test's other devices ask. */
export const realFetch = globalThis.fetch

/** Obsidian, open on a phone's vault, with Oxidian in it. */
export class PhoneObsidian {
	/** What was changed, in order: on the disk, in localStorage, in a database, and at the server. */
	readonly steps: string[] = []
	/** Every request, as `GET /path`. */
	readonly requests: string[] = []
	dead = false
	/** No request gets anywhere. */
	offline = false
	/** Files that another program holds: they can't be deleted. */
	readonly locked = new Set<string>()
	/** Files that the disk gives no answer about. */
	readonly unreadable = new Set<string>()
	/** Obsidian is the app that is seen now. */
	static inFront = true;
	/** How long a new pairing may still get lost, for the ones opened from now on (`JoinKeys`). */
	static settlesMs = JOIN_SETTLES_MS;
	/** Called before each request is sent; what it returns is waited for. */
	beforeRequest: (request: string) => unknown = () => {}
	readonly sync: InstanceType<typeof SyncController>
	/** What Obsidian gives Oxidian, for the parts of it beside sync. */
	readonly plugin: { app: object; manifest: { id: string; version: string }; settings: object; registerInterval(timer: number): void }
	private readonly onWindow = new Map<string, () => void>()
	private readonly timers: number[] = []
	private readonly ended: (() => unknown)[] = []
	/** The one open now: requests are its own. */
	private static open: PhoneObsidian | null = null

	/** @param dieAfter - it dies right after this many steps */
	constructor(
		readonly phone: Phone,
		private readonly dieAfter = Infinity
	) {
		PhoneObsidian.open = this
		const { adapter } = phoneAdapter(phone.disk, (what) => this.step(what))
		const { read } = adapter
		adapter.read = async (path: string) => {
			if (this.unreadable.has(path)) throw new Error('EBUSY: resource busy or locked')
			return read.call(adapter, path)
		}
		let ready = () => {}
		const app = {
			appId: phone.vault,
			loadLocalStorage: (key: string) => structuredClone(phone.local.get(key) ?? null),
			saveLocalStorage: (key: string, value: unknown) => {
				if (this.dead) return
				if (value === null) phone.local.delete(key)
				else phone.local.set(key, structuredClone(value))
				this.count(`localStorage ${key}${value === null ? ' gone' : ''}`)
			},
			vault: { configDir: '.obsidian', getName: () => 'Family', getFileByPath: () => null, getAbstractFileByPath: () => null, getMarkdownFiles: () => [], on: () => ({}), adapter },
			fileManager: {},
			workspace: { on: () => ({}), onLayoutReady: (run: () => void) => (ready = run), getActiveFile: () => null, iterateAllLeaves: () => {}, getLeavesOfType: () => [] }
		}
		const statusEl = { addClass() {}, setAttribute() {}, toggle() {}, empty() {}, setText() {}, createSpan: () => ({ setText() {}, toggle() {} }) }
		const plugin = {
			app,
			manifest: { id: 'project-oxidian', version: '0.17.1' },
			settings: { data: { sync: { displayName: '', color: '#f00', exclusions: '', deviceFiles: '' }, updates: { auto: false } }, onChange: () => () => {} },
			addStatusBarItem: () => statusEl,
			addCommand() {},
			registerEvent() {},
			registerEditorExtension() {},
			registerObsidianProtocolHandler() {},
			registerInterval: (timer: number) => void this.timers.push(timer),
			register: (end: () => unknown) => void this.ended.push(end),
			registerDomEvent: (_on: unknown, type: string, run: () => void) => void this.onWindow.set(type, run)
		}
		this.plugin = plugin
		this.sync = new SyncController(plugin as never, {
			open: (name) => this.database(name),
			remove: async (name) => void phone.databases.delete(name)
		})
		this.sync.joinKeys.settlesMs = PhoneObsidian.settlesMs
		this.sync.register()
		ready()
	}

	/** One change: it happened, and the phone may die of it. */
	private count(what: string): void {
		this.steps.push(what)
		if (this.steps.length >= this.dieAfter) this.dead = true
	}

	/** One change to the disk, before it happens. (It's the next one that never does.) */
	private async step(what: string): Promise<void> {
		if (this.dead) return new Promise(() => {})
		if (this.locked.has(what.replace(/^remove /, ''))) throw new Error('EBUSY: resource busy or locked')
		this.count(what)
	}

	private database(name: string) {
		const { databases } = this.phone
		const store = databases.get(name) ?? new MemoryStore()
		databases.set(name, store)
		const change = async (what: string, run: () => Promise<void>) => {
			if (this.dead) return new Promise<void>(() => {})
			await run()
			this.count(what)
		}
		return {
			get: <T>(key: string) => store.get<T>(key),
			keys: (prefix: string) => store.keys(prefix),
			set: (key: string, value: unknown) => change(`database ${key}`, () => store.set(key, value)),
			delete: (key: string) => change(`database ${key} gone`, () => store.delete(key)),
			close: async () => {}
		}
	}

	private static async fetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
		const at = PhoneObsidian.open
		if (!at || at.dead) return new Promise(() => {})
		const request = `${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`
		at.requests.push(request)
		if (at.offline) throw new TypeError('Failed to fetch')
		const signal = init?.signal
		const ended = new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason as Error)))
		await Promise.race([at.beforeRequest(request), ended])
		const answer = await realFetch(url as string, init)
		if (at.dead) return new Promise(() => {})
		if (!request.startsWith('GET')) at.count(`asked ${request}`)
		return answer
	}

	/**
	 * @description From now on requests are the open phone's, `engines` are counted, and `obsidian` and the `window` are a phone's.
	 * @returns ends that
	 */
	static watch(): () => void {
		const { start, stop } = SyncEngine.prototype
		const had = Object.getOwnPropertyDescriptor(globalThis, 'window')
		const timers = { setInterval, clearInterval, setTimeout, clearTimeout }
		Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { ...timers, document: { get visibilityState() { return PhoneObsidian.inFront ? 'visible' : 'hidden' } } } })
		SyncEngine.prototype.start = function () {
			engines.atWork.add(this)
			engines.most = Math.max(engines.most, engines.atWork.size)
			return start.call(this)
		}
		SyncEngine.prototype.stop = async function () {
			await stop.call(this)
			engines.atWork.delete(this)
		}
		globalThis.fetch = PhoneObsidian.fetch as typeof fetch
		mock.module('obsidian', () => ({ ...obsidianStandIns, ...onPhone }))
		return () => {
			mock.module('obsidian', () => ({ ...obsidianStandIns }))
			Object.assign(SyncEngine.prototype, { start, stop })
			globalThis.fetch = realFetch
			if (had) Object.defineProperty(globalThis, 'window', had)
			else delete (globalThis as { window?: unknown }).window
		}
	}

	/** An event of the window or the document: `online`, `visibilitychange`. */
	tell(event: string): void {
		this.onWindow.get(event)?.()
	}

	/** Sync has done all it had to, or the phone died. */
	async synced(): Promise<void> {
		await until(() => this.dead || !!this.sync.engine?.connected, 20_000)
		for (let i = 0; i < 3 && !this.dead; i++) await Promise.race([this.sync.engine?.syncNow(), until(() => this.dead, 60_000)])
	}

	/** What Obsidian does as it switches Oxidian off. It waits for none of it, and neither need the caller: the promise is of sync's end. */
	async unload(): Promise<void> {
		for (const timer of this.timers) window.clearInterval(timer)
		const stopped = this.sync.stop()
		for (const end of this.ended) end()
		await stopped
	}

	/** Obsidian is closed; a dead one just ends. */
	async close(): Promise<void> {
		if (!this.dead) await this.unload()
		else {
			for (const timer of this.timers) window.clearInterval(timer)
			const { engine } = this.sync
			const inner = engine as unknown as { started: boolean; conn: { stop(): void }; cancelPoll(): void } | null
			if (engine && inner) {
				inner.started = false
				inner.cancelPoll()
				inner.conn.stop()
				engines.atWork.delete(engine)
			}
			for (const end of this.ended) end()
			// (Nor does it look at its folder again in a while: it would find the network of the one that is open by then.)
			const inside = this.sync as unknown as { stops: number; release(): void; joinTimer: number | null }
			inside.stops++
			inside.release()
			if (inside.joinTimer !== null) window.clearTimeout(inside.joinTimer)
		}
		if (PhoneObsidian.open === this) PhoneObsidian.open = null
	}
}
