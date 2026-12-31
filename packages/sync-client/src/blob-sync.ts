import { checkStructured, matchLines, merge3, rebaseLines, sha256, splitLines } from '@oxidian/content';
import { adminOnly, extensionOf, isText, pluginCodeDir } from '@oxidian/paths';
import { olderVersion, SyncError, type CommitOp, type FileMeta } from '@oxidian/protocol';
import { BASE_TEXT_MAX, classify, CONFIG_BACKUP, conflictPath, deleteRefused, freePath, lookAgain, mayConflict, mayDelete, putAside, reportRefused, sendDelete, unsavedCopy, whileEmpty, type Ctx } from './context';
import { lostToAWrite, putOldBack } from './cut-short';
import { isContent, mayComeBack } from './deleted-there';
import { sameStat } from './landing';
import type { Landing, Stat } from './ports';
import { plan, type DiskState, type Step } from './planner';
import { isOwnCode, keepCopy, manifestVersion, ownCodeDir, ownCodeOnServer, runsOxidian, runsPlugins, tellReplaced } from './plugin-code';
import { diskOf } from './plugin-staging';
import { putOver } from './put-over';
import { afterFailing } from './swap';
import { RACY_MS, unchanged, type TreeRecord } from './tree';

/** Files that aren't notes: whole versions made of chunks, merged line by line when they're text. */
export async function diskState(ctx: Ctx, path: string, rec: TreeRecord | undefined): Promise<DiskState> {
	const stat = await ctx.fs.stat(path);
	if (!stat) return { exists: false };
	if (rec && rec.kind === 'blob' && unchanged(rec, stat)) return { exists: true, hash: rec.hash, ...stat };
	const hashed = await ctx.transfers.hashFile(path);
	return { exists: true, hash: hashed.hash, size: hashed.size, mtime: stat.mtime, chunks: hashed.chunks.map((c) => c.hash) };
}

/** The server's current state of a file this device knows, or null when it's gone or hidden. */
export async function remoteOf(ctx: Ctx, rec: TreeRecord | undefined): Promise<FileMeta | null> {
	if (!rec) return null;
	try {
		return await ctx.api.file(rec.fileId);
	} catch (e) {
		if (e instanceof SyncError && e.code === 'not-found') return null;
		throw e;
	}
}

/**
 * @description Whether a file kept whole is exactly as this device last recorded it, read again only because it was
 *   recorded within seconds of its own time (`unchanged`: a write in the same clock tick would look the same), as
 *   every file sync has just written is. Its time and size must be the record's, and its content the recorded
 *   content. Then it's recorded again, so once old enough its time and size are trusted without reading it.
 * → NOTE: this says nothing about the server's side, which comes through its log. A file touched since (a new time,
 *   the same bytes) is not this case: a server change put off by that touch (`Ctx.again`) must still be asked for.
 */
export async function sameAsSynced(ctx: Ctx, path: string): Promise<boolean> {
	const rec = ctx.tree.get(path);
	if (rec?.kind !== 'blob' || rec.placeholder) return false;
	const stat = await ctx.fs.stat(path);
	if (!stat || stat.mtime !== rec.mtime || stat.size !== rec.size) return false;
	const disk = await diskState(ctx, path, rec);
	if (!disk.exists || disk.hash !== rec.hash) return false;
	await ctx.tree.set({ ...rec, size: disk.size, mtime: disk.mtime });
	return true;
}

export async function syncBlob(ctx: Ctx, path: string, remote: FileMeta | null | undefined, depth = 0): Promise<void> {
	const rec = ctx.tree.get(path);
	// A file changed here, over the mobile-data limits: it can only go up (or clash) later, so it waits before being
	// read whole to hash (a large video, at every pass). Nothing is known from the server here (`remote` undefined).
	// (Oxidian's own code is small enough to hash, and may turn out to stay here: asked further down.)
	const own = isOwnCode(ctx, path);
	if (rec && rec.size > 0) await whileEmpty(ctx, path);
	if (remote === undefined) {
		const stat = await ctx.fs.stat(path);
		if (stat && stillStays(ctx, path, rec, stat)) return;
		if (stat && !(rec && unchanged(rec, stat))) {
			if (!own) await ctx.transfers.allow(path, stat.size);
			// Still being written, or new and not to go: before it's read whole, or anything is asked of the server.
			if ((await ctx.leaving.stillWaits(path, stat)) || (!rec && !(await ctx.leaving.mayGo(path, stat)))) return;
		}
	}
	const began = ctx.clock.now();
	const disk = await diskState(ctx, path, rec);
	if (!disk.exists) ctx.asPut.forget(path);
	// (What was there is back.)
	if (rec && disk.exists && disk.hash === rec.hash) ctx.inQuestion.delete(rec.fileId);
	// Missing, but not deleted: a write of ours was cut short, and the file it was to replace is still beside it.
	if (rec && !disk.exists && (await putOldBack(ctx, path))) return syncBlob(ctx, path, remote, depth);
	if (remote === undefined && rec && disk.exists && disk.hash !== rec.hash && !(await ctx.leaving.mayGo(path, disk, disk.hash))) return;
	if (rec && disk.exists && disk.hash !== rec.hash && (await putOver(ctx, rec, disk))) return;
	const unknown = remote === undefined && !rec && own;
	// (Refused as it is, by a vault without Oxidian: only its log can bring news of that, not another look at its list.)
	if (unknown && disk.exists && ctx.refused.get(path) === disk.hash) return;
	const server = unknown ? ((await ownCodeOnServer(ctx)).get(path) ?? null) : remote === undefined ? await remoteOf(ctx, rec) : remote;
	// Left by servers before 0.1.11, which sent some files without their chunks: an empty file written here,
	// recorded with the real size and hash. It's fetched again, never uploaded over the real one.
	if (rec && server && !server.deleted && disk.exists && disk.size === 0 && rec.size > 0 && disk.mtime === rec.mtime && server.hash === rec.hash) {
		return download(ctx, path, server, disk);
	}
	const step = plan(rec, disk, server);
	if (own && disk.exists && server && (step.do === 'upload' || step.do === 'conflict' || step.do === 'download') && (await keepsOwnBuild(ctx, path, rec, server))) {
		return stays(ctx, path, rec, disk, server);
	}
	if (own && remote === undefined && disk.exists && (step.do === 'upload' || step.do === 'upload-new' || step.do === 'conflict')) await ctx.transfers.allow(path, disk.size);
	// Changed here, and the log names the version it was changed from: the scan finds it, with the plugin's other files,
	// and sends them together (`uploadTogether`). One by one from here, others would get half of an update.
	if (step.do === 'upload' && remote !== undefined && depth === 0 && pluginCodeDir(path, ctx.configDir) !== null) return;
	if ((step.do === 'upload' || step.do === 'upload-new') && disk.exists && (await ctx.ownUpdates?.mayGoUp(path, disk.hash, rec, server)) === false) {
		// (Removed from the vault: this device's stays, unsent.)
		if (server && !server.deleted) await giveWay(ctx, path, server);
		return;
	}
	// Its time said nothing (it was recorded within moments of that, or written again just as it was), and what it holds is what it held, here
	// and on the server: recorded with the time it has now, which from then on says that it's unchanged.
	// → KEY: else it's read whole, and the server asked about it, at every pass for ever. A folder of files that was copied over itself kept a
	//   machine busy for minutes at each of them.
	// → KEY: only a time that was well past already as the file was looked at, or lies ahead (see `unchanged`). Written once more in the same tick
	//   of the disk's clock, while the server was asked, it would have that very time, and what was written then would never go up.
	const isSame = step.do === 'none' && rec && disk.exists && server && disk.hash === rec.hash;
	if (isSame && !unchanged(rec, disk) && Math.abs(began - disk.mtime) >= RACY_MS) await ctx.tree.set({ ...rec, size: disk.size, mtime: disk.mtime });
	await execute(ctx, path, step, rec, disk, server, depth, remote !== undefined && depth === 0);
}

