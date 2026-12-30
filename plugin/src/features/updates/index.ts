import { apiVersion, Notice, Platform, requestUrl } from 'obsidian'
import type OxidianPlugin from '../../main'
import { manifestProtocol, olderVersion, PROTOCOL_VERSION } from '@oxidian/protocol'
import { anythingUnsaved } from '../../shared/quit-saves'
import { watchUse } from '../../shared/in-use'
import { reloadBlocker, reloadOxidian } from '../sync/self-update'
import { ObsidianVaultFs } from '../sync/vault-fs'
import { ByItself } from './by-itself'
import { comingText, installsByItself } from './coming'
import { checkDue, checkPlugin, IN_PLACE, latestServer, needsObsidian, waitingText, type CheckResult, type UpdatePorts } from './updater'
import { updateServer, WORKFLOW_SOURCE, type ServerUpdateResult } from './server-updater'

const LAST_CHECK = 'oxidian-last-update-check'
/** The newer version the last check found and left to others, so the page still says so after a restart. */
const LAST_SEEN = 'oxidian-last-update-seen'
/** The versions that this device started by itself after sync had brought them (`ByItself`). */
const TRIED = 'oxidian-updates-started-by-themselves'
/** How long an update's reload waits for sync to finish what it's on. */
const STOP_MS = 10_000
/** How long what the person asked for waits for sync before the page says what they can do. */
const LONG_WAIT_MS = 30_000
/** How often to look whether a check is due (a computer that slept through the 6 hours checks soon after waking). */
const LOOK_EVERY_MS = 15 * 60_000

/** Whom a check is for: the person asked for it (`asked`), from the start or in the middle of it, or nobody yet. */
interface Asker {
	asked: boolean
}

/**
 * Keeps Project Oxidian up to date from its public releases: every 6 hours (when "Update Oxidian automatically"
 * is on) and from the "Check for updates" button. By themselves, of the devices that sync only admins' install: the
 * update then reaches every other device through plugin sync. The button installs for anyone, at once: someone who isn't
 * an admin gets it on their own device, where sync leaves it (`keepsOwnBuild` in the sync client).
 */
export class Updates {
	last: CheckResult | null = null
	/** Starts a build that is in place and doesn't run yet, once nobody uses Obsidian. Null on phones and tablets (see there), and before `register`. */
	byItself: ByItself | null = null
	private readonly listeners = new Set<() => void>()

	constructor(private readonly plugin: OxidianPlugin) {}

	register(): void {
		const { app, manifest } = this.plugin
		const seen: unknown = app.loadLocalStorage(LAST_SEEN)
		if (typeof seen === 'string' && olderVersion(manifest.version, seen)) this.last = { kind: 'available', version: seen, reason: null }
		this.plugin.register(() => (this.isOff = true))
		this.plugin.app.workspace.onLayoutReady(() => void this.checkIfDue())
		this.plugin.registerInterval(window.setInterval(() => void this.checkIfDue(), LOOK_EVERY_MS))
		if (!Platform.isDesktopApp) return
		const byItself = (this.byItself = this.startsByItself())
		this.plugin.register(() => byItself.over())
	}

