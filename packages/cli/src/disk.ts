/*
	──────────────────────────────
	            Disk
	──────────────────────────────
	The engine's vault (`VaultFs`) on an ordinary folder. The paths it is asked for come from a server's list of files, and
	what is in the folder comes from an agent, so neither is trusted: nothing outside the folder is ever read, written or
	followed to, whatever a name says and whatever links lie in the folder.

	→ KEY: every operation goes through `place`, which checks the path's words and then asks the disk where its folder really
	  is, right before the file is touched. A new operation must too.
	→ KEY: a folder that isn't there must never look like a folder whose files were deleted: `FolderGone` is thrown, and
	  nothing is concluded from it.
	→ NOTE: Node can't open a file relative to an open folder, so a program that swaps a folder for a link in the instant
	  between the check and the use could still win. Files are opened without following a link and compared with what was
	  checked, which leaves that race to a write's last rename.
*/
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readdir, readFile, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { nameProblem } from '@oxidian/paths';
import { randomId, utf8 } from '@oxidian/protocol';
import { LANDING_TRIES, sameStat, type Entry, type Landing, type Stat, type VaultFs } from '@oxidian/sync-client';

/** Bytes read from a file at a time. */
const PIECE = 1024 * 1024;
/** A file being written: beside where it goes, so putting it in place is one rename. */
const TEMP = /^\.[A-Za-z0-9_-]{16}\.oxidian-part$/;
const tempName = (): string => `.${randomId(12).slice(0, 16)}.oxidian-part`;
/** The engine's own folder at the top: the one hidden folder anything is written to. */
export const OWN_FOLDER = '.oxidian';
const TRASH = `${OWN_FOLDER}/trash`;
/** How long a file sync removed is kept in `.oxidian/trash`. */
const TRASH_DAYS = 30;
/** Files of one folder looked at at once. */
const LOOKS = 32;

/** Why the disk wouldn't touch a path. Its message is a whole sentence for an agent. */
export class DiskRefusal extends Error {
	constructor(
		readonly path: string,
		readonly reason: 'outside' | 'link' | 'hidden' | 'name' | 'case' | 'taken',
		message: string
	) {
		super(message);
	}
}

/** The synced folder itself isn't there (deleted, replaced by another, or its disk is gone), or another process joined it anew. */
export class FolderGone extends Error {
	constructor(readonly folder: string) {
		super(`The folder ${folder} is gone, was replaced by another one, or was joined anew. Nothing in the vault was deleted.`);
	}
}

/** A file as `list` found it. `ino`: the disk's own number for it, which a rename keeps. */
export interface DiskEntry extends Entry {
	ino: number;
}

export interface DiskOptions {
	/** What stays on this machine (`Ignored`): such folders aren't walked into. */
	ignored?: (path: string, folder: boolean) => boolean;
	/** Runs before each look at the whole folder: the ignore file may have changed. */
	refresh?: () => Promise<unknown>;
	/** Told what each such look found, before it's answered: some folders are only then known to be left alone. */
	learn?: (files: readonly Entry[], folders: Iterable<string>, skipped: Iterable<string>) => void;
	/** Told of a file that can't be here beside the ones there are (see `spelled`), and why. */
	cannotHold?: (path: string, why: string) => void;
	/** A file at this path marks the folder as the one that was joined; without it, the folder counts as gone. */
	marker?: string;
	/** The `id` that file must hold: another one says that another process joined the folder since, and has it now. */
	id?: string;
	/** Whether a hidden path (a name in it starts with a dot) is one this machine may change. Without it, none is. */
	hidden?: (path: string) => boolean;
	/** Paths the engine knows from an earlier run, for a disk that doesn't tell letter case apart (see `spelled`). */
	known?: Iterable<string>;
	platform?: NodeJS.Platform;
}

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | null)?.code ?? '';
/** Nothing is at a path: it, or a folder on the way, isn't there. */
const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(codeOf(e));
const statOf = (s: Stats): Stat => ({ size: s.size, mtime: Math.max(0, Math.floor(s.mtimeMs)) });
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * @description Why this computer can't hold a file of the vault under its name, or null when it can. Such a file isn't
 *   fetched, and is told to the agent.
 */
