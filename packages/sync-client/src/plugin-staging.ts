import { pluginCodeDir } from '@oxidian/paths';
import { manifestProtocol, PROTOCOL_VERSION, type FileMeta } from '@oxidian/protocol';
import type { Ctx } from './context';
import type { DiskState } from './planner';
import { isOwnCode, keepCopy, manifestVersion, MARKS_ITS_UPDATES, neededToStart, ownCodeDir, tellReplaced, TO_COMPARE } from './plugin-code';
import type { Entry, Landing, LocalStore, Stat } from './ports';

/**
 * Store keys: the paths staged (a plain list, which every build of Oxidian reads: a device may go back to an older
 * one), what each of them is (`Staged`), and the plugin folders whose files are being put in place right now.
 */
const STORE_KEY = 'staged-plugins';
const STAGED_FILES = 'staged-plugin-files';
const PLACING = 'placing-plugins';
const STAGING = '.oxidian/staging/';
/** Tries (each pull or pass) a plugin's update waits before the person is told. */
const TELL_AFTER = 10;

/** A code file waiting in staging. */
interface Staged {
	/** The server's file it is. */
	remote: FileMeta;
	/** The file in place when it was staged, which it replaces. */
	seen: DiskState;
}

/** A build of Oxidian as its manifest describes it. */
interface OwnBuild {
	/** The manifest's `version`, or null when it has none. */
	version: string | null;
	/** The protocol it speaks (see `manifestProtocol`); null when its manifest can't be read. */
	protocol: number | null;
}

/** A code file its plugin waits for (see `PluginStaging.takeLeft`): `remote` as the server last gave it, when it's known. */
export interface LeftStaged {
	path: string;
	remote: FileMeta | null;
}

/**
 * A plugin's new code files are fetched into `.oxidian/staging/` first and put in place together, once every one
 * that changed has arrived: Obsidian starting (or a restart on a phone) mid-update never loads a new `main.js` with
 * an old `manifest.json`. Until then the files in place, and the tree, stay the old version.
 *
 * Putting them in place can itself be cut short (a phone closes Obsidian at any moment), so:
 * - the manifest goes last. Stopped before it, the plugin still loads, as the old manifest over the new code;
 * - the staged files stay until all are in place, and the store says which plugin was being placed: the next start
 *   finishes it before anything else (`resume`), without the network.
 *
 * Oxidian's own folder goes the same way, with one more rule: a build that speaks another protocol than this
 * engine's is never put in place, as it couldn't sync with this vault's server (see `ownBuild`). Once its own code
 * is in place, 'self-updated' says so, since Obsidian keeps running the old code until Oxidian is reloaded.
 */
export class PluginStaging {
	private staged = new Map<string, Staged>();
	/**
	 * Files that keep their plugin waiting and that nothing else brings: staged before a restart and no longer whole
	 * here, or held by the mobile-data limits. Each pass tries them.
	 */
	private left = new Map<string, FileMeta | null>();
	/** Plugin folders whose files were being put in place: finished at the next start if this one ends first. */
	private placing = new Set<string>();
	/** How many tries in a row each plugin folder has waited; the person is told once, at `TELL_AFTER`. */
	private held = new Map<string, number>();
	/** Oxidian's own folder. */
	private readonly ownDir: string;
	/** The held build of Oxidian the person was last told about (its version and protocol), so it's said once. */
	private toldOwn: string | null = null;
	/** Whether the build of Oxidian that is whole in staging was held for its protocol at the last `flush`. */
	private ownHeld = false;
	/** Whether something was staged since `takeNew` was last asked. */
	private isNew = false;

	constructor(private readonly ctx: Ctx) {
		this.ownDir = ownCodeDir(ctx);
	}

