import { manifestProtocol, olderVersion, SERVER_REPO } from '@oxidian/protocol'
import { manifestVersion } from '@oxidian/sync-client'

/** Where the plugin's releases are published (main.js, manifest.json and styles.css on each GitHub release). */
export const PLUGIN_REPO = 'Refzlund/project-oxidian'
export const CHECK_EVERY_MS = 6 * 60 * 60_000
const FILES = ['main.js', 'manifest.json', 'styles.css'] as const

export interface Release {
	version: string
	/** File name → download address. */
	assets: Record<string, string>
	minAppVersion?: string
}

export interface UpdatePorts {
	/** GET, JSON (Obsidian's requestUrl: no CORS limits, follows redirects). */
	getJson(url: string): Promise<unknown>
	getText(url: string): Promise<string>
	/** The running plugin. */
	id: string
	version: string
	appVersion: string
	/** Whether this device installs updates by itself: of those that sync, only admins' do, and sync brings it to the others. */
	installsByItself(): Promise<boolean>
	/** The protocol this device's sync server speaks; null when it syncs with none, or can't reach it. */
	serverProtocol(): Promise<number | null>
	/**
	 * Runs `run`, which writes the plugin's own files, while nothing else does: on a device that syncs, sync puts new
	 * builds in the same folder (see `SyncEngine.changeOwnCode`).
	 * @param run - `coming`: a build from the vault is on its way to this device and goes in next. `isExpected`: whether sync is
	 *   still to bring the files that aren't in the folder now (absent: it isn't)
	 * @param asked - the person asked for the update, so far: it doesn't wait for all that sync has to do
	 */
	alone<T>(run: (coming: boolean, isExpected?: () => boolean) => Promise<T>, asked: boolean): Promise<T>
	/** The release `version` is downloaded and fits, and waits for its turn (`alone`): by itself that may take as long as a first sync does. */
	waits(version: string): void
	/** One of the plugin's own files as it is on the disk, or null when there is none. */
	read(file: string): Promise<string | null>
	/** Replaces one of the plugin's own files: the old one stays until the new one is whole (see `ObsidianVaultFs`). */
	write(file: string, text: string): Promise<void>
	/** Reloads the plugin after its files changed. */
	reload(): void
	/** What it does now, in a few words. */
	progress(text: string): void
}

export type CheckResult =
	| { kind: 'current'; version: string }
	| { kind: 'installed'; from: string; to: string }
	/** `reason`: why it isn't installed; null: this device leaves that to others (`comingText` says how it gets here). */
	| { kind: 'available'; version: string; reason: string | null }
	/** `version`: the newer one that couldn't be installed; absent: the check itself failed. */
	| { kind: 'failed'; message: string; version?: string }

/** The newest published release of the plugin. */
export async function latestRelease(ports: UpdatePorts): Promise<Release> {
	const r = (await ports.getJson(`https://api.github.com/repos/${PLUGIN_REPO}/releases/latest`)) as {
		tag_name?: string
		assets?: { name: string; browser_download_url: string }[]
	}
	if (!r.tag_name || !Array.isArray(r.assets)) throw new Error('The release list could not be read.')
	const assets: Record<string, string> = {}
	for (const a of r.assets) assets[a.name] = a.browser_download_url
	return { version: r.tag_name.replace(/^v/, ''), assets }
}

/** Why a build that is on the disk isn't installed when nobody asked: `ByItself` starts it, or the person does. */
export const IN_PLACE = 'It is on this device already, and starts when Oxidian reloads.'

/**
 * @description The version of Obsidian that a build needs, where the one that runs is older: Obsidian would start such a build all the
 *   same, and it would do nothing but say so.
 * @param manifestText - the build's manifest.json
 * @param appVersion - of the Obsidian that runs
 * @returns null when this one will do
 * @throws when the manifest can't be read
 */
export function needsObsidian(manifestText: string, appVersion: string): string | null {
	const needs = (JSON.parse(manifestText) as { minAppVersion?: string }).minAppVersion
	return needs && olderVersion(appVersion, needs) ? needs : null
}

/**
 * @description What to do when the build on the disk is as new as the release: nothing when it is the one
 *   that runs, else Oxidian only has to reload into it (sync, or an update before, put it there), if it can run here.
 * @param there - its version
 * @param manifestText - its manifest
 */
function inPlace(ports: UpdatePorts, there: string, manifestText: string | null, asked: boolean): CheckResult {
	if (!olderVersion(ports.version, there)) return { kind: 'current', version: ports.version }
	const needs = manifestText && needsObsidian(manifestText, ports.appVersion)
	if (needs) return { kind: 'available', version: there, reason: `It is on this device already, but needs Obsidian ${needs} or newer.` }
	if (asked) return { kind: 'installed', from: ports.version, to: there }
	return { kind: 'available', version: there, reason: IN_PLACE }
}

/**
 * @description What a release that is downloaded waits for, in words.
 * @param asked - the person pressed the button
 * @param isLong - and has waited for a while since: the server may never answer what sync asked of it
 */
export const waitingText = (version: string, asked: boolean, isLong = false): string =>
	asked
		? `${version} is downloaded, and goes in as soon as sync is done with the file it's on…${isLong ? " If this doesn't go on, close and reopen Obsidian, and press Update now again." : ''}`
		: `${version} is downloaded, and goes in by itself once sync is done with everything it has to do. To have it on this device now, press Update now.`

