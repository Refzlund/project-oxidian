/*
	──────────────────────────────
	   A file and its stand-in
	──────────────────────────────
	A file kept on demand is swapped on the disk for its stand-in (a note's properties, or an empty file), and back when
	it's opened. Obsidian can end between any two steps of that, and a file found missing or empty at the next start reads
	as one a person deleted or emptied: it was, for everyone. The same goes for a note sync writes any change into: its
	file is emptied first, then filled.

	→ KEY: so the file's record says what is being put there before the disk is touched (`TreeRecord.swap`), and what
	  such a record is found with is sync's own doing. Without it, a missing or empty file is a person's.
	→ KEY: settled before anything else looks at the path: at the start before the log is read, and at each later look
	  while a failure (a locked file) keeps it from being settled.
*/

import { contentHash } from '@oxidian/content';
import { isEditOf, isProgramsText, keepBase, tellApart } from './blob-sync';
import { conflictPath, textHash, type Ctx } from './context';
import { sameStat } from './landing';
import type { Stat } from './ports';
import type { TreeRecord } from './tree';

/** What is being put in a file's place. */
export interface Swap {
	/** What the file's record says once it's there. */
	to: Pick<TreeRecord, 'version' | 'hash' | 'size' | 'placeholder'>;
	/** A note: the text it holds then. */
	text: string;
	/**
	 * A note whose file held something still to be read in, which `text` holds too: the hash of what it held. The record
	 * then stays as it is, so the next look reads it in.
	 */
	from?: string;
	/** The whole file takes a stand-in's place that was written into: where that goes in `.oxidian/unsaved/`. It's told of right after. */
	apart?: string[];
}

/** The file a stand-in stands for: the server's version of it. */
export type StandsFor = NonNullable<TreeRecord['placeholder']>;

const nothing = async function* (): AsyncIterable<Uint8Array> {};

/**
 * @description What a stand-in's record says.
 * @param head - a note's frontmatter; any other file's stand-in is empty
 */
export async function standInOf(kind: TreeRecord['kind'], head: string, server: StandsFor): Promise<Swap> {
	const hash = kind === 'note' ? await textHash(head) : await contentHash([]);
	const placeholder = kind === 'note' ? server : { since: server.hash, ...server };
	return { to: { version: 0, hash, size: 0, placeholder }, text: kind === 'note' ? head : '' };
}

/**
 * @description Puts an empty stand-in at `path`.
 * @param over - the file it replaces, as last looked at (null: none is there)
 * @returns false when that has changed since, and nothing was written
 */
export async function putEmpty(ctx: Pick<Ctx, 'fs'>, path: string, over: Stat | null): Promise<boolean> {
	return (await ctx.fs.write(path, nothing(), async () => (sameStat(await ctx.fs.stat(path), over) ? { path, over } : null))) !== null;
}

/**
 * @description Writes `text` to a known note's file if it still holds `expected` (as `VaultFs.replaceText`), its record
 *   marked first. The caller records what is then agreed, which takes the mark off.
 * @param version - the note's version that has `text`
 * @returns false when the file held something else: nothing was written, and the record is as it was
 */
export async function replaceNote(ctx: Ctx, rec: TreeRecord, version: number, expected: string | null, text: string): Promise<boolean> {
	const { path } = rec;
	// The mark says that the note's document has `text`: the document first. Else what an editor had just typed could be
	// recorded as agreed at the next start, with no document that has it, and go at the next change from elsewhere.
	await ctx.notes.saved(rec.fileId);
	const from = expected === null ? rec.hash : await textHash(expected);
	const swap: Swap = { to: { version, hash: await textHash(text), size: 0 }, text, ...(from === rec.hash ? {} : { from }) };
	await ctx.tree.set({ ...rec, swap }, true);
	try {
		const written = await ctx.fs.replaceText(path, expected, text);
		if (!written) await ctx.tree.set(rec);
		else if (expected !== null) ctx.justWritten.wrote(rec.fileId, expected, text);
		return written;
	} catch (e) {
		await afterFailing(ctx, path);
		throw e;
	}
}

/**
 * @description After a failed write: puts right what it left at `path`, if that can be done now. The failure itself is the
 *   caller's to report.
 */
export async function afterFailing(ctx: Ctx, path: string): Promise<void> {
	const rec = ctx.tree.get(path);
	// RECOVER: the disk still refuses. The mark stays, and each pass tries again (and says so).
	if (rec?.swap) await settleSwap(ctx, rec).catch(() => undefined);
}

/**
 * @description Records what was put in a file's place, now that it's there. For a stand-in, what this device kept of the
 *   whole note or file goes first: with the last text it had as the base, words written into the stand-in would later be
 *   merged as the removal of all the rest.
 * @param rec - its record as it was (any mark on it goes)
 */