	/**
	 * @description Takes up what an earlier start left: files staged whole are staged again, and a plugin whose files
	 *   were being put in place is finished. Needs no network. Everything else staged before is `takeLeft`'s.
	 * → NOTE: a plugin only staged isn't placed here: more of its files may be in the part of the server's log this
	 *   device hasn't read, so it waits for `flush` as always.
	 */
	async resume(): Promise<void> {
		const files = (await this.ctx.store.get<Record<string, Staged>>(STAGED_FILES)) ?? {};
		for (const path of (await this.ctx.store.get<string[]>(STORE_KEY)) ?? []) this.left.set(path, files[path]?.remote ?? null);
		this.placing = new Set((await this.ctx.store.get<string[]>(PLACING)) ?? []);
		if (!this.left.size) {
			// Everything went in, and only the note that it was going in is left.
			if (this.placing.size) {
				this.placing.clear();
				await this.savePlacing();
			}
			return;
		}

		for (const path of [...this.left.keys()]) {
			const known = files[path];
			if (!known || !(await this.usable(path, known.remote))) continue;
			this.staged.set(path, known);
			this.left.delete(path);
		}
		for (const dir of [...this.placing]) {
			if ((await this.missingFrom(dir)).length) continue;
			try {
				await this.place(dir, this.stagedIn(dir));
			} catch (e) {
				// REPORT: sync starts all the same (nothing else can mend this), and the first pass tries again.
				this.ctx.events.emit('error', { message: `Couldn't finish putting a plugin's update in place: ${messageOf(e)}` });
			}
		}
		await this.save();
	}

	/**
	 * Whether `remote` is on this disk whole: in staging, or in place already (a start cut short after it went in).
	 * Never throws: a file that can't be read now is fetched again.
	 */
	private async usable(path: string, remote: FileMeta): Promise<boolean> {
		try {
			return (await this.holdsWhole(STAGING + path, remote)) || (await this.holdsWhole(path, remote));
		} catch (e) {
			// REPORT: the next pass fetches it again.
			this.ctx.events.emit('error', { message: `Couldn't read a staged plugin file: ${messageOf(e)}`, path });
			return false;
		}
	}

	has(path: string): boolean {
		return this.staged.has(path);
	}

	/** Whether anything waits in staging to go in. */
	get any(): boolean {
		return this.staged.size > 0;
	}

	/** Whether anything waits in staging that came there since this was last asked. */
	takeNew(): boolean {
		const isNew = this.isNew && this.any;
		this.isNew = false;
		return isNew;
	}

	/** Whether the server's `remote` is what waits in staging for `path`. */
	holds(path: string, remote: FileMeta): boolean {
		return this.staged.get(path)?.remote.hash === remote.hash;
	}

	/** Whether the server's `remote` waits in staging to replace exactly the file now at `path` (`now`: its stat). */
	replaces(path: string, remote: FileMeta, now: Stat | null): boolean {
		return now !== null && this.holds(path, remote) && sameFile(this.staged.get(path)!.seen, now);
	}

	wants(path: string): boolean {
		return pluginCodeDir(path, this.ctx.configDir) !== null;
	}

	/**
	 * Whether new code for the plugin in `dir` is on its way: staged, or still to be fetched again. Not a build of Oxidian
	 * held for its protocol: this one can't put it in place, only a newer one could.
	 */
	coming(dir: string): boolean {
		if (dir === this.ownDir && this.ownHeld) return false;
		return this.stagedIn(dir).length + this.leftIn(dir).length > 0;
	}

	/** The files plugins wait for that nothing else brings: the caller fetches each. */
	takeLeft(): LeftStaged[] {
		return [...this.left].map(([path, remote]) => ({ path, remote }));
	}

	/** One of `takeLeft`'s was looked at again without an error: nothing more to fetch for it. */
	async settled(path: string): Promise<void> {
		if (!this.left.delete(path)) return;
		await this.save();
	}

	/**
	 * @description The server has the file `fileId` as `file` now, or nowhere this device may see it (null: deleted, or
	 *   hidden). Whatever waits here to go in for it that is something else is dropped: another version of it, or one at
	 *   another path. To be called for every change the server tells of, before anything else is done about it.
	 * → KEY: put in place later, it would bring back a plugin that was removed or moved meanwhile, or put one file of a
	 *   version the vault has gone back from among the others, for good: the log is read past that change, and nothing
	 *   names the file again. The files staged for a plugin are all of the vault's present version only through this.
	 */
	async follow(fileId: string, file: FileMeta | null): Promise<void> {
		const outdated = (at: string, remote: FileMeta | null) => remote?.fileId === fileId && (at !== file?.path || remote.hash !== file.hash);
		const staged = [...this.staged].filter(([at, { remote }]) => outdated(at, remote));
		const left = [...this.left].filter(([at, remote]) => outdated(at, remote));
		if (!staged.length && !left.length) return;
		for (const [at] of staged) this.staged.delete(at);
		for (const [at] of left) this.left.delete(at);
		await this.save();
		await this.dropStale(staged.map(([at]) => ({ path: STAGING + at })));
	}

