/*
	──────────────────────────────
	   A note's text, in one step
	──────────────────────────────
	Obsidian's own way to change a file (`Vault.process`, 1.16.2) reads it, then empties it, then fills it, each a trip of its own to the disk with
	the window's other work in between. Another program that saved the note after that reading was written over. And one that read it while it was
	empty wrote back what it had found: nothing, and the whole note was gone, for everyone.

	So on a computer the file is opened once, and all of it is done to what was opened, with nothing of this program's in between:

	→ KEY: it's never emptied. A longer text goes over the old one in one write; a shorter one too, and what is left over is cut off right after.
	→ KEY: a program that saves by putting a new file in the place of the old one doesn't lose that: what is written here goes into the file that was
	  opened, which is no longer the one at that path then, and that is said.
	→ GOTCHA: a program that writes into the same file, just in the moment between the reading here and the writing, is still written over. That
	  moment is some millionths of a second long, instead of some thousandths.
*/

/** What this uses of Node's `fs`: only what waits for nothing. */
export type TextDisk = Pick<typeof import('node:fs'), 'openSync' | 'closeSync' | 'readFileSync' | 'writeSync' | 'ftruncateSync' | 'fstatSync' | 'statSync'>

/** Writes all of `bytes` over what an open file holds, and cuts off what is left of that. */
function fill(disk: TextDisk, file: number, bytes: Uint8Array, had: number): void {
	for (let at = 0; at < bytes.length; ) at += disk.writeSync(file, bytes, at, bytes.length - at, at)
	if (bytes.length < had) disk.ftruncateSync(file, bytes.length)
}

/**
 * @description Writes `text` to the file at `full` if it holds `expected`.
 * @param full - the file as Node knows it
 * @returns false when it holds something else, by now too: that stays. Null when the file can't be opened to write: nothing was done
 * @throws what kept the text from being written (a full disk). The file holds what it did then
 */
export function swapText(disk: TextDisk, full: string, expected: string, text: string): boolean | null {
	let file: number
	try {
		file = disk.openSync(full, 'r+')
	} catch {
		// RECOVER: gone, read-only, or another program's alone for now. The caller tries Obsidian's own way, which says what is wrong.
		return null
	}
	try {
		const there = disk.readFileSync(file)
		if (there.toString('utf8') !== expected) return false
		const bytes = new TextEncoder().encode(text)
		try {
			fill(disk, file, bytes, there.length)
		} catch (e) {
			// (It had room for these.)
			fill(disk, file, there, Math.max(there.length, bytes.length))
			throw e
		}
		return isAt(disk, file, full, text)
	} finally {
		disk.closeSync(file)
	}
}

/** Whether an open file is the one at a path. (Some disks number their files anew each time, or give each the number 0: then `text` is there, or not.) */
function isAt(disk: TextDisk, file: number, full: string, text: string): boolean {
	try {
		const { ino } = disk.fstatSync(file, { bigint: true })
		return (ino !== 0n && ino === disk.statSync(full, { bigint: true }).ino) || disk.readFileSync(full, 'utf8') === text
	} catch (e) {
		// (Another program has taken it away, to put its own there.)
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
		throw e
	}
}
