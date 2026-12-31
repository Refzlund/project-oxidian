import { pdfOfNote } from '@oxidian/notes/pdf-notes';
import { syncs } from '@oxidian/paths';
import { LIMITS, SyncError, type CommitOp, type CommitResult } from '@oxidian/protocol';
import { keepBase } from './blob-sync';
import { classify, type Ctx } from './context';
import { inRepo } from './git-repos';
import { sameStat } from './landing';
import { newNote, noteCreated, type NewNote } from './note-sync';
import type { KeyedPool } from './pool';
import { sending } from './sent-before';
import type { Uploaded } from './transfers';

/**
 * New files a pass finds, sent in batches. Sent one by one, a small file costs about three requests (which of its
 * chunks the server lacks, the chunk, the commit) and a new note one; here a batch asks about every file's chunks in
 * one request (`LIMITS.missingBatch` hashes at a time), sends the missing chunks several files at once (the pass's
 * pool), and commits up to `LIMITS.commitBatch` files in one request. The server runs each op of a commit on its own,
 * so one file refused doesn't hold back the others.
 *
 * → KEY: only plain new files go this way: a note or small file with no record, outside the settings folder, that
 *   the caller has checked isn't a placeholder moved here. Everything the one-by-one path decides with care (a
 *   refusal, a path someone else holds, a change while it went up) is handed back to it: such a file is looked at on
 *   its own afterwards, at the cost of a request or two, never decided here.
 */

/** Largest file sent this way: a file up to one chunk, so the batch's two reads of it stay cheap. */
const SMALL = LIMITS.chunkMax;
/** Most note text one commit carries, in UTF-16 code units, so a commit's body stays far under the Worker's limit. */
const COMMIT_TEXT = 4 * 1024 * 1024;

/**
 * After how many uploads of a batch the log is read again, if a push asked for it; one of several MB counts as so many. Not after each: where others write all
 * the time one is always asked for. Nor only at the end: a delete by somebody would wait for all of them.
 */
const READ_EVERY = 20;
const MIB = 1024 * 1024;

/** One file of a batch, with what it was when read. */
interface Item {
	path: string;
	size: number;
	mtime: number;
}

/**
 * @description Whether a file found by a pass may go up in a batch: new here (no record), a note or a file small
 *   enough, outside the settings folder (whose files a joining device and plugin staging decide on one by one), and
 *   not one the server refused before, nor one that comes back (`mayComeBack`).
 */
export function batchable(ctx: Ctx, e: Item): boolean {
	// (Not at the name of one that was deleted here: that one goes first, or it's that one, back again.)
	if (ctx.tree.concerns(e.path) || ctx.adoptConfig || ctx.refused.has(e.path) || ctx.staging?.has(e.path) || ctx.madeEmpty.isBack(e.path)) return false;
	if (e.path.startsWith(ctx.configDir + '/')) return false;
	const cls = classify(ctx, e.path);
	if (cls === 'note' && !ctx.isExact(e.path)) return e.size <= LIMITS.segmentSplitAt;
	return syncs(cls) && e.size <= SMALL;
}

/**
 * @description Sends `files` (each `batchable`) up in batches. Each file is recorded as synced once the server has it.
 * @param pool - runs the chunk uploads several files at once (never two on one path)
 * @param between - the pass's read of the log a push asked for (run between two files), whether to go on, and its
 *   progress
 * @returns `left`: the files left for the one-by-one path (refused, changed while they went up, or in a batch whose
 *   request failed: that path reports the failure against each file); `limited`: the server's request limit stopped
 *   it, at this file (its batch and every file after it are in `left`, none of them tried one by one). Stopped
 *   (`going`), the files not started are in `left` too. A file that may not go now (`Ctx.leaving`) is in neither: it's
 *   remembered there, and asking about it again at once would only be told the same.
 */
