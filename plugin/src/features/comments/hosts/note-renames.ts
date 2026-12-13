import { rewriteLinks } from '@oxidian/comments/links'
import { applyEdits, commentsOpener, findSections, type Edit } from '@oxidian/comments/section'
import { TFile, type Plugin } from 'obsidian'
import { syncRenames } from '../../sync/vault-fs'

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
	/** Rewrites a file's text with `fn` (Obsidian's `vault.process`). */
	process(path: string, fn: (text: string) => string): Promise<void>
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
 * @description `text` with every rename applied in order (so a file renamed twice in one batch, `A → B → C`,
 *   ends up naming `C`).
 */
export function withRenames(text: string, renames: readonly Rename[]): string {
	return renames.reduce((current, { from, to }) => applyEdits(current, linkRewrites(current, from, to)), text)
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

/**
 * @description One pass over `paths` for a batch of renames: each file is read once and written only when
 *   one of its comment links names a renamed file.
 * @returns the paths written
 */
export async function rewriteCommentLinks(vault: RenameVault, renames: readonly Rename[], paths: readonly string[]): Promise<string[]> {
	const written: string[] = []
	for (const path of paths) {
		let text: string
		try {
			text = await vault.read(path)
		} catch (error) {
			// RECOVER: a file gone or mid-write since the pass started keeps its links; the others still get theirs.
			console.warn(`Oxidian comments: could not read ${path} to update its comment links`, error)
			continue
		}
		if (!mayNameRenamed(text, renames) || withRenames(text, renames) === text) continue
		await vault.process(path, (current) => withRenames(current, renames))
		written.push(path)
	}
	return written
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

	/** Runs the waiting batch now (after any pass still running). */
	const flush = (): Promise<unknown> => {
		if (timer !== null) clearTimeout(timer)
		timer = null
		const renames = pending
		pending = []
		if (!renames.length) return running
		running = running.then(async () => {
			const paths = candidates() ?? vault.files()
			try {
				await rewriteCommentLinks(vault, renames, paths)
			} catch (error) {
				// REPORT: the comments keep their old links; the renames themselves went through.
				console.error(`Oxidian comments: could not update comment links after renaming ${renames.map((r) => `${r.from} to ${r.to}`).join(', ')}`, error)
			}
		})
		return running
	}

	return {
		/** A file was renamed on this device: it joins the batch, which runs once renames stop arriving. */
		renamed(from: string, to: string): void {
			pending.push({ from, to })
			if (timer !== null) clearTimeout(timer)
			timer = setTimeout(() => void flush(), delayMs)
		},
		flush,
		/** Drops a waiting batch (the plugin unloading). */
		dispose(): void {
			if (timer !== null) clearTimeout(timer)
			timer = null
			pending = []
		}
	}
}

/**
 * @description Listens for this device's renames and rewrites comment links to the renamed files.
 * @param candidates - the paths that may hold comments, or null while unknown (see `renameBatcher`)
 * @param isSyncRename - whether a rename to this path is sync's (checked while Obsidian reports it)
 */
export function registerCommentRenames(
	plugin: Plugin,
	candidates: () => readonly string[] | null,
	isSyncRename: (path: string) => boolean = (path) => syncRenames.has(path)
): void {
	const { vault } = plugin.app
	const batch = renameBatcher(
		{
			files: () => vault.getMarkdownFiles().map((file) => file.path),
			read: (path) => {
				const file = vault.getFileByPath(path)
				return file ? vault.cachedRead(file) : Promise.reject(new Error(`${path} is gone`))
			},
			process: async (path, fn) => {
				const file = vault.getFileByPath(path)
				if (file) await vault.process(file, fn)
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
}
