import { rewriteLinks } from '@oxidian/comments/links'
import { applyEdits, commentsOpener, findSections, type Edit } from '@oxidian/comments/section'
import { TFile, type App, type Plugin } from 'obsidian'
import { syncRenames } from '../../sync/vault-fs'

/*
	Links in comments after a rename (Docs/Comments (design).md → Links in comments). A comment's links sit in an
	HTML comment Obsidian's link index doesn't read, so Obsidian's own rename doesn't update them: this does,
	for renames made ON THIS DEVICE only.

	→ KEY: a rename sync applies (another device's move arriving, named in `syncRenames` while it happens) is
	  skipped, as sync's own rename listener skips it: the device that made the rename has rewritten the links
	  already, and rewriting again would turn `[[Old plan]]` into `[[NewNew plan]]`.
*/

/**
 * @description The edits that rewrite every message line's links naming `oldPath` so they name `newPath`, in
 *   every comments section of a note's text. One edit per changed line.
 * @param text - the note's text
 * @param oldPath - the renamed file's vault path before the rename
 * @param newPath - its path after it
 */
export function linkRewrites(text: string, oldPath: string, newPath: string): Edit[] {
	const edits: Edit[] = []
	for (const section of findSections(text)) {
		for (const { from, to, raw, line } of section.lines) {
			if (line?.type !== 'message') continue
			const rewritten = rewriteLinks(raw, oldPath, newPath)
			if (rewritten !== raw) edits.push({ from, to, insert: rewritten })
		}
	}
	return edits
}

/**
 * @description Rewrites the comment links naming `oldPath` in every note of the vault that has comments.
 * @returns the paths of the notes written
 */
export async function rewriteCommentLinks(app: App, oldPath: string, newPath: string): Promise<string[]> {
	const written: string[] = []
	for (const file of app.vault.getMarkdownFiles()) {
		const text = await app.vault.cachedRead(file)
		if (!text.includes(commentsOpener) || !linkRewrites(text, oldPath, newPath).length) continue
		await app.vault.process(file, (current) => applyEdits(current, linkRewrites(current, oldPath, newPath)))
		written.push(file.path)
	}
	return written
}

/**
 * @description Listens for this device's renames and rewrites comment links to the renamed file.
 * @param isSyncRename - whether a rename to this path is sync's (checked while Obsidian reports it)
 */
export function registerCommentRenames(plugin: Plugin, isSyncRename: (path: string) => boolean = (path) => syncRenames.has(path)): void {
	const { app } = plugin
	plugin.registerEvent(
		app.vault.on('rename', (file, oldPath) => {
			// (Decided now: sync forgets its own rename right after Obsidian has reported it.)
			if (!(file instanceof TFile) || isSyncRename(file.path)) return
			rewriteCommentLinks(app, oldPath, file.path).catch((error: unknown) => {
				// REPORT: the comments keep their old links; the rename itself went through.
				console.error(`Oxidian comments: could not update comment links after renaming ${oldPath} to ${file.path}`, error)
			})
		})
	)
}
