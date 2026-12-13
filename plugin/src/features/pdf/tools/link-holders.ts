/*
	──────────────────────────────
	   Oxidian's own link holders
	──────────────────────────────
	The places Oxidian itself keeps PDF links, each rewriting its own after a page change (the table in
	Docs/PDFs (design).md → When pages change, links follow): notes' Markdown links and embeds, the JSON
	lines of drawings, sheets and other PDFs' companion notes, Obsidian Canvas files, and core Bookmarks.

	→ KEY: a note is found through the metadata cache when it links the PDF (`resolvedLinks`); fenced
	  blocks aren't in that cache, so their holders read only the notes whose text mentions the PDF's
	  name (`FollowContext.mentioningNotes`, read once for all of them) and parse only those.
	→ GOTCHA: notes and canvases sync kept on demand were downloaded just before (`links.ts`), and neither
	  cache has caught up with them: their text is read through `FollowContext.read`, and the notes holder
	  takes them beside the metadata cache's (`FollowContext.downloaded`). Those left undownloaded are
	  outside the pass (`FollowContext.covers`) and untouched, frontmatter too, until a later pass over them
	  alone, in which Bookmarks don't run again (`FollowContext.wholeVault`).
	→ KEY: every write is `vault.process`, re-reading the file inside it, so a note edited while the tool
	  ran is rewritten as it is now; *Undo* finds each link again by its text the same way.
	→ GOTCHA: core Bookmarks is an internal plugin with no public API. Its holder is guarded at every
	  step and does nothing when the shape isn't the one it knows.
*/

import { drawingLanguage } from '@oxidian/drawing/format'
import type { App, TFile } from 'obsidian'
import { companionLanguage } from '../core/companion'
import { applyEdits, invertEdits, type TextEdit } from '../core/rewrite'
import { sheetLanguage } from '../../sheets/format'
import type { FollowContext, FollowProblem, HolderResult, LinkHolder } from './links'
import { mentionsFile, rewriteBlockLinks, rewriteBookmarks, rewriteCanvasLinks, rewriteNoteLinks, type BookmarkChange, type BookmarkItem, type TextRewrite } from './link-texts'

/** Nothing changed, nothing to undo. */
const nothing = (): HolderResult => ({ changed: 0, files: 0, problems: [], undo: async () => {} })

/**
 * A holder that rewrites whole text files: finds its files, rewrites each one's text with a pure
 * function (twice: once on the cached text to skip files with nothing to do, once inside `vault.process`
 * on the text as it is), and undoes by inverting the edits it made.
 */
function textHolder(id: string, label: string, files: (context: FollowContext) => Promise<TFile[]>, rewrite: (text: string, file: TFile, context: FollowContext) => TextRewrite): LinkHolder {
	return {
		id,
		label,
		async follow(context) {
			const { vault } = context.app
			const made: { file: TFile; edits: TextEdit[] }[] = []
			const problems: FollowProblem[] = []
			const failed: string[] = []
			let changed = 0
			for (const file of await files(context)) {
				if (!context.covers(file.path)) continue
				try {
					const preview = rewrite(await context.read(file), file, context)
					if (!preview.edits.length && !preview.problems.length) continue
					let result: TextRewrite = preview
					await vault.process(file, (text) => {
						result = rewrite(text, file, context)
						return result.text
					})
					for (const problem of result.problems) problems.push({ where: file.path, text: problem.text, status: problem.status })
					if (!result.edits.length) continue
					changed += result.edits.length
					made.push({ file, edits: result.edits })
				} catch (error) {
					// REPORT, then go on: one file that can't be read or written mustn't drop the others' changes
					// (from the count and from *Undo*); the notice names it.
					console.error(`[Oxidian] PDF tools: links in ${file.path} couldn’t be rewritten`, error)
					failed.push(file.path)
				}
			}
			return {
				changed,
				files: made.length,
				problems,
				failed,
				async undo() {
					for (const { file, edits } of made) {
						// A note deleted (or moved) since has nothing to put back here.
						if (vault.getFileByPath(file.path) !== file) continue
						await vault.process(file, (text) => applyEdits(text, invertEdits(edits)).text)
					}
				}
			}
		}
	}
}

/**
 * Notes that link the PDF, by the metadata cache (links, embeds and frontmatter links), and the notes just
 * downloaded from sync's on demand, whose links the cache hasn't read yet (the rewrite finds the PDF's own).
 */
