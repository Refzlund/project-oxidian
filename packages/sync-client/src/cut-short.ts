import type { Ctx } from './context';
import { sameStat } from './landing';
import type { Entry, Stat } from './ports';

/*
	──────────────────────────────
	    Writes that were cut short
	──────────────────────────────
	A file is written beside the one it replaces (`PART`), and on a disk that won't swap the two in one step the old one
	is kept beside it meanwhile (`OLD`). The app closed in between, or a disk that refused the last step, leaves one of
	them there, and at worst nothing in the file's own place.

	→ KEY: such a file is missing, but nobody deleted it. Read as the person's delete, it would go from every device.
*/

/** What a file being written is called until it is whole: its own path with this after it. */
export const PART = '.oxidian-part';
/** What the old file is called while the new one takes its place. */
export const OLD = '.oxidian-old';

/** @description Whether `path` is a file of a write in progress, or of one that was cut short. Such files never sync. */
export const ofAWrite = (path: string): boolean => path.endsWith(PART) || path.endsWith(OLD);

/**
 * @description Puts the old file back at `path`, where nothing is, when a write that was cut short left it beside it: the
 *   new version is still beside it too, or it is the file as this device last recorded it.
 * → GOTCHA: any other old one is left over from a write that was finished and couldn't clear it. The file that isn't
 *   there is then the new one, and somebody deleted it: brought back, the old content would go to every device over it.
 * @returns whether it did
 */
export async function putOldBack(ctx: Pick<Ctx, 'fs' | 'tree'>, path: string): Promise<boolean> {
	const old = await ctx.fs.stat(path + OLD);
	if (!old || !(await waitsBeside(ctx, path, old))) return false;
	await ctx.fs.rename(path + OLD, path);
	return true;
}

/**
 * @description Whether the file missing at `path` lies beside its place, where a write that was cut short left it: nobody took it away.
 * @param old - what lies there under `OLD`, when that was looked at already
 */
export async function waitsBeside(ctx: Pick<Ctx, 'fs' | 'tree'>, path: string, old?: Stat | null): Promise<boolean> {
	old ??= await ctx.fs.stat(path + OLD);
	return (!!old && sameStat(old, ctx.tree.get(path) ?? null)) || lostToAWrite(ctx, path);
}

/**
 * @description Whether the file missing at `path` went as a new version was put in its place: that version is still
 *   beside it. (Android's rename takes the old file first; see the plugin's `replaceFile`.)
 */
export const lostToAWrite = async (ctx: Pick<Ctx, 'fs'>, path: string): Promise<boolean> => (await ctx.fs.stat(path + PART)) !== null;

/**
 * @description Clears away what writes that were cut short left, and puts back an old file whose place is empty. A new
 *   version whose file is gone stays while that file is known here: it is what tells it from one the person deleted
 *   (`lostToAWrite`), and the file comes down again over it. So does an old one that isn't put back, and one whose file
 *   is there but empty: a save cut short empties a file, and the old one may then be all there is of it. (A placeholder
 *   is empty on purpose.) One that can't be cleared is reported, and tried again at the next listing.
 * → GOTCHA: only between the engine's own steps, never beside one: a write in progress looks the same.
 * @param entries - every file on the disk, as just listed
 * @returns the same without the files of writes, and with the old ones put back
 */
export async function mendWrites(ctx: Ctx, entries: Entry[]): Promise<Entry[]> {
	const left = entries.filter((e) => ofAWrite(e.path));
	if (!left.length) return entries;
	const files = entries.filter((e) => !ofAWrite(e.path));
	const there = new Set(files.map((e) => e.path));
	const empty = new Set(files.filter((e) => e.size === 0 && !ctx.tree.get(e.path)?.placeholder).map((e) => e.path));

	// The old ones first: a file one of them brings back needs its new version beside it no more.
	for (const { path, size } of [...left.filter((e) => e.path.endsWith(OLD)), ...left.filter((e) => e.path.endsWith(PART))]) {
		const isOld = path.endsWith(OLD);
		const file = path.slice(0, -(isOld ? OLD : PART).length);
		if (isOld && size > 0 && empty.has(file)) continue;
		try {
			if (isOld && !there.has(file) && (await putOldBack(ctx, file))) {
				const stat = await ctx.fs.stat(file);
				if (stat) files.push({ path: file, ...stat });
				there.add(file);
			} else if (there.has(file) || !ctx.tree.get(file)) await ctx.fs.remove(path, false);
		} catch (e) {
			ctx.events.emit('error', { message: `Couldn't clear what an interrupted write left: ${e instanceof Error ? e.message : String(e)}`, path });
		}
	}
	return files;
}
