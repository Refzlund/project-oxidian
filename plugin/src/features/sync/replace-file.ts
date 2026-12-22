import { OLD, sameStat, type Stat } from '@oxidian/sync-client'

/*
	──────────────────────────────
	  A new file in an old one's place
	──────────────────────────────
	Obsidian may be closed at any moment, and a disk may refuse any step. The old file or the new one has to be there
	whole all the same: a plugin without its manifest.json is one Obsidian no longer lists, and a missing note or picture
	reads as deleted.

	One step does it where the disk has one that replaces. A computer's does (Node's `rename`): the old file or the new
	one, never neither. Android's is one call, inside which Obsidian's app (1.15.1) deletes the old file and renames the
	new one right after: only a kill between those two leaves neither. iOS is taken to do the same; its code hasn't been
	read.

	→ GOTCHA: where that one step is refused, or this Obsidian doesn't have it, a gap is left for files over
	  `SMALL_FILE`, a plugin's main.js among them. The old one is moved aside and the new one moved in, and an app closed
	  between those two calls leaves the place empty, with both whole beside it. Sync puts the old one back at its next
	  listing (`mendWrites`), and never takes the gap for a delete. Oxidian's own main.js can't be mended that way, as
	  Oxidian is what would do it; the phone app's care for the folder is what is left then.
	→ NOTE: a small file, a manifest.json among them, is written over the old one there instead: one call into the
	  phone, for a few hundred bytes. A larger one isn't. Writing in place empties the file first, and megabytes take as
	  long as the two moves do.
	→ KEY: the file may also be saved at any moment, and what was just saved is never written over. So whichever way the
	  new one goes in, the last thing before it is a look at whether the old one is still the one the caller saw, in the
	  same turn of Obsidian's queue where there is one: nothing that writes through Obsidian comes in between then.
	→ GOTCHA: another program can, in the moment between that look and the step after it: what it wrote then is lost.
*/

/** Up to this many bytes, a file is written over the old one where a disk doesn't replace in one step. */
export const SMALL_FILE = 64 * 1024

/** What `replaceFile` asks of the disk below Obsidian, or of Obsidian's own adapter. Paths are the vault's. */
export interface ReplacingDisk {
	exists(path: string): Promise<boolean>
	/** The file at `path` as this disk tells it (its times needn't be rounded as Obsidian's are), or null: there is none. */
	stat(path: string): Promise<Stat | null>
	/** Moves a file. Over one already there if this disk can; else it throws, and both stay. */
	rename(from: string, to: string): Promise<void>
	/**
	 * Moves the old file out of its place, whole, to `to`, where nothing is.
	 * @param over - the file it is to be, for a disk that needs more than one step to move it
	 * @returns false when it was saved between those steps: then it stays (and `to` may hold a copy)
	 */
	aside(path: string, to: string, over: Stat): Promise<boolean>
	remove(path: string): Promise<void>
	/** Reads and writes a small file whole, each in one call. Not on a computer, whose moves leave no gap worth it. */
	small?: { read(path: string): Promise<ArrayBuffer>; write(path: string, bytes: ArrayBuffer): Promise<void> }
}

/**
 * @description Puts the whole file at `temp` in the place of the one at `path`, if that is still the one the caller saw.
 *   Whatever fails, and wherever Obsidian is closed, the old file is lost only once the new one is whole beside it (see
 *   the note above for what is left then).
 * @param bytes - the new file's content, when it is small (`SMALL_FILE`)
 * @param over - the old file as this disk's own `stat` told it
 * @returns false when another file is there by now: it stays as it is, and the new one beside it
 * @throws what kept the new file out. The old one is back in its place then, or beside it when that was refused too
 */
export async function replaceFile(disk: ReplacingDisk, temp: string, path: string, bytes: ArrayBuffer | null, over: Stat): Promise<boolean> {
	const changed = async () => !sameStat(await disk.stat(path), over)

	if (await changed()) return false
	try {
		await disk.rename(temp, path)
		return true
	} catch (e) {
		// RECOVER: refused where a file is in the way (Obsidian's own rename, perhaps iOS's), or this one can't be replaced
		// (read-only or open elsewhere, on Windows). It may have taken the old file with it (Android's does): then only
		// the new one's move is left to do.
		if (!(await disk.exists(temp))) throw e
		if (!(await disk.exists(path))) {
			await disk.rename(temp, path)
			return true
		}
	}
	if (disk.small && bytes) return writeOver(disk, disk.small, temp, path, bytes, changed)

	const old = path + OLD
	// Left by a write that was cut short: the file has been in its place since.
	if (await disk.exists(old)) await disk.remove(old)
	if (await changed()) return false
	let out = false
	try {
		out = await disk.aside(path, old, over)
		// (No look at the empty place first: it would only stay empty for longer.)
		if (out) await disk.rename(temp, path)
	} catch (e) {
		if (!(await disk.exists(path))) {
			await undo(e, () => disk.rename(old, path))
			throw e
		}
		await tidy(disk, old)
		// Another program saved the file while its place was empty: that one stays.
		if (out && (await disk.exists(temp))) return false
		throw e
	}
	await tidy(disk, old)
	return out
}

/** Writes a small new file over the old one, unless that `changed`, and the old one's bytes back when that fails. */
async function writeOver(
	disk: ReplacingDisk,
	small: NonNullable<ReplacingDisk['small']>,
	temp: string,
	path: string,
	bytes: ArrayBuffer,
	changed: () => Promise<boolean>
): Promise<boolean> {
	const old = await small.read(path)
	if (await changed()) return false
	try {
		await small.write(path, bytes)
	} catch (e) {
		await undo(e, () => small.write(path, old))
		throw e
	}
	await tidy(disk, temp)
	return true
}

/** Runs what puts the old file back after `failure`; when that fails too, says both. */
async function undo(failure: unknown, putBack: () => Promise<void>): Promise<void> {
	try {
		await putBack()
	} catch (again) {
		throw new Error(`${messageOf(failure)} The old file couldn't be put back either: ${messageOf(again)}`, { cause: failure })
	}
}

/** Removes what is no longer needed beside a file that is in place. */
async function tidy(disk: ReplacingDisk, path: string): Promise<void> {
	try {
		if (await disk.exists(path)) await disk.remove(path)
	} catch {
		// RECOVER: the new file is in, which is what was asked for. Sync clears this at its next listing (`mendWrites`), and
		// says so when it can't.
	}
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
