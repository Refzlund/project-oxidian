import { joinTexts, layoutText, segmentKey, textOf, writeNoteText, Y } from '@oxidian/notes';
import { pdfOfNote } from '@oxidian/notes/pdf-notes';
import { LIMITS, SyncError, toBase64, utf8, type CommitOp, type CommitResult, type FileMeta } from '@oxidian/protocol';
import { syncBlob } from './blob-sync';
import { conflictPath, deleteRefused, freePath, isAsSeen, lookAgain, mayDelete, putAside, reportRefused, seenHere, sendDelete, textHash, whileEmpty, type Ctx } from './context';
import { mayComeBack, noteDeletedThere } from './deleted-there';
import type { Older } from './just-written';
import { sameStat } from './landing';
import type { Stat } from './ports';
import { putOver } from './put-over';
import { isHere, sending, sentText, unanswered } from './sent-before';
import { replaceNote } from './swap';
import { GIVES_WAY, unchanged, type TreeRecord } from './tree';

/**
 * Notes are Yjs documents. The disk is read into the document as a text diff, and the document is written back
 * to the disk when the server's changes arrive, except while an editor holds the note.
 */
/** What a note's document and its file last had in common. */
const agreed = async (ctx: Ctx, fileId: string) => ctx.savedOpen.get(fileId) ?? (await ctx.store.get<string>(`text:${fileId}`));

/**
 * How often a note is written to a file that was saved again since it was read. Each try takes milliseconds and has the
 * later save in it, so more than one or two means a program that never stops. Then the file is left as it was saved, and
 * recorded as holding something later (`agree`): what was merged so far comes back from the server as any change does,
 * and is written then.
 */
const WRITE_TRIES = 5;

/**
 * Records `text` as what the note's document and its file last agreed on.
 * @param onDisk - false when the file was saved again since: it holds something later, still to be read in
 */
async function agree(ctx: Ctx, path: string, fileId: string, version: number, text: string, onDisk = true): Promise<void> {
	const stat = onDisk ? await ctx.fs.stat(path) : null;
	// The edit just put into the document is listed as not sent (`EDITED_NOTES`) before it's agreed: a crash in
	// between must never leave an agreed edit the list doesn't name (a start over would read it as sent).
	await ctx.notes.saved(fileId);
	await ctx.store.set(`text:${fileId}`, text);
	ctx.savedOpen.delete(fileId);
	const isNew = !ctx.tree.get(path);
	await ctx.tree.set({ path, fileId, kind: 'note', version, hash: await textHash(text), size: stat?.size ?? 0, mtime: stat?.mtime ?? (onDisk ? 0 : -1) });
	await ctx.notes.written(fileId, text);
	if (isNew) await isHere(ctx, path);
	if (ctx.gone) await ctx.gone.came(path);
}

/** The text in a known note's file, once no program is just about to fill it (`whileEmpty`). */
async function textIn(ctx: Ctx, path: string, fileId: string): Promise<string> {
	const text = await ctx.fs.readText(path);
	if (text !== '' || !(await agreed(ctx, fileId))) return text;
	await whileEmpty(ctx, path);
	return (await ctx.fs.stat(path)) ? ctx.fs.readText(path) : text;
}

/**
 * @description What a note's file and its document last had in common, for a merge of what was read from the file.
 * → KEY: an opening reads a note in beside the queue (`openNote`), which may write that note meanwhile. Compared with what was agreed on after
 *   `disk` was read, all that came from others in between would read as taken out by her, and go for everyone, with no copy. So the file is read
 *   once more after that: what is agreed on later than this only has more in common, and merges.
 * @param disk - what was read from the file
 * @param before - what was agreed on before `disk` was read, at the last try: that merges as well, at worst with a conflict copy too many
 * @returns null: the file holds something else by now, or is gone from there (renamed, say). It's to be read again, with what it is compared with
 */
async function agreedWith(ctx: Ctx, path: string, fileId: string, disk: string, before?: string): Promise<string | null> {
	if (before !== undefined) return before;
	const last = (await agreed(ctx, fileId)) ?? '';
	const now = await ctx.fs.readText(path).catch(async (e: unknown) => {
		// (Gone, or gone as it was read. Any other failure is the caller's to tell.)
		if (await ctx.fs.stat(path)) throw e;
		return null;
	});
	return now === disk ? last : null;
}

/** Writes a note that has no record here yet, as `VaultFs.replaceText`. */
async function putFirst(ctx: Ctx, { path, fileId, version }: Pick<TreeRecord, 'path' | 'fileId' | 'version'>, expected: string | null, text: string): Promise<boolean> {
	if (ctx.gone) await ctx.gone.comes({ path, fileId, kind: 'note', version, hash: await textHash(text), size: 0 }, text);
	return ctx.fs.replaceText(path, expected, text);
}

/**
 * @description What a note's file held as it was last read in: the text it still has, if that is the recorded one, else the
 *   text the file and the document last had in common.
 */
export async function lastRead(ctx: Ctx, path: string): Promise<string> {
	const rec = ctx.tree.get(path);
	const disk = (await ctx.fs.stat(path)) ? await ctx.fs.readText(path) : null;
	if (disk !== null && (await textHash(disk)) === rec?.hash) return disk;
	return (rec && (await agreed(ctx, rec.fileId))) ?? '';
}

