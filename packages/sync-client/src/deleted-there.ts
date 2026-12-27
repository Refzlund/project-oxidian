import { adminOnly, scopeOf } from '@oxidian/paths';
import { classify, putAside, textHash, type Ctx } from './context';
import { DELETED_THERE } from './live-notes';
import { writeNote } from './note-sync';
import { putOver } from './put-over';
import type { TreeRecord } from './tree';

/*
	──────────────────────────────
	  Deleted elsewhere, written in here
	──────────────────────────────
	A person's device hears that a file was deleted that something was written in here, which the vault never got. Those words win over the
	delete: the file stays, and goes up as a new one.

	→ KEY: it says which one it was (`CommitOp.was`), as the server alone knows whom that was closed to. So it goes up only where the server
	  knows that word, asked right before it's sent (`mayComeBack`): it holds for what is sent days later, too, and for a copy of it.
	→ KEY: one that has another name here, which the vault hadn't heard of, is that file under the new name too (`renamedAndGone`).
	→ NOTE: on an agent's machine nothing comes back (`syncNoteRemote`, `syncBlob`).
*/

/**
 * @description A note was deleted elsewhere. Where the vault had everything that was written in it here, its file goes too. Else it stays, to
 *   come back as a new one.
 * @throws SyncError when the server can't be asked now: nothing is decided then, and it's done again at the next pass
 */
export async function noteDeletedThere(ctx: Ctx, was: TreeRecord): Promise<void> {
	const { path, fileId } = was;
	const wasOpen = ctx.held.has(fileId);
	if (await ctx.fs.stat(path)) await intoFile(ctx, was);
	const rec = ctx.tree.byFile(fileId);
	const now = rec && (await changed(ctx, rec));
	// Another file was put over it meanwhile: that is what is there now, and goes up as any new one.
	if (!rec || (now && (await putOver(ctx, rec, now)))) return ctx.madeEmpty.forget(path);
	ctx.inQuestion.delete(fileId);

	const stays = !!now || (await saysMore(ctx, rec));
	if (!stays) {
		// (Before its record goes: locked, it's tried again. Without one it would be a new file.)
		await ctx.fs.remove(path, true);
		ctx.madeEmpty.forget(path);
	}
	const comesBack = stays && (await ctx.api.takesBack());
	if (stays) await ctx.madeEmpty.stays(path, fileId);
	await ctx.tree.delete(path);
	await ctx.notes.drop(fileId);
	await ctx.store.delete(`text:${fileId}`);
	if (stays) ctx.again(path);
	if (comesBack) ctx.events.emit('stays', { path });
	if (!stays && wasOpen) ctx.events.emit('file-removed', { path, reason: 'deleted' });
}

/**
 * Whether a note whose file is as its record says has words that the vault never got.
 * → KEY: the file alone doesn't say it. An edit that was read in is in the record too, sent or not.
 */
async function saysMore(ctx: Ctx, rec: TreeRecord): Promise<boolean> {
	if (!(await ctx.fs.stat(rec.path))) return false;
	// (Looked at once more after the answer: it may have been saved again while the server was asked.)
	return !(await ctx.notes.hadAll(rec.fileId)) || !!(await changed(ctx, rec));
}

/** What a note's file holds, where that isn't what its record says. */
async function changed(ctx: Ctx, { path, hash }: TreeRecord): Promise<{ hash: string; size: number } | null> {
	if (!(await ctx.fs.stat(path))) return null;
	const text = await ctx.fs.readText(path);
	const now = { hash: await textHash(text), size: text.length };
	return now.hash === hash ? null : now;
}

/** Has a note's file hold all that was written in it here, and its record say so: as when its editors close, or as a look at it would. */
async function intoFile(ctx: Ctx, rec: TreeRecord): Promise<void> {
	const { path, fileId } = rec;
	ctx.notes.letGo(fileId, DELETED_THERE);
	if (ctx.held.has(fileId)) {
		// Still held by a pane that is only just opening it (`SyncEngine.openNote`): the document is ahead of the file, or that is another one.
		const [disk, text] = [await ctx.fs.readText(path), await ctx.notes.text(fileId)];
		if (disk !== text && !ctx.inQuestion.has(fileId)) await ctx.fs.replaceText(path, disk, text);
		return;
	}
	if (!ctx.letGo.has(fileId) && !(await isBehind(ctx, rec))) return;
	// → KEY: before that. Where the file and the document clash, one of them goes to a copy, and that is as closed as this one (`conflictPath`).
	await ctx.madeEmpty.stays(path, fileId);
	await writeNote(ctx, fileId);
}