/**
 * @description Whether this device keeps its own build of Oxidian instead of the vault's: this person may only read
 *   Oxidian's code in the vault (they aren't an admin), and the build here is whole and newer. Anyone may update Oxidian on
 *   their own device; it goes to nobody else, and the vault's build replaces it once that is as new.
 * → KEY: decided for the build, by the two manifests, so every file of it gets the same answer.
 * @param path - one of Oxidian's own code files, there on this disk
 * @param server - the vault's file at `path`
 */
async function keepsOwnBuild(ctx: Ctx, path: string, rec: TreeRecord | undefined, server: FileMeta): Promise<boolean> {
	if (server.level !== 'read' || server.deleted || adopting(ctx, path, rec)) return false;
	const manifest = `${ownCodeDir(ctx)}/manifest.json`;
	// Whole: none of the files the vault's build has is missing.
	for (const one of [manifest, `${ownCodeDir(ctx)}/main.js`, ...ownCodeKnown(ctx)]) if (!(await ctx.fs.stat(one))) return false;
	const known = ctx.tree.get(manifest);
	const theirs = path === manifest ? server : known ? await remoteOf(ctx, known) : ((await ownCodeOnServer(ctx)).get(manifest) ?? null);
	if (!theirs || theirs.deleted) return false;
	const [here, there] = [manifestVersion(await ctx.fs.readText(manifest)), manifestVersion(await ctx.transfers.text(theirs))];
	return !!here && !!there && olderVersion(there, here);
}

/**
 * The file of Oxidian's at `path` stays as this device has it (`keepsOwnBuild`): recorded as a change of the vault's
 * version, so it is looked at again when either moves on, and not at every pass until then.
 */
async function stays(ctx: Ctx, path: string, rec: TreeRecord | undefined, disk: DiskState & { exists: true }, server: FileMeta): Promise<void> {
	if (rec && rec.fileId !== server.fileId) await ctx.tree.delete(path);
	if (rec?.fileId !== server.fileId || rec.version !== server.version) {
		// (A time no file has: the same content too must be looked at again, or the vault's next build would lack this file.)
		await ctx.tree.set({ path, fileId: server.fileId, kind: 'blob', version: server.version, hash: server.hash, size: server.size, mtime: -1 });
	}
	ctx.keptOwn.set(path, lookedAt(ctx, ctx.tree.get(path)!, disk));
}

/** The files of Oxidian's own code this device has a record of. */
const ownCodeKnown = (ctx: Ctx): string[] => ['main.js', 'manifest.json', 'styles.css'].map((name) => `${ownCodeDir(ctx)}/${name}`).filter((path) => ctx.tree.get(path));

/** Whether the file at `path` was found to stay here (`stays`), and nothing that was decided on has changed since. */
const stillStays = (ctx: Ctx, path: string, rec: TreeRecord | undefined, here: Stat): boolean => !!rec && ctx.keptOwn.get(path) === lookedAt(ctx, rec, here);

/** What `stays` was decided on: the file here, the vault's version of it, and of the manifest that names the build. */
const lookedAt = (ctx: Ctx, rec: TreeRecord, here: Pick<Stat, 'mtime' | 'size'>): string =>
	[here.mtime, here.size, rec.version, ctx.tree.get(`${ownCodeDir(ctx)}/manifest.json`)?.version].join('|');