	/**
	 * @description Lets go of whatever waits here for the plugin in `dir`: other files were just put in its place.
	 * → KEY: the log is read past what is let go of, so the caller has each of these paths looked at again.
	 * @returns the paths let go of
	 */
	async letGo(dir: string): Promise<string[]> {
		const staged = this.stagedIn(dir);
		const paths = [...new Set([...staged, ...this.leftIn(dir)])];
		if (!paths.length) return [];
		for (const path of paths) {
			this.staged.delete(path);
			this.left.delete(path);
		}
		await this.save();
		await this.dropStale(staged.map((path) => ({ path: STAGING + path })));
		return paths;
	}

	/**
	 * @description Asks, before anything is done for it, whether the server's `remote` may be fetched now (the
	 *   mobile-data limits). One that must wait keeps the rest of its plugin waiting with it, whoever asked: a new
	 *   `manifest.json` is small enough to come where its `main.js` isn't.
	 * @throws what the limits throw (`WaitingForWifi`)
	 */
	async allow(path: string, remote: FileMeta): Promise<void> {
		try {
			await this.ctx.transfers.allow(path, remote.size);
		} catch (e) {
			if (this.wants(path)) {
				this.left.set(path, remote);
				await this.save();
			}
			throw e;
		}
	}

	async stage(path: string, remote: FileMeta, seen: DiskState): Promise<void> {
		// Already here (looked at again before it went in, or staged whole before a restart): not fetched again. One this
		// start staged itself isn't read again to know it: a plugin held for days is looked at each pass.
		const here = this.holds(path, remote) ? (await this.ctx.fs.stat(STAGING + path)) !== null : await this.holdsWhole(STAGING + path, remote);
		if (!here) {
			await this.allow(path, remote);
			await this.ctx.transfers.download(remote, STAGING + path);
			this.ctx.progress.downloaded.files++;
		}
		this.isNew ||= !this.holds(path, remote);
		this.staged.set(path, { remote, seen });
		// Kept until then: a fetch that fails after a restart is tried again on the next pass.
		this.left.delete(path);
		await this.save();
	}

	/**
	 * Puts each plugin's staged files in place, all of them in a row, unless one of its code files still waits to be
	 * fetched: then the whole plugin waits for the next try (but see `missingFrom`).
	 * @param waiting - the code files of the plugin in a folder that still have to come down (those left from before a
	 *   restart needn't be among them)
	 */
	async flush(waiting: (dir: string) => string[]): Promise<void> {
		this.ownHeld = false;
		if (!this.staged.size) return;
		const dirs = new Set([...this.staged.keys()].map((path) => pluginCodeDir(path, this.ctx.configDir)!));
		for (const dir of [...this.held.keys()]) if (!dirs.has(dir)) this.held.delete(dir);
		for (const dir of dirs) {
			const paths = this.stagedIn(dir);
			const missing = await this.missingFrom(dir, waiting(dir));
			if (missing.length) {
				if (this.hold(dir)) this.tell(dir, missing.filter((path) => !this.staged.has(path)).sort(), 'fetch');
				continue;
			}
			// This engine syncs, and the server answers only a client of its own protocol: the server speaks ours.
			const build = dir === this.ownDir ? await this.ownBuild(dir) : null;
			if (build && build.protocol !== PROTOCOL_VERSION) {
				this.ownHeld = true;
				this.tellOwnHeld(build);
				continue;
			}
			await this.place(dir, paths);
		}
		await this.save();
	}

	/**
	 * @description Removes files in staging that nothing waits for any more (another pairing's, or a build's that
	 *   kept its list elsewhere): a plugin's code is megabytes, and nothing else ever clears them. One that can't be
	 *   removed is reported, and tried again at the next scan.
	 * → KEY: only once what waits is saved, and never throwing. A file that can't be removed would keep a version that is
	 *   in place, or dropped, in the saved list, and the next start would put it in over whatever came since.
	 * @param entries - the files on the disk, as a scan just listed them, or those that were just let go
	 */
	async dropStale(entries: readonly Pick<Entry, 'path'>[]): Promise<void> {
		for (const { path } of entries) {
			if (!path.startsWith(STAGING)) continue;
			const code = path.slice(STAGING.length);
			if (this.staged.has(code) || this.left.has(code)) continue;
			try {
				await this.ctx.fs.remove(path, false);
			} catch (e) {
				this.ctx.events.emit('error', { message: `Couldn't clear a file left in staging: ${messageOf(e)}`, path });
			}
		}
	}