/**
 * Whether a note that no editor has holds something that its record doesn't say.
 * → GOTCHA: one that was open as Obsidian ended does, though everybody has it: what its editor saved is read in only as it closes. The words
 *   typed last may be in its document alone.
 */
async function isBehind(ctx: Ctx, rec: TreeRecord): Promise<boolean> {
	if (!(await ctx.notes.hasState(rec.fileId))) return false;
	return !!(await changed(ctx, rec)) || (ctx.notes.isUnanswered(rec.fileId) && (await textHash(await ctx.notes.text(rec.fileId))) !== rec.hash);
}

/**
 * @description A file was given another name here, and the vault doesn't take that, as it's deleted there, or closed to this person. What is
 *   under the new name is that file still: marked so, it comes back as the deleted one it was, or goes beside the vault (`mayComeBack`).
 * → KEY: only marked, and before its record goes. Whatever comes in between, the file being locked or Obsidian ending, it's no new file.
 * @param rec - as it was known, by its old name
 * @param at - where it is now
 * @throws SyncError when the server can't be asked now: the move is sent again then
 */
export async function renamedAndGone(ctx: Ctx, rec: TreeRecord, at: string, isClosed: boolean): Promise<void> {
	if (!isContent(ctx, at) || !(await ctx.fs.stat(at))) return;
	// (The move may be sent more than once before the log is read. It's told once.)
	const comesBack = rec.kind === 'note' && !isClosed && !ctx.madeEmpty.isBack(at) && (await ctx.api.takesBack());
	await (isClosed ? ctx.madeEmpty.closed(at) : ctx.madeEmpty.stays(at, rec.fileId));
	if (rec.kind !== 'note') return;
	const isHeld = ctx.held.has(rec.fileId);
	if (isHeld || (isClosed && ctx.notTaken(rec.fileId))) {
		// What was typed last in its tab is in the document alone, and that goes with the record. (With no tab, what another program saved since
		// is in the file alone.)
		const [disk, text] = [await ctx.fs.readText(at), await ctx.notes.text(rec.fileId)];
		const isBehind = isHeld ? !ctx.inQuestion.has(rec.fileId) : (await textHash(disk)) === rec.hash;
		const isIn = disk === text || (isBehind && (await ctx.fs.replaceText(at, disk, text)));
		if (isClosed && isIn) ctx.notes.giveUp(rec.fileId);
	}
	ctx.notes.letGo(rec.fileId, isClosed ? 'hidden' : DELETED_THERE);
	if (comesBack) ctx.events.emit('stays', { path: at });
}

/** Whether a file is the vault's content, which may be closed to somebody: no settings, nor what plugins run from. */
export function isContent(ctx: Ctx, path: string): boolean {
	const kind = classify(ctx, path);
	return scopeOf(kind) === 'vault' && !adminOnly(kind);
}

/**
 * @description Whether the file at `path` may go up now: any may that isn't one that was deleted elsewhere (`MadeEmpty.stays`), and such a
 *   one where the server keeps it closed to whoever was kept from that. Else it goes to `.oxidian/unsaved/`, and the person is told. So does
 *   one that was closed to them (`MadeEmpty.closed`).
 * @throws SyncError when the server can't be asked now
 */
export async function mayComeBack(ctx: Ctx, path: string): Promise<boolean> {
	const isClosed = ctx.madeEmpty.isClosed(path);
	if (!ctx.madeEmpty.isBack(path) || (!isClosed && (await ctx.api.takesBack()))) return true;
	const seen = await ctx.fs.stat(path);
	if (seen) await putAside(ctx, path, (await ctx.transfers.hashFile(path)).hash, seen, isClosed ? { closed: true } : { deleted: true });
	ctx.madeEmpty.forget(path);
	return false;
}