async function execute(
	ctx: Ctx,
	path: string,
	step: Step,
	rec: TreeRecord | undefined,
	disk: DiskState,
	remote: FileMeta | null,
	depth: number,
	/** It's done as the server told of the file, and not for a look at the disk. */
	told: boolean
): Promise<void> {
	switch (step.do) {
		case 'none':
			return;
		case 'upload':
			// (One with no record may be one that comes back all the same: under another name, or as a copy.)
			if (!rec && !(await mayComeBack(ctx, path))) return;
			return upload(ctx, path, rec, depth, disk);
		case 'upload-new':
			// As for a note (`syncNoteRemote`): on an agent's machine an edit never brings back what is gone from the vault.
			if (!ctx.api.forAgent || !rec || !disk.exists) {
				if (rec && isContent(ctx, path)) await ctx.madeEmpty.stays(path, rec.fileId);
				if (await mayComeBack(ctx, path)) return upload(ctx, path, undefined, depth, disk);
			} else await putAside(ctx, path, disk.hash, disk);
			if (!rec) return;
			await ctx.tree.delete(path);
			await ctx.store.delete(`base:${rec.fileId}`);
			return;
		case 'download':
			await download(ctx, path, remote!, disk);
			// (Told of before its delete was sent: no refusal says so then. It may come later: said then.)
			if (rec && !disk.exists && (await ctx.fs.stat(path))) ctx.cameBack(rec, remote!.hash !== (rec.placeholder ?? rec).hash);
			return;
		case 'record':
			return record(ctx, path, remote!, disk);
		case 'forget':
			await ctx.tree.delete(path);
			return;
		case 'delete-local':
			// Removed for everyone, by a device that uninstalled Oxidian or was cut off while writing a new version of it:
			// it stays on this one, which it keeps syncing. The record stays too, so it isn't sent as a new file, and the
			// next version the vault has replaces it.
			if (runsOxidian(ctx, path)) return;
			await ctx.fs.remove(path, true);
			await ctx.tree.delete(path);
			ctx.events.emit('remote-file', { path, deleted: true });
			return;
		case 'delete-remote': {
			// Oxidian runs here, so whoever took its code off this disk (a failed write, a clean-up, the phone app putting
			// back only some of it) didn't mean it gone everywhere: it comes back from the vault.
			// The same for a file that went as sync put a new version in its place.
			if (runsOxidian(ctx, path) || (await lostToAWrite(ctx, path))) {
				await download(ctx, path, remote!, disk);
				// Of a build that stays here (`keepsOwnBuild`): no longer whole, so its other files give way with it, and all of
				// the vault's go in together.
				if (ctx.keptOwn.delete(path)) {
					ctx.keptOwn.clear();
					for (const other of ownCodeKnown(ctx)) if (other !== path) await syncBlob(ctx, other, undefined);
				}
				return;
			}
			// Moved in the vault, with the move still queued behind this (renamed again before sync ran the rename
			// before it): a delete now would make the move a new file, without the file's id, history and sharing.
			// The move decides. Notes have the same guard (`syncNoteLocal`).
			// What the log tells of a file never deletes one that is missing here: a scan counts what is missing first (as for notes).
			if (told || ctx.movingFrom(path) || !mayDelete(ctx, path)) return;
			await ctx.mayBe.more([rec!]);
			const result = await sendDelete(ctx, { fileId: rec!.fileId, base: rec!.version }, path);
			if (!result) return ctx.again(path);
			if (result.ok) await ctx.tree.delete(path);
			// Changed or gone there meanwhile: planned again with what is there now. (On a person's device any refusal ends so: one of
			// an attachment they may only read has never said anything.)
			else if (!ctx.api.forAgent || result.code === 'conflict' || result.code === 'not-found') {
				if (result.code === 'forbidden') ctx.notTheirs(path);
				if (result.code === 'conflict' && result.current && !result.current.deleted) ctx.cameBack(rec!, result.current.hash !== rec!.hash);
				if (depth < 2) await syncBlob(ctx, path, result.current ?? (await remoteOf(ctx, rec)), depth + 1);
			} else deleteRefused(ctx, path, result);
			return;
		}
		case 'conflict':
			return conflict(ctx, path, rec, disk, remote!, depth);
	}
}

/**
 * @description Another program wrote a text file whole, from what it had read before somebody else's change came into it (`JustWritten`): that change is
 *   put into it again. Where both changed the same lines, the program's text lies beside it.
 * → NOTE: not in the settings folder, whose files Obsidian writes from what it holds itself.
 * @returns whether the file was written: it's looked at anew then
 */
async function putBackIn(ctx: Ctx, path: string, rec: TreeRecord): Promise<boolean> {
	if (path.startsWith(`${ctx.configDir}/`) || !keepsBase(ctx, path, rec.size)) return false;
	const base = await ctx.store.get<string>(`base:${rec.fileId}`);
	if (base === undefined || !(await ctx.fs.stat(path))) return false;
	const text = await ctx.fs.readText(path);
	// (Merged a moment ago and not sent yet, it held more than the base says: see `conflict`.)
	const last = (rec.mtime === -1 && ctx.justWritten.heldBy(rec.fileId)) || base;
	const older = await ctx.olderThan(path, rec.fileId, text, last);
	if (!older) return false;

	const merged = ctx.justWritten.merge(rec.fileId, { older, now: text, last }, (from, other, keepsBoth) => {
		if (keepsBoth === undefined) return { text };
		const lines = (keepsBoth ? rebaseLines : merge3)(from, text, other);
		return 'text' in lines && checkStructured(path, lines.text) ? lines : { conflict: true };
	});
	const both = 'text' in merged ? merged.text : null;
	if (both === text) return false;
	if (both === null) {
		mayConflict(ctx, path);
		const copy = await conflictPath(ctx, path);
		await ctx.fs.writeText(copy, text);
		ctx.events.emit('conflict', { path, copy });
		ctx.again(copy);
	}
	// (Saved again since: the next look finds that.)
	if (await ctx.fs.replaceText(path, text, both ?? last)) ctx.justWritten.wrote(rec.fileId, text, both ?? last);
	await lookAgain(ctx, path);
	return true;
}

/**
 * Uploads the file at `path` and commits it. `disk`: what the plan read of it, whose chunk hashes (if it was read)
 * stand for the first of the upload's two reads (see `Transfers.upload`).
 */