export function cannotHold(path: string, platform: NodeJS.Platform = process.platform): string | null {
	// Nearly every path: too short to hold a name that long (a UTF-16 unit takes three bytes at most).
	if (platform !== 'win32' && path.length <= 85) return null;
	const parts = path.split('/');
	if (platform === 'win32' && parts.some((p) => nameProblem(p) !== null)) return 'Windows can\'t hold a file with this name. It stays in the vault; ask for it to be renamed there.';
	if (parts.some((p) => p.length > 85 && utf8.encode(p).length > 255)) return 'This computer can\'t hold a file name this long. It stays in the vault; ask for it to be renamed there.';
	return null;
}

export class NodeFs implements VaultFs {
	/** Whether the disk takes `Plan.md` and `plan.md` for one file (Windows, macOS). */
	private caseless = false;
	private readonly platform: NodeJS.Platform;
	private repos: string[] = [];
	/** Links the last `list` met: never followed, so what they stand for isn't synced. */
	links: string[] = [];
	/** Files the last `list` couldn't read the names of (not UTF-8), as far as they can be shown. */
	unreadable: string[] = [];
	/** Folders the last `list` met, with the disk's number for each (a rename keeps it). */
	folders = new Map<string, number>();
	/**
	 * On a caseless disk, how the engine spells the paths it knows, by lower case. The vault may hold `Site/a.md` and
	 * `site/b.md`: one folder here, and `site/b.md` must be listed under the name it was given, or it would look deleted.
	 */
	private readonly spelled = new Map<string, string>();
	/** How this program left each file it wrote, moved or removed (see `isOwn`). */
	private readonly left = new Map<string, Stat | null>();
	/** Temporary files being written now; any other one is left from a process that was killed. */
	private readonly temps = new Set<string>();
	/** The marker as it was when it was last read and right (`here`). */
	private marked: Pick<Stats, 'ino' | 'size' | 'mtimeMs'> | null = null;

	private constructor(
		/** The folder's real path. */
		readonly root: string,
		private readonly options: DiskOptions
	) {
		this.platform = options.platform ?? process.platform;
	}

	/**
	 * @description Opens a folder that exists.
	 * @throws FolderGone when it doesn't
	 */
	static async open(folder: string, options: DiskOptions = {}): Promise<NodeFs> {
		let root: string;
		try {
			root = await realpath(folder);
		} catch (e) {
			if (isMissing(e)) throw new FolderGone(folder);
			throw e;
		}
		const fs = new NodeFs(root, options);
		await mkdir(join(root, OWN_FOLDER)).catch((e: unknown) => {
			if (codeOf(e) !== 'EEXIST') throw e;
		});
		if (!(await lstat(join(root, OWN_FOLDER))).isDirectory()) throw fs.linked(OWN_FOLDER);
		// An `.oxidian` that came with the folder from somewhere else isn't this program's to tidy.
		if (options.marker) await fs.here();
		fs.caseless = await lstat(join(root, OWN_FOLDER.toUpperCase())).then(
			() => true,
			() => false
		);
		if (fs.caseless) for (const path of options.known ?? []) fs.spelled.set(path.toLowerCase(), path);
		await fs.emptyTrash();
		await fs.clearParts(join(root, OWN_FOLDER));
		return fs;
	}

	// ── Where a path is ──

	/** @throws FolderGone unless the joined folder is still here */
	private async here(): Promise<void> {
		const { marker, id } = this.options;
		try {
			const at = marker ? join(this.root, marker) : this.root;
			const s = await lstat(at);
			if (!marker && s.isDirectory()) return;
			if (marker && s.isFile()) {
				const { ino, size, mtimeMs } = s;
				if (id === undefined || (this.marked && this.marked.ino === ino && this.marked.size === size && this.marked.mtimeMs === mtimeMs)) return;
				if (idIn(await readFile(at, 'utf8')) === id) {
					this.marked = { ino, size, mtimeMs };
					return;
				}
			}
		} catch (e) {
			if (!isMissing(e)) throw e;
		}
		throw new FolderGone(this.root);
	}

