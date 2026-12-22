import type { App, DataAdapter, FileSystemAdapter } from 'obsidian'
import { opensHiddenFolder } from '@oxidian/paths'
import { LANDING_TRIES, sameStat, type Entry, type Landing, type Stat, type VaultFs } from '@oxidian/sync-client'

const PIECE = 4 * 1024 * 1024
const TEMP_SUFFIX = '.oxidian-part'

/**
 * The engine's view of the vault, through Obsidian's adapter so hidden folders are included.
 * Desktop reads large files as a stream from disk; elsewhere the adapter reads the file whole (see the
 * "Read large files on mobile" spike). Writes go to a temporary file renamed into place.
 */
/**
 * Paths sync is renaming to right now (another device's move arriving). Obsidian reports those as renames like
 * the person's own, and what reacts to the person's moves (the Sharing view's move warnings) skips them.
 */
export const syncRenames = new Set<string>()

export class ObsidianVaultFs implements VaultFs {
	private readonly adapter: DataAdapter

	/**
	 * @param desktop - Obsidian's desktop app (`Platform.isDesktopApp`): files are streamed from disk with Node's fs.
	 *   Elsewhere (a phone) `read` holds the whole file.
	 * → GOTCHA: not worked out from the adapter: a phone's adapter has `getFullPath` too (public since Obsidian
	 *   1.7.2), and taking it for the desktop's called `window.require('fs')`, which a phone hasn't got.
	 */
	constructor(
		private readonly app: App,
		private readonly desktop: boolean
	) {
		this.adapter = app.vault.adapter
	}

	/** Off the desktop (a phone), `read` holds the whole file: no stream from disk there (see `VaultFs.readsWhole`). */
	get readsWhole(): boolean {
		return !this.desktop
	}

	private repos: string[] = []

	gitRepos(): string[] {
		return this.repos
	}

	async list(): Promise<Entry[]> {
		const out: Entry[] = []
		const repos: string[] = []
		const walk = async (dir: string) => {
			const listed = await this.adapter.list(dir)
			// A git repository inside the vault (a code project) never syncs; git syncs it.
			if (dir && listed.folders.some((f) => f.slice(f.lastIndexOf('/') + 1) === '.git')) {
				repos.push(dir)
				return
			}
			for (const file of listed.files) {
				if (file.endsWith(TEMP_SUFFIX)) continue
				const stat = await this.adapter.stat(file)
				if (stat?.type === 'file') out.push({ path: file, size: stat.size, mtime: stat.mtime })
			}
			for (const folder of listed.folders) {
				const name = folder.slice(folder.lastIndexOf('/') + 1)
				// Never descended into: they never sync, and node_modules can hold a million files.
				if (name === '.git' || name === 'node_modules') continue
				await walk(folder)
			}
		}
		await walk('')
		this.repos = repos
		return out
	}

	async stat(path: string): Promise<Stat | null> {
		const stat = await this.adapter.stat(path)
		return stat?.type === 'file' ? { size: stat.size, mtime: stat.mtime } : null
	}

	async *read(path: string): AsyncIterable<Uint8Array> {
		const adapter = this.adapter
		if (this.desktop) {
			// Electron: a real stream from disk, so a file of any size is held one piece at a time.
			const fs = (window as unknown as { require(m: string): typeof import('node:fs') }).require('fs')
			const stream = fs.createReadStream((adapter as FileSystemAdapter).getFullPath(path), { highWaterMark: PIECE })
			for await (const piece of stream) yield new Uint8Array(piece as Buffer)
			return
		}
		const bytes = new Uint8Array(await adapter.readBinary(path))
		for (let i = 0; i < bytes.length; i += PIECE) yield bytes.subarray(i, i + PIECE)
	}

	readText(path: string): Promise<string> {
		return this.adapter.read(path)
	}

	async write(path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<Landing | null>): Promise<string | null> {
		await this.ensureFolder(path)
		const temp = path + TEMP_SUFFIX
		let first = true
		for await (const piece of pieces) {
			const buffer = piece.buffer.slice(piece.byteOffset, piece.byteOffset + piece.byteLength) as ArrayBuffer
			if (first) await this.adapter.writeBinary(temp, buffer)
			else await this.adapter.appendBinary(temp, buffer)
			first = false
		}
		if (first) await this.adapter.writeBinary(temp, new ArrayBuffer(0))
		if (!where) {
			await this.replace(temp, path)
			return path
		}
		// The old file is gone and the new one couldn't take its place (another program holds the name, or the new file):
		// what came down is then all there is of it here, so it's kept until the next download brings it again.
		let alone = false
		try {
			for (let i = 0; i < LANDING_TRIES; i++) {
				const to = await where()
				if (!to) return null
				try {
					if (await this.land(temp, to)) return to.path
				} catch (e) {
					alone = !!to.over && !(await this.adapter.exists(to.path))
					throw e
				}
			}
			throw new Error(`${path} kept changing`)
		} finally {
			// Dropped, or refused: a file that landed was renamed away.
			if (!alone && (await this.adapter.exists(temp))) await this.adapter.remove(temp)
		}
	}