async function linkingNotes(context: FollowContext): Promise<TFile[]> {
	const { metadataCache, vault } = context.app
	const sources = new Set<string>()
	for (const [source, targets] of Object.entries(metadataCache.resolvedLinks)) if (targets[context.pdfPath]) sources.add(source)
	for (const path of context.downloaded) if (path.endsWith('.md')) sources.add(path)
	const out: TFile[] = []
	for (const source of sources) {
		const file = vault.getFileByPath(source)
		if (file) out.push(file)
	}
	return out
}

/** A holder for the JSON lines of one kind of fenced block, in notes that mention the PDF. */
const blockHolder = (id: string, label: string, language: string) =>
	textHolder(
		id,
		label,
		(context) => context.mentioningNotes(),
		(text, file, context) =>
			rewriteBlockLinks(
				text,
				language,
				(linkpath) => context.namesPdf(linkpath, file.path),
				context.remapFrom(file.path)
			)
	)

/** Notes' Markdown links and embeds (comments sections are the comments system's own holder). */
const notesHolder = textHolder(
	'notes',
	'notes',
	linkingNotes,
	(text, file, context) => rewriteNoteLinks(text, (linkpath) => context.namesPdf(linkpath, file.path), context.remapFrom(file.path))
)

/** Obsidian Canvas files: file nodes' `file` and `subpath`, and text nodes' Markdown. */
const canvasHolder = textHolder(
	'canvas',
	'canvases',
	async (context) => {
		const out: TFile[] = []
		for (const file of context.app.vault.getFiles()) if (file.extension === 'canvas' && context.covers(file.path) && mentionsFile(await context.read(file), context.pdfName)) out.push(file)
		return out
	},
	(text, file, context) => rewriteCanvasLinks(text, context.pdfPath, (linkpath) => context.namesPdf(linkpath, file.path), context.pathRemap, context.remapFrom(file.path))
)

/** The core Bookmarks plugin's instance, as far as it is read here. */
interface BookmarksInstance {
	items?: unknown
	onItemsChanged?(save: boolean): void
	saveData?(): void | Promise<void>
}

/** The core Bookmarks plugin's instance when it is on and has the shape this knows; null otherwise. */
export function bookmarksInstance(app: App): BookmarksInstance | null {
	const internal = (app as unknown as { internalPlugins?: { getEnabledPluginById?(id: string): unknown } }).internalPlugins
	const instance = internal?.getEnabledPluginById?.('bookmarks') as BookmarksInstance | null | undefined
	return instance && Array.isArray(instance.items) ? instance : null
}

/** Tells Bookmarks its items changed, so it saves and redraws (whichever of its methods exists). */
async function saveBookmarks(instance: BookmarksInstance) {
	if (typeof instance.onItemsChanged === 'function') instance.onItemsChanged(true)
	else await instance.saveData?.()
}

/** Core Bookmarks entries to the PDF's pages. */
const bookmarksHolder: LinkHolder = {
	id: 'bookmarks',
	label: 'bookmarks',
	async follow(context) {
		const instance = bookmarksInstance(context.app)
		if (!instance || !context.wholeVault) return nothing()
		const { changes, problems } = rewriteBookmarks(instance.items as BookmarkItem[], context.pdfPath, context.pathRemap)
		if (changes.length) await saveBookmarks(instance)
		const now = changes.map((change) => ({ item: change.item, path: change.item.path, subpath: change.item.subpath }))
		return {
			changed: changes.length,
			files: changes.length ? 1 : 0,
			problems: problems.map((problem) => ({ where: 'Bookmarks', ...problem })),
			async undo() {
				if (!changes.length) return
				// Only entries still as this change left them go back; one edited since is the person's.
				changes.forEach((change: BookmarkChange, i) => {
					if (change.item.path !== now[i].path || change.item.subpath !== now[i].subpath) return
					change.item.path = change.path
					if (change.subpath === undefined) delete change.item.subpath
					else change.item.subpath = change.subpath
				})
				await saveBookmarks(instance)
			}
		}
	}
}

/** Oxidian's own holders, in the order they run. */
export const builtInHolders: LinkHolder[] = [
	notesHolder,
	blockHolder('drawings', 'drawings', drawingLanguage),
	blockHolder('sheets', 'spreadsheets', sheetLanguage),
	blockHolder('companions', 'PDF annotation notes', companionLanguage),
	canvasHolder,
	bookmarksHolder
]