	/**
	 * What a path's words alone rule out. `change`: the file would be made, moved or removed, which nothing in a hidden
	 * folder ever is but in the engine's own, and in those the workspace was given (`DiskOptions.hidden`).
	 */
	private words(path: string, change: boolean): string[] {
		const parts = path.split('/');
		if (parts.some((p) => p === '' || p === '.' || p === '..' || p.includes('\0'))) throw new DiskRefusal(path, 'outside', `"${path}" isn't a path inside the folder.`);
		// On Windows a `\` or a `:` in a name leads somewhere else altogether, so this holds for reading too.
		const problem = cannotHold(path, this.platform);
		if (problem) throw new DiskRefusal(path, 'name', problem);
		if (change && parts[0] !== OWN_FOLDER && parts.some((p) => p.startsWith('.')) && !this.options.hidden?.(path)) throw new DiskRefusal(path, 'hidden', `"${path}" is hidden (a name starting with a dot); sync never writes there.`);
		return parts;
	}

	private same(a: string, b: string): boolean {
		const [x, y] = [a.normalize('NFC'), b.normalize('NFC')];
		return x === y || (this.caseless && x.toLowerCase() === y.toLowerCase());
	}

	/**
	 * @description Where a path is on the disk, and what is there now. Asked right before each use.
	 * @param use - `read`; `change`: it will be moved or removed; `make`: a file will be put there, in folders made if needed
	 * @returns `now` null: nothing there. `dir` null: nor its folder
	 * @throws DiskRefusal for a path that leaves the folder, by its words or through a link, or is one; FolderGone
	 */
	private async place(path: string, use: 'read' | 'change' | 'make'): Promise<{ at: string; dir: string | null; now: Stats | null }> {
		const parts = this.words(path, use !== 'read');
		await this.here();
		const name = parts.pop()!;
		const wanted = join(this.root, ...parts);
		if (use === 'make') await this.makeFolders(path, parts);
		let dir: string;
		try {
			dir = await realpath(wanted);
		} catch (e) {
			if (isMissing(e) && use !== 'make') return { at: join(wanted, name), dir: null, now: null };
			if (codeOf(e) === 'ELOOP') throw this.linked(path);
			throw e;
		}
		if (!this.same(dir, wanted)) throw this.linked(path);

		const at = join(dir, name);
		let now: Stats;
		try {
			now = await lstat(at);
		} catch (e) {
			if (isMissing(e)) return { at, dir, now: null };
			throw e;
		}
		if (now.isSymbolicLink()) throw this.linked(path);
		return { at, dir, now };
	}

	private linked(path: string): DiskRefusal {
		return new DiskRefusal(path, 'link', `"${path}" is a link, or inside one; links are never followed. Put the file itself there.`);
	}

	/** Makes the folders on the way to a file, one at a time: none through a link. */
	private async makeFolders(path: string, parts: string[]): Promise<void> {
		let at = this.root;
		for (const part of parts) {
			at = join(at, part);
			let s = await lstat(at).catch((e: unknown) => {
				if (isMissing(e)) return null;
				throw e;
			});
			if (!s) {
				await mkdir(at).catch((e: unknown) => {
					// Made meanwhile, by a file written beside this one.
					if (codeOf(e) !== 'EEXIST') throw e;
				});
				s = await lstat(at);
			}
			if (s.isSymbolicLink()) throw this.linked(path);
			if (!s.isDirectory()) throw new DiskRefusal(path, 'taken', `"${path}" can't be written: "${relative(this.root, at).split(sep).join('/')}" is a file here, not a folder.`);
		}
	}

