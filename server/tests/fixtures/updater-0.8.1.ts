import { olderVersion, SERVER_REPO } from '@oxidian/protocol'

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
	/** Whether this device may install: devices that sync shared plugin code only do so as an admin. */
	mayInstall(): Promise<{ ok: true } | { ok: false; reason: string }>
	/** Writes one of the plugin's own files. */
	write(file: string, text: string): Promise<void>
	/** Reloads the plugin after its files changed. */
	reload(): void
}

export type CheckResult =
	| { kind: 'current'; version: string }
	| { kind: 'installed'; from: string; to: string }
	| { kind: 'available'; version: string; reason: string }
	| { kind: 'failed'; message: string }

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

/**
 * Checks for a newer plugin and, when `install` is set and this device may, installs it: every file is downloaded
 * and checked first (the manifest must name this plugin and the release's version, and suit this Obsidian), then
 * written, the manifest last, and the plugin reloads. Nothing is written unless all of it arrived.
 */
export async function checkPlugin(ports: UpdatePorts, install: boolean): Promise<CheckResult> {
	try {
		const release = await latestRelease(ports)
		if (!olderVersion(ports.version, release.version)) return { kind: 'current', version: ports.version }
		if (!install) return { kind: 'available', version: release.version, reason: 'Automatic updates are off.' }
		const may = await ports.mayInstall()
		if (!may.ok) return { kind: 'available', version: release.version, reason: may.reason }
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
		if (!files['main.js'] || files['main.js'].length < 100) throw new Error("The release's main.js is empty.")
		for (const name of ['styles.css', 'main.js', 'manifest.json'] as const) if (files[name] !== undefined) await ports.write(name, files[name])
		ports.reload()
		return { kind: 'installed', from: ports.version, to: release.version }
	} catch (e) {
		return { kind: 'failed', message: e instanceof Error ? e.message : String(e) }
	}
}

/** The newest published server, from the public server repository. */
export async function latestServer(ports: Pick<UpdatePorts, 'getJson'>): Promise<string> {
	const pkg = (await ports.getJson(`https://raw.githubusercontent.com/${SERVER_REPO}/next/package.json`)) as { version?: string }
	if (!pkg.version) throw new Error('The server release could not be read.')
	return pkg.version
}

/** Whether a check is due: automatic updates on, and the last check at least 6 hours ago (or never). */
export const checkDue = (auto: boolean, lastCheck: number, now: number) => auto && now - lastCheck >= CHECK_EVERY_MS
