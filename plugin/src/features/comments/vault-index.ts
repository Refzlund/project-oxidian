import { TFile, type TAbstractFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { CommentIndex, runWhile, sectionsMayHoldComments } from './inbox-index'

/*
	──────────────────────────────
	   The comment index, fed by the vault
	──────────────────────────────
	Wires the vault's comment index (`inbox-index.ts`) to Obsidian: the vault's events, its metadata, and the
	Comments setting that starts and stops it.

	→ GOTCHA: the first read skips notes whose metadata shows no section that could be a comments section. When
	  the layout is ready, Obsidian may still be re-reading notes changed while it was closed (another sync tool,
	  git), and until it has, `getCache` answers their OLD metadata. A note that gained its first comment then is
	  skipped by the first read, so the metadata cache's `changed` (that re-read, or any later one) reads a note
	  the index doesn't hold when its new sections may hold one.
*/

/** What the index needs from the plugin. */
export type IndexPlugin = Pick<OxidianPlugin, 'app' | 'settings' | 'register' | 'registerEvent'>

/** Whether a vault entry is a Markdown file, the only kind a comments section lives in. */
const isNote = (file: TAbstractFile): file is TFile => file instanceof TFile && file.extension === 'md'

/**
 * @description The vault's comment index, fed by its create, modify, delete and rename events and by the metadata
 *   cache's re-reads, and running only while Comments is on: it starts once the vault is ready (the first full
 *   read, in idle time, of only the notes whose metadata may hold a comments section) and stops when the setting
 *   is turned off.
 * @returns the index, stopped when the plugin unloads
 */
export function startIndex(plugin: IndexPlugin): CommentIndex {
	const { vault, workspace, metadataCache } = plugin.app
	const index = new CommentIndex({
		files: () => vault.getMarkdownFiles().map((file) => file.path),
		read: (path) => {
			const file = vault.getFileByPath(path)
			return file ? vault.cachedRead(file) : Promise.reject(new Error(`${path} is gone`))
		},
		mayHold: (path) => sectionsMayHoldComments(metadataCache.getCache(path)?.sections),
		pause: () => new Promise((resolve) => (window.requestIdleCallback ? window.requestIdleCallback(() => resolve(), { timeout: 1000 }) : window.setTimeout(resolve, 16)))
	})
	plugin.register(() => index.dispose())
	workspace.onLayoutReady(() => {
		// (Ignored while the index doesn't run: the first read after a start covers them.)
		plugin.registerEvent(vault.on('create', (file) => isNote(file) && index.changed(file.path)))
		plugin.registerEvent(vault.on('modify', (file) => isNote(file) && index.changed(file.path)))
		plugin.registerEvent(vault.on('delete', (file) => isNote(file) && index.deleted(file.path)))
		plugin.registerEvent(
			vault.on('rename', (file, oldPath) => {
				if (isNote(file)) index.renamed(oldPath, file.path)
				else if (oldPath.endsWith('.md')) index.deleted(oldPath)
			})
		)
		// A note's metadata read anew may show a section the first read's filter didn't see (see the header).
		plugin.registerEvent(
			metadataCache.on('changed', (file, _data, cache) => {
				if (isNote(file) && !index.threadsOf(file.path).length && sectionsMayHoldComments(cache.sections)) index.changed(file.path)
			})
		)
		plugin.register(runWhile(index, () => plugin.settings.data.comments.enabled, plugin.settings.onChange))
	})
	return index
}