	/** Whether what is at a place goes by another letter case than asked for: another file, for the vault. */
	private async otherCase(at: string, now: Stats | null): Promise<boolean> {
		if (!now || !this.caseless) return false;
		const real = await realpath(at);
		const name = (p: string) => p.slice(p.lastIndexOf(sep) + 1).normalize('NFC');
		return name(real) !== name(at);
	}

	// ── Reading ──

	async list(): Promise<DiskEntry[]> {
		await this.here();
		const out: DiskEntry[] = [];
		const repos: string[] = [];
		const links: string[] = [];
		const unreadable: string[] = [];
		const folders = new Map<string, number>();
		const skipped: string[] = [];
		const ignored = this.options.ignored ?? (() => false);
		await this.options.refresh?.();

		const walk = async (dir: string): Promise<void> => {
			const at = dir === '' ? this.root : join(this.root, ...dir.split('/'));
			let found;
			try {
				found = await readdir(at, { withFileTypes: true });
			} catch (e) {
				// Deleted while walking. Any other reason must stop the pass: files that can't be seen aren't deleted ones.
				if (isMissing(e) && dir !== '') return;
				throw isMissing(e) ? new FolderGone(this.root) : e;
			}
			if (dir && found.some((e) => e.name === '.git')) {
				repos.push(dir);
				return;
			}
			const inside: string[] = [];
			const look = async (name: string): Promise<void> => {
				const path = dir ? `${dir}/${name}` : name;
				if (path === OWN_FOLDER) return;
				if (TEMP.test(name)) return this.dropStale(join(at, name));
				let s: Stats;
				try {
					s = await lstat(join(at, name));
				} catch (e) {
					if (!isMissing(e)) throw e;
					// A name that isn't UTF-8 comes back changed, and so isn't found again.
					if (name.includes('\uFFFD')) unreadable.push(path);
					return;
				}
				if (s.isDirectory()) {
					if (ignored(path, true)) return void skipped.push(path);
					folders.set(path, s.ino);
					inside.push(path);
				} else if (!ignored(path, false)) {
					if (s.isSymbolicLink()) links.push(path);
					else if (s.isFile()) out.push({ path: this.asSpelled(path), ...statOf(s), ino: s.ino });
				}
			};
			for (let i = 0; i < found.length; i += LOOKS) await Promise.all(found.slice(i, i + LOOKS).map((e) => look(e.name)));
			for (const folder of inside) await walk(folder);
		};
		await walk('');
		// The folder may have gone while it was walked: what is missing then says nothing.
		await this.here();
		this.repos = repos;
		this.links = links;
		this.unreadable = unreadable;
		this.folders = folders;
		if (!this.options.learn) return out;
		this.options.learn(out, folders.keys(), skipped);
		return out.filter((e) => !ignored(e.path, false));
	}

	/**
	 * Whether a file is as this program itself last left it (null: removed, or moved away): what a look at the disk finds
	 * that way is sync's own doing, not an agent's.
	 */
	isOwn(path: string, now: Stat | null): boolean {
		const left = this.left.get(path);
		return left !== undefined && sameStat(left, now);
	}

	/** A listed path as the engine knows it, when only its folders' letter case differs (see `spelled`). */
	private asSpelled(path: string): string {
		if (!this.caseless) return path;
		const known = this.spelled.get(path.toLowerCase());
		if (known === undefined) return path;
		const name = (p: string) => p.slice(p.lastIndexOf('/') + 1);
		return name(known) === name(path) ? known : path;
	}

	/** Remembers how a file was left, and how it's spelled. */
	private leave(path: string, now: Stat | null): void {
		if (path.startsWith(`${OWN_FOLDER}/`)) return;
		this.left.set(path, now);
		if (this.caseless && now) this.spelled.set(path.toLowerCase(), path);
		else if (this.caseless && this.spelled.get(path.toLowerCase()) === path) this.spelled.delete(path.toLowerCase());
	}

	gitRepos(): string[] {
		return this.repos;
	}

