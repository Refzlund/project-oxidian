/*
	──────────────────────────────
	   A file and its stand-in
	──────────────────────────────
	A file kept on demand is swapped on the disk for its stand-in (a note's properties, or an empty file). Obsidian can
	end between any two steps of that, and a file found missing or empty at the next start reads as one a person deleted
	or emptied: it was, for everyone.

	→ KEY: so the file's record says what is being put there before the disk is touched (`TreeRecord.swap`), and what
	  such a record is found with is sync's own doing. Without it, a missing or empty file is a person's.
	→ KEY: settled before anything else looks at the path: at the start before the log is read, and at each later look
	  while a failure (a locked file) keeps it from being settled.
*/

import { contentHash } from '@oxidian/content';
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
	return { to: { version: 0, hash, size: 0, placeholder: server }, text: kind === 'note' ? head : '' };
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
	const now = await ctx.fs.stat(path);
	await ctx.tree.set({ path, fileId, kind, ...to, size: now?.size ?? 0, mtime: now?.mtime ?? 0 });
}

/**
 * @description Ends a swap that was cut short, from what the disk holds: nothing done yet, and the file is as its record
 *   says; or missing, empty or cut off, and what was to be there is put there. A record without a mark is left alone.
 * → NOTE: whatever else is there, a person or another program put there since. In a picture that is a new version of it,
 *   and the next look sends it. A note's text can't be told to be a change of the whole one or of its stand-in (taken
 *   for the wrong one, the rest of the note would read as removed), so it's kept as a conflict copy.
 * @throws when the disk refuses: the mark stays, and nothing of this file may be synced until it's settled
 */
export async function settleSwap(ctx: Ctx, rec: TreeRecord): Promise<void> {
	const { swap, ...before } = rec;
	if (!swap) return;
	const { path } = rec;
	const stat = await ctx.fs.stat(path);
	if (rec.kind !== 'note') {
		// → GOTCHA: read, not only looked at. A file another program has open, removed the old way on Windows, stays listed
		//   until that program lets go, then vanishes: with its mark gone, as one deleted here. It can't be read meanwhile.
		const disk = stat && (await ctx.transfers.hashFile(path));
		if (disk && disk.size > 0) return ctx.tree.set(before);
		// (Made there in this very moment: the mark stays, for the next look.)
		if (!disk && !(await putEmpty(ctx, path, null))) return ctx.again(path);
		return swapped(ctx, before, swap);
	}

	const disk = stat ? await ctx.fs.readText(path) : null;
	if (disk !== null && (await textHash(disk)) === rec.hash) return ctx.tree.set(before);
	if (disk !== null && !swap.text.startsWith(disk)) {
		const copy = await conflictPath(ctx, path);
		await ctx.fs.writeText(copy, disk);
		ctx.events.emit('conflict', { path, copy });
		ctx.again(copy);
	}
	if (disk !== swap.text && !(await ctx.fs.replaceText(path, disk, swap.text))) return ctx.again(path);
	await swapped(ctx, before, swap);
}
