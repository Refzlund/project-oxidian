import { fromBase64, SyncError, type FileMeta } from '@oxidian/protocol';
import { syncBlob } from './blob-sync';
import { freePath, textHash, type Ctx } from './context';
import { syncNoteRemote } from './note-sync';
import type { TreeRecord } from './tree';

/**
 * @description Another program put a file that was elsewhere over this one. That is no edit of it, as those who have this one may be kept
 *   from that one: the server says so (`MayBe.over`). This person's own file goes then, as it was replaced, and what is there goes up as a
 *   new one. Somebody else's stays as it is, and what is there goes to a name beside it; so does one that was written to elsewhere since.
 * → KEY: before what is there is compared or merged with anything: also with what others wrote in the file meanwhile.
 * → KEY: of a note that was open live, what was put there counts, not what the file holds by now: she may have written in it since
 *   (`Ctx.inQuestion`).
 * @param now - what is at its path now, which isn't what the record says
 * @param had - what the file of a note held before, where this device knows it better than by its record: it was open live
 * @returns false: it's an edit like any other. True: all is done, and what is there is looked at anew
 */
export async function putOver(ctx: Ctx, rec: TreeRecord, now: { hash: string; size: number; text?: string }, had?: string): Promise<boolean> {
	const { path, fileId } = rec;
	const asked = ctx.inQuestion.get(fileId);
	const is = asked ? { hash: await textHash(asked.text), size: asked.text.length, text: asked.text } : now;
	const those = await ctx.mayBe.elsewhere(rec, is, true);
	const theirs = those.length ? await ctx.api.file(fileId) : null;
	// (Deleted by somebody meanwhile, there is nothing any more that this could be an edit of.)
	const over = theirs?.deleted ? 'replace' : await ctx.mayBe.over(rec, is);
	if (!theirs || over === 'edit') {
		ctx.inQuestion.delete(fileId);
		return false;
	}
	const stays = !theirs.deleted && (over === 'beside' || (await isNewer(ctx, rec, theirs, asked?.had ?? had)));

	if (!stays && !theirs.deleted) {
		const [gone] = await ctx.api.commit([{ op: 'delete', fileId, base: theirs.version }]);
		if (!gone.ok && gone.code !== 'not-found') throw new SyncError(gone.code);
		ctx.events.emit('replaced', { path });
	}
	// (A program may write a copy over it at each save. One is beside it then, and what is in this one is there where it was copied from.)
	const isThereToo = stays && !asked && ctx.putBeside.has(fileId) && (await ctx.mayBe.holdsJust(those, path));
	const free = stays && !isThereToo ? await freePath(ctx, path) : null;
	if (free) await ctx.fs.rename(path, free);
	if (free) ctx.putBeside.add(fileId);

	await ctx.tree.delete(path);
	if (isThereToo) await ctx.fs.remove(path, false);
	if (rec.kind === 'note') await ctx.notes.drop(fileId);
	await ctx.store.delete(`${rec.kind === 'note' ? 'text' : 'base'}:${fileId}`);
	ctx.inQuestion.delete(fileId);
	if (stays) await (theirs.kind === 'note' ? syncNoteRemote(ctx, theirs) : syncBlob(ctx, path, theirs));
	if (free) ctx.events.emit('conflict', { path, copy: free });
	if (isThereToo) return true;
	if (asked && now.hash !== is.hash) ctx.asPut.set(free ?? path, asked.text);
	ctx.again(free ?? path);
	return true;
}

/** Whether a file at the server holds something else than this device last had of it. */
async function isNewer(ctx: Ctx, rec: TreeRecord, theirs: FileMeta, had?: string): Promise<boolean> {
	if (rec.kind !== 'note') return theirs.hash !== (rec.placeholder?.hash || rec.hash);
	// (What was typed last in an open note may not be at the server yet.)
	if (had !== undefined && (await ctx.notes.text(rec.fileId)) !== had) return true;
	// (One that is too large to be sent whole isn't among them.)
	const [note] = (await ctx.api.noteTexts([rec.fileId])).notes;
	return !note || new TextDecoder('utf-8', { ignoreBOM: true }).decode(fromBase64(note.utf8)) !== (had ?? (await ctx.store.get<string>(`text:${rec.fileId}`)));
}