	async isRepo(folder: string): Promise<boolean> {
		// (Asked of the vault's folders as well, which this disk may have no name for: nothing is there then.)
		if (cannotHold(folder, this.platform)) return false;
		const parts = this.words(folder, false);
		await this.here();
		try {
			await lstat(join(this.root, ...parts, '.git'));
			return true;
		} catch (e) {
			if (isMissing(e)) return false;
			throw e;
		}
	}

	async stat(path: string): Promise<Stat | null> {
		const { at, now } = await this.place(path, 'read');
		return !now?.isFile() || (await this.otherCase(at, now)) ? null : statOf(now);
	}

	/** Opens a file that was just checked, and makes sure it's that one that was opened. */
	private async opened(path: string) {
		const { at, now } = await this.place(path, 'read');
		if (!now?.isFile()) throw new Error(`There is no file at "${path}" any more.`);
		// Neither a link nor a pipe put there since: the one is refused, the other wouldn't block.
		const file = await open(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
		const got = await file.stat();
		if (got.isFile() && got.ino === now.ino && got.dev === now.dev) return file;
		await file.close();
		throw new Error(`"${path}" was replaced while it was read. It's read again on the next look.`);
	}

	async *read(path: string): AsyncIterable<Uint8Array> {
		const file = await this.opened(path);
		try {
			for (;;) {
				const piece = new Uint8Array(PIECE);
				const { bytesRead } = await file.read(piece, 0, PIECE);
				if (!bytesRead) return;
				yield piece.subarray(0, bytesRead);
			}
		} finally {
			await file.close();
		}
	}

	async readText(path: string): Promise<string> {
		const file = await this.opened(path);
		try {
			return await file.readFile('utf8');
		} finally {
			await file.close();
		}
	}

	// ── Writing ──

	/** Writes a temporary file in the folder `path` is in, flushed to the disk; gives it to `use`; then removes what is left. */
	private async withTemp<T>(path: string, pieces: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, use: (temp: string) => Promise<T>): Promise<T> {
		const { dir } = await this.place(path, 'make');
		const temp = join(dir!, tempName());
		this.temps.add(temp);
		try {
			const file = await open(temp, 'wx');
			try {
				for await (const piece of pieces) for (let at = 0; at < piece.length; ) at += (await file.write(piece, at, piece.length - at)).bytesWritten;
				await file.sync();
			} finally {
				await file.close();
			}
			return await use(temp);
		} finally {
			// Gone already when it was put in place.
			await unlink(temp).catch((e: unknown) => {
				if (!isMissing(e)) throw e;
			});
			this.temps.delete(temp);
		}
	}

	/** Removes a temporary file a killed process left (only one process has the folder: `Lock`). */
	private async dropStale(at: string): Promise<void> {
		if (this.temps.has(at)) return;
		await unlink(at).catch((e: unknown) => {
			if (!isMissing(e)) throw e;
		});
	}

	/** Puts a written file in place, unless what is there is no longer what it was to replace. Returns whether it did. */
	private async land(temp: string, { path, over }: Landing): Promise<boolean> {
		const { at, now } = await this.place(path, 'make');
		if (now && !now.isFile()) throw new DiskRefusal(path, 'taken', `"${path}" can't be written: a folder with that name is there.`);
		if (await this.otherCase(at, now)) {
			const why = 'It isn\'t written here: this disk takes it for another file whose name differs only in letter case. Rename one of them.';
			this.options.cannotHold?.(path, why);
			throw new DiskRefusal(path, 'case', `"${path}": ${why}`);
		}
		if (!sameStat(now && statOf(now), over)) return false;
		if (now) {
			// A script stays one that can be run.
			await chmod(temp, now.mode & 0o777);
			await replaceFile(temp, at);
		} else if (!(await placeNew(temp, at))) return false;
		await syncFolder(join(at, '..'));
		this.leave(path, statOf(await lstat(at)));
		return true;
	}

	/** `land` over whatever is at `path`. */
	private async landOver(temp: string, path: string): Promise<void> {
		for (let i = 0; i < LANDING_TRIES; i++) {
			const { now } = await this.place(path, 'make');
			if (await this.land(temp, { path, over: now && statOf(now) })) return;
		}
		throw new Error(`"${path}" kept changing while it was written.`);
	}

	async write(path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<Landing | null>): Promise<string | null> {
		return this.withTemp(path, pieces, async (temp) => {
			if (!where) {
				await this.landOver(temp, path);
				return path;
			}
			for (let i = 0; i < LANDING_TRIES; i++) {
				const to = await where();
				if (!to) return null;
				if (await this.land(temp, to)) return to.path;
			}
			throw new Error(`"${path}" kept changing while it was written.`);
		});
	}

	async writeText(path: string, text: string): Promise<void> {
		await this.withTemp(path, [utf8.encode(text)], (temp) => this.landOver(temp, path));
	}

	async replaceText(path: string, expected: string | null, text: string): Promise<boolean> {
		return this.withTemp(path, [utf8.encode(text)], async (temp) => {
			// Everything slow is done: only the look and the rename are left.
			const over = await this.stat(path);
			if (expected === null) return over === null && this.land(temp, { path, over: null });
			if (!over || (await this.readText(path)) !== expected) return false;
			return this.land(temp, { path, over });
		});
	}

	async rename(from: string, to: string): Promise<void> {
		const source = await this.place(from, 'change');
		if (!source.now) throw new Error(`There is no file at "${from}" any more.`);
		const target = await this.place(to, 'make');
		// The same file, spelled otherwise, on a disk that takes both for one.
		const respelled = this.caseless && from.toLowerCase() === to.toLowerCase();
		// A second edit the server wouldn't take, of a file whose first is kept already: both stay.
		if (target.now && to.startsWith(`${OWN_FOLDER}/unsaved/`)) await this.rename(to, await this.numbered(to));
		else if (target.now && !respelled) throw new DiskRefusal(to, 'taken', `"${from}" can't move to "${to}": a file is there already.`);
		await replaceFile(source.at, target.at);
		this.leave(from, null);
		this.leave(to, statOf(source.now));
	}

	async remove(path: string, trash: boolean): Promise<void> {
		const { at, now } = await this.place(path, 'change');
		if (!now || (await this.otherCase(at, now))) return;
		if (trash) await this.toTrash(path);
		else await unlink(at);
		this.leave(path, null);
	}

	/** Moves a file to `.oxidian/trash/<day>/`, under its own path there (numbered when that's taken). */
	private async toTrash(path: string): Promise<void> {
		const to = `${TRASH}/${new Date().toISOString().slice(0, 10)}/${path}`;
		await this.rename(path, (await this.place(to, 'make')).now ? await this.numbered(to) : to);
	}

	/** A free name after `path` in the engine's own folder: `path 2`, `path 3`… */
	private async numbered(path: string): Promise<string> {
		for (let i = 2; ; i++) if (!(await this.place(`${path} ${i}`, 'make')).now) return `${path} ${i}`;
	}

	/** Removes the trash's days older than `TRASH_DAYS`. */
	private async emptyTrash(): Promise<void> {
		const trash = join(this.root, ...TRASH.split('/'));
		const oldest = new Date(Date.now() - TRASH_DAYS * 86_400_000).toISOString().slice(0, 10);
		const s = await lstat(trash).catch(() => null);
		if (!s?.isDirectory()) return;
		for (const day of await readdir(trash)) if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < oldest) await removeTree(join(trash, day));
	}