	/**
	 * @description Puts one plugin's staged files (`paths`) in place, the manifest last, and records them. A file that
	 *   was changed here after it was staged gives way, a copy of it kept (`takeOut`). A write that fails puts the old
	 *   files back, and the plugin is tried again next time.
	 */
	private async place(dir: string, paths: string[]): Promise<void> {
		const todo: string[] = [];
		for (const path of codeFirst(paths)) {
			const staged = this.staged.get(path)!;
			const now = await this.ctx.fs.stat(path);
			const changed = now !== null && !sameFile(staged.seen, now);
			// Put there by a start that was cut short before it was recorded.
			if (changed && (await this.holdsWhole(path, staged.remote))) continue;
			if (!(await this.ctx.fs.stat(STAGING + path))) {
				// Its staged copy is gone (a clean-up tool, say): fetched again, and the whole plugin waits for it.
				this.staged.delete(path);
				this.left.set(path, staged.remote);
				continue;
			}
			todo.push(path);
		}
		if (paths.some((path) => this.left.has(path))) return;

		this.placing.add(dir);
		await this.savePlacing();
		const main = todo.find((path) => path === `${this.ownDir}/main.js`);
		const notPlaced = main && (await this.ctx.ownUpdates?.placing(await this.ctx.fs.readText(STAGING + main)));
		const failed = await this.write(todo);
		this.placing.delete(dir);
		if (failed) {
			// (It stays staged, and goes in over whatever is there by then.)
			if (notPlaced) await notPlaced();
			await this.savePlacing();
			if (this.hold(dir)) this.tell(dir, [failed], 'write');
			return;
		}
		this.held.delete(dir);
		for (const path of paths) {
			const { remote } = this.staged.get(path)!;
			const stat = (await this.ctx.fs.stat(path))!;
			await this.ctx.tree.set({ path, fileId: remote.fileId, kind: 'blob', version: remote.version, hash: remote.hash, size: remote.size, mtime: stat.mtime });
			this.staged.delete(path);
		}
		await this.save();
		// After it: until here a start that is cut short finds the plugin still being placed, and finishes it.
		await this.savePlacing();
		await this.dropStale(paths.map((path) => ({ path: STAGING + path })));
		for (const path of todo) this.ctx.events.emit('remote-file', { path, deleted: false });
		if (dir === this.ownDir && todo.length) {
			this.toldOwn = null;
			this.ctx.events.emit('self-updated', { version: (await this.ownBuild(dir))?.version ?? null });
		}
	}

	/**
	 * @description Writes the staged files over the ones in place, in this order. When one fails, every file goes back
	 *   to what it was, so the plugin is never left half new.
	 * @returns the path that couldn't be written, or null when all were
	 */
	private async write(paths: string[]): Promise<string | null> {
		// The old files are kept in memory (plugin code is a few megabytes).
		const old = new Map<string, Uint8Array[] | null>();
		let at = paths[0];
		try {
			for (const path of paths) {
				at = path;
				await this.ctx.fs.write(path, this.ctx.fs.read(STAGING + path), () => this.takeOut(path, old));
			}
			return null;
		} catch (e) {
			this.ctx.events.emit('error', { message: `Couldn't put plugin files in place: ${messageOf(e)}`, path: at });
			// They stay staged: tried again next time without fetching them again. The other plugins go ahead.
			await this.putBack(old);
			return at;
		}
	}

	/**
	 * @description Readies the file in place at `path` for the staged one to replace it, right before that: its bytes go into
	 *   `old`, to put back when a write fails (null: there is none). One changed here since the new one was staged over it
	 *   gives way, and a copy of it is kept.
	 * → KEY: the answer names the very file this looked at, and only that one is replaced (`VaultFs.write`): saved again in
	 *   that moment, it is taken again, so what is saved there then is kept too.
	 */
	private async takeOut(path: string, old: Map<string, Uint8Array[] | null>): Promise<Landing> {
		const { seen } = this.staged.get(path)!;
		const now = await this.ctx.fs.stat(path);
		if (now && !sameFile(seen, now)) tellReplaced(this.ctx, path, await keepCopy(this.ctx, path));
		old.set(path, now && (await collect(this.ctx.fs.read(path))));
		return { path, over: now };
	}

