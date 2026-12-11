import type { App } from 'obsidian'

/**
 * Keeps the running Obsidian in step with the vault's plugins as sync changes them. The files themselves
 * (`plugins/<id>/main.js`, `manifest.json`, `styles.css`, and `community-plugins.json`, the list of enabled
 * plugins) already sync to every device, and only admins may change them. But Obsidian reads them only at start,
 * so after sync writes them this enables, disables, reloads and unloads plugins to match, without a restart.
 */

export interface PluginState {
	/** What `community-plugins.json` asks for; null when it's missing or unreadable (then nothing is switched). */
	desired: string[] | null
	/** Plugins running now. */
	enabled: string[]
	/** Plugins installed on this device (with a manifest), and whether each may run here. */
	installed: Record<string, { runsHere: boolean }>
	/** Plugins whose code sync changed or removed since the last time. */
	changed: string[]
	/** Oxidian's own id: never switched off from here, as that would stop sync itself. */
	self: string
	/** Plugins with code files sync hasn't finished here (one failed and waits): not started or reloaded yet. */
	waiting?: string[]
}

export interface PluginPlan {
	enable: string[]
	disable: string[]
	reload: string[]
	/** Oxidian's own code changed: it reloads itself last. */
	reloadSelf: boolean
	/** Would be started or reloaded, but not all their files are here yet: tried again later. */
	held: string[]
	/** Wanted but can't run here (desktop-only on a phone, or not downloaded yet). */
	skipped: string[]
}

export function planPlugins(s: PluginState): PluginPlan {
	const enabled = new Set(s.enabled)
	const changed = new Set(s.changed)
	const waiting = new Set(s.waiting ?? [])
	const plan: PluginPlan = { enable: [], disable: [], reload: [], reloadSelf: changed.has(s.self) && enabled.has(s.self) && !waiting.has(s.self), skipped: [], held: [] }
	if (changed.has(s.self) && waiting.has(s.self)) plan.held.push(s.self)
	if (s.desired) {
		const desired = new Set(s.desired)
		for (const id of desired) {
			if (enabled.has(id) || id === s.self) continue
			if (waiting.has(id)) plan.held.push(id)
			else if (s.installed[id]?.runsHere) plan.enable.push(id)
			else plan.skipped.push(id)
		}
		for (const id of enabled) if (!desired.has(id) && id !== s.self) plan.disable.push(id)
	}
	for (const id of changed) {
		if (id === s.self || !enabled.has(id) || plan.disable.includes(id)) continue
		// Removed from this device (its folder was deleted elsewhere): unloaded, whatever the list says.
		if (!s.installed[id]) plan.disable.push(id)
		else if (waiting.has(id)) plan.held.push(id)
		else plan.reload.push(id)
	}
	return plan
}

/** `.obsidian/plugins/dataview/main.js` → `dataview`; `.obsidian/community-plugins.json` → the list. */
export function pluginPathKind(path: string, configDir: string): { plugin: string } | 'list' | null {
	const parts = path.split('/')
	if (parts[0] !== configDir) return null
	if (parts.length === 2 && parts[1] === 'community-plugins.json') return 'list'
	if (parts.length === 4 && parts[1] === 'plugins' && ['main.js', 'manifest.json', 'styles.css'].includes(parts[3])) return { plugin: parts[2] }
	return null
}

/**
 * Obsidian's plugin manager. Not in the public API, but stable across versions and used by many plugins. As read
 * from Obsidian 1.15: `plugins` holds what's running; `enabledPlugins` is the saved list (from
 * community-plugins.json at start, written back by `saveConfig`). `enablePlugin`/`disablePlugin` only load and
 * unload; the settings' toggles use `*AndSave`, which change `enabledPlugins` and call `requestSaveConfig`.
 */
interface PluginManager {
	manifests: Record<string, { id: string; name?: string; version: string; isDesktopOnly?: boolean }>
	plugins?: Record<string, unknown>
	enabledPlugins: Set<string>
	loadManifests(): Promise<void>
	enablePlugin(id: string): Promise<boolean>
	disablePlugin(id: string): Promise<void>
	/** False in restricted mode, where no community plugin loads. */
	isEnabled?(): boolean
	requestSaveConfig?(): void
	saveConfig?(): Promise<void>
	installPlugin?(...args: unknown[]): Promise<void>
	uninstallPlugin?(id: string): Promise<void>
}