/**
 * @description Reads in what was saved into a note's file since `last`, while its first opening waited for the server. The
 *   note is held by then, so nothing else reads that in, and an editor bound to the document would take it out again.
 * → GOTCHA: merged against what was read before. Others' changes may be in the document by then, and aren't in the file (a
 *   held note's isn't written): against anything newer they would read as taken out.
 * → GOTCHA: a program may take the file away for a moment as it saves. What it saved may be in no document then, and once it's back nobody
 *   would read it in: a note that is open isn't looked at. So the note opens when its file is there again.
 * @param last - what was read in from the file before (`lastRead`)
 * → KEY: not another file that may have been put there: then the note isn't opened, and the file is looked at by itself (`putOver`).
 * @returns false when it isn't to be opened now: for that, or as its file isn't there
 * @throws as `syncNoteLocal` does, when it may make no conflict copy now
 */
export async function readSaved(ctx: Ctx, fileId: string, last: string): Promise<boolean> {
	for (;;) {
		const rec = ctx.tree.byFile(fileId);
		const stat = rec && (await ctx.fs.stat(rec.path));
		if (!rec || !stat) return false;
		const disk = await textIn(ctx, rec.path, fileId);
		if (disk === last) return true;
		if ((await ctx.mayBe.elsewhere(rec, { hash: await textHash(disk), size: disk.length, text: disk })).length) {
			ctx.inQuestion.set(fileId, { text: disk, had: last, putAt: stat.mtime });
			return false;
		}
		await ctx.mayBe.textReplaced(rec, disk, last);
		const saved = await savedBy(ctx, rec.path, fileId, disk, last);
		const texts = await ctx.notes.texts(fileId);
		await mergeIntoDoc(ctx, rec.path, rec, texts, saved, joinTexts(texts));
		last = disk;
	}
}

/**
 * The disk changed (or might have): bring the change into the note's document.
 * @param byContent - compare the text itself, not the modified time and size (a same-size edit in the same tick)
 */
export async function syncNoteLocal(ctx: Ctx, path: string, byContent = false): Promise<void> {
	const stat = await ctx.fs.stat(path);
	if (stat) return readIn(ctx, path, stat, byContent);
	ctx.asPut.forget(path);
	const rec = ctx.tree.get(path);
	// Moved in the vault, with the move still queued behind this: a delete now would make the move a new note,
	// without the note's id and history, nor any edit from elsewhere since. The move decides.
	if (rec && !ctx.movingFrom(path)) await deleteNote(ctx, path, rec);
}

/**
 * `sameAsSynced`, for a note: its file is as last agreed on, by its time, its size and its text, nothing keeps it from being written, and no edit of it still has
 * to go up. Then it's recorded again.
 */
export async function noteAsSynced(ctx: Ctx, path: string): Promise<boolean> {
	const rec = ctx.tree.get(path);
	if (rec?.kind !== 'note' || rec.placeholder || ctx.letGo.has(rec.fileId) || ctx.held.has(rec.fileId) || ctx.inQuestion.has(rec.fileId) || ctx.notes.unsent(rec.fileId)) return false;
	const stat = await ctx.fs.stat(path);
	if (!stat || !sameStat(stat, rec) || (await textHash(await ctx.fs.readText(path))) !== rec.hash) return false;
	// (Something may have come for it while it was read.)
	if (ctx.tree.get(path) !== rec || ctx.notes.unsent(rec.fileId)) return false;
	await ctx.tree.set({ ...rec, size: stat.size, mtime: stat.mtime });
	return true;
}

/**
 * Brings what a note's file holds, as `stat` says it is, into its document (`syncNoteLocal`). It was there a moment ago: missing as
 * any of these write it, she deleted it since.
 */
