/**
 * Moving a vault from the YAOS plugin to Oxidian sync, on each device (see Tasks → "Move the vault from YAOS to
 * Oxidian sync"): find YAOS and the conflict files it left, back the vault up outside the vault folder, then turn
 * YAOS off and remove it with its token and its local databases, so two sync tools never write the same vault and a
 * stale YAOS copy can't bring deleted files back. Oxidian's own side (the first device seeds, the others adopt
 * identical files and take the vault's settings) is in the sync engine.
 */

export const YAOS_ID = 'yaos'

/** `Plan (YAOS conflict - crdt from Phone 2026-12-01T10-00-00Z).md` (or `… 2.md`, when Obsidian made the name unique). */
const YAOS_CONFLICT = /\(YAOS conflict\b[^()]*\)( \d+)?(\.[^./]+)?$/i

export function isYaosConflict(path: string): boolean {
	return YAOS_CONFLICT.test(path.slice(path.lastIndexOf('/') + 1))
}

export interface YaosDeps {
	configDir: string
	exists(path: string): Promise<boolean>
	/** Removes a folder and everything in it. */
	removeFolder(path: string): Promise<void>
	/** Obsidian's plugin manager (not in the public API). */
	plugins: {
		manifests: Record<string, unknown>
		enabledPlugins: Set<string>
		disablePluginAndSave?(id: string): Promise<void>
		disablePlugin(id: string): Promise<void>
		saveConfig?(): Promise<void>
	} | null
	/** IndexedDB's database list, where the platform has one. */
	databases?(): Promise<{ name?: string }[]>
	deleteDatabase?(name: string): Promise<void>
}

export interface YaosState {
	installed: boolean
	enabled: boolean
}

export async function yaosState(deps: YaosDeps): Promise<YaosState> {
	const enabled = deps.plugins?.enabledPlugins.has(YAOS_ID) ?? false
	const installed = enabled || !!deps.plugins?.manifests[YAOS_ID] || (await deps.exists(`${deps.configDir}/plugins/${YAOS_ID}`))
	return { installed, enabled }
}

/**
 * Turns YAOS off (and saves that, so it stays off after a restart), removes its folder (its code and its settings,
 * which hold the old server's token) and its IndexedDB databases. What was done is returned for the notice.
 */
export async function removeYaos(deps: YaosDeps): Promise<{ turnedOff: boolean; folder: boolean; databases: string[] }> {
	let turnedOff = false
	const pm = deps.plugins
	if (pm?.enabledPlugins.has(YAOS_ID)) {
		if (pm.disablePluginAndSave) await pm.disablePluginAndSave(YAOS_ID)
		else {
			await pm.disablePlugin(YAOS_ID)
			pm.enabledPlugins.delete(YAOS_ID)
			await pm.saveConfig?.()
		}
		turnedOff = true
	}
	const dir = `${deps.configDir}/plugins/${YAOS_ID}`
	const folder = await deps.exists(dir)
	if (folder) await deps.removeFolder(dir)
	if (pm) delete pm.manifests[YAOS_ID]
	const databases: string[] = []
	if (deps.databases && deps.deleteDatabase) {
		for (const db of await deps.databases().catch(() => [])) {
			if (!db.name || !/^yaos[:-]/i.test(db.name)) continue
			await deps.deleteDatabase(db.name)
			databases.push(db.name)
		}
	}
	return { turnedOff, folder, databases }
}

/** Where a backup of the vault goes: next to the vault folder, never inside it (it would sync). */
export function backupFolder(vaultPath: string, now: Date): string {
	const p = (n: number) => String(n).padStart(2, '0')
	const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}${p(now.getMinutes())}`
	return `${vaultPath.replace(/[\\/]+$/, '')} (backup before Oxidian sync ${stamp})`
}

/** Skipped by the backup: rebuilt by tools, often huge (a vault's `.code/**\/node_modules`). */
export const backupSkips = (name: string) => name === 'node_modules'