async function upload(ctx: Ctx, path: string, rec: TreeRecord | undefined, depth: number, disk?: DiskState): Promise<void> {
	const before = await ctx.fs.stat(path);
	if (!before) return;
	// The vault's version waits in staging to replace it: nothing to send.
	if (ctx.staging?.has(path)) return;
	// Already backed up for the vault's version, which hasn't arrived yet (its fetch failed): it waits for that.
	if (adopting(ctx, path, rec) && (await ctx.fs.stat(CONFIG_BACKUP + path))) return;
	// Joining a vault that has settings: this device's own plugins, themes and snippets aren't sent to everyone.
	// Its personal settings are new for its person, so they go up as usual, and so does what Oxidian itself runs from:
	// moved aside, it would be gone from this device the next time Obsidian starts.
	const setAside = adminOnly(classify(ctx, path)) && !obsidianMade(ctx, path) && !runsOxidian(ctx, path);
	if (adopting(ctx, path, rec) && setAside && ctx.tree.all().some((r) => r.path.startsWith(ctx.configDir + '/'))) {
		await backUpConfig(ctx, path);
		return;
	}
	const refused = ctx.refused.get(path);
	const read = disk?.exists && disk.chunks ? disk : null;
	if (refused && refused === (read?.hash ?? (await ctx.transfers.hashFile(path)).hash)) return ctx.leaving.forbid(path);
	// Asked for the content about to be read below: a clash can bring other content here than the look began with.
	if (!(await ctx.leaving.mayGo(path, before, read?.hash))) return;
	if (rec && (await putBackIn(ctx, path, rec))) return;
	const known = read?.chunks ? { hashes: new Set(read.chunks), missing: await ctx.transfers.missing(read.chunks) } : undefined;
	// Read with the upload, not after the commit: a save made here meanwhile isn't what was sent (see `keepBase`).
	const text = keepsBase(ctx, path, before.size) ? await ctx.fs.readText(path) : null;
	const up = await ctx.transfers.upload(path, known);
	const after = await ctx.fs.stat(path);
	// Changed while uploading: look again rather than commit a half-old state.
	// (So too when it was deleted here meanwhile: what was read may be another file, which has its name by now.)
	if (!after || after.mtime !== before.mtime || after.size !== before.size || (rec && ctx.tree.leftFile(rec.fileId))) {
		ctx.again(path);
		return;
	}
	const op: CommitOp = {
		op: 'put',
		path,
		fileId: rec?.fileId,
		base: rec ? rec.version : null,
		hash: up.hash,
		size: up.size,
		mtime: after.mtime,
		chunks: up.chunks,
		...(rec ? await ctx.mayBe.replaces(rec, up.hash, text) : { ...(await ctx.asPut.wordOf(ctx, path, up)), ...ctx.madeEmpty.word(path) })
	};
	const [result] = await ctx.api.commit([op], rec ? undefined : ctx.notes.markerForCommit());
	if (result.ok) {
		ctx.asPut.forget(path);
		// A new attachment is held from others until this device's next mark, which brings the embed typed with it.
		if (!rec) ctx.notes.markAfterCommit();
		await ctx.tree.set({ path, fileId: result.fileId, kind: 'blob', version: result.version, hash: up.hash, size: up.size, mtime: after.mtime });
		if (text !== null) await ctx.store.set(`base:${result.fileId}`, text);
		else if (ctx.isExact(path)) await ctx.store.delete(`base:${result.fileId}`);
		ctx.leaving.went(path);
		ctx.madeEmpty.forget(path);
		ctx.progress.uploaded.files++;
		if (rec) await ctx.changedHere(path);
		return;
	}
	if (result.code === 'path-taken' && !result.current) {
		// Someone else's file we can't see holds this path: ours moves to a free name. Not a file plugins run from, which
		// is no use under another name: it stays, reported as not synced, and is tried again at the next pass.
		if (runsPlugins(ctx, path)) {
			ctx.events.emit('refused', { path, code: result.code });
			return;
		}
		const free = await freePath(ctx, path);
		await ctx.fs.rename(path, free);
		ctx.asPut.moved(path, free, true);
		ctx.events.emit('conflict', { path, copy: free });
		ctx.again(free);
		return;
	}
	if ((result.code === 'conflict' || result.code === 'path-taken') && result.current && depth < 2) {
		if (!rec && result.current.kind === 'note' && (ctx.api.forAgent || ctx.isExact(path))) {
			// A live note has the path, from before its folder was exact: it comes down as a note does, by the log.
			const copy = await conflictPath(ctx, path);
			await ctx.fs.rename(path, copy);
			return keptBoth(ctx, path, copy);
		}
		if (!rec && result.current) {
			// Someone else made a file at this path first: theirs takes the path, ours becomes a copy.
			await syncBlobAgainst(ctx, path, result.current, depth + 1);
			return;
		}
		await syncBlob(ctx, path, result.current, depth + 1);
		return;
	}
	if (result.code === 'forbidden' && rec) {
		// Read-only for this person (or admin-only plugin code): the change is kept on this device only, in
		// `.oxidian/unsaved/`, and the file goes back to the shared version.
		const remote = await remoteOf(ctx, rec);
		if (remote && !remote.deleted) {
			if (runsPlugins(ctx, path)) {
				const copy = await giveWay(ctx, path, remote);
				// (Oxidian's own in silence: nobody here changed it by hand. See `tellReplaced`.)
				if (isOwnCode(ctx, path)) return;
				if (copy) ctx.events.emit('unsaved', { path, copy });
				ctx.events.emit('refused', { path, code: result.code, ...(copy ? { copy } : {}) });
				return;
			}
			const copy = await putAside(ctx, path, up.hash, after);
			// (Before the shared version comes: that can take long, or fail, and nothing would say then why the file went.)
			ctx.events.emit('refused', { path, code: result.code, copy });
			await ctx.tree.delete(path);
			await download(ctx, path, remote, { exists: false });
			return;
		}
	}
	if (result.code === 'forbidden') {
		ctx.refused.set(path, up.hash);
		ctx.leaving.forbid(path);
	}
	if (result.code === 'forbidden' && !rec && (obsidianMade(ctx, path) || runsOxidian(ctx, path))) {
		// Obsidian's own file, or Oxidian's, new to the vault, that only an admin may add. There as Obsidian opened the
		// vault this device is joining, it's nobody's change: it just stays here, untold, and its content is kept, so
		// the refusal at each later start stays untold too. A change to it after is this person's: told once.
		const key = `made-here:${path}`;
		const known = (await ctx.store.get<string>(key)) === up.hash;
		await ctx.store.set(key, up.hash);
		if (ctx.adoptConfig || known) return;
	}
	reportRefused(ctx, path, result);
}

/**
 * Several files sent in one commit (a plugin's code), so other devices get all of them or none. Only files that
 * are plain uploads go this way; the others, and any the server turns down, are returned to be synced one by one.
 */
export async function uploadTogether(ctx: Ctx, paths: string[]): Promise<string[]> {
	// A device taking the vault's settings looks at each file on its own (see upload), but for those it has from the vault.
	if (ctx.adoptConfig && paths.some((path) => !ctx.tree.get(path))) return paths;
	const rest: string[] = [];
	const ready: { path: string; rec: TreeRecord | undefined; op: CommitOp; mtime: number; hash: string; size: number }[] = [];
	const unknown = paths.some((path) => isOwnCode(ctx, path) && !ctx.tree.get(path) && !ctx.refused.has(path)) ? await ownCodeOnServer(ctx) : null;
	for (const path of paths) {
		const rec = ctx.tree.get(path);
		const stat = await ctx.fs.stat(path);
		// Over the mobile-data limits: left for its own look, which waits too, before it's read or the server asked.
		// (Oxidian's own is asked about further down: what isn't sent at all waits for nothing.)
		const own = isOwnCode(ctx, path);
		if (stat && !own && (await ctx.transfers.waits(path, stat.size))) {
			rest.push(path);
			continue;
		}
		if (stat && stillStays(ctx, path, rec, stat)) {
			rest.push(path);
			continue;
		}
		const disk = await diskState(ctx, path, rec);
		const server = rec ? await remoteOf(ctx, rec) : (unknown?.get(path) ?? null);
		const step = plan(rec, disk, server);
		// Oxidian's own, which only an admin changes: not sent to be turned down (see `keepsOwnBuild`).
		const held = own && (server?.level === 'read' || (disk.exists && (await ctx.transfers.waits(path, disk.size))));
		const goes = !held && step.do === 'upload' && disk.exists && !ctx.refused.has(path) && (await ctx.leaving.mayGo(path, disk, disk.hash));
		if (!goes || (await ctx.ownUpdates?.mayGoUp(path, disk.hash, rec, server)) === false) {
			rest.push(path);
			continue;
		}
		const up = await ctx.transfers.upload(path);
		const after = await ctx.fs.stat(path);
		if (!after || after.mtime !== disk.mtime || after.size !== up.size) {
			rest.push(path);
			continue;
		}
		const op: CommitOp = { op: 'put', path, fileId: rec?.fileId, base: rec ? rec.version : null, hash: up.hash, size: up.size, mtime: after.mtime, chunks: up.chunks };
		ready.push({ path, rec, op, mtime: after.mtime, hash: up.hash, size: up.size });
	}
	if (ready.length < 2) return [...rest, ...ready.map((r) => r.path)];
	const results = await ctx.api.commit(
		ready.map((r) => r.op),
		ready.some((r) => !r.rec) ? ctx.notes.markerForCommit() : undefined
	);
	for (const [i, r] of ready.entries()) {
		const result = results[i];
		if (!result?.ok) {
			rest.push(r.path);
			continue;
		}
		await ctx.tree.set({ path: r.path, fileId: result.fileId, kind: 'blob', version: result.version, hash: r.hash, size: r.size, mtime: r.mtime });
		await keepBase(ctx, r.path, result.fileId);
		ctx.leaving.went(r.path);
		ctx.progress.uploaded.files++;
	}
	// New files among them are held until this device's next mark (see `upload`).
	if (ready.some((r, i) => !r.rec && results[i]?.ok)) ctx.notes.markAfterCommit();
	return rest;
}