/**
 * Checks for a newer plugin and installs it: every file is downloaded and checked first (the manifest must name this
 * plugin and the release's version, and suit this Obsidian and the sync server), then put in place (`installFiles`),
 * and the plugin reloads. Nothing is written unless all of it arrived.
 * @param asked - whether the person pressed the button. Anyone may, admin or not: it goes in at once, on this device. By itself
 *   (false) a device leaves it to the admins' devices, and to a build already on its way from the vault. Looked at anew
 *   wherever it decides something: they may press it while a check that began by itself is under way.
 */
export async function checkPlugin(ports: UpdatePorts, asked: () => boolean): Promise<CheckResult> {
	let version: string | undefined
	try {
		ports.progress('Looking for a newer version…')
		const release = await latestRelease(ports)
		// By the files, not the code that runs: they may be newer (not reloaded yet), or their manifest older (cut short).
		const manifestThere = (await ports.read('main.js')) === null ? null : await ports.read('manifest.json')
		const here = (manifestThere && manifestVersion(manifestThere)) || ports.version
		if (!olderVersion(here, release.version)) {
			const result = inPlace(ports, here, manifestThere, asked())
			if (result.kind === 'installed') ports.reload()
			return result
		}
		version = release.version
		if (!asked() && !(await ports.installsByItself()) && !asked()) return { kind: 'available', version, reason: null }
		ports.progress(`Downloading ${version}…`)
		const files: Record<string, string> = {}
		for (const name of FILES) {
			if (!release.assets[name]) {
				if (name === 'styles.css') continue
				throw new Error(`The release lacks ${name}.`)
			}
			files[name] = await ports.getText(release.assets[name])
		}
		const manifest = JSON.parse(files['manifest.json']) as { id?: string; version?: string; minAppVersion?: string }
		if (manifest.id !== ports.id) throw new Error(`The release is for another plugin (${manifest.id}).`)
		if (manifest.version !== release.version) throw new Error(`The release's manifest says ${manifest.version}, not ${release.version}.`)
		if (manifest.minAppVersion && olderVersion(ports.appVersion, manifest.minAppVersion)) {
			return { kind: 'available', version: release.version, reason: `It needs Obsidian ${manifest.minAppVersion} or newer.` }
		}
		const speaks = await ports.serverProtocol()
		if (speaks !== null && manifestProtocol(files['manifest.json']) !== speaks) {
			return { kind: 'available', version: release.version, reason: "It can't sync with your server as it is now; update the server first." }
		}
		if (!files['main.js'] || files['main.js'].length < 100) throw new Error("The release's main.js is empty.")
		ports.waits(version)
		const result = await ports.alone(async (coming, isExpected): Promise<CheckResult> => {
			ports.progress(`Putting ${release.version} in place…`)
			// Installed over, it would only clash with this one, and win.
			if (coming) return { kind: 'available', version: release.version, reason: 'Another version is on its way from your vault to this device; it goes in first.' + (asked() ? '' : ' To have this one now, press Update now.') }
			// The download and the wait for this turn take a while: another build may have gone in, or the folder may be gone.
			const [code, there] = [await ports.read('main.js'), await ports.read('manifest.json')]
			if (there === null && code === null && !isExpected?.()) throw new Error('Oxidian was uninstalled before its update could go in.')
			// (A manifest without its code is no build that is there.)
			const here = there === null || code === null ? null : manifestVersion(there)
			if (here && !olderVersion(here, release.version)) return inPlace(ports, here, there, asked())
			await installFiles(ports, files)
			return { kind: 'installed', from: ports.version, to: release.version }
		}, asked())
		// → GOTCHA: only once its turn is over. By then sync knows these files are the updater's; the new code starts a new
		//   sync at once, which on a phone would otherwise find a change nobody made and put the vault's version back.
		if (result.kind === 'installed') ports.reload()
		return result
	} catch (e) {
		return { kind: 'failed', message: messageOf(e), ...(version ? { version } : {}) }
	}
}

/**
 * @description Puts a release's files in the plugin's folder: the manifest last, so that Obsidian, closed anywhere on
 *   the way, still finds a plugin that loads (the old manifest over the new code). Each is read back from the disk and
 *   compared, so the plugin never reloads into a file that didn't arrive whole. When one doesn't, the files already
 *   replaced go back to what they were.
 * @param files - the release's files, by name (`styles.css` may be missing)
 * @throws what failed, once the old files are back
 */
async function installFiles(ports: Pick<UpdatePorts, 'read' | 'write'>, files: Record<string, string>): Promise<void> {
	const old: [string, string | null][] = []
	try {
		for (const name of ['styles.css', 'main.js', 'manifest.json']) {
			if (files[name] === undefined) continue
			old.push([name, await ports.read(name)])
			await ports.write(name, files[name])
			if ((await ports.read(name)) !== files[name]) throw new Error(`${name} could not be written whole.`)
		}
	} catch (e) {
		try {
			// (A file the release added is left: without its old self there is nothing to go back to, and it does no harm.)
			for (const [name, text] of old.reverse()) if (text !== null) await ports.write(name, text)
		} catch (again) {
			throw new Error(`${messageOf(e)} The old files could not all be put back either: ${messageOf(again)}`, { cause: e })
		}
		throw e
	}
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The newest published server, from the public server repository. */
export async function latestServer(ports: Pick<UpdatePorts, 'getJson'>): Promise<string> {
	const pkg = (await ports.getJson(`https://raw.githubusercontent.com/${SERVER_REPO}/next/package.json`)) as { version?: string }
	if (!pkg.version) throw new Error('The server release could not be read.')
	return pkg.version
}

/** Whether a check is due: automatic updates on, and the last check at least 6 hours ago (or never). */
export const checkDue = (auto: boolean, lastCheck: number, now: number) => auto && now - lastCheck >= CHECK_EVERY_MS