	/**
	 * Puts the old files back after a write failed, whatever it left in their places: the old one, nothing, one cut off,
	 * or the new one after all.
	 * → KEY: the last one touched first. Only that one, whose write failed, can be missing, and it may be the manifest: a plugin
	 *   without it isn't listed by Obsidian. Closed while megabytes of code were put back before it, Oxidian was gone for good.
	 * → GOTCHA: only a file found or put back here as it was counts as looked at (`seen`). Any other may hold what the
	 *   person saved meanwhile, and is found changed at the next try, which keeps a copy of it.
	 */
	private async putBack(old: ReadonlyMap<string, Uint8Array[] | null>): Promise<void> {
		for (const [path, bytes] of [...old].reverse()) {
			try {
				if (!(await this.isStill(path, bytes))) await this.restore(path, bytes);
				// (Looked at before it's read: saved in between, or since it was put back, it isn't the old one any more.)
				const now = await this.ctx.fs.stat(path);
				if (await this.isStill(path, bytes)) this.staged.get(path)!.seen = diskOf(now);
			} catch (e) {
				this.ctx.events.emit('error', { message: `Couldn't put back the old ${path}: ${messageOf(e)}`, path });
			}
		}
	}

	/** Puts the old file (`bytes`; null: none) back at `path`, over whatever is there by then. */
	private async restore(path: string, bytes: Uint8Array[] | null): Promise<void> {
		const { remote } = this.staged.get(path)!;
		const giveWay = async (): Promise<Landing> => {
			// Neither the old one nor the new: cut off, or just saved by the person. There is no telling, so it is kept.
			const there = await this.ctx.fs.stat(path);
			if (there?.size && !(await this.holdsWhole(path, remote))) tellReplaced(this.ctx, path, await keepCopy(this.ctx, path));
			return { path, over: there };
		};
		if (bytes) await this.ctx.fs.write(path, each(bytes), giveWay);
		else {
			await giveWay();
			await this.ctx.fs.remove(path, false);
		}
	}

	/** Whether the file at `path` is exactly `bytes`; null: whether there is none. */
	private async isStill(path: string, bytes: Uint8Array[] | null): Promise<boolean> {
		if (!(await this.ctx.fs.stat(path))) return bytes === null;
		return bytes !== null && sameBytes(await collect(this.ctx.fs.read(path)), bytes);
	}

	/** Whether the file at `path` is there and is exactly `remote`'s content (read only when its size says it may be). */
	private async holdsWhole(path: string, remote: FileMeta): Promise<boolean> {
		const stat = await this.ctx.fs.stat(path);
		return stat?.size === remote.size && (await this.ctx.transfers.hashFile(path)).hash === remote.hash;
	}

	/** The staged code files of the plugin in `dir`. */
	private stagedIn(dir: string): string[] {
		return [...this.staged.keys()].filter((path) => pluginCodeDir(path, this.ctx.configDir) === dir);
	}

	/**
	 * What the plugin in `dir` waits for, of its files in `waiting` and those left from before: over a version that is in place, all of them.
	 * → KEY: where none is that could start, only what it can't start without. Kept back for its styles.css, a plugin would be nowhere on this
	 *   device for as long as that doesn't come; and once Obsidian is closed, Oxidian itself could fetch nothing any more.
	 */
	private async missingFrom(dir: string, waiting: readonly string[] = []): Promise<string[]> {
		const missing = [...new Set([...waiting, ...this.leftIn(dir)])];
		if (!missing.length || (await isStartable(this.ctx, dir))) return missing;
		return missing.filter((path) => neededToStart(dir).includes(path));
	}

	/** The code files of the plugin in `dir` that were staged once and must be fetched again. */
	private leftIn(dir: string): string[] {
		return [...this.left.keys()].filter((path) => pluginCodeDir(path, this.ctx.configDir) === dir);
	}

	/**
	 * The build of Oxidian this folder would hold once its staged files are in place: read from the staged
	 * `manifest.json`, or from the one in place when the manifest didn't change. Null when there's no manifest at all
	 * (Obsidian wouldn't load that folder anyway, so there's nothing to judge).
	 */
	private async ownBuild(dir: string): Promise<OwnBuild | null> {
		const manifest = `${dir}/manifest.json`;
		const from = this.staged.has(manifest) ? STAGING + manifest : manifest;
		if (!(await this.ctx.fs.stat(from))) return null;
		const text = await this.ctx.fs.readText(from);
		return { version: manifestVersion(text), protocol: manifestProtocol(text) };
	}