/** Our new file met a server file at the same path that we didn't know about. */
async function syncBlobAgainst(ctx: Ctx, path: string, current: FileMeta, depth: number): Promise<void> {
	const disk = await diskState(ctx, path, undefined);
	if (disk.exists && disk.hash === current.hash) return record(ctx, path, current, disk);
	await conflict(ctx, path, undefined, disk, current, depth);
}

/**
 * @description Brings the server's version of the file at `path` down over what the plan saw there (`seen`).
 * → KEY: a download takes as long as the network does, and the file here may be saved, deleted or moved meanwhile. So
 *   where it goes is decided once it has all arrived (`Arrival`), and a file saved meanwhile stays where it is: what
 *   came down is kept beside it as a conflict copy, or merged into it when both are text. It's never thrown away to be
 *   fetched again, or a program that saves all the time would have it fetched for ever.
 * @param clash - the file here changed too, and can't be merged: it's moved to a conflict copy as this one arrives
 */
async function download(ctx: Ctx, path: string, remote: FileMeta, seen: DiskState, clash = false): Promise<void> {
	const rec = ctx.tree.get(path);
	if (rec && rec.fileId !== remote.fileId) await ctx.tree.delete(path);
	// The disk must still be what the plan saw; if it moved on, plan again instead of overwriting.
	const now = await ctx.fs.stat(path);
	// Nor is one fetched for a name it's being moved from: the look after the move brings it where it went.
	if (!now && (await ctx.comesLater(path))) return;
	if (!sameStat(now, seen.exists ? seen : null) || (!now && movesAlong(ctx, path))) return lookAgain(ctx, path);
	if (ctx.staging?.wants(path)) return ctx.staging.stage(path, remote, seen);

	const arrival = new Arrival(ctx, path, remote, seen, clash);
	try {
		const at = await ctx.transfers.download(remote, path, async () => {
			const to = await arrival.where();
			const { fileId, version, hash, size } = remote;
			if (ctx.gone && to?.path === path) await ctx.gone.comes({ path, fileId, kind: 'blob', version, hash, size });
			return to;
		});
		if (at) ctx.progress.downloaded.files++;
		if (at === path) {
			if (arrival.gaveWay) tellReplaced(ctx, path, arrival.gaveWay);
			return await arrived(ctx, path, remote, arrival.moved);
		}
		if (at) return await keptBeside(ctx, path, at, remote);
	} catch (e) {
		await afterFailing(ctx, path);
		throw e;
	} finally {
		// Told even if the file that replaces it failed to land: the person's own version is there now.
		if (arrival.moved) keptBoth(ctx, path, arrival.moved);
	}
	if (arrival.comesLater) return;
	if (arrival.edits) return staysAsEdit(ctx, path, remote, arrival.edits.whole);
	if (arrival.same) return record(ctx, path, remote, arrival.same);
	// (Nowhere after all: a stand-in it was about to replace stays one.)
	const left = ctx.tree.get(path);
	if (left?.swap) await ctx.tree.set({ ...left, swap: undefined });
	await lookAgain(ctx, path);
}

/**
 * @description Whether the file at `path`, gone from there, is brought to its new name by the look after a move that waits.
 * → KEY: only one this device has a record of. The look goes by the record; a file still new here has none, so one not
 *   fetched, or dropped once it came, is never asked for again: the log is read past it. (A folder renamed during a
 *   first sync lost every file still to come into it.) Such a file goes where the server has it.
 */
const movesAlong = (ctx: Ctx, path: string): boolean => !!ctx.tree.get(path) && ctx.movingFrom(path);

/**
 * The server's version is in place at `path`.
 * @param moved - the conflict copy that the file here was moved to for it
 */
async function arrived(ctx: Ctx, path: string, remote: FileMeta, moved: string | null = null): Promise<void> {
	const base = () => ctx.store.get<string>(`base:${remote.fileId}`);
	const aside = moved && (await ctx.fs.stat(moved));
	const [stat, before] = [(await ctx.fs.stat(path))!, aside && keepsBase(ctx, path, aside.size) ? await ctx.fs.readText(moved) : await base()];
	// → KEY: a program may have saved the file right after this came, with what it had read before, and that may be just as long. So a text that was here
	//   already is read for what it holds: taken for what came, it would go up later as if nothing had been taken out.
	const isIt = before === undefined || !keepsBase(ctx, path, remote.size) || (await ctx.transfers.hashFile(path)).hash === remote.hash;
	await ctx.tree.set({ path, fileId: remote.fileId, kind: 'blob', version: remote.version, hash: remote.hash, size: remote.size, mtime: isIt ? stat.mtime : -1 });
	if (ctx.gone) {
		await ctx.gone.came(path);
		await ctx.gone.others(path);
	}
	await keepBase(ctx, path, remote.fileId);
	let after = await base();
	if (after === undefined && before !== undefined && keepsBase(ctx, path, remote.size)) {
		// So that it can be told, what came is asked for once more. (RECOVER: it can't be had now. Then nothing is known of what both had, as ever.)
		after = await ctx.transfers.text(remote).catch(() => undefined);
		if (after !== undefined) await ctx.store.set(`base:${remote.fileId}`, after);
	}
	if (after !== undefined) ctx.justWritten.wrote(remote.fileId, before, after);
	ctx.events.emit('remote-file', { path, deleted: false });
}

