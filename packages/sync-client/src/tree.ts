import { foldPath } from '@oxidian/paths';
import type { FileKind } from '@oxidian/protocol';
import type { LocalStore } from './ports';
import type { Swap } from './swap';

/** The last synced state of one path: what both the disk and the server agreed on. */
export interface TreeRecord {
	path: string;
	fileId: string;
	kind: FileKind;
	version: number;
	/** Blob: the content hash. Note: the hash of `text`. */
	hash: string;
	size: number;
	/** The disk's mtime when it was last agreed, so unchanged files aren't read again. */
	mtime: number;
	/** Where `mtime` is `GIVES_WAY`: the hash of the server's text, which is to be in the file. */
	givesWayTo?: string;
	/** When this record was written (this device's clock). See `unchanged`. */
	seen?: number;
	/** When it became known here, for a file that was made on this device: none for one that came from elsewhere (`TreeStore.fromElsewhere`). */
	madeHere?: number;
	/**
	 * On demand: the disk holds a placeholder (a note's frontmatter, or an empty file), and `hash`, `size` and
	 * `mtime` describe the placeholder (`version` is 0). This is the server's file it stands for.
	 * `since` (not of a note): the hash the server's file had when the stand-in took its place here, whatever became of it after.
	 */
	placeholder?: { version: number; hash: string; size: number; since?: string };
	/**
	 * Something else is being put in this file's place on the disk (see `swap.ts`), and the rest of this record still says
	 * what was there: from just before the disk is touched until it's done. Found later, it was cut short: what is
	 * missing or empty there is sync's doing, never a person's.
	 */
	swap?: Swap;
	/**
	 * It was deleted here, and the server hasn't had that yet: another file may have its name by now. Set and taken off by `TreeStore.leave`
	 * and `back` alone. `path` is where the server has it, and the rest says what was here before that: a stand-in's stays a stand-in's.
	 */
	deletedHere?: DeletedHere;
}

/** What is known of a file that was deleted here (`TreeRecord.deletedHere`). */
export interface DeletedHere {
	/** Where it was on the disk. */
	place: string;
	/** The names it was given here before that, of which the server may have had one all the same. */
	names: readonly string[];
	/** What the vault said of it when it was deleted, with what was written into it since it was last synced. */
	was?: { size: number; mtime: number };
	/** Where files are now that were made at its name since, and renamed before the server knew of them: it hears whose name they had. */
	next?: readonly string[];
}

/**
 * A file changed within this long of being recorded may have changed again in the same clock tick (file systems
 * keep times to a second or two at worst), so its time and size alone don't prove it's unchanged.
 */
export const RACY_MS = 2000;

/**
 * In place of a record's `mtime`, a time no file has: the note's file still has what the server refused, which is kept elsewhere. As
 * long as it's the text the record names, the next look at it writes the document there (`readIn` in note-sync.ts).
 */
export const GIVES_WAY = -2;

/**
 * Whether the disk's time and size prove a file is as recorded. Not for a record made within RACY_MS of the
 * file's own time: a second write in the same tick would look the same. Then the content is checked instead,
 * until the file is older than that.
 */
export function unchanged(rec: TreeRecord | undefined, stat: { mtime: number; size: number }): boolean {
	if (!rec || rec.mtime !== stat.mtime || rec.size !== stat.size) return false;
	// Within the window either side: a file dated in the future (a camera's wrong clock) isn't re-read forever.
	return rec.seen === undefined || Math.abs(rec.mtime - rec.seen) >= RACY_MS;
}

const sizeKey = (size: number, isNote: boolean): string => `${isNote ? 'note' : 'file'} ${size}`;

const P = 'tree:';
const F = 'fid:';
/** A file that was deleted here, with the path it had here last in place of the server's: what is looked for by its name had that one. Any other as it is. */
export const asItWent = (rec: TreeRecord): TreeRecord => (rec.deletedHere ? { ...rec, path: rec.deletedHere.place } : rec);
/** Store key prefix: a file that was deleted here (`TreeRecord.deletedHere`), by its id. */
const L = 'left:';

