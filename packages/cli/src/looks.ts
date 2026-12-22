/*
	──────────────────────────────
	 What changed in the folder
	──────────────────────────────
	Tells the engine what an agent did on the disk by comparing each look at the folder with the last one. Looking is
	repeated rather than asked of the system: watchers differ between systems, runtimes and mounted disks, run out of room in
	a large folder, and miss things without saying so. A small folder is looked at every second or so, a large one less often.

	A file the disk still knows by the same number under another name was moved, not deleted and made again: it keeps its
	history, and doesn't count against the brake on deletes.
*/
import { sameStat, type Entry } from '@oxidian/sync-client';
import type { DiskEntry } from './disk';

/** What two looks at a folder tell. Paths are inside it. */
export interface Changes {
	/** Folders moved whole. */
	folders: { from: string; to: string }[];
	/** Files moved on their own. */
	files: { from: string; to: string }[];
	/** Files made or changed. */
	changed: string[];
	deleted: string[];
}

/** One look at a folder: its files by path, and its folders with the disk's number for each. */
export interface Look {
	files: ReadonlyMap<string, DiskEntry>;
	folders: ReadonlyMap<string, number>;
}

export const lookOf = (entries: readonly DiskEntry[], folders: ReadonlyMap<string, number>): Look => ({ files: new Map(entries.map((e) => [e.path, e])), folders });

const asBefore = (a: DiskEntry, b: DiskEntry): boolean => a.ino !== 0 && a.ino === b.ino && sameStat(a, b);

/**
 * @description What was done between two looks.
 * @param own - whether a file is as sync itself left it (null: gone): not a change
 */
export function changesBetween(before: Look, after: Look, own: (path: string, now: Entry | null) => boolean = () => false): Changes {
	const gone = new Map([...before.files].filter(([path]) => !after.files.has(path) && !own(path, null)));
	const made = new Map([...after.files].filter(([path, e]) => !before.files.has(path) && !own(path, e)));
	const out: Changes = { folders: [], files: [], changed: [], deleted: [] };

	// Folders: every file that left one is in the other under the same name, and one at least proves it's the same.
	const newFolders = new Map([...after.folders].filter(([path]) => !before.folders.has(path)).map(([path, ino]) => [ino, path]));
	for (const [from, ino] of [...before.folders].sort(([a], [b]) => a.length - b.length)) {
		const to = newFolders.get(ino);
		if (to === undefined || ino === 0 || after.folders.has(from)) continue;
		const inside = [...gone].filter(([path]) => path.startsWith(`${from}/`)).map(([path, e]) => ({ path, e, now: made.get(to + path.slice(from.length)) }));
		if (!inside.some((f) => f.now && asBefore(f.e, f.now)) || inside.some((f) => f.now?.ino !== f.e.ino)) continue;
		out.folders.push({ from, to });
		for (const { path, e, now } of inside) {
			gone.delete(path);
			made.delete(now!.path);
			if (!sameStat(e, now!)) out.changed.push(now!.path);
		}
	}

	const byNumber = new Map([...made.values()].map((e) => [e.ino, e]));
	for (const [from, e] of gone) {
		const now = byNumber.get(e.ino);
		if (now && made.has(now.path) && asBefore(e, now)) {
			out.files.push({ from, to: now.path });
			made.delete(now.path);
		} else out.deleted.push(from);
	}

	out.changed.push(...made.keys());
	for (const [path, e] of after.files) {
		const was = before.files.get(path);
		if (was && !sameStat(was, e) && !own(path, e)) out.changed.push(path);
	}
	return out;
}

/** How long until the next look, after one that took `ms`: at most a twentieth of the time is spent looking. */
export const nextLookIn = (ms: number): number => Math.min(30_000, Math.max(1_000, ms * 20));
