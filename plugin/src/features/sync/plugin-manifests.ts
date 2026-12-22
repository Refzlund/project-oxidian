import type { DataAdapter } from 'obsidian'

/** The part of Obsidian's plugin manager that knows the manifests: not in the public API (see `PluginSync`). */
export interface ManifestManager {
	/** What Obsidian knows of each installed plugin, by id. `dir`: its folder in the vault. */
	manifests: Record<string, { id: string; version: string; dir?: string }>
	loadManifests(): Promise<void>
	/** Reads the manifest in the plugin folder `dir`, over the one known of that plugin. */
	loadManifest?(dir: string): Promise<void>
}

/**
 * @description Has Obsidian read the manifests again after the files of the plugins `ids` changed on the disk, so that
 *   they start, and are listed, as the version that is there now.
 * → KEY: `loadManifests` alone doesn't do that. It only adds plugins it doesn't know yet (Obsidian 1.15.1): the manifest
 *   of a known one stays the old one until Obsidian restarts, and one whose folder is gone stays listed. Oxidian
 *   0.9.2 said it was 0.3.1 because of it.
 * @param ids - the plugins whose files were replaced or removed, by folder name
 */
export async function readManifestsAgain(pm: ManifestManager, adapter: Pick<DataAdapter, 'exists'>, configDir: string, ids: Iterable<string>): Promise<void> {
	await pm.loadManifests()
	for (const id of ids) {
		const dir = pm.manifests[id]?.dir ?? `${configDir}/plugins/${id}`
		if (await adapter.exists(`${dir}/manifest.json`)) await pm.loadManifest?.(dir)
		else delete pm.manifests[id]
	}
}