/**
 * The synced tree, by path and by file id. It's how a delete made while Oxidian was off is recognised.
 * → KEY: a file that was deleted here (`TreeRecord.deletedHere`) isn't found by its path or its id: what is at that path is another file, and
 *   whatever is done with that must never be done to the one that had the name. It's among `all`, and answers to `left` and `leftFile`.
 */
export class TreeStore {
	private byPath = new Map<string, TreeRecord>();
	private byId = new Map<string, string>();
	/** The files (ids) of each name, of each content and of each size: made when first asked for (`named`, `holding`, `isAnySized`), and kept up from then on. */
	private lists: { names: Map<string, Set<string>>; contents: Map<string, Set<string>>; sizes: Map<string, Set<string>> } | null = null;
	/**
	 * The files that were deleted here, by their ids. By themselves, as another file's record may be at the path of one, and must take none of
	 * these away: with it went the delete, and what says that a file is back. Work under way may write one down again as it was before.
	 */
	private readonly gone = new Map<string, TreeRecord>();
	/** Their ids, in the order they were deleted in: by where each was, and by its name on the server in small letters. A folder may have thousands. */
	private readonly goneAt = new Map<string, Set<string>>();
	private readonly goneBy = new Map<string, Set<string>>();
	/** Those of them (ids) that the store still has as a file like any other, at this path (`keepLeft`). */
	private readonly unwritten = new Map<string, string>();
	/** When each file was recorded that this device didn't know before, since the list was loaded (`addedAt`). */
	private readonly added = new Map<string, number>();
	/** Files (ids) that came from elsewhere since the list was loaded: whenever their records are written, they weren't made here. */
	private readonly came = new Set<string>();

	constructor(
		private readonly store: LocalStore,
		private readonly now: () => number = Date.now
	) {}

	async load(): Promise<void> {
		const stored = new Set<string>();
		for (const key of await this.store.keys(P)) {
			const rec = await this.store.get<TreeRecord>(key);
			if (!rec) continue;
			stored.add(rec.fileId);
			// (Known as deleted since before a stop that left no time to write that down.)
			if (this.gone.has(rec.fileId)) this.unwritten.set(rec.fileId, rec.path);
			else this.remember(rec);
		}
		// (Of one that has both, that was cut off: it was deleted, or its own look sees that it's back.)
		for (const key of await this.store.keys(L)) {
			const rec = await this.store.get<TreeRecord>(key);
			if (!rec?.deletedHere) continue;
			// (Written down as a file like any other after that, by an older version that doesn't know of these: it came down again.)
			if ((this.byFile(rec.fileId)?.seen ?? 0) > (rec.seen ?? 0)) {
				await this.store.delete(key);
				continue;
			}
			stored.add(rec.fileId);
			this.leave(rec, rec.deletedHere);
		}
		// (The store has started over since, for another folder: nothing is deleted for what was known before that.)
		for (const fileId of [...this.gone.keys()]) if (!stored.has(fileId)) this.setGone(fileId, null);
	}

	get(path: string): TreeRecord | undefined {
		return this.byPath.get(path);
	}

	byFile(fileId: string): TreeRecord | undefined {
		const path = this.byId.get(fileId);
		return path ? this.byPath.get(path) : undefined;
	}

	/**
	 * The file that was deleted here and that the server still has at `path`.
	 * → KEY: by any spelling, as for the server `plan.md` and `Plan.md` are one name.
	 */
	left(path: string): TreeRecord | undefined {
		const [fileId] = this.goneBy.get(path.toLowerCase()) ?? [];
		return fileId === undefined ? undefined : this.gone.get(fileId);
	}

	/** When a file (by id) became known here; undefined for one that was known as the list was loaded. */
	addedAt(fileId: string): number | undefined {
		return this.added.get(fileId);
	}

	/** This file (by id), of which there is no record yet, comes from elsewhere: it isn't made here (`TreeRecord.madeHere`). */
	fromElsewhere(fileId: string): void {
		this.came.add(fileId);
	}

	/** The files of a name, by its folded spelling (`foldPath`). Those that were deleted here too, as long as the server has them: `asItWent`. */
	named(name: string): TreeRecord[] {
		return this.these(this.listed().names.get(name));
	}

