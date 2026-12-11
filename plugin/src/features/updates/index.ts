import { apiVersion, Notice, requestUrl } from 'obsidian'
import type OxidianPlugin from '../../main'
import { checkDue, checkPlugin, latestServer, type CheckResult, type UpdatePorts } from './updater'
import { updateServer, WORKFLOW_SOURCE, type ServerUpdateResult } from './server-updater'

const LAST_CHECK = 'oxidian-last-update-check'
/** How often to look whether a check is due (a computer that slept through the 6 hours checks soon after waking). */
const LOOK_EVERY_MS = 15 * 60_000

/**
 * Keeps Project Oxidian up to date from its public releases: every 6 hours (when "Update Oxidian automatically"
 * is on) and from the "Check for updates" button. On a device that syncs, only admins install: the update then
 * reaches every other device through plugin sync, which they couldn't change themselves.
 */
export class Updates {
	last: CheckResult | null = null
	private readonly listeners = new Set<() => void>()

	constructor(private readonly plugin: OxidianPlugin) {}

	register(): void {
		this.plugin.app.workspace.onLayoutReady(() => void this.checkIfDue())
		this.plugin.registerInterval(window.setInterval(() => void this.checkIfDue(), LOOK_EVERY_MS))
	}

	onChange(fn: () => void): () => void {
		this.listeners.add(fn)
		return () => this.listeners.delete(fn)
	}

	get lastCheck(): number {
		return Number(this.plugin.app.loadLocalStorage(LAST_CHECK) ?? 0) || 0
	}

	async checkIfDue(): Promise<void> {
		if (!checkDue(this.plugin.settings.data.updates.auto, this.lastCheck, Date.now())) return
		await this.check(true)
	}

	/** `install`: install a newer release when this device may (the button installs even with automatic updates off). */
	async check(install: boolean): Promise<CheckResult> {
		const result = await checkPlugin(this.ports(), install)
		this.plugin.app.saveLocalStorage(LAST_CHECK, String(Date.now()))
		this.last = result
		if (result.kind === 'installed') new Notice(`Project Oxidian updated to ${result.to}.`)
		for (const fn of this.listeners) fn()
		return result
	}

	latestServer(): Promise<string> {
		return latestServer(this.ports())
	}

	/** The server's "Check for updates": what it's doing while it runs, then how it went. */
	serverStatus = ''
	serverResult: ServerUpdateResult | null = null
	private serverRun: Promise<ServerUpdateResult> | null = null

	/** Checks for a newer server and, when there is one, updates it through its repository's workflow. */
	updateServer(): Promise<ServerUpdateResult> {
		this.serverRun ??= this.runServerUpdate().finally(() => (this.serverRun = null))
		return this.serverRun
	}

	private async runServerUpdate(): Promise<ServerUpdateResult> {
		const { app, settings } = this.plugin
		const notify = () => {
			for (const fn of this.listeners) fn()
		}
		this.serverResult = null
		const result = await updateServer({
			health: async () => (await this.plugin.sync?.serverHealth()) ?? null,
			latest: () => this.latestServer(),
			workflowSource: async () => (await requestUrl({ url: WORKFLOW_SOURCE })).text,
			token: () => {
				const name = settings.data.updates.githubTokenSecret.trim()
				if (!name) return null
				try {
					return (app.secretStorage as typeof app.secretStorage | undefined)?.getSecret(name)?.trim() || null
				} catch {
					return null
				}
			},
			savedRepo: () => settings.data.updates.serverRepo,
			rememberRepo: (repo) => {
				settings.data.updates.serverRepo = repo
				settings.changed()
			},
			github: async (method, path, body) => {
				const name = settings.data.updates.githubTokenSecret.trim()
				const token = name ? app.secretStorage?.getSecret(name)?.trim() : ''
				const r = await requestUrl({
					url: `https://api.github.com${path}`,
					method,
					throw: false,
					headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
					...(body === undefined ? {} : { body: JSON.stringify(body), contentType: 'application/json' })
				})
				let json: unknown = null
				try {
					json = r.status === 204 ? null : r.json
				} catch {
					json = null
				}
				return { status: r.status, json }
			},
			sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
			now: () => Date.now(),
			progress: (text) => {
				this.serverStatus = text
				notify()
			}
		}).catch((e): ServerUpdateResult => ({ kind: 'failed', message: e instanceof Error ? e.message : String(e) }))
		this.serverStatus = ''
		this.serverResult = result
		if (result.kind === 'updated') new Notice(`Your sync server was updated to ${result.to}.`)
		notify()
		return result
	}

	private ports(): UpdatePorts {
		const { app, manifest } = this.plugin
		const dir = manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`
		return {
			getJson: async (url) => (await requestUrl({ url, headers: { accept: 'application/vnd.github+json' } })).json,
			getText: async (url) => (await requestUrl({ url })).text,
			id: manifest.id,
			version: manifest.version,
			appVersion: apiVersion,
			mayInstall: async () => {
				const sync = this.plugin.sync
				if (!sync?.device) return { ok: true }
				const me = await sync.whoAmI().catch(() => null)
				if (me?.admin) return { ok: true }
				if (!me) return { ok: false, reason: 'Waiting to reach your sync server, to know whether this device installs updates.' }
				return { ok: false, reason: "Your vault's admins update its plugins; the update reaches this device through sync." }
			},
			write: (file, text) => app.vault.adapter.write(`${dir}/${file}`, text),
			reload: () => {
				const plugins = (app as unknown as { plugins?: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<boolean> } }).plugins
				// After this call returns: disabling stops sync (which finishes its work), then the new code starts.
				window.setTimeout(() => void plugins?.disablePlugin(manifest.id).then(() => plugins.enablePlugin(manifest.id)), 0)
			}
		}
	}
}

export function registerUpdates(plugin: OxidianPlugin): Updates {
	const updates = new Updates(plugin)
	updates.register()
	return updates
}
