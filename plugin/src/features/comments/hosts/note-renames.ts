import { rewriteLinks } from '@oxidian/comments/links'
import { applyEdits, commentsOpener, findSections, type Edit } from '@oxidian/comments/section'
import { TFile, type Plugin } from 'obsidian'
import { syncRenames } from '../../sync/vault-fs'
import { sectionsMayHoldComments } from '../inbox-index'
import { NotOnDevice, writeNoteComments, type NoteCommentsPlugin } from './note-comments'

/*
	──────────────────────────────
	   Links in comments after a rename
	──────────────────────────────
	(Docs/Comments (design).md → Links in comments.) A comment's links sit in an HTML comment Obsidian's link
	index doesn't read, so Obsidian's own rename doesn't update them: this does, for renames made ON THIS
	DEVICE only.

	→ KEY: a rename sync applies (another device's move arriving, named in `syncRenames` while it happens) is
	  skipped, as sync's own rename listener skips it: the device that made the rename has rewritten the links
	  already, and rewriting again would turn `[[Old plan]]` into `[[NewNew plan]]`.
	→ KEY: renames are BATCHED. Renaming a folder reports one `rename` per file in it, so each event only joins a
	  batch; once the batch settles, ONE pass reads the files that may hold comments (the vault's comment index,
	  or every note before the index has read the vault) and rewrites every renamed path in each.
	→ A file is written only when its text has a comments section AND names a renamed file's name; the check is
	  on text already read, so it costs no extra read.
	→ KEY: written through the note writer (`writeNoteComments`): outside the undo of an editor showing the note,
	  as whole-line edits. A note that is only sync's placeholder here is never written.
	→ GOTCHA: a note that is ALREADY a placeholder when a pass reads it is just skipped: its frontmatter is all
	  `cachedRead` gives, so it names no renamed file, and its comment links still name the old file once it is
	  downloaded (as Obsidian's own links in its body do). Only a note that turns into a placeholder between the
	  read and the write is refused there; its renames then wait in memory, applied when the file next changes
	  (downloaded), and are lost if the plugin unloads first.
*/

/** One rename: the path before and after. */
export interface Rename {
	from: string
	to: string
}

/** What the rewrite reads and writes the vault through. */
export interface RenameVault {
	/** Every Markdown file's path now. */
	files(): string[]
	/** A file's text (Obsidian's `cachedRead`). Rejects when it can't be read (gone, or mid-write). */
	read(path: string): Promise<string>
	/**
	 * Writes section edits into a file, worked out against its text when applied (`writeNoteComments`).
	 * Rejects with `NotOnDevice` for sync's placeholder.
	 */
	write(path: string, edits: (text: string) => readonly Edit[]): Promise<void>
}

/** How long a batch of renames settles before its one pass (a folder's renames arrive in one go). */
const BATCH_MS = 300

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
 * @description The edits that apply every rename in order to each message line of every comments section (so a
 *   file renamed twice in one batch, `A → B → C`, ends up named `C`). One whole-line edit per changed line.
 */
export function renameEdits(text: string, renames: readonly Rename[]): Edit[] {
	const edits: Edit[] = []
	for (const section of findSections(text)) {
		for (const { from, to, raw, line } of section.lines) {
			if (line?.type !== 'message') continue
			const rewritten = renames.reduce((current, { from: oldPath, to: newPath }) => rewriteLinks(current, oldPath, newPath), raw)
			if (rewritten !== raw) edits.push({ from, to, insert: rewritten })
		}
	}
	return edits
}

/** @description `text` with every rename applied in order (`renameEdits`). */
export function withRenames(text: string, renames: readonly Rename[]): string {
	return applyEdits(text, renameEdits(text, renames))
}

/** The spellings a link can carry a file's name in, lower-cased: as typed, percent-encoded, and JSON-escaped. */
function nameSpellings(path: string): string[] {
	const name = path.slice(path.lastIndexOf('/') + 1)
	const bare = (name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name).toLowerCase()
	return [...new Set([bare, encodeURI(bare), JSON.stringify(bare).slice(1, -1)])]
}

/**
 * @description Whether `text` might hold a comment link to one of the renamed files: it has a comments section
 *   and names one of their names (every link form names the file's name, a folder path or not). A cheap check
 *   before parsing; `withRenames` decides.
 */
export function mayNameRenamed(text: string, renames: readonly Rename[]): boolean {
	if (!text.includes(commentsOpener)) return false
	const lower = text.toLowerCase()
	return renames.some(({ from }) => nameSpellings(from).some((spelling) => lower.includes(spelling)))
}

/** What one pass did: the paths written, and those left for later (sync's placeholders here). */
export interface RewritePass {
	written: string[]
	notHere: string[]
}

/**
 * @description One pass over `paths` for a batch of renames: each file is read once and written only when
 *   one of its comment links names a renamed file.
 */