/**
 * The server's version is in the conflict copy `copy`, and the file saved here meanwhile stays at `path`: recorded as an
 * edit of the server's version (a time no file has: see `lookAgain`), so the next look sends it.
 */
async function keptBeside(ctx: Ctx, path: string, copy: string, remote: FileMeta): Promise<void> {
	await ctx.tree.set({ path, fileId: remote.fileId, kind: 'blob', version: remote.version, hash: remote.hash, size: remote.size, mtime: -1 });
	await keepBase(ctx, path, remote.fileId, copy);
	keptBoth(ctx, path, copy);
	ctx.again(path);
}

/**
 * What was written into the stand-in at `path` is an edit of the whole file, and stays: recorded as one, so the next look sends it like any other.
 * @param whole - the server's version of it, where that is kept to merge with
 */
async function staysAsEdit(ctx: Ctx, path: string, remote: FileMeta, whole: string | null): Promise<void> {
	await ctx.tree.set({ path, fileId: remote.fileId, kind: 'blob', version: remote.version, hash: remote.hash, size: remote.size, mtime: -1 });
	if (whole !== null && !ctx.isExact(path)) await ctx.store.set(`base:${remote.fileId}`, whole);
	ctx.again(path);
}

function keptBoth(ctx: Ctx, path: string, copy: string): void {
	ctx.events.emit('conflict', { path, copy });
	ctx.again(copy);
}

/** Decides where a download goes once it has all arrived, by what the file at its path is by then. */
class Arrival {
	/** The conflict copy the file here was moved to, once it was. */
	moved: string | null = null;
	/** The copy kept of the file here, one plugins run from, that what came down takes the place of. */
	gaveWay: string | null = null;
	/** Where in `.oxidian/unsaved/` goes what a program wrote into the stand-in here (more than one: it wrote again right after). */
	private readonly apart: string[] = [];
	/** What was written into the stand-in here is an edit of the whole file (`staysAsEdit`): nothing is written over it. */
	edits: { whole: string | null } | null = null;
	/** The file here holds what came down already (another sync tool brought it): nothing to write. */
	same: DiskState | null = null;
	/** Another program took the file here away meanwhile (`Ctx.comesLater`): nothing is written now. */
	comesLater = false;
	private readonly began: number;

	constructor(
		private readonly ctx: Ctx,
		private readonly path: string,
		private readonly remote: FileMeta,
		private readonly seen: DiskState,
		/** The file here changed before the download too (see `download`). */
		private readonly clash: boolean
	) {
		this.began = ctx.clock.now();
	}

	/** Where it goes (`VaultFs.write` asks again when that has changed by then), or null: nowhere. */
	async where(): Promise<Landing | null> {
		const { ctx, path, remote } = this;
		const here = await ctx.fs.stat(path);
		if (!here) {
			// Moved in the vault, with the move queued behind this: written here, it would stay beside the moved file,
			// whose own look brings it down. Deleted: the server's version is the newer, and comes back (see `plan`).
			if ((this.comesLater = await ctx.comesLater(path)) || movesAlong(ctx, path)) return null;
			const rec = ctx.tree.get(path);
			if (rec && ctx.gone) await ctx.gone.comesBack([rec]);
			return { path, over: null };
		}
		const saved = await this.savedMeanwhile(here);
		if (this.same) return null;
		if (!saved && !this.clash) {
			await this.standInGives();
			return { path, over: here };
		}
		if (standsForText(ctx, path)) {
			this.edits = await editOfWhole(ctx, path, remote, here);
			if (this.edits) return null;
			// → KEY: moved, never copied and never removed, not even where a copy holds the same already. A program that keeps the file open goes on
			//   writing in it wherever it is by then (macOS, Linux): removed, those lines would be nowhere. On Windows the disk refuses this as long
			//   as the program has it open: then nothing was done, and there is no copy that says otherwise.
			const { copy } = await unsavedCopy(ctx, path, async () => false);
			this.apart.push(copy);
			await this.standInGives();
			await ctx.fs.rename(path, copy);
			tellApart(ctx, path, copy);
			return { path, over: null };
		}
		// A device taking the vault's settings: its own go to the backup, however late it saved them.
		if (adopting(ctx, path, ctx.tree.get(path))) {
			await backUpConfig(ctx, path, true);
			return { path, over: here };
		}
		// Never moved away, and no copy of it beside it either (see `giveWay`): it stays until the vault's replaces it.
		if (runsPlugins(ctx, path)) {
			this.gaveWay = await keepCopy(ctx, path);
			return { path, over: here };
		}
		// Two files made with one name, or one this person may not change: as for any clash, the server's has the path. So
		// too where the file here was an empty stand-in ("on demand"): what was saved into it isn't an edit of the
		// server's version, and would take the name from it, for everyone.
		const rec = ctx.tree.get(path);
		const theirsStays = !saved || !rec || !!rec.placeholder || remote.level === 'read';
		if (theirsStays && !this.moved) {
			const copy = await conflictPath(ctx, path);
			await this.standInGives();
			await ctx.fs.rename(path, copy);
			this.moved = copy;
			if (!rec?.placeholder) await ctx.tree.delete(path);
			return { path, over: null };
		}
		if (!this.clash && (await mergeable(ctx, path, remote))) return null;
		// The server doesn't say who saved what came down, so its copy is named for whose version it clashed with.
		return { path: await conflictPath(ctx, path, `with ${ctx.label}`), over: null };
	}

	/**
	 * A stand-in's record says that the whole file takes its place, before it goes: with nothing at the path for a moment,
	 * and Obsidian ending just then, it would be read as deleted here (for everyone). A whole file needs no such word: its
	 * record is older than the server's version, so it comes down again. With it goes where what was written there is moved to: ended before that
	 * was told, the next start tells it (`settleSwap`).
	 */
	private async standInGives(): Promise<void> {
		const { ctx, path, remote } = this;
		const rec = ctx.tree.get(path);
		if (!rec?.placeholder) return;
		await ctx.tree.set({ ...rec, swap: { to: { version: remote.version, hash: remote.hash, size: remote.size }, text: '', ...(this.apart.length ? { apart: [...this.apart] } : {}) } }, true);
	}