export async function swapped(ctx: Ctx, { path, fileId, kind, placeholder }: Pick<TreeRecord, 'path' | 'fileId' | 'kind' | 'placeholder'>, { to, text }: Swap): Promise<void> {
	if (to.placeholder && !placeholder) {
		await ctx.notes.drop(fileId, 'hidden');
		await ctx.store.delete(`base:${fileId}`);
	}
	// A note's agreed text is its placeholder: an edit made to it merges against this when the note comes down.
	if (kind === 'note') await ctx.store.set(`text:${fileId}`, text);
	ctx.savedOpen.delete(fileId);
	const now = await ctx.fs.stat(path);
	await ctx.tree.set({ path, fileId, kind, ...to, size: now?.size ?? 0, mtime: now?.mtime ?? 0 });
}

/** Whether the file of `rec` holds an edit of the text that was last agreed on. */
async function isEdited(ctx: Ctx, { fileId, path }: TreeRecord): Promise<boolean> {
	const whole = await ctx.store.get<string>(`base:${fileId}`);
	return whole !== undefined && isEditOf(whole, await ctx.fs.readText(path));
}

/**
 * @description Ends a swap that was cut short, from what the disk holds: nothing done yet, and the file is as its record
 *   says; or missing, empty or cut off, and what was to be there is put there. A record without a mark is left alone.
 * → NOTE: whatever else is there, a person or another program put there since. In a picture that is a new version of it,
 *   and the next look sends it. In a log or another plain text on its way to be a stand-in, the next look keeps it apart and
 *   brings the whole one. A note's text can't be told to be a change of the whole one or of its stand-in (taken for the
 *   wrong one, the rest of the note would read as removed), so it's kept as a conflict copy.
 * @throws when the disk refuses: the mark stays, and nothing of this file may be synced until it's settled
 */
export async function settleSwap(ctx: Ctx, rec: TreeRecord): Promise<void> {
	const { swap, ...before } = rec;
	if (!swap) return;
	const { path } = rec;
	// → KEY: an agent's machine puts a file there in one step, and has no stand-ins. So what is there is the old text or the new
	//   one, or somebody's change of either, which the ordinary look merges: kept as a copy, it would be a new file, open to
	//   everyone though this one is closed, or back though this one was deleted. One that is missing was moved or deleted there:
	//   put back, it would hide that.
	if (ctx.api.forAgent) return ctx.tree.set(before);
	// Obsidian ended before it was told.
	for (const copy of swap.apart ?? []) if (!ctx.apartTold.has(copy) && (await ctx.fs.stat(copy))) tellApart(ctx, path, copy);
	const stat = await ctx.fs.stat(path);
	if (rec.kind !== 'note') {
		// → GOTCHA: read, not only looked at. A file another program has open, removed the old way on Windows, stays listed
		//   until that program lets go, then vanishes: with its mark gone, as one deleted here. It can't be read meanwhile.
		const disk = stat && (await ctx.transfers.hashFile(path));
		if (disk && disk.size > 0) {
			// What was written into a text on its way to be a stand-in is taken for written into that (see `standsForText`), unless it's an edit
			// of the whole one. (Its record says it's empty, so the next look sees to it. The whole text goes first: see `swapped`.)
			if (swap.to.placeholder && disk.hash !== rec.hash && isProgramsText(ctx, path) && !(await isEdited(ctx, rec))) {
				await ctx.store.delete(`base:${rec.fileId}`);
				return ctx.tree.set({ ...before, ...swap.to });
			}
			// The whole file in its stand-in's place already, or what a person put there.
			if (swap.to.placeholder || disk.hash !== swap.to.hash) return ctx.tree.set(before);
			await swapped(ctx, before, swap);
			return keepBase(ctx, path, rec.fileId);
		}
		// (Made there in this very moment: the mark stays, for the next look.)
		if (!disk && !(await putEmpty(ctx, path, null))) return ctx.again(path);
		// Neither way is the whole file here: its stand-in stands for it, and opening that fetches it.
		return swapped(ctx, before, await standInOf(rec.kind, '', swap.to.placeholder ?? rec.placeholder!));
	}

	const disk = stat ? await ctx.fs.readText(path) : null;
	if (disk !== null && (await textHash(disk)) === (swap.from ?? rec.hash)) return ctx.tree.set(before);
	if (disk !== null && !swap.text.startsWith(disk)) {
		const copy = await conflictPath(ctx, path);
		await ctx.fs.writeText(copy, disk);
		ctx.events.emit('conflict', { path, copy });
		ctx.again(copy);
	}
	if (disk !== swap.text && !(await ctx.fs.replaceText(path, disk, swap.text))) return ctx.again(path);
	if (swap.from === undefined) return swapped(ctx, before, swap);
	// (A time no file has: looked at by its text.)
	await ctx.tree.set({ ...before, mtime: -1 });
}