async function readIn(ctx: Ctx, path: string, stat: Stat, byContent = false, tries = WRITE_TRIES): Promise<void> {
	const rec = ctx.tree.get(path);
	if (!byContent && unchanged(rec, stat)) return void ctx.inQuestion.delete(rec!.fileId);
	if (rec && ctx.letGo.has(rec.fileId)) return writeNote(ctx, rec.fileId);
	if (await ctx.leaving.stillWaits(path, stat)) return;
	const before = rec && tries === 1 ? ((await agreed(ctx, rec.fileId)) ?? '') : undefined;
	const text = rec ? await textIn(ctx, path, rec.fileId) : await ctx.fs.readText(path);
	const hash = await textHash(text);
	if (!rec) {
		if (await ctx.leaving.mayGo(path, stat, hash)) await createNote(ctx, path, text);
		return;
	}
	if (hash === rec.hash) {
		// (What was there is back.)
		ctx.inQuestion.delete(rec.fileId);
		// → KEY: on an agent's machine a record with a time no file has says the document may be ahead (`keepHeld`, `agree`): with
		//   the edit that was in the way taken back, the file is only as last agreed on, not as the note is now.
		const behind = rec.mtime === GIVES_WAY || (ctx.api.forAgent && rec.mtime === -1);
		if (!behind || ctx.held.has(rec.fileId)) return ctx.tree.set({ ...rec, size: stat.size, mtime: stat.mtime });
		if ((await ctx.notes.hasState(rec.fileId)) || (await fetched(ctx, rec.fileId))) await writeNote(ctx, rec.fileId);
		return;
	}
	// An edit put into the document goes up by itself: held, it stays on the disk alone.
	if (!(await ctx.leaving.mayGo(path, stat, hash))) return;
	if (await putOver(ctx, rec, { hash, size: text.length, text })) return;
	await ctx.mayBe.textReplaced(rec, text);
	// A note with a record but no Yjs state here (imported from the setup program's list, or kept through a folder
	// reset) would read as an empty document, and the disk's edit merged into it would send the whole text again:
	// the server's state comes first. Offline, that throws, and the edit waits for the next look.
	if (!(await ctx.notes.hasState(rec.fileId))) await ctx.notes.sync(rec.fileId);
	const last = await agreedWith(ctx, path, rec.fileId, text, before);
	if (last === null) {
		const now = await ctx.fs.stat(path);
		// (Gone: what it held wasn't read in. The queue looks again as the file's own event comes, and an opening has
		// `readSaved` to see whether it's back. Opened meanwhile, it's as below.)
		return now && !ctx.held.has(rec.fileId) ? readIn(ctx, path, now, true, tries - 1) : undefined;
	}
	const saved = await savedBy(ctx, path, rec.fileId, text, last);
	const texts = await ctx.notes.texts(rec.fileId);
	// (Opened meanwhile, the file is the editor's: what was saved before that is read in by the opening, `readSaved`.)
	if (ctx.held.has(rec.fileId)) return;
	const current = joinTexts(texts);
	// Deleted here while it was read: that may be the text of another file, which has its name by now.
	if (ctx.tree.leftFile(rec.fileId)) return ctx.again(path);
	if (current === last && !saved.older) {
		writeNoteText(texts, path, text, 'disk');
		await agree(ctx, path, rec.fileId, rec.version, text);
		ctx.leaving.went(path);
		return;
	}
	// The document moved on too (the server's changes not yet written): merge both into it.
	const written = await mergeIntoDoc(ctx, path, rec, texts, saved, current);
	// (Only now: nothing may come between reading `current` and merging into it.)
	await ctx.gone?.others(path);
	if (!written) await writeNote(ctx, rec.fileId);
}

/** Brings a note's document down. False when it's gone, or not for this person any more: the log says so, and what then becomes of it. */
async function fetched(ctx: Ctx, fileId: string): Promise<boolean> {
	try {
		await ctx.notes.sync(fileId);
		return true;
	} catch (e) {
		if (e instanceof SyncError && e.code === 'not-found') return false;
		throw e;
	}
}

/** What a file holds that was saved by somebody else, and which text that is a change of (`JustWritten.older`, and else the `last` one it held). */
interface Saved {
	now: string;
	last: string;
	older: Older | null;
}

/**
 * What is to be merged of what a file holds.
 * → KEY: every way of a file's text into a known note comes here, and what is in the note goes to everybody by itself, with no commit. So the
 *   folder is asked first: at the same path in another one is somebody else's note.
 * @throws when it isn't the folder that sync started in any more
 */
async function savedBy(ctx: Ctx, path: string, fileId: string, now: string, last: string): Promise<Saved> {
	await ctx.ownFolder();
	return { now, last, older: await ctx.olderThan(path, fileId, now, last) };
}

/**
 * Merges what the file held (`disk`) into the note's document, and writes the result to the file; a clash keeps the
 * file's text as a conflict copy.
 * → KEY: `current` is the document's text now, taken with nothing awaited since. Others' changes come into a document at
 *   any moment (a send under way brings them back), and a merge with an older text would take them out again, for everyone.
 *   A note an editor has gets the file's text into its document alone: its file is the editor's.
 * @returns false when the file was saved again since `disk` was read: the document has `disk`, and the file still has
 *   to be read again and written (`writeNote`)
 */
async function mergeIntoDoc(ctx: Ctx, path: string, rec: TreeRecord, texts: Y.Text[], saved: Saved, current: string): Promise<boolean> {
	const [held, disk] = [ctx.held.has(rec.fileId), saved.now];
	const merged = ctx.justWritten.merge(rec.fileId, saved, (from, other, keepsBoth = held) => ctx.merges[keepsBoth ? 'mergeBoth' : 'merge'](path, from, disk, other), current);
	if ('text' in merged) {
		writeNoteText(texts, path, merged.text, 'disk');
		const written = merged.text === disk || (!held && (await replaceNote(ctx, rec, rec.version, disk, merged.text)));
		// Not written (saved again meanwhile, or an editor has the note): the document and the file still have `disk` in common,
		// and the next save is a change to that. Compared with more than that, it would read as taking the rest out.
		await agree(ctx, path, rec.fileId, rec.version, written ? merged.text : disk, written);
		return written || held;
	}
	// Before the copy: nothing is agreed until the note's document is in the store, and each look till then would make another.
	await ctx.notes.saved(rec.fileId);
	const copy = await conflictPath(ctx, path);
	await ctx.fs.writeText(copy, disk);
	const written = !held && (await writeOver(ctx, path, copy, disk, current, rec));
	// (An editor has the note: the copy keeps what the file holds, which the document goes over as the editor saves or closes.)
	if (written || held) await agree(ctx, path, rec.fileId, rec.version, written ? current : disk, written);
	ctx.events.emit('conflict', { path, copy });
	ctx.again(copy);
	return written || held;
}

/**
 * @description Takes what another program wrote into the file of a note that is open live into its document, from where every view has it. The file is
 *   the views' to write. Where both changed one word, what the program wrote is kept as a conflict copy.
 * @param disk - what the program wrote: what the file holds now
 * @param had - what the file held before, as the view last read or saved it
 * @returns false: the note isn't open live any more, and nothing was done
 */