	/**
	 * Whether the file here holds something else than the plan saw. By its content when its time can't tell: a time
	 * changed with nothing in it (a backup tool), or two saves within what the disk's times tell apart (`RACY_MS`).
	 */
	private async savedMeanwhile(here: Stat): Promise<boolean> {
		const { seen } = this;
		const looksSame = seen.exists && sameStat(here, seen);
		if (looksSame && (!seen.hash || Math.abs(here.mtime - this.began) >= RACY_MS)) return false;
		const disk = await diskState(this.ctx, this.path, undefined);
		if (!disk.exists) return true;
		if (disk.hash === this.remote.hash) this.same = disk;
		return !seen.exists || disk.hash !== seen.hash;
	}
}

/**
 * The texts that are always saved whole: those a person edits in Obsidian itself, and pictures and pages, which a program makes anew each time.
 * What programs add to (a log, a list, a table) is any other text.
 */
const SAVED_WHOLE = new Set(['md', 'canvas', 'base', 'svg', 'html', 'htm']);

/** Whether the file at `path` is a text that programs write a line at a time, or whole: only what was written tells which. */
export const isProgramsText = (ctx: Ctx, path: string): boolean => isText(classify(ctx, path), path) && !SAVED_WHOLE.has(extensionOf(path));

/**
 * Whether the file at `path` is an empty stand-in ("on demand") of a text that programs write. What one adds to it (a line of a log, mostly) is no
 * change of that text: it found nothing there. Sent, that line would replace the whole file for everyone.
 * → NOTE: any other kind that is written there is a new version of it, as a picture is saved whole.
 */
export const standsForText = (ctx: Ctx, path: string): boolean => !!ctx.tree.get(path)?.placeholder && isProgramsText(ctx, path);

/** Tells that what was written into the stand-in at `path` is at `copy` now. */
export function tellApart(ctx: Ctx, path: string, copy: string): void {
	ctx.apartTold.add(copy);
	ctx.events.emit('unsaved', { path, copy, standIn: true });
}

/** How many of a text's lines another one must still have, in their order, to be an edit of it. */
const LINES_KEPT = 3 / 4;
/** So many lines may differ at most: past that, comparing them takes a phone too much memory. */
const LINES_COMPARED = 1000;

/**
 * @description Whether a text is a change of the whole file `whole`, and not something of its own: it begins with all of it, or most of its lines are there.
 * → KEY: when in doubt it's none. Taken for an edit it replaces the file for everyone; taken for none it's kept on this device, and the person is told.
 */
export function isEditOf(whole: string, text: string): boolean {
	if (text.startsWith(whole)) return true;
	const lines = splitLines(whole);
	const kept = matchLines(lines, splitLines(text), LINES_COMPARED);
	return !!kept && kept.filter((at) => at >= 0).length >= lines.length * LINES_KEPT;
}

/**
 * @description Whether what was written into the stand-in at `path` is an edit of the whole file: a program that had read it before the stand-in took its
 *   place saved it whole.
 * → KEY: changed elsewhere since the stand-in is here, that program can't have read it as it is now: what it saved would take that change out again.
 *   Only a text that begins with all of the file is an edit then too. Told by what the server had when the stand-in came (`since`), not by the time
 *   of either file: another device's clock may be wrong, and a program may keep old times. (One that an older Oxidian put there doesn't say.)
 * @returns the server's version, where it's small enough to be kept to merge with (else `whole` is null); or null: it's no edit
 */
async function editOfWhole(ctx: Ctx, path: string, remote: FileMeta, here: Stat): Promise<{ whole: string | null } | null> {
	// (A line in a long log, almost always: nothing is asked for.)
	if (here.size < remote.size / 2) return null;
	// (With no pieces to compare it by, there is no telling: none.)
	if (remote.size > BASE_TEXT_MAX) return remote.chunks?.length && (await beginsWith(ctx, path, remote.chunks)) ? { whole: null } : null;
	const [whole, text] = [await ctx.transfers.text(remote), await ctx.fs.readText(path)];
	const asItWas = ctx.tree.get(path)?.placeholder?.since === remote.hash;
	return (asItWas ? isEditOf(whole, text) : text.startsWith(whole)) ? { whole } : null;
}

/** Whether the file at `path` begins with these pieces: told by their hashes, as a large file isn't fetched again for it. */
async function beginsWith(ctx: Ctx, path: string, pieces: readonly { hash: string; size: number }[]): Promise<boolean> {
	let [n, at, piece] = [0, 0, new Uint8Array(pieces[0]?.size ?? 0)];
	for await (const bytes of ctx.fs.read(path)) {
		for (let from = 0; from < bytes.length && n < pieces.length; ) {
			const part = bytes.subarray(from, from + piece.length - at);
			piece.set(part, at);
			[from, at] = [from + part.length, at + part.length];
			if (at < piece.length) continue;
			if ((await sha256(piece)) !== pieces[n].hash) return false;
			[n, at] = [n + 1, 0];
			piece = new Uint8Array(pieces[n]?.size ?? 0);
		}
		if (n === pieces.length) return true;
	}
	return n === pieces.length;
}

/** Whether the file here and the server's can be merged line by line: both text, with the text they last agreed on. */
async function mergeable(ctx: Ctx, path: string, remote: FileMeta): Promise<boolean> {
	const rec = ctx.tree.get(path);
	if (!rec || rec.placeholder || !keepsBase(ctx, path, remote.size)) return false;
	return (await ctx.store.get<string>(`base:${rec.fileId}`)) !== undefined;
}

async function record(ctx: Ctx, path: string, remote: FileMeta, disk: DiskState): Promise<void> {
	if (!disk.exists) return;
	await ctx.tree.set({ path, fileId: remote.fileId, kind: 'blob', version: remote.version, hash: remote.hash, size: remote.size, mtime: disk.mtime });
	await keepBase(ctx, path, remote.fileId);
}

/**
 * @description The vault's version of a file plugins run from takes the place of this device's different one, a copy of
 *   which is kept in `.oxidian/unsaved/`. The file itself stays where it is until the new one replaces it: at once for
 *   the list of plugins, for a plugin's code once all of its files are here (see `PluginStaging`).
 * → KEY: never a conflict copy beside it. That moves the file away first, and with it the plugin, for as long as the
 *   new one takes to come; a copy left in a plugin's folder also went to every device as a file of its own.
 * @returns where the copy is, or null when it was kept already (looked at again while the new file waits)
 */