const QUIET_MS = 1500
/** How long a plugin with files still missing waits before it's tried again. */
const HELD_MS = 30_000
/** Held this many times in a row (about 5 minutes): the person is told. */
const HELD_TELL = 10

/** Collects sync's writes to plugin files, then applies them once sync is quiet (a plugin's files arrive one by one). */
export class PluginSync {
	private changed = new Set<string>()
	private listChanged = false
	private timer: number | null = null
	private running: Promise<void> | null = null
	private restore: (() => void)[] = []
	/** The plugins installed and in the saved list, as last seen: a save that changes neither isn't a plugin change. */
	private signature = ''
	/** How many times in a row each plugin has been held back; the person is told once it's been a while. */
	private heldCount = new Map<string, number>()

	constructor(
		private readonly app: App,
		private readonly self: string,
		/** Whether sync still has work in hand; applying waits until it hasn't. */
		private readonly busy: () => boolean,
		private readonly env: {
			notify(message: string, sticky?: boolean): void
			isMobile: boolean
			/** Whether some of the files under this folder still wait to sync here (a fetch failed). */
			waiting?(dir: string): boolean
		}
	) {}

	private get plugins(): PluginManager | null {
		return ((this.app as unknown as { plugins?: PluginManager }).plugins ?? null) as PluginManager | null
	}

	/** Called for every file sync wrote or removed. */
	remoteFile(path: string): void {
		const kind = pluginPathKind(path, this.app.vault.configDir)
		if (!kind) return
		if (kind === 'list') this.listChanged = true
		else this.changed.add(kind.plugin)
		this.schedule()
	}

	/**
	 * Obsidian changing plugins here (installing, updating, enabling, uninstalling) is sent at once rather than at
	 * the next rescan: `afterChange` runs after each of those calls.
	 */
	watchLocal(afterChange: () => void): void {
		const pm = this.plugins
		if (!pm) return
		this.signature = this.signatureOf(pm)
		const changed = () => {
			const now = this.signatureOf(pm)
			if (now === this.signature) return
			this.signature = now
			afterChange()
		}
		// requestSaveConfig: the settings' toggles; it saves about a second later, so the caller waits a little.
		for (const name of ['requestSaveConfig', 'saveConfig', 'installPlugin', 'uninstallPlugin'] as const) {
			const original = pm[name]
			if (typeof original !== 'function') continue
			const wrapped = function (this: PluginManager, ...args: unknown[]) {
				const result = (original as (...a: unknown[]) => unknown).apply(this, args)
				if (result instanceof Promise) return result.then((r) => (changed(), r))
				changed()
				return result
			}
			// requestSaveConfig is Obsidian's debounced save: its `run()` (save now) and `cancel()` are called on quit
			// and when a phone app goes to the background, before open notes are saved. They must stay.
			Object.assign(wrapped, original)
			;(pm as unknown as Record<string, unknown>)[name] = wrapped
			this.restore.push(() => {
				if ((pm as unknown as Record<string, unknown>)[name] === wrapped) (pm as unknown as Record<string, unknown>)[name] = original
			})
		}
	}

	unload(): void {
		if (this.timer !== null) window.clearTimeout(this.timer)
		this.timer = null
		for (const fn of this.restore) fn()
		this.restore = []
	}

	private signatureOf(pm: PluginManager): string {
		// Versions too: an update replaces a plugin's files under the same id.
		return JSON.stringify([[...pm.enabledPlugins].sort(), Object.values(pm.manifests).map((m) => `${m.id}@${m.version}`).sort()])
	}

	private schedule(after = QUIET_MS): void {
		if (this.timer !== null) window.clearTimeout(this.timer)
		this.timer = window.setTimeout(() => {
			this.timer = null
			if (this.busy() || this.running) return this.schedule()
			this.running = this.apply().finally(() => (this.running = null))
		}, after)
	}