export async function takeIntoOpen(ctx: Ctx, fileId: string, disk: string, had: string): Promise<boolean> {
	const saved = await savedBy(ctx, ctx.tree.byFile(fileId)?.path ?? '', fileId, disk, had);
	const texts = await ctx.notes.texts(fileId);
	const rec = ctx.tree.byFile(fileId);
	if (!rec || !ctx.held.has(fileId)) return false;
	const merged = ctx.justWritten.merge(fileId, saved, (from, other, keepsBoth = true) => ctx.merges[keepsBoth ? 'mergeBoth' : 'merge'](rec.path, from, disk, other), joinTexts(texts));
	ctx.savedOpen.set(fileId, disk);
	if ('text' in merged) {
		writeNoteText(texts, rec.path, merged.text, 'disk');
		return true;
	}
	const copy = await conflictPath(ctx, rec.path);
	await ctx.fs.writeText(copy, disk);
	ctx.events.emit('conflict', { path: rec.path, copy });
	ctx.again(copy);
	return true;
}

/**
 * @description Writes `text` over the file at `path`, whose own text the conflict copy `copy` keeps. A save made since
 *   it was read goes into that same copy first: it's the same person's text, a moment later, and a second copy would
 *   have them compare two of their own.
 * @param kept - what the copy holds: the file's text as it was read
 * @param note - the note whose text it is: its record, or what one will say (new to this device)
 * @returns false when it wasn't written: the file is gone, or was saved again at every try
 */
async function writeOver(ctx: Ctx, path: string, copy: string, kept: string, text: string, note: TreeRecord | Pick<TreeRecord, 'path' | 'fileId' | 'version'>): Promise<boolean> {
	for (let i = 0; i < WRITE_TRIES; i++) {
		if (await ('hash' in note ? replaceNote(ctx, note, note.version, kept, text) : putFirst(ctx, note, kept, text))) return true;
		if (!(await ctx.fs.stat(path))) return false;
		const later = await ctx.fs.readText(path);
		if (!(await ctx.fs.replaceText(copy, kept, later))) return false;
		kept = later;
	}
	return false;
}

async function createNote(ctx: Ctx, path: string, text: string): Promise<void> {
	if (!(await mayComeBack(ctx, path))) return;
	const made = await newNote(ctx, path, text);
	if (!made) return syncBlob(ctx, path, undefined);
	await sending(ctx, path, made.text);
	const [result] = await ctx.api.commit([made.op], ctx.notes.markerForCommit());
	if (!result.ok && result.code === 'bad-request' && (await exactAfterAll(ctx, path))) {
		made.docs.forEach((d) => d.destroy());
		return syncBlob(ctx, path, undefined);
	}
	await noteCreated(ctx, path, made, result);
}

/**
 * Whether the server refused a new note because its folder became exact and this device hadn't heard: the note then goes
 * up as a whole file.
 */
async function exactAfterAll(ctx: Ctx, path: string): Promise<boolean> {
	if (ctx.isExact(path)) return false;
	await ctx.learnFolders();
	return ctx.isExact(path);
}

/** A new note ready to go up: its commit op, the documents it was made from (one per segment), its text and disk state. */
export interface NewNote {
	op: Extract<CommitOp, { op: 'note' }>;
	docs: Y.Doc[];
	text: string;
	/** The file's size and time when `text` was read, to tell an edit made while it went up. None that a file has, if it holds another text (`Ctx.asPut`). */
	read: { size: number; mtime: number };
}

/**
 * @description Makes a new note's commit op from its text: a large one already in segments.
 * @returns null when the note can't be live (its frontmatter alone is over the cap): it syncs as a whole file
 */
export async function newNote(ctx: Ctx, path: string, text: string): Promise<NewNote | null> {
	const now = text;
	text = ctx.asPut.firstOf(ctx, path, now);
	// A large note goes up already in segments; one whose frontmatter alone is over the cap syncs as a whole file.
	const pieces = text.length > LIMITS.segmentSplitAt ? layoutText(text, { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap }) : [text];
	if (!pieces) return null;
	const docs = pieces.map((p) => {
		const d = new Y.Doc();
		if (p) textOf(d).insert(0, p);
		return d;
	});
	const doc = docs[0];
	const stat = await ctx.fs.stat(path);
	const mtime = stat?.mtime ?? 0;
	// Obsidian made it empty: the server holds it while it's typed, whatever it holds now (see `MadeEmpty`).
	const word = ctx.madeEmpty.has(path) ? { madeEmpty: true, ...(await ctx.mayBe.of(path, { text: '' })) } : await ctx.asPut.wordOf(ctx, path, { text });
	const made = { ...word, ...ctx.madeEmpty.word(path), ...(await unanswered(ctx, path)) };
	const op =
		docs.length > 1
			? { op: 'note' as const, path, update: '', mtime, segments: docs.map((d) => toBase64(Y.encodeStateAsUpdate(d))), ...made }
			: { op: 'note' as const, path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime, ...made };
	return { op, docs, text, read: text === now ? { size: stat?.size ?? 0, mtime } : { size: -1, mtime: -1 } };
}

/**
 * @description What the server answered a new note's commit: taken, it's recorded and its documents kept; refused
 *   because the path is taken, ours moves aside or turns out to be the same note. An edit made to the file while it
 *   went up (`made.read` no longer matches) is looked at again rather than recorded as synced.
 */