async function giveWay(ctx: Ctx, path: string, remote: FileMeta): Promise<string | null> {
	// → GOTCHA: looked at before the copy is made, never after: a save in between is then a change `download` finds, which
	//   has the file looked at again. After, that save would pass for what was copied, and be lost.
	const before = await ctx.fs.stat(path);
	let kept: string | null = null;
	if (!ctx.staging?.replaces(path, remote, before)) {
		// Over the mobile-data limits: asked before the copy is made, which would otherwise be made again at each pass.
		await ctx.staging?.allow(path, remote);
		kept = await keepCopy(ctx, path);
	}
	await download(ctx, path, remote, diskOf(before));
	return kept;
}

/**
 * Text: three-way merge against the last agreed text. Otherwise, or on a clash: a conflict copy. A file plugins run
 * from gives way to the vault's instead (see `giveWay`). `disk`: as planned.
 */
async function conflict(ctx: Ctx, path: string, rec: TreeRecord | undefined, disk: DiskState, remote: FileMeta, depth: number): Promise<void> {
	// Over the mobile-data limits, before any step: refused after the rename, the copy would go unannounced and the
	// server's file unrecorded here.
	await ctx.staging?.allow(path, remote);
	if (adopting(ctx, path, rec)) {
		// Copied, not moved: the file stays in place until the vault's version replaces it (a plugin's code goes
		// in only with the rest of its files, see `PluginStaging`), so the plugin can always load.
		// (Looked at before that: see `giveWay`.)
		const before = await ctx.fs.stat(path);
		await backUpConfig(ctx, path, true);
		await download(ctx, path, remote, diskOf(before));
		return;
	}
	if (runsPlugins(ctx, path)) {
		const copy = await giveWay(ctx, path, remote);
		if (copy) tellReplaced(ctx, path, copy);
		return;
	}
	const cls = classify(ctx, path);
	if (rec && isText(cls, path) && remote.size <= BASE_TEXT_MAX && !ctx.isExact(path)) {
		const base = await ctx.store.get<string>(`base:${rec.fileId}`);
		if (base !== undefined) {
			// → KEY: ours is read last: theirs takes a request, and a save made here during it would be written over.
			const theirs = await ctx.transfers.text(remote);
			await whileEmpty(ctx, path);
			if (await putBackIn(ctx, path, rec)) return;
			const ours = (await ctx.fs.stat(path)) ? await ctx.fs.readText(path) : null;
			const merged = ours === null ? null : merge3(base, ours, theirs);
			if (merged && 'text' in merged && checkStructured(path, merged.text)) {
				// Saved again in the moment since it was read: planned again.
				if (!(await ctx.fs.replaceText(path, ours!, merged.text))) return lookAgain(ctx, path);
				await ctx.gone?.others(path);
				await ctx.tree.set({ ...rec, version: remote.version, hash: remote.hash, size: remote.size, mtime: -1 });
				ctx.justWritten.wrote(rec.fileId, ours!, merged.text);
				await ctx.store.set(`base:${rec.fileId}`, theirs);
				if (merged.text !== theirs) await upload(ctx, path, ctx.tree.get(path), depth);
				else await syncBlob(ctx, path, remote, depth + 1);
				return;
			}
		}
	}
	// Past a cap, it waits: asked before the download, which would be for nothing at every pass. (What was in a text's stand-in is no copy
	// in the vault: see `moveWritten`.)
	if (!standsForText(ctx, path)) mayConflict(ctx, path);
	// Looked at again, not planned again: a merge tried above took a request, and a program that saves all the time
	// would have it planned again for ever.
	const now = await ctx.fs.stat(path);
	const seen: DiskState = !now ? { exists: false } : disk.exists && sameStat(now, disk) ? disk : { exists: true, hash: '', size: now.size, mtime: now.mtime };
	await download(ctx, path, remote, seen, true);
}

const adopting = (ctx: Ctx, path: string, rec: TreeRecord | undefined) => ctx.adoptConfig && !rec && ctx.adoptPaths.has(path);

/**
 * Admin-only settings files Obsidian writes by itself when it opens a vault, whatever the person chose. One the
 * vault doesn't have isn't this device's setting: a device taking the vault's settings doesn't move it aside as a
 * "differing" one (it simply goes up, or stays here when only an admin may add it, unreported).
 * → NOTE: only the admin-only ones need naming: Obsidian's other defaults (`app.json`, `appearance.json`,
 *   `core-plugins.json`) are personal, which a joining device sends as usual, and `workspace.json` is per device.
 */
const OBSIDIAN_MADE = ['types.json'];
const obsidianMade = (ctx: Ctx, path: string) => OBSIDIAN_MADE.some((name) => path === `${ctx.configDir}/${name}`);

/** Moves (or copies) this device's own copy of a settings file to the backup (never synced), replacing an older one. */
async function backUpConfig(ctx: Ctx, path: string, copy = false): Promise<void> {
	const to = CONFIG_BACKUP + path;
	if (copy) await ctx.fs.write(to, ctx.fs.read(path));
	else {
		if (await ctx.fs.stat(to)) await ctx.fs.remove(to, false);
		await ctx.fs.rename(path, to);
	}
	ctx.configAdopted.push(path);
}

/**
 * @description Keeps a text file's synced content as the base the next clash is merged against (`base:<fileId>`),
 *   when it is text and at most `BASE_TEXT_MAX`. Its record must already describe that content.
 * → KEY: only that content will do. With a save made here since as the base, the next merge would take the save for what
 *   both had, and the other version, which lacks it, for its removal: gone, with nobody told. The base unknown, the two
 *   are kept as a clash instead.
 * @param from - the file that holds it, when that isn't the one at `path` (changed here meanwhile)
 */
export async function keepBase(ctx: Ctx, path: string, fileId: string, from = path): Promise<void> {
	const rec = ctx.tree.get(path);
	// An exact folder's files have no base, one kept from before it was exact included: older than the record, it would
	// merge wrongly once the folder is an ordinary one again.
	if (ctx.isExact(path)) return ctx.store.delete(`base:${fileId}`);
	if (!rec || !keepsBase(ctx, path, rec.size)) return;
	const text = (await ctx.fs.stat(from)) ? await ctx.fs.readText(from) : null;
	const synced = text !== null && (from !== path || sameStat(await ctx.fs.stat(path), rec));
	if (synced) await ctx.store.set(`base:${fileId}`, text);
	else await ctx.store.delete(`base:${fileId}`);
}

/** Whether a file is merged line by line, so its synced text is kept: text, small enough, and not in an exact folder. */
const keepsBase = (ctx: Ctx, path: string, size: number): boolean => size <= BASE_TEXT_MAX && isText(classify(ctx, path), path) && !ctx.isExact(path);
