import type { App, DataAdapter, FileSystemAdapter } from 'obsidian'
import { opensHiddenFolder } from '@oxidian/paths'
import { LANDING_TRIES, PART, sameStat, type Entry, type Landing, type Stat, type Unseen, type VaultFs } from '@oxidian/sync-client'
import { replaceFile, SMALL_FILE, type ReplacingDisk } from './replace-file'
import { swapText, type TextDisk } from './swap-text'

const PIECE = 4 * 1024 * 1024
/** How often a note's file is opened that can't be right now, some milliseconds apart. */
const OPEN_TRIES = 5
/** So many files of a folder are looked at together, in one turn of Obsidian's queue: whatever else waits for the disk has its turn before the next ones. */
const LOOKED_AT_ONCE = 32
/** Obsidian is asked too about so many files, the first ones, whether it tells their size and time as the disk does. */
const COMPARED = 8

/**
 * What both of Obsidian's vault adapters have inside, though its API doesn't declare it (as read from the desktop's
 * and the phone's app.js, 1.15.1). Optional, all of it: another Obsidian may not have it.
 */
interface AdapterInside {
	/** Runs a step after the adapter's others: two never touch the disk at once. */
	queue?<T>(step: () => Promise<T>): Promise<T>
	/** Looks at one path on the disk again and tells the vault what changed there (a file changed, gone, new). */
	reconcileInternalFile?(path: string): Promise<void>
	/** A vault path as the file system below knows it. */
	getFullPath?(path: string): string
	/** The phone's file system. (The desktop's adapter has Node's `fs` here, whose functions take a callback.) */
	fs?: Partial<PhoneFs>
	/** Node's functions, those that the desktop's adapter itself looks at the disk with. A phone's hasn't them. */
	fsPromises?: Partial<Pick<typeof import('node:fs').promises, 'readdir' | 'stat'>>
}

/** What replacing a file uses of the phone's file system. Each is one call into the phone's native code. */
interface PhoneFs {
	exists(path: string): Promise<boolean>
	/** Throws where there is nothing. */
	stat(path: string): Promise<Stat>
	rename(from: string, to: string): Promise<void>
	delete(path: string): Promise<void>
	readBinary(path: string): Promise<ArrayBuffer>
	writeBinary(path: string, bytes: ArrayBuffer): Promise<void>
}

/** What lies in a folder, by paths in the vault. `stats`: of all its files, where a look has found them already. */
interface Listed {
	files: string[]
	folders: string[]
	stats?: Map<string, Stat>
}

/**
 * Paths sync is renaming to right now (another device's move arriving). Obsidian reports those as renames like
 * the person's own, and what reacts to the person's moves (the Sharing view's move warnings) skips them.
 */
export const syncRenames = new Set<string>()