export async function noteCreated(ctx: Ctx, path: string, made: NewNote, result: CommitResult): Promise<void> {
	const { docs, text } = made;
	const had = !result.ok && result.had ? await sentText(ctx, path, result.had) : text;
	if (result.ok) {
		ctx.asPut.forget(path);
		ctx.madeEmpty.forget(path);
		ctx.leaving.went(path);
		ctx.progress.uploaded.files++;
		ctx.progress.uploaded.bytes += utf8.encode(text).length;
		if (docs.length > 1) {
			const keys = docs.map((_, i) => segmentKey(result.fileId, i + 1));
			await ctx.notes.setLayout(result.fileId, { layout: 1, keys });
			keys.forEach((k, i) => ctx.notes.adopt(k, docs[i]));
		} else ctx.notes.adopt(result.fileId, docs[0]);
		await agree(ctx, path, result.fileId, result.version, text);
		const now = await ctx.fs.stat(path);
		// Written into since it was read: the record must not say this disk state is synced.
		if (now && (now.size !== made.read.size || now.mtime !== made.read.mtime)) await lookAgain(ctx, path);
		// An editor that already shows this new note can now bind to it live.
		ctx.events.emit('note-created', { path });
		return;
	}
	docs.forEach((d) => d.destroy());
	// A file kept whole has the path (made while its folder was exact, or too large for live editing): not a note to join.
	if (result.code === 'path-taken' && result.current?.kind === 'blob') return syncBlob(ctx, path, undefined);
	if (result.code === 'path-taken' && !result.current) {
		// Someone else's file we can't see holds this path: ours moves to a free name.
		const free = await freePath(ctx, path);
		await ctx.fs.rename(path, free);
		ctx.asPut.moved(path, free, true);
		ctx.events.emit('conflict', { path, copy: free });
		ctx.again(free);
		return;
	}
	if (result.code === 'path-taken' && result.current) {
		// Another device made a note at this path first. Same text: it's the same note. Otherwise ours is a copy.
		await ctx.notes.sync(result.current.fileId);
		if (result.joined && had !== null) return joinedWith(ctx, path, had, result.current);
		// (`had` null: the vault has a text of this note that isn't known here any more. What was deleted since can't be told then, so it's a
		// copy like any other: nothing is lost, and it's said.)
		const theirText = await ctx.notes.text(result.current.fileId);
		if (theirText !== text) {
			const copy = await conflictPath(ctx, path);
			await ctx.fs.writeText(copy, text);
			ctx.events.emit('conflict', { path, copy });
			ctx.again(copy);
			// Not recorded as theirs while the file holds something else: looked at again, as a note of its own.
			if (!(await writeOver(ctx, path, copy, text, theirText, { path, fileId: result.current.fileId, version: result.current.version }))) return ctx.again(path);
		}
		await agree(ctx, path, result.current.fileId, result.current.version, theirText);
		return;
	}
	reportRefused(ctx, path, result);
}

/**
 * This device's annotations note is in the first one its PDF has (`CommitResult.joined`), synced just now: the file is that one's from here on.
 * @param text - what that one has of it: what was sent now, or with an earlier commit (`CommitResult.had`)
 */
async function joinedWith(ctx: Ctx, path: string, text: string, first: FileMeta): Promise<void> {
	ctx.asPut.forget(path);
	ctx.madeEmpty.forget(path);
	ctx.leaving.went(path);
	// That is what the note and the file have in common, so what was drawn, changed or deleted since goes in as a change to it.
	await agree(ctx, path, first.fileId, first.version, text, false);
	await writeNote(ctx, first.fileId, first);
	ctx.events.emit('note-created', { path });
}

/**
 * Sends an annotations note that isn't in the vault yet, though the first one of its PDF is here to go to its path: the server puts it into that one.
 * @returns false when the server keeps the two apart, or it may not go now: nothing was done
 */
async function sendSecond(ctx: Ctx, path: string, stat: Stat, text: string): Promise<boolean> {
	if (ctx.api.forAgent || pdfOfNote(path) === null || ctx.madeEmpty.isBack(path)) return false;
	if (!(await ctx.leaving.mayGo(path, stat, await textHash(text)))) return false;
	const made = await newNote(ctx, path, text);
	if (!made) return false;
	await sending(ctx, path, made.text);
	const [result] = await ctx.api.commit([made.op], ctx.notes.markerForCommit());
	if (!result.ok && !result.joined) {
		made.docs.forEach((d) => d.destroy());
		return false;
	}
	await noteCreated(ctx, path, made, result);
	return true;
}

/** Notes (ids) that may hold more than their records say: open in an editor, or let go of by one and not written since, or gone by then. */
export const notesAhead = (ctx: Ctx): string[] => [...new Set([...ctx.held, ...ctx.letGo.keys(), ...ctx.goneAtClose])];