	/** Says once per held build that Oxidian's update can't be put in place here, and why. */
	private tellOwnHeld(build: OwnBuild): void {
		const key = `${build.version}|${build.protocol}`;
		if (this.toldOwn === key) return;
		this.toldOwn = key;
		this.ctx.events.emit('self-update-held', { ...build, serverProtocol: PROTOCOL_VERSION });
	}

	/** Counts one more try a plugin's update waited; true on the one when the person is told. */
	private hold(dir: string): boolean {
		const n = (this.held.get(dir) ?? 0) + 1;
		this.held.set(dir, n);
		return n === TELL_AFTER;
	}

	private tell(dir: string, paths: string[], reason: 'fetch' | 'write'): void {
		this.ctx.events.emit('plugin-waiting', { plugin: dir.slice(dir.lastIndexOf('/') + 1), files: paths.map((p) => p.slice(dir.length + 1)), reason });
	}

	private async save(): Promise<void> {
		// The details first: a list naming a path without them only means it's fetched again.
		await this.ctx.store.set(STAGED_FILES, Object.fromEntries([...this.staged]));
		await this.ctx.store.set(STORE_KEY, [...new Set([...this.staged.keys(), ...this.left.keys()])]);
	}

	private savePlacing(): Promise<void> {
		return this.ctx.store.set(PLACING, [...this.placing]);
	}
}

/**
 * @description Oxidian's own files were just replaced on this device while its engine wasn't running: what the store says
 *   of them is about the build before. The next start then decides anew whose build it is (`OwnUpdates.settle`), and puts
 *   nothing over it that was staged for the old one: with only some of an update's files here, that would mix two builds.
 * @param asked - the person had it put here: it stays when it is newer than the vault's, on a device that is only joining too
 */
export async function ownCodeReplaced(store: LocalStore, configDir: string, asked = false): Promise<void> {
	const others = (path: string) => !isOwnCode({ configDir }, path);
	const files = Object.entries((await store.get<Record<string, Staged>>(STAGED_FILES)) ?? {});
	await store.set(STAGED_FILES, Object.fromEntries(files.filter(([path]) => others(path))));
	await store.set(STORE_KEY, ((await store.get<string[]>(STORE_KEY)) ?? []).filter(others));
	await store.set(PLACING, ((await store.get<string[]>(PLACING)) ?? []).filter((dir) => dir !== ownCodeDir({ configDir })));
	if (asked) await store.set(TO_COMPARE, true);
	await store.delete(MARKS_ITS_UPDATES);
}

/** Whether the plugin in `dir` has on this disk what it can't start without. */
export async function isStartable({ fs }: Pick<Ctx, 'fs'>, dir: string): Promise<boolean> {
	for (const path of neededToStart(dir)) if (!(await fs.stat(path))) return false;
	return true;
}

/** A plugin's code files with its manifest last (see `PluginStaging`: stopped before it, the plugin still loads). */
function codeFirst(paths: readonly string[]): string[] {
	const isManifest = (path: string) => path.endsWith('/manifest.json');
	return [...paths.filter((p) => !isManifest(p)), ...paths.filter(isManifest)];
}

/** Whether the disk still holds the file `seen` describes, by its time and size. */
const sameFile = (seen: DiskState, now: Stat): boolean => seen.exists && seen.mtime === now.mtime && seen.size === now.size;

/** What a stat says of a file, as a plan's disk state (its content not read). */
export const diskOf = (stat: Stat | null): DiskState => (stat ? { exists: true, hash: '', size: stat.size, mtime: stat.mtime } : { exists: false });

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function collect(pieces: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
	const out: Uint8Array[] = [];
	for await (const p of pieces) out.push(p);
	return out;
}

/** Whether two files read in pieces are the same, wherever each was cut into pieces. */
function sameBytes(a: Uint8Array[], b: Uint8Array[]): boolean {
	const [x, y] = [joined(a), joined(b)];
	return x.length === y.length && x.every((byte, i) => byte === y[i]);
}

/** Pieces of a file as one. */
function joined(pieces: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0));
	let at = 0;
	for (const piece of pieces) {
		out.set(piece, at);
		at += piece.length;
	}
	return out;
}

async function* each(pieces: Uint8Array[]): AsyncGenerator<Uint8Array> {
	yield* pieces;
}