	/** The files that hold this, as they were last synced; a stand-in, as the server has it. (Those that were deleted here, as in `named`.) */
	holding(hash: string): TreeRecord[] {
		return this.these(this.listed().contents.get(hash));
	}

	/** Whether a note was so large as it was last synced, in bytes; or any other file. (Those that were deleted here, as in `named`.) */
	isAnySized(size: number, isNote: boolean): boolean {
		return this.listed().sizes.has(sizeKey(size, isNote));
	}

	private these(ids: Iterable<string> = []): TreeRecord[] {
		return [...ids].flatMap((fileId) => {
			const rec = this.byFile(fileId) ?? this.gone.get(fileId);
			return rec ? asItWent(rec) : [];
		});
	}

	private listed() {
		if (this.lists) return this.lists;
		this.lists = { names: new Map(), contents: new Map(), sizes: new Map() };
		for (const rec of this.all()) this.list(rec, true);
		return this.lists;
	}

	private list(rec: TreeRecord, isThere: boolean): void {
		if (!this.lists) return;
		const { names, contents, sizes } = this.lists;
		const { path } = asItWent(rec);
		const keys = [
			[names, foldPath(path.slice(path.lastIndexOf('/') + 1))],
			[contents, rec.placeholder?.hash || rec.hash],
			[sizes, sizeKey((rec.placeholder ?? rec).size, rec.kind === 'note')]
		] as const;
		for (const [ids, key] of keys) {
			const same = ids.get(key) ?? new Set();
			if (isThere) ids.set(key, same.add(rec.fileId));
			else if (same.delete(rec.fileId) && !same.size) ids.delete(key);
		}
	}

	/** The files that were deleted at `path` here, the last one first: of what is there again now, it may be one. */
	leftAt(path: string): TreeRecord[] {
		return [...(this.goneAt.get(path) ?? [])].map((fileId) => this.gone.get(fileId)!).reverse();
	}

	/** The file with this id, when it was deleted here and the server still has it. */
	leftFile(fileId: string): TreeRecord | undefined {
		return this.gone.get(fileId);
	}

	/** Whether `path` is the name of a known file, or was that of one deleted here: what is there now has to be looked at by itself. */
	concerns(path: string): boolean {
		return !!(this.get(path) ?? this.left(path)) || this.goneAt.has(path);
	}

	/** All of those. */
	allLeft(): TreeRecord[] {
		return [...this.gone.values()];
	}

	/**
	 * @description The file was deleted here: at once, for whatever asks next. (A file that isn't known any more is nobody's.)
	 * @param rec - its record, with the path the server has it at
	 */
	leave(rec: TreeRecord, deletedHere: DeletedHere): void {
		const known = this.byFile(rec.fileId);
		if (known) {
			this.list(known, false);
			this.byPath.delete(known.path);
			this.byId.delete(rec.fileId);
			this.unwritten.set(rec.fileId, known.path);
		}
		if (known || deletedHere === rec.deletedHere) this.setGone(rec.fileId, { ...rec, deletedHere });
	}

	/** The one place where a file gets into that list, changes in it, or leaves it (null). */
	private setGone(fileId: string, rec: TreeRecord | null): void {
		const was = this.gone.get(fileId);
		const lists = [
			[this.goneAt, was?.deletedHere!.place, rec?.deletedHere!.place],
			[this.goneBy, was?.path.toLowerCase(), rec?.path.toLowerCase()]
		] as const;
		for (const [ids, before, now] of lists) {
			if (before === now) continue;
			if (before !== undefined && ids.get(before)!.delete(fileId) && !ids.get(before)!.size) ids.delete(before);
			if (now !== undefined) ids.set(now, (ids.get(now) ?? new Set()).add(fileId));
		}
		if (was) this.list(was, false);
		if (rec) this.list(rec, true);
		if (rec) this.gone.set(fileId, rec);
		else this.gone.delete(fileId);
	}

	/** Writes down that a file was deleted here, for the next start. Nothing for one that wasn't, or that the server has been told of. */
	async keepLeft(fileId: string): Promise<void> {
		const rec = this.gone.get(fileId);
		if (!rec) return;
		await this.store.set(L + fileId, rec);
		await this.takeOut(fileId);
	}