	/** Removes temporary files a killed process left in the engine's own folder, where `list` doesn't look. */
	private async clearParts(dir: string): Promise<void> {
		for (const name of await readdir(dir)) {
			const at = join(dir, name);
			if (TEMP.test(name)) await this.dropStale(at);
			// (Nothing is ever written into the trash: files are moved there.)
			else if (at !== join(this.root, ...TRASH.split('/')) && (await isRealFolder(at))) await this.clearParts(at);
		}
	}

	async removeEmptyFolders(path: string): Promise<void> {
		await this.here();
		let at = this.root;
		if (path !== '') {
			const place = await this.place(path, 'change');
			if (!place.now?.isDirectory()) return;
			at = place.at;
		}
		const empty = async (dir: string, top: boolean): Promise<boolean> => {
			const found = await readdir(dir, { withFileTypes: true });
			// A repository's empty folders may mean something to what is built in it (the synced folder itself may be one).
			if (dir !== this.root && found.some((e) => e.name === '.git')) return false;
			let left = 0;
			for (const e of found) {
				const hidden = e.name.startsWith('.') && !this.options.hidden?.(relative(this.root, join(dir, e.name)).split(sep).join('/'));
				const skip = !e.isDirectory() || hidden || e.name === 'node_modules';
				if (skip || !(await empty(join(dir, e.name), false))) left++;
			}
			if (left || (top && path === '')) return false;
			try {
				await rmdir(dir);
			} catch (e) {
				// Something was put in it meanwhile (some disks say EEXIST).
				if (!['ENOTEMPTY', 'EEXIST'].includes(codeOf(e))) throw e;
				return false;
			}
			return true;
		};
		await empty(at, true);
	}
}