export async function uploadNewFiles(ctx: Ctx, files: Item[], pool: KeyedPool, between: Between): Promise<{ left: string[]; limited: { path: string; error: SyncError } | null }> {
	const left: string[] = [];
	for (let i = 0; i < files.length; ) {
		const start = i;
		if (!between.going()) return { left: [...left, ...files.slice(start).map((f) => f.path)], limited: null };
		const batch: Item[] = [];
		let text = 0;
		const news = between.wanted(true);
		for (; i < files.length && batch.length < LIMITS.commitBatch; i++) {
			// (Something still writes to it: it isn't sent this time, so it needs no read before it either.)
			if (news && (await isWrittenTo(ctx, files[i].path))) {
				between.putOff();
				between.done([files[i].path]);
				continue;
			}
			const isNote = live(ctx, files[i].path);
			if (isNote && batch.length && text + files[i].size > COMMIT_TEXT) break;
			if (isNote) text += files[i].size;
			batch.push(files[i]);
		}
		if (!batch.length) continue;
		if (between.wanted(true)) await between.run(true);
		try {
			const back = new Set(await sendBatch(ctx, batch, pool, between));
			left.push(...back);
			between.done(batch.filter((f) => !back.has(f.path)).map((f) => f.path));
		} catch (e) {
			// Over the server's request limit: the rest would only use up more of it (the pass stops, as for one file).
			if (e instanceof SyncError && e.code === 'rate-limited') return { left: [...left, ...files.slice(start).map((f) => f.path)], limited: { path: batch[0].path, error: e } };
			// RECOVER: offline, or a refusal of the whole request: each file of this batch is looked at on its own,
			// where a failure is reported against its path as before.
			left.push(...batch.map((f) => f.path));
		}
	}
	return { left, limited: null };
}

/** Whether a new file was told to wait and, asked again now, still has to (`OutgoingGate.stillWaits`). */
async function isWrittenTo(ctx: Ctx, path: string): Promise<boolean> {
	const stat = await ctx.fs.stat(path);
	return !!stat && (await ctx.leaving.stillWaits(path, stat));
}

/** Whether a new file at `path` goes up as a live note (a `.md` in an exact folder is a whole file). */
const live = (ctx: Ctx, path: string): boolean => classify(ctx, path) === 'note' && !ctx.isExact(path);

/** What the pass sending the files gives `uploadNewFiles`. */
export interface Between {
	/**
	 * Whether something is waiting that goes between two files: then `run` runs it, with nothing of the batch running.
	 * @param reads - whether a read of the log that a push asked for is due as well
	 */
	wanted(reads: boolean): boolean;
	run(reads: boolean): Promise<void>;
	/** A file was passed over with such a read still due: it's read before whatever is queued next. */
	putOff(): void;
	/** Whether to go on: false once the engine stops (the batch under way finishes, no further one starts). */
	going(): boolean;
	/** Hears each batch's files sent, as it's done, for the pass's progress. */
	done(paths: string[]): void;
}

/** One file ready to commit: its op, and how to record it once the server answers. */
interface Ready {
	path: string;
	op: CommitOp;
	done(result: CommitResult): Promise<boolean>;
}