	/**
	 * It's here after all, or comes back: a file like any other again, at `path`.
	 * @returns false: another file is known by that path, and it stays as it is
	 */
	async back(fileId: string, path = this.gone.get(fileId)?.path): Promise<boolean> {
		const rec = this.gone.get(fileId);
		if (!rec || path === undefined || this.byPath.has(path)) return false;
		this.setGone(fileId, null);
		this.unwritten.delete(fileId);
		const added = this.added.get(fileId);
		await this.put({ ...rec, path }, rec.madeHere);
		if (added === undefined) this.added.delete(fileId);
		await this.store.delete(L + fileId);
		return true;
	}

	/** Forgets a file that was deleted here: the server has been told, or keeps it. */
	async forgetLeft(fileId: string): Promise<void> {
		if (!this.gone.has(fileId)) return;
		this.setGone(fileId, null);
		this.added.delete(fileId);
		await this.takeOut(fileId);
		await this.store.delete(L + fileId);
	}

	get size(): number {
		return this.byPath.size + this.gone.size;
	}

	/** Every file the server has, as far as is known here: also those that were deleted here. */
	all(): TreeRecord[] {
		return [...this.byPath.values(), ...this.gone.values()];
	}

	/** @param sure - see `LocalStore.set` */
	async set(record: TreeRecord, sure = false): Promise<void> {
		const old = this.byFile(record.fileId) ?? this.gone.get(record.fileId);
		await this.put(record, old ? old.madeHere : this.came.has(record.fileId) ? undefined : (record.madeHere ?? this.now()), sure);
	}

	/** @param madeHere - see `TreeRecord.madeHere`: that is never the caller's to say */
	private async put(record: TreeRecord, madeHere: number | undefined, sure = false): Promise<void> {
		const rec: TreeRecord = { ...record, seen: this.now() };
		if (madeHere === undefined) delete rec.madeHere;
		else rec.madeHere = madeHere;
		const deletedHere = this.gone.get(rec.fileId)?.deletedHere;
		if (deletedHere) {
			this.setGone(rec.fileId, { ...rec, deletedHere });
			return this.keepLeft(rec.fileId);
		}
		delete rec.deletedHere;
		const old = this.byId.get(rec.fileId);
		const added = old ? this.added.get(rec.fileId) : rec.seen;
		if (old && old !== rec.path) await this.delete(old);
		if (added !== undefined) this.added.set(rec.fileId, added);
		const prev = this.byPath.get(rec.path);
		if (prev && prev.fileId !== rec.fileId) this.byId.delete(prev.fileId);
		this.remember(rec);
		await this.store.set(P + rec.path, rec, sure);
		await this.store.set(F + rec.fileId, rec.path);
	}

	async delete(path: string): Promise<void> {
		const rec = this.byPath.get(path);
		if (!rec) return;
		this.byPath.delete(path);
		this.list(rec, false);
		if (this.byId.get(rec.fileId) === path) {
			this.byId.delete(rec.fileId);
			this.added.delete(rec.fileId);
			await this.store.delete(F + rec.fileId);
		}
		await this.store.delete(P + path);
	}

	/** Takes what the store has of a file as one like any other out of it, now that it was deleted here. */
	private async takeOut(fileId: string): Promise<void> {
		const path = this.unwritten.get(fileId);
		if (path === undefined) return;
		this.unwritten.delete(fileId);
		await this.store.delete(F + fileId);
		// (Another file may have been written down there since.)
		if (!this.byPath.has(path)) await this.store.delete(P + path);
	}

	private remember(rec: TreeRecord) {
		const had = this.byPath.get(rec.path);
		if (had) this.list(had, false);
		this.list(rec, true);
		this.byPath.set(rec.path, rec);
		this.byId.set(rec.fileId, rec.path);
	}
}

/** A record's own keys in a store: by path and by file id (to keep or copy a record without loading the list). */
export function recordKeys(rec: Pick<TreeRecord, 'path' | 'fileId'>): string[] {
	return [P + rec.path, F + rec.fileId];
}

/** The paths a store's list holds, without loading it (to tell whose folder it describes before using it). */
export async function trackedPaths(store: LocalStore): Promise<string[]> {
	return (await store.keys(P)).map((key) => key.slice(P.length));
}