/** Renames over what is there. On Windows a program that has either file open for a moment makes it fail: tried again. */
export async function replaceFile(from: string, to: string): Promise<void> {
	for (let i = 0; ; i++) {
		try {
			return await rename(from, to);
		} catch (e) {
			if (i >= 5 || process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(e))) throw e;
			await pause(50 * 2 ** i);
		}
	}
}

/** The `id` a marker holds, or null for a file that isn't one. */
function idIn(text: string): string | null {
	try {
		const { id } = JSON.parse(text) as { id?: unknown };
		return typeof id === 'string' ? id : null;
	} catch {
		// RECOVER: not JSON: whatever wrote it, it isn't this folder's marker.
		return null;
	}
}

/** Puts a file where none is, in one step where the disk can (a hard link refuses an existing name). False: one is there. */
export async function placeNew(temp: string, at: string): Promise<boolean> {
	try {
		await link(temp, at);
		return true;
	} catch (e) {
		if (codeOf(e) === 'EEXIST') return false;
		if (isMissing(e)) throw e;
	}
	// This disk has no hard links (FAT, some network and container disks): a look, then a rename.
	const there = await lstat(at).then(
		() => true,
		(e: unknown) => {
			if (isMissing(e)) return false;
			throw e;
		}
	);
	if (there) return false;
	await replaceFile(temp, at);
	return true;
}

/** Flushes a folder's list of names, so a file put there survives a power cut. */
export async function syncFolder(dir: string): Promise<void> {
	// Windows has nothing to call for this; NTFS keeps its own log of names.
	if (process.platform === 'win32') return;
	const handle = await open(dir, 'r');
	try {
		await handle.sync();
	} catch (e) {
		// Some network and container disks can't: the file's own content is flushed all the same.
		if (!['EINVAL', 'EPERM', 'EACCES', 'ENOTSUP', 'EBADF'].includes(codeOf(e))) throw e;
	} finally {
		await handle.close();
	}
}

/** Whether a folder itself is there, rather than a link to one. Asked of the disk: what a listing says of a link varies. */
const isRealFolder = (at: string): Promise<boolean> =>
	lstat(at).then(
		(s) => s.isDirectory() && !s.isSymbolicLink(),
		(e: unknown) => {
			if (isMissing(e)) return false;
			throw e;
		}
	);

/** Deletes a folder and all in it. A link, itself or in it, is removed as a link: what it leads to is never looked at. */
async function removeTree(at: string): Promise<void> {
	if (await isRealFolder(at)) {
		for (const name of await readdir(at)) await removeTree(join(at, name));
		return rmdir(at);
	}
	// Some systems remove a link to a folder as they do a folder.
	await unlink(at).catch((e: unknown) => {
		if (!isMissing(e)) return rmdir(at);
	});
}