export async function rewriteCommentLinks(vault: RenameVault, renames: readonly Rename[], paths: readonly string[]): Promise<RewritePass> {
	const pass: RewritePass = { written: [], notHere: [] }
	for (const path of paths) {
		let text: string
		try {
			text = await vault.read(path)
		} catch (error) {
			// RECOVER: a file gone or mid-write since the pass started keeps its links; the others still get theirs.
			console.warn(`Oxidian comments: could not read ${path} to update its comment links`, error)
			continue
		}
		if (!mayNameRenamed(text, renames) || !renameEdits(text, renames).length) continue
		try {
			await vault.write(path, (current) => renameEdits(current, renames))
			pass.written.push(path)
		} catch (error) {
			// RECOVER: it turned into sync's placeholder after it was read; the batcher applies these renames when
			// the file next changes (downloaded), unless the plugin unloads first (see the header).
			if (!(error instanceof NotOnDevice)) throw error
			pass.notHere.push(path)
		}
	}
	return pass
}

/**
 * @description Collects renames and rewrites comment links in one pass per batch. Passes run one after another.
 * @param vault - the vault
 * @param candidates - the paths that may hold comments (the comment index), or null while that isn't known yet
 *   (then every Markdown file is read)
 * @param delayMs - how long a batch settles
 */
export function renameBatcher(vault: RenameVault, candidates: () => readonly string[] | null, delayMs = BATCH_MS) {
	let pending: Rename[] = []
	let timer: ReturnType<typeof setTimeout> | null = null
	let running: Promise<unknown> = Promise.resolve()
	/** Renames waiting for a file that was sync's placeholder when its pass came, by path. */
	const waiting = new Map<string, Rename[]>()

	/** Runs one pass after any still running; a file left out waits with its renames. */
	const pass = (renames: readonly Rename[], paths: () => readonly string[]): Promise<unknown> => {
		running = running.then(async () => {
			try {
				const { notHere } = await rewriteCommentLinks(vault, renames, paths())
				for (const path of notHere) waiting.set(path, [...(waiting.get(path) ?? []), ...renames])
			} catch (error) {
				// REPORT: the comments keep their old links; the renames themselves went through.
				console.error(`Oxidian comments: could not update comment links after renaming ${renames.map((r) => `${r.from} to ${r.to}`).join(', ')}`, error)
			}
		})
		return running
	}

	/** Runs the waiting batch now (after any pass still running). */
	const flush = (): Promise<unknown> => {
		if (timer !== null) clearTimeout(timer)
		timer = null
		const renames = pending
		pending = []
		if (!renames.length) return running
		return pass(renames, () => candidates() ?? vault.files())
	}

	return {
		/** A file was renamed on this device: it joins the batch, which runs once renames stop arriving. */
		renamed(from: string, to: string): void {
			pending.push({ from, to })
			if (timer !== null) clearTimeout(timer)
			timer = setTimeout(() => void flush(), delayMs)
		},
		flush,
		/**
		 * A file changed: when renames wait for it (it was sync's placeholder), they're applied now.
		 * @returns the pass, or the one running when nothing waits
		 */
		changed(path: string): Promise<unknown> {
			const renames = waiting.get(path)
			if (!renames) return running
			waiting.delete(path)
			return pass(renames, () => [path])
		},
		/** Drops a waiting batch (the plugin unloading). */
		dispose(): void {
			if (timer !== null) clearTimeout(timer)
			timer = null
			pending = []
			waiting.clear()
		}
	}
}

/**
 * @description Listens for this device's renames and rewrites comment links to the renamed files.
 * @param candidates - the paths that may hold comments, or null while unknown (see `renameBatcher`)
 * @param isSyncRename - whether a rename to this path is sync's (checked while Obsidian reports it)
 */
export function registerCommentRenames(
	plugin: Plugin & NoteCommentsPlugin,
	candidates: () => readonly string[] | null,
	isSyncRename: (path: string) => boolean = (path) => syncRenames.has(path)
): void {
	const { vault } = plugin.app
	const batch = renameBatcher(
		{
			// (Before the index has read the vault, or while Comments is off: only notes whose metadata may hold a section.)
			files: () =>
				vault
					.getMarkdownFiles()
					.map((file) => file.path)
					.filter((path) => sectionsMayHoldComments(plugin.app.metadataCache?.getCache(path)?.sections)),
			read: (path) => {
				const file = vault.getFileByPath(path)
				return file ? vault.cachedRead(file) : Promise.reject(new Error(`${path} is gone`))
			},
			write: async (path, edits) => {
				if (vault.getFileByPath(path)) await writeNoteComments(plugin, path, edits)
			}
		},
		candidates
	)
	plugin.register(() => batch.dispose())
	plugin.registerEvent(
		vault.on('rename', (file, oldPath) => {
			// (Decided now: sync forgets its own rename right after Obsidian has reported it.)
			if (!(file instanceof TFile) || isSyncRename(file.path)) return
			batch.renamed(oldPath, file.path)
		})
	)
	plugin.registerEvent(vault.on('modify', (file) => void batch.changed(file.path)))
}