	/** What `ByItself` asks of Obsidian, of sync and of the updates here. */
	private startsByItself(): ByItself {
		const { app, manifest, settings } = this.plugin
		return new ByItself({
			now: () => Date.now(),
			every: (ms, run) => {
				const timer = window.setInterval(run, ms)
				return () => window.clearInterval(timer)
			},
			running: manifest.version,
			allowed: () => settings.data.updates.auto,
			stands: () => {
				if (this.checking || this.serverRun || anythingUnsaved(this.plugin)) return 'no'
				const { sync } = this.plugin
				if (!sync?.device) return 'rest'
				const { progress } = sync
				// (This device has joined, but sync doesn't run: nothing says that all of it has reached the server.)
				if (!progress) return 'no'
				if (reloadBlocker(progress.state) === null) return 'rest'
				const { failed, notTried, pullFailed, lookFailed, toCome } = progress.incomplete
				const isWhole = !progress.first && !failed && !notTried && !pullFailed && !lookFailed && toCome === undefined && !progress.unseen?.some(({ files }) => files > 0)
				return progress.state === 'syncing' && isWhole ? 'syncing' : 'no'
			},
			fits: async () => {
				const manifest = (await this.readOwn('manifest.json')) ?? ''
				// (Sync looks at the protocol before it puts a build in place. One that came another way would end sync here.)
				return needsObsidian(manifest, apiVersion) === null && (!this.plugin.sync?.device || manifestProtocol(manifest) === PROTOCOL_VERSION)
			},
			sent: async () => (await this.plugin.sync?.engine?.flush({ waitMs: 0 }))?.done ?? false,
			use: watchUse(this.plugin, () => Date.now()),
			tried: () => (app.loadLocalStorage(TRIED) as string[] | null) ?? [],
			setTried: (versions) => app.saveLocalStorage(TRIED, versions),
			start: (version) => void this.reload(() => new Notice(`Project Oxidian updated to ${version}.`))
		})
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

	/**
	 * How the newer version a check found (`last`) gets to this device, as sync stands now, and that it can be had at once.
	 * @param admin - whether this device's person is an admin of the vault; null: the server hasn't said yet
	 */
	coming(admin: boolean | null): string {
		const { settings, sync } = this.plugin
		return comingText(sync?.stand ?? { kind: 'not-joined', note: null }, { auto: settings.data.updates.auto, admin })
	}

	private notify(): void {
		for (const fn of this.listeners) fn()
	}

	/** The check under way, if any. */
	private checking: { who: Asker; result: Promise<CheckResult> } | null = null
	/** The release that is downloaded and waits for its turn, if one does. */
	private waiting: string | null = null

	/**
	 * @description Checks for a newer release of Oxidian. One check at a time: asked again meanwhile, it answers with the
	 *   one under way. An install waits for its turn behind sync, for minutes on a phone's first sync, and the checks
	 *   asked for in that time would each install the release again, and reload Oxidian each.
	 * → KEY: the person's own request makes the check under way theirs, wherever that one is: what it leaves to others when nobody
	 *   asks, it installs, and what waits for the end of sync has its turn at once. Were theirs to wait for that one instead,
	 *   an admin's phone in a first sync would be as stuck as without the button.
	 * @param asked - the person pressed the button (see `checkPlugin`)
	 */
	check(asked: boolean): Promise<CheckResult> {
		const under = this.checking
		if (under && (under.who.asked || !asked)) return under.result
		if (!under) {
			const who = { asked }
			return this.follow(who, this.runCheck(who))
		}
		under.who.asked = true
		if (this.waiting) this.sayWaits(this.waiting)
		this.plugin.sync?.hurryOwnCode()
		// (Pressed just after that check left it at that: then one follows that is theirs from the start.)
		return this.follow(under.who, under.result.then((result) => (result.kind === 'available' ? this.runCheck(under.who) : result)))
	}

	/** The check under way is this one from now on, until it has its `result`. */
	private follow(who: Asker, result: Promise<CheckResult>): Promise<CheckResult> {
		const checking = {
			who,
			result: result.finally(() => {
				if (this.checking === checking) this.checking = null
			})
		}
		this.checking = checking
		return checking.result
	}

	/** Shows what a check or an update is doing now. */
	private say(text: string): void {
		this.doing = text
		this.notify()
	}

	/** Shows that `version`, which the person asked for, waits for sync, and after a while what there is to do. */
	private sayWaits(version: string): void {
		const text = waitingText(version, true)
		this.say(text)
		window.setTimeout(() => {
			if (this.doing === text) this.say(waitingText(version, true, true))
		}, LONG_WAIT_MS)
	}

	/**
	 * A release is downloaded, and waits for its turn. That counts as a check, and is remembered now: on a phone Obsidian may be
	 * closed long before a first sync is through, and each short visit would download the release again.
	 */
	private waits(version: string, { asked }: Asker): void {
		const { app } = this.plugin
		app.saveLocalStorage(LAST_CHECK, String(Date.now()))
		app.saveLocalStorage(LAST_SEEN, version)
		this.waiting = version
		if (asked) return this.sayWaits(version)
		this.last = { kind: 'available', version, reason: null }
		this.say(waitingText(version, false))
	}

	/**
	 * The files of an update are written from now on: no check counts as made until that is over. Obsidian may end in the middle of it, and
	 * the next start is to look at once then: Oxidian's code here would be of the new version, and its manifest of the old one.
	 */
	private begins(): void {
		this.plugin.app.saveLocalStorage(LAST_CHECK, null)
	}

	private async runCheck(who: Asker): Promise<CheckResult> {
		const { app } = this.plugin
		const result = await checkPlugin(this.ports(who), () => who.asked)
		this.waiting = null
		app.saveLocalStorage(LAST_CHECK, String(Date.now()))
		const newer = result.kind === 'available' && result.reason === null ? result.version : result.kind === 'failed' ? result.version : undefined
		// (A check that failed says nothing of what the one before found.)
		if (newer || result.kind !== 'failed') app.saveLocalStorage(LAST_SEEN, newer ?? null)
		this.last = result
		this.doing = ''
		if (result.kind === 'installed') new Notice(`Project Oxidian updated to ${result.to}.`)
		if (result.kind === 'available' && result.reason === IN_PLACE) this.byItself?.inPlace(result.version)
		// (The page says it too. But the person may have closed it: on a phone an update can take a while.)
		if (who.asked && result.kind === 'failed' && result.version) new Notice(`Project Oxidian couldn't be updated to ${result.version}: ${result.message}`)
		this.notify()
		return result
	}

	latestServer(): Promise<string> {
		return latestServer({ getJson })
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

	/** Oxidian's own folder. */
	private get dir(): string {
		const { app, manifest } = this.plugin
		return manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`
	}

	/** One of Oxidian's own files as it is on the disk, or null when there is none. */
	private async readOwn(file: string): Promise<string | null> {
		const { adapter } = this.plugin.app.vault
		const path = `${this.dir}/${file}`
		return (await adapter.exists(path)) ? adapter.read(path) : null
	}

	private ports(who: Asker): UpdatePorts {
		const { app, manifest } = this.plugin
		const { dir } = this
		const files = new ObsidianVaultFs(app, Platform.isDesktopApp)
		return {
			getJson,
			getText: async (url) => (await requestUrl({ url })).text,
			id: manifest.id,
			version: manifest.version,
			appVersion: apiVersion,
			installsByItself: async () => {
				const sync = this.plugin.sync
				if (!sync?.device) return true
				return installsByItself(sync.stand, (await sync.whoAmI().catch(() => null))?.admin ?? null)
			},
			serverProtocol: async () => (await this.plugin.sync?.serverHealth())?.protocol ?? null,
			alone: (run, asked) => {
				const turn = (coming: boolean, isExpected?: () => boolean) => (this.begins(), run(coming, isExpected))
				return this.plugin.sync?.device ? this.plugin.sync.changeOwnCode(turn, asked) : turn(false)
			},
			waits: (version) => this.waits(version, who),
			progress: (text) => {
				this.waiting = null
				this.say(text)
			},
			read: (file) => this.readOwn(file),
			write: async (file, text) => void (await files.write(`${dir}/${file}`, inPieces(new TextEncoder().encode(text)))),
			reload: () => void this.reload()
		}
	}

	/**
	 * Reloads Oxidian into its new files, once the old version has stopped syncing: the two never sync the same folder at once. Not
	 * waited for longer than `STOP_MS`: what it's on may take as long as the network does.
	 * @param started - for a reload that nobody pressed for: called once the new version has started. Switched off by the person while
	 *   sync stops, Oxidian stays off then
	 */
	private async reload(started?: () => void): Promise<void> {
		const stopped = this.plugin.sync?.stop().catch((e: unknown) => {
			// REPORT: the reload stops it anyway.
			console.error("Oxidian: sync didn't stop cleanly before the update's reload", e)
		})
		await Promise.race([stopped, new Promise((resolve) => window.setTimeout(resolve, STOP_MS))])
		if (!started || !this.isOff) reloadOxidian(this.plugin, started)
	}

	/** Oxidian was switched off, or is being reloaded. */
	private isOff = false
}

const getJson = async (url: string): Promise<unknown> => (await requestUrl({ url, headers: { accept: 'application/vnd.github+json' } })).json

/** Bytes a few megabytes at a time: a phone passes each piece to its file system as text. */
async function* inPieces(bytes: Uint8Array, size = 4 * 1024 * 1024): AsyncGenerator<Uint8Array> {
	for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size)
}

export function registerUpdates(plugin: OxidianPlugin): Updates {
	const updates = new Updates(plugin)
	updates.register()
	return updates
}
