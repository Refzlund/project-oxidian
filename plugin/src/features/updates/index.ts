import { apiVersion, Notice, Platform, requestUrl } from 'obsidian'
import type OxidianPlugin from '../../main'
import { olderVersion } from '@oxidian/protocol'
import { reloadOxidian } from '../sync/self-update'
import { ObsidianVaultFs } from '../sync/vault-fs'
import { comingText, installsByItself } from './coming'
import { checkDue, checkPlugin, latestServer, type CheckResult, type UpdatePorts } from './updater'
import { updateServer, WORKFLOW_SOURCE, type ServerUpdateResult } from './server-updater'

const LAST_CHECK = 'oxidian-last-update-check'
/** The newer version the last check found and left to others, so the page still says so after a restart. */
const LAST_SEEN = 'oxidian-last-update-seen'
/** How long an update's reload waits for sync to finish what it's on. */
const STOP_MS = 10_000
/** How often to look whether a check is due (a computer that slept through the 6 hours checks soon after waking). */
const LOOK_EVERY_MS = 15 * 60_000

/**
 * Keeps Project Oxidian up to date from its public releases: every 6 hours (when "Update Oxidian automatically"
 * is on) and from the "Check for updates" button. By themselves, of the devices that sync only admins' install: the
 * update then reaches every other device through plugin sync. The button installs for anyone, at once: someone who isn't
 * an admin gets it on their own device, where sync leaves it (`keepsOwnBuild` in the sync client).
 */
export class Updates {
	last: CheckResult | null = null
	private readonly listeners = new Set<() => void>()

	constructor(private readonly plugin: OxidianPlugin) {}

	register(): void {
		const { app, manifest } = this.plugin
		const seen: unknown = app.loadLocalStorage(LAST_SEEN)
		if (typeof seen === 'string' && olderVersion(manifest.version, seen)) this.last = { kind: 'available', version: seen, reason: null }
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
		await this.check(false)
	}

	/** What a check or an update under way is doing now, in a few words. */
	doing = ''
	/** This device's person is an admin of the vault; null: the server hasn't said yet. */
	private admin: boolean | null = null

	/** How the newer version a check found (`last`) gets to this device, as sync stands now, and that it can be had at once. */
	coming(): string {
		const { settings, sync } = this.plugin
		return comingText(sync?.stand ?? { kind: 'not-joined', note: null }, { auto: settings.data.updates.auto, admin: this.admin })
	}

	private notify(): void {
		for (const fn of this.listeners) fn()
	}

	/** The check under way, if any. */
	private checking: { asked: boolean; result: Promise<CheckResult> } | null = null

	/**
	 * @description Checks for a newer release of Oxidian. One check at a time: asked again meanwhile, it answers with the
	 *   one under way. An install waits for its turn behind sync, for minutes on a phone's first sync, and the checks
	 *   asked for in that time would each install the release again, and reload Oxidian each. The person's own request
	 *   isn't answered by an automatic check, which may leave the update to others: it follows that one.
	 * @param asked - the person pressed the button (see `checkPlugin`)
	 */
	check(asked: boolean): Promise<CheckResult> {
		const under = this.checking
		if (under && (under.asked || !asked)) return under.result
		const run = async () => {
			const before = await under?.result
			return before?.kind === 'installed' ? before : this.runCheck(asked)
		}
		const checking = { asked, result: run().finally(() => {
			if (this.checking === checking) this.checking = null
		}) }
		this.checking = checking
		return checking.result
	}

	private async runCheck(asked: boolean): Promise<CheckResult> {
		const { app } = this.plugin
		const result = await checkPlugin(this.ports(), asked)
		app.saveLocalStorage(LAST_CHECK, String(Date.now()))
		const newer = result.kind === 'available' && result.reason === null ? result.version : result.kind === 'failed' ? result.version : undefined
		// (A check that failed says nothing of what the one before found.)
		if (newer || result.kind !== 'failed') app.saveLocalStorage(LAST_SEEN, newer ?? null)
		this.last = result
		this.doing = ''
		if (result.kind === 'installed') new Notice(`Project Oxidian updated to ${result.to}.`)
		// (The page says it too. But the person may have closed it: on a phone an update can take a while.)
		if (asked && result.kind === 'failed' && result.version) new Notice(`Project Oxidian couldn't be updated to ${result.version}: ${result.message}`)
		this.notify()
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
		const notify = () => this.notify()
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
		const files = new ObsidianVaultFs(app, Platform.isDesktopApp)
		return {
			getJson: async (url) => (await requestUrl({ url, headers: { accept: 'application/vnd.github+json' } })).json,
			getText: async (url) => (await requestUrl({ url })).text,
			id: manifest.id,
			version: manifest.version,
			appVersion: apiVersion,
			installsByItself: async () => {
				const sync = this.plugin.sync
				if (!sync?.device) return true
				this.admin = (await sync.whoAmI().catch(() => null))?.admin ?? null
				return installsByItself(sync.stand, this.admin)
			},
			serverProtocol: async () => (await this.plugin.sync?.serverHealth())?.protocol ?? null,
			alone: (run, asked) => (this.plugin.sync?.device ? this.plugin.sync.changeOwnCode(run, asked) : run(false)),
			progress: (text) => {
				this.doing = text
				this.notify()
			},
			read: async (file) => ((await app.vault.adapter.exists(`${dir}/${file}`)) ? app.vault.adapter.read(`${dir}/${file}`) : null),
			write: async (file, text) => void (await files.write(`${dir}/${file}`, inPieces(new TextEncoder().encode(text)))),
			reload: () => void this.reload()
		}
	}

	/**
	 * Reloads Oxidian into its new files, once the old version has stopped syncing: the two never sync the same folder at once. Not
	 * waited for longer than `STOP_MS`: what it's on may take as long as the network does.
	 */
	private async reload(): Promise<void> {
		const stopped = this.plugin.sync?.stop().catch((e: unknown) => {
			// REPORT: the reload stops it anyway.
			console.error("Oxidian: sync didn't stop cleanly before the update's reload", e)
		})
		await Promise.race([stopped, new Promise((resolve) => window.setTimeout(resolve, STOP_MS))])
		reloadOxidian(this.plugin)
	}
}

/** Bytes a few megabytes at a time: a phone passes each piece to its file system as text. */
async function* inPieces(bytes: Uint8Array, size = 4 * 1024 * 1024): AsyncGenerator<Uint8Array> {
	for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size)
}

export function registerUpdates(plugin: OxidianPlugin): Updates {
	const updates = new Updates(plugin)
	updates.register()
	return updates
}
