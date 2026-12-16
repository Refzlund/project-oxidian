/*
	──────────────────────────────
	   The setup program's file list
	──────────────────────────────
	The Windows setup program can download a vault before Obsidian first opens, and lists every file it wrote in
	`SETUP_SEED_FILE` (format and rules there). On the first start of that pairing the engine imports the list as
	records of files already synced, so the replay of the server's log that follows treats them as its own:
	unchanged ones are left alone (a blob isn't even hashed again), ones changed elsewhere meanwhile are updated in place, moved
	ones moved, deleted ones deleted. Without the list each would be a stranger at a synced path: a note changed
	elsewhere became a conflict copy, a deleted file came back as a new upload, a moved one was uploaded twice.

	→ KEY: only into an EMPTY store (position 0, never imported before) of the very pairing the list names, and
	  only lines the disk still proves. Anything else is ignored: the replay then does what it does without setup.
	→ KEY: a file id or a path (in any letter case) named by more than one line is ignored altogether: which line is
	  right can't be told without the server. A wrong record makes a conflict copy; no record leaves the path to the
	  replay, as without setup.
	→ KEY: it runs before the join choices are applied, so a file the engine's own rule says this device skips is
	  removed by that rule (never copied), whatever the setup program decided.
	→ GOTCHA: a seeded note has a record and its agreed text, but no Yjs state: `NoteDocs.hasState` is false until
	  its first sync, and every path that would otherwise read it as an empty document checks that first.
*/
import { parseSetupSeed, SETUP_SEED_FILE, type SetupSeedLine } from '@oxidian/protocol';
import { keepBase } from './blob-sync';
import { textHash, willSync, type Ctx } from './context';
import type { DeviceInfo, Stat } from './ports';

/** Store key: the list was imported into this store (it is never imported twice). */
export const SETUP_SEED_DONE = 'setup-seed-done';

/**
 * @description Imports `SETUP_SEED_FILE` into a fresh store as synced records (see the file's banner), then marks
 *   the store and deletes the list. Does nothing, and leaves the file, when the store was imported into before or
 *   the list was made for another pairing (or can't be read). Call it only while the store's log position is 0.
 * @param device - this engine's pairing: the list's header must name the same server, vault and device
 * @returns how many files it recorded
 * @throws what reading the list or writing the store throws (the engine's start fails, and tries again next time);
 *   a listed file the disk can't be asked about is reported instead (`error` event) and proves nothing
 */
export async function importSetupSeed(ctx: Ctx, device: DeviceInfo): Promise<number> {
	if (await ctx.store.get<boolean>(SETUP_SEED_DONE)) return 0;
	if (!(await ctx.fs.stat(SETUP_SEED_FILE))) return 0;
	const seed = parseSetupSeed(await ctx.fs.readText(SETUP_SEED_FILE));
	if (!seed || !samePairing(seed.header, device)) return 0;

	const repeated = repeatedIn(seed.lines);
	let recorded = 0;
	for (const line of seed.lines) {
		if (repeated.has(line.fileId) || repeated.has(pathKey(line.path))) continue;
		// A record already here (taken from a shared store) is never replaced.
		const known = ctx.tree.get(line.path) ?? ctx.tree.byFile(line.fileId);
		if (known || !willSync(ctx, line.path)) continue;
		if (await recordIfProven(ctx, line)) recorded++;
	}
	await ctx.store.set(SETUP_SEED_DONE, true);
	try {
		await ctx.fs.remove(SETUP_SEED_FILE, false);
	} catch (e) {
		// REPORT: the records are in and the store is marked, so this store never imports the list again; the file
		// left behind (locked by another program, say) stays in `.oxidian/`, which never syncs.
		ctx.events.emit('error', { message: `Couldn't delete the setup program's file list: ${e instanceof Error ? e.message : String(e)}`, path: SETUP_SEED_FILE });
	}
	return recorded;
}

/** A path as a case-insensitive vault (Windows, macOS) tells paths apart. */
const pathKey = (path: string) => `path:${path.toLowerCase()}`;

/** @description The file ids and the paths (`pathKey`) more than one line names. */
function repeatedIn(lines: readonly SetupSeedLine[]): Set<string> {
	const seen = new Set<string>();
	const repeated = new Set<string>();
	for (const key of lines.flatMap((l) => [l.fileId, pathKey(l.path)])) {
		if (seen.has(key)) repeated.add(key);
		seen.add(key);
	}
	return repeated;
}

/** @description Whether the list's header names this pairing (servers compared without a trailing `/`). */
function samePairing(header: { server: string; vault: string; deviceId: string }, device: DeviceInfo): boolean {
	const origin = (s: string) => s.replace(/\/+$/, '');
	return origin(header.server) === origin(device.server) && header.vault === device.vault && header.deviceId === device.deviceId;
}

/**
 * @description Records one line as synced when the disk proves it, exactly as a sync would have left it: a blob by
 *   its size and modified time (then its text base, as after a download); a note by its text's hash (then its
 *   agreed text, as `agree` keeps it).
 * @returns whether it was recorded
 */
async function recordIfProven(ctx: Ctx, line: SetupSeedLine): Promise<boolean> {
	const disk = await diskOf(ctx, line);
	if (!disk) return false;
	const { stat } = disk;
	const { fileId, path, version, hash } = line;
	if (line.kind === 'blob') {
		if (stat.size !== line.size || stat.mtime !== line.mtime) return false;
		await ctx.tree.set({ path, fileId, kind: 'blob', version, hash, size: stat.size, mtime: stat.mtime });
		await keepBase(ctx, path, fileId);
		return true;
	}
	const text = disk.text ?? '';
	if ((await textHash(text)) !== hash) return false;
	await ctx.store.set(`text:${fileId}`, text);
	await ctx.tree.set({ path, fileId, kind: 'note', version, hash, size: stat.size, mtime: stat.mtime });
	return true;
}

/**
 * @description What the disk holds at a line's path: its stat, and for a note its text. Null when there's no file,
 *   or when the disk can't be asked (a path the vault refuses): that is reported, and the line proves nothing, so
 *   one bad line can't stop every start.
 */
async function diskOf(ctx: Ctx, line: SetupSeedLine): Promise<{ stat: Stat; text?: string } | null> {
	try {
		const stat = await ctx.fs.stat(line.path);
		if (!stat) return null;
		return line.kind === 'note' ? { stat, text: await ctx.fs.readText(line.path) } : { stat };
	} catch (e) {
		// RECOVER: reported, and the path is left to the replay, as without setup.
		ctx.events.emit('error', { message: `Setup's file list: ${e instanceof Error ? e.message : String(e)}`, path: line.path });
		return null;
	}
}
