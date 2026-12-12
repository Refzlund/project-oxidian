import { pluginCodeDir } from '@oxidian/paths';
import { manifestProtocol, OXIDIAN_PLUGIN_ID, PROTOCOL_VERSION, type FileMeta } from '@oxidian/protocol';
import type { Ctx } from './context';
import type { DiskState } from './planner';

const STORE_KEY = 'staged-plugins';
const STAGING = '.oxidian/staging/';
/** Tries (each pull or pass) a plugin's update waits before the person is told. */
const TELL_AFTER = 10;

interface Staged {
	remote: FileMeta;
	seen: DiskState;
}

/** A build of Oxidian as its manifest describes it. */
interface OwnBuild {
	/** The manifest's `version`, or null when it has none. */
	version: string | null;
	/** The protocol it speaks (see `manifestProtocol`); null when its manifest can't be read. */
	protocol: number | null;
}

/**
 * A plugin's new code files are fetched into `.oxidian/staging/` first and put in place together, once every one
 * that changed has arrived: Obsidian starting (or a restart on a phone) mid-update never loads a new `main.js` with
 * an old `manifest.json`. Until then the files in place, and the tree, stay the old version. The paths staged are
 * kept in the store, so after a restart part-way they're fetched again (the log has moved past them).
 *
 * Oxidian's own folder goes the same way, with one more rule: a build that speaks another protocol than this
 * engine's is never put in place, as it couldn't sync with this vault's server (see `ownBuild`). Once its own code
 * is in place, 'self-updated' says so, since Obsidian keeps running the old code until Oxidian is reloaded.
 */
export class PluginStaging {
	private staged = new Map<string, Staged>();
	/** Staged before a restart: fetched again on the next pass. */
	private left: string[] = [];
	/** How many tries in a row each plugin folder has waited; the person is told once, at `TELL_AFTER`. */
	private held = new Map<string, number>();
	/** Oxidian's own folder. */
	private readonly ownDir: string;
	/** The held build of Oxidian the person was last told about (its version and protocol), so it's said once. */
	private toldOwn: string | null = null;

	constructor(private readonly ctx: Ctx) {
		this.ownDir = `${ctx.configDir}/plugins/${OXIDIAN_PLUGIN_ID}`;
	}

	async load(): Promise<void> {
		this.left = (await this.ctx.store.get<string[]>(STORE_KEY)) ?? [];
	}

	has(path: string): boolean {
		return this.staged.has(path);
	}

	wants(path: string): boolean {
		return pluginCodeDir(path, this.ctx.configDir) !== null;
	}

	/** Paths staged before a restart and not staged again yet: the caller syncs each of them again. */
	takeLeft(): string[] {
		return this.left.filter((p) => !this.staged.has(p));
	}

	/** A path staged before a restart was looked at again without an error: nothing more to fetch for it. */
	async settled(path: string): Promise<void> {
		if (!this.left.includes(path)) return;
		this.left = this.left.filter((p) => p !== path);
		await this.save();
	}

	async stage(path: string, remote: FileMeta, seen: DiskState): Promise<void> {
		// Already here (a scan looked at the old file again, say, after it was put back): not fetched again.
		const had = this.staged.get(path);
		if (had && had.remote.hash === remote.hash && (await this.ctx.fs.stat(STAGING + path))) {
			this.staged.set(path, { remote, seen });
			return;
		}
		await this.ctx.transfers.download(remote, STAGING + path);
		this.ctx.progress.downloaded.files++;
		this.staged.set(path, { remote, seen });
		// Kept until then: a fetch that fails after a restart is tried again on the next pass.
		this.left = this.left.filter((p) => p !== path);
		await this.save();
	}