/**
 * The engine's view of the vault, through Obsidian's adapter so hidden folders are included.
 * Desktop reads large files as a stream from disk; elsewhere the adapter reads the file whole (see the
 * "Read large files on mobile" spike). Writes go to a temporary file, which then takes the file's place (`land`).
 */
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

	isRepo(folder: string): Promise<boolean> {
		return this.adapter.exists(`${folder}/.git`)
	}

	private notSeen: Unseen[] = []
	/** How many files Obsidian was asked about too (`COMPARED`), and whether it told one otherwise than the disk: then it's asked for all. */
	private compared = 0
	private tellsOtherwise = false

	unseen(): Unseen[] {
		return this.notSeen
	}

	/** → NOTE: files of a write that was cut short are listed too: the engine puts back or clears each (`mendWrites`). */
	async list(): Promise<Entry[]> {
		const out: Entry[] = []
		const repos: string[] = []
		const notSeen: Unseen[] = []
		const walk = async (dir: string) => {
			const listed = (await this.lookBelow(dir)) ?? (await this.listFolder(dir, notSeen))
			// A git repository inside the vault (a code project) never syncs; git syncs it. A worktree's `.git`, and a submodule's, is a file.
			const all = [...listed.folders, ...listed.files, ...notSeen.map(({ path }) => path)]
			if (dir && all.includes(`${dir}/.git`)) {
				repos.push(dir)
				return
			}
			for (const file of listed.files) {
				try {
					// (`stat` also says when a file only can't be seen any more, its drive taken out just now.)
					const stat = listed.stats?.get(file) ?? (await this.stat(file))
					if (stat) out.push({ path: file, ...stat })
				} catch (e) {
					notSeen.push({ path: file, why: whyNot(e) })
				}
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
		this.notSeen = notSeen
		return out
	}

	/**
	 * @description What lies in a folder, on a computer: what `listFolder` finds, with each file's size and time, by a fraction of the looks at the disk.
	 * → KEY: the adapter looks at each thing in a folder only to tell files from folders, one after the other, and then once more at each file for its size and
	 *   time (1.15.1 and 1.16.2). With a list Node tells which is which at once, so one look at each file is enough, and none at a folder; some at a time.
	 * → KEY: in turns of the adapter's queue, as its own looks: no file is met that Obsidian itself is half way through writing. And in small ones (`LOOKED_AT_ONCE`).
	 * → KEY: by the adapter's own functions, never by those of `require('fs')`. Obsidian makes it with Electron's `original-fs` (1.15.1 and 1.16.2). In Electron's
	 *   `fs` an `.asar` file is a folder with files in it: the file would be missing here, and what is missing is deleted for everyone.
	 * → A link is no folder to the list, whatever it leads to: it's looked at too.
	 * @returns null when anything there is out of the ordinary (it can't be looked at, went meanwhile, leads nowhere, or Obsidian writes its name otherwise than the
	 *   disk), or this Obsidian hasn't what it takes: then `listFolder` says what is so
	 */
	private async lookBelow(dir: string): Promise<Listed | null> {
		const queue = this.desktop && !this.tellsOtherwise ? this.belowAdapter()?.queue : null
		const { readdir, stat } = (this.adapter as unknown as AdapterInside).fsPromises ?? {}
		if (!queue || typeof readdir !== 'function' || typeof stat !== 'function') return null
		const listed: Required<Listed> = { files: [], folders: [], stats: new Map() }
		try {
			const things = await queue(() => readdir(this.onComputer(dir), { withFileTypes: true }))
			// (Two things may have the same name for Obsidian then, and it takes a backslash for a slash.)
			if (things.some(({ name }) => asNamed('', name) !== name || name.includes('\\'))) return null
			for (let i = 0; i < things.length; i += LOOKED_AT_ONCE) {
				const some = things.slice(i, i + LOOKED_AT_ONCE).map((thing) => ({ thing, path: asNamed(dir, thing.name) }))
				const looks = await queue(() => Promise.all(some.map(({ thing, path }) => (thing.isDirectory() ? null : stat(this.onComputer(path))))))
				for (const [n, { path }] of some.entries()) {
					const is = looks[n]
					if (!is || is.isDirectory()) listed.folders.push(path)
					else if (is.isFile()) {
						listed.files.push(path)
						listed.stats.set(path, { size: is.size, mtime: Math.round(is.mtimeMs) })
					}
				}
			}
			return (await this.isToldAlike(listed.stats, stat)) ? listed : null
		} catch {
			// RECOVER: `listFolder` finds what it is, and says it.
			return null
		}
	}

	/**
	 * Whether Obsidian tells files as `lookBelow` found them. Asked about the first ones only: it's for an Obsidian to come that rounds a time otherwise, say. By
	 * `stat`, which goes on asking it, every file would seem to be changed then, at each look at the vault.
	 * @param look - the function that `lookBelow` found them with
	 */
	private async isToldAlike(stats: Required<Listed>['stats'], look: typeof import('node:fs').promises.stat): Promise<boolean> {
		for (const [path, found] of stats) {
			if (this.compared >= COMPARED) break
			const told = await this.stat(path)
			const { size, mtimeMs } = await look(this.onComputer(path))
			// (Written since: it says nothing.)
			if (size !== found.size || Math.round(mtimeMs) !== found.mtime) continue
			if (!sameStat(told, found)) this.tellsOtherwise = true
			this.compared++
		}
		return !this.tellsOtherwise
	}

	/**
	 * What lies in a folder, as Obsidian names it.
	 * → KEY: the adapter answers for all of a folder or not at all: one link in it that leads nowhere (its drive was taken out), or one
	 *   thing in it that may not be looked at, and it fails. On a computer each is then asked for by itself, by Node.
	 * @param notSeen - gets the folder, or what in it can't be looked at
	 * @throws when it's the vault's own folder that can't be read, or links go round in a circle
	 */
	private async listFolder(dir: string, notSeen: Unseen[]): Promise<Listed> {
		const listed: Listed = { files: [], folders: [] }
		let names: string[]
		try {
			return await this.adapter.list(dir)
		} catch (e) {
			// RECOVER: a phone's fails for the folder itself alone.
			if (this.desktop) names = await nodeFs().readdir(this.onComputer(dir)).catch((e: unknown) => this.cantList(dir, e, notSeen))
			else names = this.cantList(dir, e, notSeen)
		}
		for (const name of names) {
			const path = asNamed(dir, name)
			try {
				const found = await this.adapter.stat(path)
				if (found) listed[found.type === 'file' ? 'files' : 'folders'].push(path)
				else await surelyGone(path, this.onComputer)
			} catch (e) {
				if (goesRound(path, e)) throw e
				notSeen.push({ path, why: whyNot(e) })
			}
		}
		return listed
	}

	/** A folder can't be listed: it's noted as that, and nothing in it is known. @throws for the vault's own, or in a circle of links */
	private cantList(dir: string, e: unknown, notSeen: Unseen[]): string[] {
		if (!dir || goesRound(dir, e)) throw e
		notSeen.push({ path: dir, why: whyNot(e) })
		return []
	}

	/** A vault path as Node knows it, on a computer. */
	private readonly onComputer = (path: string): string => (this.adapter as FileSystemAdapter).getFullPath(path)

	/** @throws when the disk won't say, or can't be seen now (`surelyGone`) */
	async stat(path: string): Promise<Stat | null> {
		const stat = await this.adapter.stat(path)
		if (!stat && this.desktop) await surelyGone(path, this.onComputer)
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

	/**
	 * @param where - left out: over whatever is at `path` by then
	 * @throws what kept it from being written whole and put in place. A file already at `path` is still there then, with
	 *   nothing beside it; where there is none, what was written stays beside its place until it is written again: that
	 *   says nobody deleted the file (see the engine's `lostToAWrite`), and it may be all there is of it here
	 */
	async write(path: string, pieces: AsyncIterable<Uint8Array>, where: () => Promise<Landing | null> = async () => ({ path, over: await this.stat(path) })): Promise<string | null> {
		await this.ensureFolder(path)
		const temp = path + PART
		try {
			const small = await this.writePieces(temp, pieces)
			for (let i = 0; i < LANDING_TRIES; i++) {
				const to = await where()
				if (!to) {
					if (await this.adapter.exists(temp)) await this.adapter.remove(temp)
					return null
				}
				if (await this.land(temp, to, small)) return to.path
			}
			throw new Error(`${path} kept changing`)
		} catch (e) {
			await this.clearPart(temp, path)
			throw e
		}
	}

	/** Writes a new file in pieces. Returns its whole content when that is small (`SMALL_FILE`), else null. */
	private async writePieces(path: string, pieces: AsyncIterable<Uint8Array>): Promise<ArrayBuffer | null> {
		let size = 0
		let appended = false
		let small: ArrayBuffer[] | null = []
		for await (const piece of pieces) {
			const buffer = piece.buffer.slice(piece.byteOffset, piece.byteOffset + piece.byteLength) as ArrayBuffer
			if (size === 0) await this.adapter.writeBinary(path, buffer)
			else {
				await this.adapter.appendBinary(path, buffer)
				appended = true
			}
			size += buffer.byteLength
			if (size > SMALL_FILE) small = null
			else small?.push(buffer)
		}
		if (size === 0) await this.adapter.writeBinary(path, new ArrayBuffer(0))
		// Its folder may have been renamed between two pieces, and the first ones with it: a piece is added to a new file then.
		if (appended && (await this.stat(path))?.size !== size) {
			if (await this.adapter.exists(path)) await this.adapter.remove(path)
			throw new Error(`${path} was moved while it was written`)
		}
		return small && new Blob(small).arrayBuffer()
	}

	/** Removes a new version that didn't go in, unless nothing is in its place. */
	private async clearPart(temp: string, path: string): Promise<void> {
		try {
			if ((await this.adapter.exists(path)) && (await this.adapter.exists(temp))) await this.adapter.remove(temp)
		} catch {
			// RECOVER: what went wrong with the write is what gets told. The engine clears this one at its next listing.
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
	 * → KEY: in one step of Obsidian's file queue, so nothing that writes through Obsidian (an editor, another plugin) comes in between: on a
	 *   computer below the adapter (`swapText`), so that hardly anything of another program's does either, and nobody finds the file empty;
	 *   elsewhere, and where that can't be, by `process`, which reads, empties and writes it (1.15.1, desktop and phone).
	 * → GOTCHA: another program can, in the moment between `process`'s read and its write, and so can anything between the look
	 *   for a file that must not be there and its making: what it wrote then is still lost.
	 */
	async replaceText(path: string, expected: string | null, text: string): Promise<boolean> {
		this.refuseHidden(path)
		if (expected === null) {
			if (await this.adapter.exists(path)) return false
			await this.writeText(path, text)
			return true
		}
		// (Nothing is waited for elsewhere, not even this: a plugin that reads the file next is to stand behind it in the queue.)
		const swapped = this.desktop ? await this.swapBelow(path, expected, text) : null
		if (swapped !== null) return swapped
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

	/** `replaceText` on a computer, by `swapText`. Null: that can't be done with this file, or by this Obsidian, and nothing was. */
	private async swapBelow(path: string, expected: string, text: string): Promise<boolean | null> {
		const below = this.desktop ? this.belowAdapter() : null
		const disk = below && nodeDisk()
		if (!disk) return null
		// (Another program may have the file for a moment, to put a new one in its place: Obsidian's own way could write over that one.)
		for (let tries = 1; ; tries++) {
			const swapped = await below.queue(async () => {
				const swapped = swapText(disk, this.onComputer(path), expected, text)
				if (swapped) await this.tellVault(below.look, [path])
				return swapped
			})
			if (swapped !== null || tries === OPEN_TRIES) return swapped
			await new Promise((done) => setTimeout(done, tries * 5))
		}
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
	 * @description Puts the whole file at `temp` in its place, unless the file there is no longer the one it was to replace
	 *   (`over`; null: unless there is one).
	 * → KEY: `adapter.rename` refuses a path that is taken, so this once removed the old file and then renamed the new
	 *   one: two steps with several trips to the disk between them, where a phone may pause and close the app. The file
	 *   systems below the adapter replace in one step, so that is asked of them directly, in one turn of the adapter's
	 *   queue with the last look at the old file: nothing of Obsidian's touches either file from that look on.
	 * @returns false when it wasn't put there, and `where` must be asked again
	 */
	private async land(temp: string, { path, over }: Landing, small: ArrayBuffer | null): Promise<boolean> {
		this.refuseHidden(path)
		if (!over) return this.moveIn(temp, path)
		const below = this.belowAdapter()
		if (!below) return replaceFile(this.declared(), temp, path, small, over)
		// The file `over` is, as the disk below tells it. In this order: one saved between these two looks is seen by the
		// second, and one saved after them by the look in `replaceFile`.
		const there = await below.disk.stat(path)
		if (!there || !sameStat(await this.stat(path), over)) return false
		return below.queue(async () => {
			try {
				return await replaceFile(below.disk, temp, path, small, there)
			} finally {
				await this.tellVault(below.look, [path, temp])
			}
		})
	}

	/**
	 * Moves a new file to `path`, which had none; false when one is there by now, which stays: the adapter's own `rename`
	 * looks for one in the same step. The vault hears of the move from the adapter itself.
	 */
	private async moveIn(temp: string, path: string): Promise<boolean> {
		try {
			await this.adapter.rename(temp, path)
			return true
		} catch (e) {
			if (await this.adapter.exists(path)) return false
			throw e
		}
	}

	/** Has the vault look at paths changed below it, as at a change made outside Obsidian: what shows a file stays open. */
	private async tellVault(look: (path: string) => Promise<void>, paths: string[]): Promise<void> {
		for (const path of paths) {
			try {
				await look(path)
			} catch (e) {
				// REPORT: the file on the disk is what it is, and the write is judged by that. Obsidian's own watcher sees it too.
				console.error(`Oxidian: Obsidian couldn't look at ${path} after it was replaced`, e)
			}
		}
	}

	/**
	 * The file system below the adapter, or null when this Obsidian doesn't have what it takes.
	 * → GOTCHA: its functions, never the adapter's own, inside `queue`: those wait for a turn of theirs, and never get it.
	 */
	private belowAdapter(): { disk: ReplacingDisk; queue: NonNullable<AdapterInside['queue']>; look: (path: string) => Promise<void> } | null {
		const inside = this.adapter as unknown as AdapterInside
		if (typeof inside.queue !== 'function' || typeof inside.reconcileInternalFile !== 'function' || typeof inside.getFullPath !== 'function') return null
		const full = (path: string) => inside.getFullPath!(path)
		const disk = this.desktop ? computersDisk(full) : phonesDisk(inside.fs, full)
		if (!disk) return null
		return { disk, queue: inside.queue.bind(inside), look: (path) => inside.reconcileInternalFile!(path) }
	}

	/**
	 * The adapter itself as a disk: only what Obsidian's API declares, which replaces nothing in one step. Each of its
	 * functions waits for a turn of its own, so a save through Obsidian too can land between any two of them.
	 * → NOTE: the old file is copied aside and removed, not renamed: Obsidian would report a rename as the person's, and
	 *   what shows the file would follow it there.
	 */
	private declared(): ReplacingDisk {
		const { adapter } = this
		return {
			exists: (path) => adapter.exists(path),
			stat: (path) => this.stat(path),
			rename: (from, to) => adapter.rename(from, to),
			remove: (path) => adapter.remove(path),
			aside: async (path, to, over) => {
				await adapter.copy(path, to)
				// Looked at again: a large file takes a while to copy.
				if (!sameStat(await this.stat(path), over)) return false
				await adapter.remove(path)
				return true
			},
			small: { read: (path) => adapter.readBinary(path), write: (path, bytes) => adapter.writeBinary(path, bytes) }
		}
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

const node = () => (window as unknown as { require(m: string): typeof import('node:fs') }).require('fs')
const nodeFs = () => node().promises

/** Node's file system, for what is to be done with nothing in between. */
const nodeDisk = (): TextDisk | null => (typeof node().openSync === 'function' ? node() : null)

/** The path of something in a folder of the vault, written as Obsidian's adapter writes it. */
const asNamed = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name).replace(/[\u00a0\u202f]/g, ' ').normalize('NFC')

/** What the disk said, for a person to read. */
const whyNot = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Fewer links than any system follows on one path before it gives up (32 on a Mac, 40 on Linux, 63 on Windows). */
const LINKS_FOLLOWED = 30

/**
 * Whether links went round in a circle, a folder's to one that it lies in, until the system gave up.
 * → KEY: such a list has every file many times over, under longer and longer names. Taken for whole up to there, each would be sent as a
 *   new file. (A link to itself is refused at once, and is only one that leads nowhere.) With a long name in the circle, a path grows too
 *   long (1,024 characters on a Mac) before the links are too many: after how many folders can't be said.
 */
const goesRound = (path: string, e: unknown): boolean => {
	const { code } = (e ?? {}) as NodeJS.ErrnoException
	return code === 'ENAMETOOLONG' || (code === 'ELOOP' && path.split('/').length > LINKS_FOLLOWED)
}

/**
 * @description Makes sure, on a computer, that a file isn't there, rather than that it can't be seen now.
 * → KEY: Obsidian answers both alike. Of a folder that is a link to a drive that was taken out, or of a whole vault on that drive, every
 *   file would be taken for deleted, and go for everyone.
 * @param full - a vault path as Node knows it
 * @throws when a link on the way leads nowhere, the vault's own folder isn't there, or the disk won't say
 */
async function surelyGone(path: string, full: (path: string) => string): Promise<void> {
	const { lstat, stat } = nodeFs()
	const found = <T>(look: Promise<T>) =>
		look.catch((e: NodeJS.ErrnoException) => {
			if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null
			throw e
		})

	// The nearest thing above it that is there says it: a folder (then it's gone), or a link to something that isn't.
	for (let at = path; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
		const here = await found(lstat(full(at)))
		if (here?.isSymbolicLink() && !(await found(stat(full(at))))) throw new Error(`"${at}" is a link to something that isn't there now`)
		if (here) return
		if (!at) throw new Error("the vault's folder isn't there now")
	}
}

/** A computer's disk, by Node: `rename` replaces a file at once. `full`: a vault path as Node knows it. */
function computersDisk(full: (path: string) => string): ReplacingDisk {
	const node = nodeFs()
	const rename = (from: string, to: string) => node.rename(full(from), full(to))
	return {
		exists: (path) =>
			node.access(full(path)).then(
				() => true,
				() => false
			),
		stat: (path) =>
			node.stat(full(path)).then(
				({ size, mtimeMs }) => ({ size, mtime: mtimeMs }),
				(e: NodeJS.ErrnoException) => {
					if (e.code === 'ENOENT') return null
					throw e
				}
			),
		rename,
		aside: (path, to) => rename(path, to).then(() => true),
		remove: (path) => node.unlink(full(path))
	}
}

/** A phone's disk, by the file system in Obsidian's phone app, or null when that hasn't all that replacing uses. */
function phonesDisk(fs: Partial<PhoneFs> | undefined, full: (path: string) => string): ReplacingDisk | null {
	const uses: (keyof PhoneFs)[] = ['exists', 'stat', 'rename', 'delete', 'readBinary', 'writeBinary']
	if (!fs || uses.some((name) => typeof fs[name] !== 'function')) return null
	const phone = fs as PhoneFs
	const rename = (from: string, to: string) => phone.rename(full(from), full(to))
	return {
		exists: (path) => phone.exists(full(path)),
		stat: async (path) => ((await phone.exists(full(path))) ? phone.stat(full(path)) : null),
		rename,
		aside: (path, to) => rename(path, to).then(() => true),
		remove: (path) => phone.delete(full(path)),
		small: { read: (path) => phone.readBinary(full(path)), write: (path, bytes) => phone.writeBinary(full(path), bytes) }
	}
}