async function deleteNote(ctx: Ctx, path: string, rec: TreeRecord): Promise<void> {
	if (!mayDelete(ctx, path)) return;
	await ctx.mayBe.more([notesAhead(ctx).includes(rec.fileId) ? { ...rec, hash: await textHash(await ctx.notes.text(rec.fileId)) } : rec]);
	const send = async () => sendDelete(ctx, { fileId: rec.fileId, base: rec.version, has: await seenHere(ctx, rec) }, path);
	let result = await send();
	if (result && !result.ok && result.code === 'conflict' && result.current && !result.current.deleted && (await isAsSeen(ctx, rec, result.current))) result = await send();
	if (!result) return ctx.again(path);
	if (result.ok || result.code === 'not-found') {
		await ctx.tree.delete(path);
		await ctx.notes.drop(rec.fileId);
		await ctx.store.delete(`text:${rec.fileId}`);
		return;
	}
	if (result.code === 'conflict' && result.current && !result.current.deleted) {
		// Renamed, handed over or written into elsewhere while we deleted it: the other change wins, and the note comes back.
		ctx.cameBack(rec, result.current.version === rec.version);
		await ctx.tree.delete(path);
		await syncNoteRemote(ctx, result.current);
		return;
	}
	deleteRefused(ctx, path, result);
}

/**
 * The server says a note changed, moved or went away.
 * @param own - this device moved it, and doesn't know yet that the vault has that move
 */
export async function syncNoteRemote(ctx: Ctx, file: FileMeta, own = false): Promise<void> {
	let rec = ctx.tree.byFile(file.fileId);
	let landed = false;
	if (file.deleted) {
		if (!rec) return;
		if (!ctx.api.forAgent) return noteDeletedThere(ctx, rec);
		const stat = await ctx.fs.stat(rec.path);
		const unchanged = !stat || (await textHash(await ctx.fs.readText(rec.path))) === rec.hash;
		// → KEY: on an agent's machine an edit never makes the note anew. It would be back for everyone though its owner deleted it,
		//   and open though it was Private. (An edit read in is in the record already, so the disk looks unchanged.)
		//   So is one left on the disk with its record gone, which is why the file goes first there: locked, it's tried again.
		if (stat) {
			if (!unchanged || ctx.notTaken(file.fileId)) await putAside(ctx, rec.path, (await ctx.transfers.hashFile(rec.path)).hash, stat);
			else await ctx.fs.remove(rec.path, true);
		}
		await ctx.tree.delete(rec.path);
		await ctx.notes.drop(file.fileId);
		await ctx.store.delete(`text:${file.fileId}`);
		return;
	}
	if (rec && rec.path !== file.path) {
		// A change of letter case only is the same file on Windows and macOS: nothing to move aside.
		if (rec.path.toLowerCase() !== file.path.toLowerCase()) await moveAside(ctx, file.path);
		landed = (await ctx.fs.stat(rec.path)) !== null;
		if (landed) await ctx.fs.rename(rec.path, file.path);
		if (!landed && ctx.gone && !ctx.movingFrom(rec.path)) {
			// → KEY: on an agent's machine, missing here before this came, it was deleted where it no longer is. The move wins, as on a
			//   person's device, and it comes down where it is now. With its record at the new path, a scan would take it for deleted
			//   there, for everyone.
			ctx.cameBack(rec);
			await ctx.gone.comesBack([rec]);
			await ctx.tree.delete(rec.path);
			rec = undefined;
		} else {
			// (On a person's device, one deleted or moved here at its old name before this came never was at the new one: their move stands.)
			rec = { ...rec, path: file.path };
			await ctx.tree.set(rec);
			// (What went up from there a moment ago as a new file isn't this one: see `moveHere` in engine.ts.)
			await ctx.gone?.others(file.path);
		}
	}
	if (!rec) {
		const stat = await ctx.fs.stat(file.path);
		const local = ctx.tree.get(file.path);
		if (stat && local && local.fileId !== file.fileId) {
			// A different note we know holds this path; it's being moved or deleted in the same log.
			await moveAside(ctx, file.path);
		}
	}
	// Disk edits not yet read in go into the document first, so Yjs merges them character by character.
	if (rec && !ctx.held.has(rec.fileId)) {
		const stat = landed && (await ctx.fs.stat(rec.path));
		// (Gone again just as the move landed: that is for its own look, once what came with the move is here.)
		if (stat) await readIn(ctx, rec.path, stat);
		// → KEY: what the log tells of a note never deletes one that is missing here. A scan counts what is missing first, and may have to ask.
		else if (!landed && (await ctx.fs.stat(rec.path))) await syncNoteLocal(ctx, rec.path);
	}
	// Missing here: a scan says whether it was deleted, or the event that tells of it.
	const missing = rec && !(await ctx.fs.stat(rec.path)) && ctx.tree.byFile(file.fileId);
	// (Known as that until it's through: where one request fails, the next try fetches nothing new.)
	let news = ctx.newWords.has(file.fileId);
	// (An open note's text comes over the socket, a move over the log: of a socket that has died unnoticed, only the move does.)
	if (!ctx.notes.isLive(file.fileId) || (rec && rec.version !== file.version)) {
		try {
			const traffic = await ctx.notes.sync(file.fileId);
			if (traffic.changed) {
				news = true;
				ctx.progress.downloaded.files++;
				ctx.progress.notesChanged.add(file.fileId);
			}
		} catch (e) {
			if (e instanceof SyncError && e.code === 'not-found') return void ctx.newWords.delete(file.fileId);
			throw e;
		}
	}
	ctx.newWords.delete(file.fileId);
	// (Only for what is new in it: else there's nothing to write, and what is missing goes on as it was.)
	if (missing && news && (await ctx.comesLater(missing.path, true))) return;
	// Nothing in it that wasn't on this disk before it went: it isn't put back, only for being told of. Changed elsewhere, it is.
	// → KEY: with the version it had when it was here, unless this device's own move raised that, or it was at its new place already
	//   (`landed`). Whatever else others did to it counts against the delete, which the server then refuses, and it comes back
	//   (`deleteNote`).
	// → GOTCHA: on a person's device, "changed elsewhere" is what this brought into the note's document. The text alone doesn't say it: the
	//   last words she typed before she closed the note and deleted it come back from the log as well, and the file never had them.
	if (missing && ((!ctx.api.forAgent && !news) || (await textHash(await ctx.notes.text(file.fileId))) === missing.hash)) {
		return own || landed ? ctx.tree.set({ ...missing, version: file.version }) : undefined;
	}
	// → KEY: moved by someone, it has the number it got with that, now that its text was fetched, for an open note too: deleted
	//   from here on, it was seen where it is and as it is. With the old number the deletion was taken for older than the move,
	//   and undone. (Not left to the file's being written: a note an editor has isn't.)
	// → GOTCHA: not before. The number says where a note is and whose, never what it holds: were the text not to come (no
	//   connection), a deletion would take along what he wrote and nobody here has seen. Nor when that brought something the file
	//   hasn't got yet: it gets its number with that, as it's written below. (An editor's note has it, and isn't written.) And only
	//   of a note that is or was here: one that is missing may have been taken away by sync itself, and Obsidian ended.
	const here = ctx.tree.byFile(file.fileId);
	const behind = here?.path === file.path && here.version !== file.version;
	if (behind && (!news || ctx.held.has(file.fileId)) && ((landed && !news) || (await ctx.fs.stat(file.path)))) await ctx.tree.set({ ...here, version: file.version });
	// → KEY: a note already here, with nothing new from anyone else: a file missing now was deleted (or moved) while the text
	//   was fetched. Written back, it would undo the deletion on every device: the look for the deletion would find a file.
	//   A device reads its own move back like this, so deleting a note just after moving it met it.
	//   Not one that was missing before (`missing`): it's put back, as others changed it, also at the second try, which has no news.
	try {
		await writeNote(ctx, file.fileId, file, rec && !news && !missing ? { leaving: true } : {});
	} catch (e) {
		if (missing && news) ctx.newWords.add(file.fileId);
		throw e;
	}
	// (Told of before its delete was sent: no refusal says so then. One that was moved here is where its record says. It may be written later: said then.)
	if (missing && (await ctx.fs.stat(missing.path))) ctx.cameBack(missing, true);
}

