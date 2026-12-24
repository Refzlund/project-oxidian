import { fromBase64, SyncError, type FileMeta } from '@oxidian/protocol';
import { syncBlob } from './blob-sync';
import { freePath, type Ctx } from './context';
import { syncNoteRemote } from './note-sync';
import type { TreeRecord } from './tree';

/**
 * @description Another program put a file that was elsewhere over this one. That is no edit of it, as those who have this one may be kept
 *   from that one: the server says so (`MayBe.over`). This person's own file goes then, as it was replaced, and what is there goes up as a
 *   new one. Somebody else's stays as it is, and what is there goes to a name beside it; so does one that was written to elsewhere since.
 * → KEY: before what is there is compared or merged with anything: also with what others wrote in the file meanwhile.
 * @param is - what is at its path now, which isn't what the record says
 * @returns false: it's an edit like any other. True: all is done, and what is there is looked at anew
 */
export async function putOver(ctx: Ctx, rec: TreeRecord, is: { hash: string; size: number }): Promise<boolean> {
	const over = await ctx.mayBe.over(rec, is);
	if (over === 'edit') return false;
	const { path, fileId } = rec;
	const theirs = await ctx.api.file(fileId);
	const stays = !theirs.deleted && (over === 'beside' || (await isNewer(ctx, rec, theirs)));

	if (!stays && !theirs.deleted) {
		const [gone] = await ctx.api.commit([{ op: 'delete', fileId, base: theirs.version }]);
		if (!gone.ok && gone.code !== 'not-found') throw new SyncError(gone.code);
		ctx.events.emit('replaced', { path });
	}
	const free = stays ? await freePath(ctx, path) : null;
	if (free) await ctx.fs.rename(path, free);

	await ctx.tree.delete(path);
	if (rec.kind === 'note') await ctx.notes.drop(fileId);
	await ctx.store.delete(`${rec.kind === 'note' ? 'text' : 'base'}:${fileId}`);
	if (free) {
		await (theirs.kind === 'note' ? syncNoteRemote(ctx, theirs) : syncBlob(ctx, path, theirs));
		ctx.events.emit('conflict', { path, copy: free });
	}
	ctx.again(free ?? path);
	return true;
}

/** Whether a file at the server holds something else than this device last had of it. */
async function isNewer(ctx: Ctx, rec: TreeRecord, theirs: FileMeta): Promise<boolean> {
	if (rec.kind !== 'note') return theirs.hash !== (rec.placeholder?.hash || rec.hash);
	// (One that is too large to be sent whole isn't among them.)
	const [note] = (await ctx.api.noteTexts([rec.fileId])).notes;
	return !note || new TextDecoder('utf-8', { ignoreBOM: true }).decode(fromBase64(note.utf8)) !== (await ctx.store.get<string>(`text:${rec.fileId}`));
}