/** One batch: hashed, asked about, uploaded, committed. Returns the paths it hands back. */
async function sendBatch(ctx: Ctx, batch: Item[], pool: KeyedPool, between: Between): Promise<string[]> {
	const left: string[] = [];
	const texts: Item[] = [];
	const notes: { item: Item; made: NewNote }[] = [];
	const blobs: { item: Item; hashes: string[] }[] = [];
	const plain = new Set<string>();
	for (const item of batch) {
		// Recorded meanwhile (a read of the log between batches brought a file there), or in what turns out to be a Git
		// repository: the one-by-one path decides.
		if (ctx.tree.concerns(item.path) || (await inRepo(ctx, item.path, plain))) {
			left.push(item.path);
			continue;
		}
		const stat = await ctx.fs.stat(item.path);
		if (!stat) {
			left.push(item.path);
			continue;
		}
		const note = live(ctx, item.path);
		if (!note && (await ctx.transfers.waits(item.path, stat.size))) {
			// Over the mobile-data limits: handed back unread (its one-by-one look waits the same way, unread too).
			left.push(item.path);
			continue;
		}
		if (!(await ctx.leaving.mayGo(item.path, stat))) continue;
		if (note) texts.push({ ...item, ...stat });
		else blobs.push({ item: { ...item, ...stat }, hashes: (await ctx.transfers.hashFile(item.path)).chunks.map((c) => c.hash) });
	}

	const hashes = new Set(blobs.flatMap((b) => b.hashes));
	const known = { hashes, missing: await ctx.transfers.missing([...hashes]) };
	const uploaded: { item: Item; up: Uploaded }[] = [];
	let sinceRead = 0;
	let limited: SyncError | null = null;
	for (const { item } of blobs) {
		await pool.vacancy();
		if (limited) break;
		const isDue = sinceRead >= READ_EVERY;
		if (between.wanted(isDue)) {
			await pool.idle();
			await between.run(isDue);
			if (isDue) sinceRead = 0;
		}
		sinceRead += Math.max(1, item.size / MIB);
		void pool.run([item.path], item.size, async () => {
			// → GOTCHA: everything that can throw stays in here: this task's promise isn't awaited by anyone (the pool
			//   runs it), so a failure outside would be an unhandled rejection, and the file neither sent nor handed back.
			try {
				uploaded.push({ item, up: await ctx.transfers.upload(item.path, known) });
			} catch (e) {
				// Looked at again on its own, which reports what went wrong; past the server's limit, after the next pass.
				if (e instanceof SyncError && e.code === 'rate-limited') limited ??= e;
				left.push(item.path);
			}
		});
	}
	await pool.idle();
	if (limited) throw limited;

	// → KEY: the server's news comes before any of them is there for others, and each is asked about after it.
	// → NOTE: a file that it brings to one of these paths makes that file's commit refused (the path is taken), and the one-by-one path then sorts it out.
	if ((texts.length || uploaded.length) && between.wanted(true)) await between.run(true);
	const ready: Ready[] = [];
	for (const item of texts) {
		try {
			// (Gone, renamed or written into while the others went up: only that one is looked at on its own.)
			if (!sameStat(await ctx.fs.stat(item.path), item)) {
				left.push(item.path);
				continue;
			}
			if (!(await ctx.leaving.mayGo(item.path, item))) continue;
			const made = await newNote(ctx, item.path, await ctx.fs.readText(item.path));
			if (made && made.read.size === item.size && made.read.mtime === item.mtime) {
				notes.push({ item, made });
				ready.push({ path: item.path, op: made.op, done: (r) => noteDone(ctx, item.path, made, r) });
			} else left.push(item.path);
		} catch {
			// RECOVER: looked at again on its own, which reports what went wrong.
			left.push(item.path);
		}
	}
	for (const { item, up } of uploaded) {
		try {
			if (!sameStat(await ctx.fs.stat(item.path), item)) {
				left.push(item.path);
				continue;
			}
			if (!(await ctx.leaving.mayGo(item.path, item))) continue;
			const mayBe = await ctx.asPut.wordOf(ctx, item.path, up);
			const after = await ctx.fs.stat(item.path);
			if (!after || after.mtime !== item.mtime || after.size !== up.size) {
				left.push(item.path);
				continue;
			}
			const op: CommitOp = { op: 'put', path: item.path, base: null, hash: up.hash, size: up.size, mtime: after.mtime, chunks: up.chunks, ...mayBe };
			ready.push({ path: item.path, op, done: (r) => blobDone(ctx, item.path, up, after.mtime, r) });
		} catch {
			// RECOVER: looked at again on its own, which reports what went wrong.
			left.push(item.path);
		}
	}
	// Stopped meanwhile (Obsidian closing): nothing more is sent. The chunks sent stay on the server, so the next pass
	// doesn't send them again.
	if (!between.going()) {
		for (const { made } of notes) made.docs.forEach((d) => d.destroy());
		return [...left, ...ready.map((r) => r.path)];
	}
	if (!ready.length) return left;
	// (A PDF goes before its annotations note: the server looks for that one's PDF as it comes.)
	const isOfPdf = ({ path }: Ready) => Number(pdfOfNote(path) !== null);
	ready.sort((a, b) => isOfPdf(a) - isOfPdf(b));
	for (const { item, made } of notes) await sending(ctx, item.path, made.text);
	const results = await ctx.api.commit(
		ready.map((r) => r.op),
		ctx.notes.markerForCommit()
	);
	for (const [i, r] of ready.entries()) {
		const result = results[i];
		if (!result || !(await r.done(result))) left.push(r.path);
	}
	// The attachments are held from others until this device's next mark (see `upload` in blob-sync).
	if (ready.some((r, i) => r.op.op === 'put' && results[i]?.ok)) ctx.notes.markAfterCommit();
	return left;
}

/** A new note's answer: taken, recorded as `noteCreated` does; anything else is left for the one-by-one path. */
async function noteDone(ctx: Ctx, path: string, made: NewNote, result: CommitResult): Promise<boolean> {
	if (!result.ok) {
		made.docs.forEach((d) => d.destroy());
		return false;
	}
	await noteCreated(ctx, path, made, result);
	return true;
}

/** A new file's answer: taken, it's recorded at the time it had when uploaded (edited since: looked at again). */
async function blobDone(ctx: Ctx, path: string, up: Uploaded, mtime: number, result: CommitResult): Promise<boolean> {
	if (!result.ok) return false;
	const now = await ctx.fs.stat(path);
	ctx.asPut.forget(path);
	ctx.leaving.went(path);
	await ctx.tree.set({ path, fileId: result.fileId, kind: 'blob', version: result.version, hash: up.hash, size: up.size, mtime: now && now.mtime === mtime && now.size === up.size ? mtime : -1 });
	if (now?.mtime !== mtime || now.size !== up.size) ctx.again(path);
	else await keepBase(ctx, path, result.fileId);
	ctx.progress.uploaded.files++;
	return true;
}