	private async apply(): Promise<void> {
		const pm = this.plugins
		if (!pm) return
		const changed = [...this.changed]
		const listChanged = this.listChanged
		this.changed.clear()
		this.listChanged = false
		try {
			await pm.loadManifests()
			const desired = listChanged || changed.length ? await this.readList() : null
			// Obsidian's next save writes this list, so it must be the synced one, or that save would undo it.
			if (desired) {
				pm.enabledPlugins.clear()
				for (const id of desired) pm.enabledPlugins.add(id)
			}
			if (pm.isEnabled && !pm.isEnabled()) {
				if (listChanged || changed.length) this.env.notify('Plugins changed on another device, but community plugins are in restricted mode here: turn it off in Settings → Community plugins to use them.')
				return
			}
			const installed: PluginState['installed'] = {}
			for (const [id, m] of Object.entries(pm.manifests)) installed[id] = { runsHere: !(m.isDesktopOnly && this.env.isMobile) }
			// Applying a synced change isn't a change made here.
			this.signature = this.signatureOf(pm)
			const running = pm.plugins ? Object.keys(pm.plugins) : [...pm.enabledPlugins]
			const ids = new Set([...changed, ...(desired ?? [])])
			const waiting = [...ids].filter((id) => this.env.waiting?.(`${this.app.vault.configDir}/plugins/${id}`))
			const plan = planPlugins({ desired, enabled: running, installed, changed, self: this.self, waiting })
			// A plugin is started from all of its new files or not at all: held ones are tried again once they're here.
			for (const id of [...this.heldCount.keys()]) if (!plan.held.includes(id)) this.heldCount.delete(id)
			if (plan.held.length) {
				for (const id of plan.held) {
					const n = (this.heldCount.get(id) ?? 0) + 1
					this.heldCount.set(id, n)
					if (n === HELD_TELL) this.env.notify(`${pm.manifests[id]?.name ?? id} isn't updated here yet: some of its files haven't synced to this device. See Settings → Oxidian → Sync → Status.`)
				}
				for (const id of plan.held) if (changed.includes(id)) this.changed.add(id)
				if (listChanged && plan.held.some((id) => !changed.includes(id))) this.listChanged = true
				this.schedule(HELD_MS)
			}
			for (const id of plan.disable) await pm.disablePlugin(id)
			for (const id of plan.reload) {
				await pm.disablePlugin(id)
				await pm.enablePlugin(id)
			}
			for (const id of plan.enable) await pm.enablePlugin(id)
			const names = (ids: string[]) => ids.map((id) => pm.manifests[id]?.name ?? id).join(', ')
			const said: string[] = []
			if (plan.enable.length) said.push(`turned on ${names(plan.enable)}`)
			if (plan.disable.length) said.push(`turned off ${names(plan.disable)}`)
			if (plan.reload.length) said.push(`updated ${names(plan.reload)}`)
			if (said.length) this.env.notify(`Plugins synced from another device: ${said.join('; ')}.`)
			if (plan.skipped.length && listChanged) this.env.notify(`Not turned on here (not available on this device yet, or desktop only): ${names(plan.skipped)}.`)
			if (desired && !desired.includes(this.self)) {
				this.env.notify('Oxidian was turned off on another device. It stays on here until Obsidian restarts, so sync can finish.', true)
			}
			if (plan.reloadSelf) {
				this.env.notify('Oxidian was updated on another device; reloading it.')
				// After this call returns: disabling Oxidian stops sync (which waits for its work), then it starts anew.
				window.setTimeout(() => void pm.disablePlugin(this.self).then(() => pm.enablePlugin(this.self)), 0)
			}
		} catch (e) {
			console.warn('Oxidian: applying synced plugins failed', e)
		}
	}

	private async readList(): Promise<string[] | null> {
		try {
			const text = await this.app.vault.adapter.read(`${this.app.vault.configDir}/community-plugins.json`)
			const list = JSON.parse(text) as unknown
			return Array.isArray(list) && list.every((x) => typeof x === 'string') ? list : null
		} catch {
			return null
		}
	}
}