/** How `writeNote` treats what the disk holds. */
export interface WriteHow {
	/** The document is written over the file, whatever it holds: the server refused what this device wrote. */
	docWins?: boolean;
	/** The note was let go (an editor, or a refusal), or has nothing new: a file missing now was deleted or moved meanwhile, and that stands. */
	leaving?: boolean;
	/** An editor lets go of the note (`Ctx.goneAtClose`). */
	letsGo?: boolean;
	/**
	 * Asked for again after its file went: the file is put back, whatever the document holds.
	 * → KEY: belongs wherever a missing file can't be a deletion of hers that stands, which only the caller knows. Without it, a note
	 *   whose document has no more than its file had isn't written, and its absence is told as deleted, for everyone.
	 */
	wanted?: boolean;
	/**
	 * The text the file's changes are merged against, instead of the last agreed text: an editor bound to the note
	 * let it go, and this is what Obsidian last saved from it (the agreed text is from before it opened, since a
	 * held note's saves aren't read in).
	 */
	base?: string;
	/**
	 * An editor bound to the document closed: the text it held then. A file that holds this, `base`, or the agreed text
	 * holds a save of the editor's own, older than the document, which is written over it. A file that holds anything else
	 * was saved by another program, before the close or after it.
	 * → GOTCHA: never what that is merged against. An older save of the editor's that isn't known as one would then read
	 *   as taking out again what came into the document since. Against the older `base`, both only ever add.
	 */
	editor?: string;
	/** From an editor that can't say what was saved from it: whether a text is one it had, so that a file with it is as `editor` says. */
	own?: (text: string) => boolean;
}

/**
 * Writes a note's document to the disk, merging any disk edit not yet read in (see `WriteHow`). A save that lands while
 * it does is read in and merged too, never written over.
 */
export async function writeNote(ctx: Ctx, fileId: string, file?: FileMeta, how: WriteHow = {}): Promise<void> {
	// (One deleted here isn't written: what is at its name is another file. What becomes of it is settled with its delete.)
	if (ctx.held.has(fileId) || ctx.tree.leftFile(fileId)) return;
	const at = ctx.tree.byFile(fileId)?.path;
	if (at !== undefined && (await ctx.fs.stat(at)) && ctx.waitsForMove(at, fileId, () => writeNote(ctx, fileId, file, how))) return;
	const letGo = ctx.letGo.get(fileId);
	let next: WriteHow | null = { ...letGo?.(), ...how };
	for (let i = 0; i < WRITE_TRIES && next; i++) next = await writeOnce(ctx, fileId, file, next, i === WRITE_TRIES - 1);
	// (Unless it was opened and let go again meanwhile.)
	if (ctx.letGo.get(fileId) === letGo) ctx.letGo.delete(fileId);
}

