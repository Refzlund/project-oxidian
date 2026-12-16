import type OxidianPlugin from './main'
import { registerPdfSyncMerge } from './features/pdf/store/sync-merge'

/**
 * Starts the plugin's sync (`plugin.sync`), then registers in it what other features give it: the PDF feature's
 * merge of companion notes. Sync's engine starts later, once Obsidian's layout is ready, so these are in place
 * before its first merge.
 * @param register - makes the plugin's sync (`registerSync`, passed in by `start.ts`: importing sync here would
 *   load its Svelte modules into this module's tests uncompiled)
 */
export function startSync(plugin: OxidianPlugin, register: (plugin: OxidianPlugin) => OxidianPlugin['sync']): void {
	plugin.sync = register(plugin)
	registerPdfSyncMerge(plugin)
}