	async writeText(path: string, text: string): Promise<void> {
		await this.ensureFolder(path)
		const file = this.app.vault.getFileByPath(path)
		// Through the vault for notes Obsidian knows, so open editors and the metadata cache follow.
		if (file) await this.app.vault.modify(file, text)
		else await this.adapter.write(path, text)
	}

	/**
	 * → KEY: `process` reads and writes in one step of Obsidian's file queue (1.15.1, desktop and phone), so nothing
	 *   that writes through Obsidian (an editor, another plugin) comes in between.
	 * → GOTCHA: another program can, in the moment between that read and that write, and so can anything between the look
	 *   for a file that must not be there and its making: what it wrote then is still lost.
	 */
	async replaceText(path: string, expected: string | null, text: string): Promise<boolean> {
		this.refuseHidden(path)
		if (expected === null) {
			if (await this.adapter.exists(path)) return false
			await this.writeText(path, text)
			return true
		}
		let same = false
		const swap = (now: string) => ((same = now === expected) ? text : now)
		const file = this.app.vault.getFileByPath(path)
		try {
			// Through the vault for notes Obsidian knows (see `writeText`).
			if (file) await this.app.vault.process(file, swap)
			else await this.adapter.process(path, swap)
		} catch (e) {
			// Deleted or moved since it was read.
			if (!(await this.adapter.exists(path))) return false
			throw e
		}
		return same
	}

	async rename(from: string, to: string): Promise<void> {
		await this.ensureFolder(to)
		const file = this.app.vault.getAbstractFileByPath(from)
		// vault.rename, not fileManager: the device that renamed it already updated the links, and they sync.
		syncRenames.add(to)
		try {
			if (file) await this.app.vault.rename(file, to)
			else await this.adapter.rename(from, to)
		} finally {
			syncRenames.delete(to)
		}
	}

	/** Removes a folder's empty folders, deepest first, then the folder itself if it's empty. Files are never touched. */
	async removeEmptyFolders(path: string): Promise<void> {
		if (!(await this.adapter.exists(path))) return
		const listing = await this.adapter.list(path)
		for (const sub of listing.folders) await this.removeEmptyFolders(sub)
		const after = await this.adapter.list(path)
		if (!after.files.length && !after.folders.length) await this.adapter.rmdir(path, false)
	}

	async remove(path: string, trash: boolean): Promise<void> {
		if (!(await this.adapter.exists(path))) return
		if (trash) await this.app.vault.adapter.trashLocal(path)
		else await this.adapter.remove(path)
	}

	/**
	 * @description Puts an arrived file in place, unless the file there is no longer the one it was to replace.
	 * → GOTCHA: Obsidian's adapter renames onto no existing file, so the old one is removed first. A file made at `path`
	 *   in between makes the rename refuse, and is kept. What is left is the moment between the look and the removal:
	 *   two steps of Obsidian's file queue, in which a save is still lost.
	 * @returns false when it wasn't put there, and `where` must be asked again
	 */
	private async land(temp: string, { path, over }: Landing): Promise<boolean> {
		this.refuseHidden(path)
		if (!sameStat(await this.stat(path), over)) return false
		if (over) await this.adapter.remove(path)
		try {
			await this.adapter.rename(temp, path)
		} catch (e) {
			if (await this.adapter.exists(path)) return false
			throw e
		}
		return true
	}

	private async replace(temp: string, path: string): Promise<void> {
		if (await this.adapter.exists(path)) await this.adapter.remove(path)
		await this.adapter.rename(temp, path)
	}

	/** By another name of the settings folder (Windows' `OBSIDI~1`) someone else's file would land among this one's plugins. */
	private refuseHidden(path: string): void {
		if (opensHiddenFolder(path, this.app.vault.configDir)) throw new Error(`${path} is another name of a hidden folder`)
	}

	private async ensureFolder(path: string): Promise<void> {
		this.refuseHidden(path)
		const slash = path.lastIndexOf('/')
		if (slash <= 0) return
		const dir = path.slice(0, slash)
		if (!(await this.adapter.exists(dir))) await this.adapter.mkdir(dir)
	}
}