/** `writeNote`, once. Returns null when it's done, or how to try again: the file was saved since it was read. `isLast`: that there is no other try. */
async function writeOnce(ctx: Ctx, fileId: string, file: FileMeta | undefined, how: WriteHow, isLast: boolean): Promise<WriteHow | null> {
	const { docWins = false, leaving = false, wanted = false, letsGo = false, base, editor, own } = how;
	const rec = ctx.tree.byFile(fileId);
	const path = rec?.path ?? file?.path;
	if (!path || ctx.held.has(fileId)) return null;
	const version = file?.version ?? rec?.version ?? 1;
	const current = joinTexts(await ctx.notes.texts(fileId));
	const stat = await ctx.fs.stat(path);
	if (!stat) ctx.inQuestion.delete(fileId);
	// An editor letting go of a note whose file was deleted or moved meanwhile mustn't bring the file back. With no record it's
	// no longer that file: someone renamed the note, that wins over the deletion, and it's written where it went.
	if (!stat && leaving && rec) {
		if (letsGo) ctx.goneAtClose.add(fileId);
		return null;
	}
	// Nor may anything else when the document has no more than the file had.
	// → KEY: a note that arrives is written as it's applied, and once more for the change that brought its text, which waits its
	//   turn: behind all else that came with it, minutes in a large vault. Deleted in between, it came back, the look for the
	//   deletion found a file, and the note stayed on every device, with nobody told.
	if (!stat && rec && !wanted && (await textHash(current)) === rec.hash) return null;
	// Nor one whose file was moved in the vault, with the move queued behind this: written back here, it would stay
	// next to the moved file. The move's own change, read back from the server's log, writes it where it went.
	if (!stat && rec && ctx.movingFrom(path)) return null;
	if (!stat && rec && (await ctx.comesLater(path, true))) return null;
	const before = isLast ? ((await agreed(ctx, fileId)) ?? '') : undefined;
	const disk = stat ? await (rec ? textIn(ctx, path, fileId) : ctx.fs.readText(path)) : null;
	// Already the same text: no write, so a note that was only looked at keeps its modified time (and its place
	// in "recently changed" lists). Closing an editor lands here for every note opened without editing.
	if (disk === current) {
		ctx.inQuestion.delete(fileId);
		await agree(ctx, path, fileId, version, current);
		return null;
	}
	const asked = ctx.inQuestion.get(fileId);
	// Nothing in the file that the document lacks: it's as last agreed or as the editor saved it, gives way, or (new to
	// this device) holds a beginning of this text at most, as it does when Obsidian ended while it was first written.
	const givesWay = disk === null || (!asked && (docWins || disk === editor || disk === base || own?.(disk) || (rec ? (await textHash(disk)) === rec.hash : current.startsWith(disk))));
	if (!givesWay && rec && (await putOver(ctx, rec, { hash: await textHash(disk), size: disk.length, text: disk }, base))) return null;
	await ctx.gone?.others(path);
	if (givesWay) {
		if (disk === null && rec && ctx.gone) await ctx.gone.comesBack([rec]);
		if (!(await (rec ? replaceNote(ctx, rec, version, disk, current) : putFirst(ctx, { path, fileId, version }, disk, current)))) return how;
		await agree(ctx, path, fileId, version, current);
		return null;
	}
	if (!rec) {
		if (await sendSecond(ctx, path, stat!, disk)) return null;
		// An untracked file already sits where this note goes: it's kept as a copy.
		const copy = await conflictPath(ctx, path);
		await ctx.fs.rename(path, copy);
		ctx.events.emit('conflict', { path, copy });
		ctx.again(copy);
		if (!(await putFirst(ctx, { path, fileId, version }, null, current))) return how;
		await agree(ctx, path, fileId, version, current);
		return null;
	}
	if (ctx.gone) await ctx.gone.look(rec);
	// Merged into the document, the disk's edit would go up: held, both stay as they are, and a later look merges them
	// against the text last agreed on.
	if (!(await ctx.leaving.mayGo(path, stat!, await textHash(disk)))) {
		await keepHeld(ctx, { ...rec, version });
		return null;
	}
	// Tried again, it merges against what this try took into the document, no longer against `base`.
	const last = asked?.had ?? base ?? (await agreedWith(ctx, path, fileId, disk, before));
	if (last === null) return how;
	const saved = await savedBy(ctx, path, fileId, disk, last);
	const texts = await ctx.notes.texts(fileId);
	// (As in `readIn`.)
	if (ctx.held.has(fileId)) return null;
	return (await mergeIntoDoc(ctx, path, { ...rec, version }, texts, saved, joinTexts(texts))) ? null : { ...how, base: undefined };
}

/**
 * Records a note whose disk edit is held (`OutgoingGate`) while the server's version moved on: the server's version, still
 * the text last agreed on, and a time no file has, so every later look reads the disk again. No placeholder any more, if
 * it was one: the whole note is here now.
 */
async function keepHeld(ctx: Ctx, rec: TreeRecord): Promise<void> {
	const last = (await ctx.store.get<string>(`text:${rec.fileId}`)) ?? '';
	await ctx.tree.set({ path: rec.path, fileId: rec.fileId, kind: 'note', version: rec.version, hash: await textHash(last), size: 0, mtime: -1 });
}

/** Moves an untracked or stale file out of the way, keeping it as a conflict copy. */
export async function moveAside(ctx: Ctx, path: string): Promise<void> {
	if (!(await ctx.fs.stat(path))) return;
	const copy = await conflictPath(ctx, path);
	await ctx.fs.rename(path, copy);
	const rec = ctx.tree.get(path);
	if (rec) await ctx.tree.set({ ...rec, path: copy });
	ctx.events.emit('conflict', { path, copy });
	ctx.again(copy);
}