	/**
	 * Puts each plugin's staged files in place, all of them in a row, unless one of its code files still waits to be
	 * fetched (`waiting`): then the whole plugin waits for the next try.
	 */
	async flush(waiting: (path: string) => boolean): Promise<void> {
		if (!this.staged.size) return;
		const byDir = new Map<string, string[]>();
		for (const path of this.staged.keys()) {
			const dir = pluginCodeDir(path, this.ctx.configDir)!;
			byDir.set(dir, [...(byDir.get(dir) ?? []), path]);
		}
		for (const dir of [...this.held.keys()]) if (!byDir.has(dir)) this.held.delete(dir);
		for (const [dir, paths] of byDir) {
			if (waiting(dir)) {
				if (this.hold(dir)) this.tell(dir, await this.missing(dir, paths), 'fetch');
				continue;
			}
			// This engine syncs, and the server answers only a client of its own protocol: the server speaks ours.
			const build = dir === this.ownDir ? await this.ownBuild(dir) : null;
			if (build && build.protocol !== PROTOCOL_VERSION) {
				this.tellOwnHeld(build);
				continue;
			}
			const ready: string[] = [];
			for (const path of paths) {
				const { seen } = this.staged.get(path)!;
				const now = await this.ctx.fs.stat(path);
				// Changed here since it was planned: planned again rather than overwritten.
				if (seen.exists ? !now || now.mtime !== seen.mtime || now.size !== seen.size : !!now) {
					await this.drop(path);
					this.ctx.again(path);
				} else ready.push(path);
			}
			// The old files are kept in memory (plugin code is small): if one write fails, those already written go
			// back, so the plugin is never left half new.
			const old = new Map<string, Uint8Array[] | null>();
			for (const path of ready) old.set(path, (await this.ctx.fs.stat(path)) ? await collect(this.ctx.fs.read(path)) : null);
			const written: string[] = [];
			let failed: string | null = null;
			try {
				for (const path of ready) {
					failed = path;
					await this.ctx.fs.write(path, this.ctx.fs.read(STAGING + path));
					written.push(path);
				}
				failed = null;
			} catch (e) {
				const why = e instanceof Error ? e.message : String(e);
				this.ctx.events.emit('error', { message: `Couldn't put plugin files in place: ${why}`, path: failed ?? undefined });
				for (const path of written) {
					const bytes = old.get(path);
					await (bytes ? this.ctx.fs.write(path, each(bytes)) : this.ctx.fs.remove(path, false)).catch((r: unknown) =>
						this.ctx.events.emit('error', { message: `Couldn't put back the old ${path}: ${r instanceof Error ? r.message : String(r)}`, path })
					);
				}
				// Kept staged, as the files now are: tried again next time without fetching them again. The other
				// plugins go ahead.
				for (const path of ready) {
					const now = await this.ctx.fs.stat(path);
					this.staged.get(path)!.seen = now ? { exists: true, hash: '', size: now.size, mtime: now.mtime } : { exists: false };
				}
				if (this.hold(dir) && failed) this.tell(dir, [failed], 'write');
				continue;
			}
			this.held.delete(dir);
			for (const path of ready) {
				const { remote } = this.staged.get(path)!;
				const stat = (await this.ctx.fs.stat(path))!;
				await this.ctx.tree.set({ path, fileId: remote.fileId, kind: 'blob', version: remote.version, hash: remote.hash, size: remote.size, mtime: stat.mtime });
				await this.drop(path);
				this.ctx.events.emit('remote-file', { path, deleted: false });
			}
			if (dir === this.ownDir && ready.length) {
				this.toldOwn = null;
				this.ctx.events.emit('self-updated', { version: (await this.ownBuild(dir))?.version ?? null });
			}
		}
		await this.save();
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
		return { version: versionOf(text), protocol: manifestProtocol(text) };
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

	/** A plugin's code files that changed on the server but aren't staged yet. */
	private async missing(dir: string, staged: string[]): Promise<string[]> {
		const out: string[] = [];
		for (const name of ['main.js', 'manifest.json', 'styles.css']) {
			const path = `${dir}/${name}`;
			if (!staged.includes(path) && (this.ctx.progress.failed.has(path) || this.left.includes(path))) out.push(path);
		}
		return out;
	}

	private async drop(path: string): Promise<void> {
		this.staged.delete(path);
		await this.ctx.fs.remove(STAGING + path, false);
	}

	private save(): Promise<void> {
		return this.ctx.store.set(STORE_KEY, [...new Set([...this.staged.keys(), ...this.left])]);
	}
}

/** A manifest's `version` field, or null when the text isn't JSON or has no string version. */
function versionOf(manifestText: string): string | null {
	try {
		const version = (JSON.parse(manifestText) as { version?: unknown } | null)?.version;
		return typeof version === 'string' ? version : null;
	} catch {
		// RECOVER: an unreadable manifest has no version to name; `manifestProtocol` holds such a build back.
		return null;
	}
}

async function collect(pieces: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
	const out: Uint8Array[] = [];
	for await (const p of pieces) out.push(p);
	return out;
}

async function* each(pieces: Uint8Array[]): AsyncGenerator<Uint8Array> {
	yield* pieces;
}
