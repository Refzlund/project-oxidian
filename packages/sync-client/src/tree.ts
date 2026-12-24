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
	/** When this record was written (this device's clock). See `unchanged`. */
	seen?: number;
	/**
	 * On demand: the disk holds a placeholder (a note's frontmatter, or an empty file), and `hash`, `size` and
	 * `mtime` describe the placeholder (`version` is 0). This is the server's file it stands for.
	 */
	placeholder?: { version: number; hash: string; size: number };
	/**
	 * Something else is being put in this file's place on the disk (see `swap.ts`), and the rest of this record still says
	 * what was there: from just before the disk is touched until it's done. Found later, it was cut short: what is
	 * missing or empty there is sync's doing, never a person's.
	 */
	swap?: Swap;
}

/**
 * A file changed within this long of being recorded may have changed again in the same clock tick (file systems
 * keep times to a second or two at worst), so its time and size alone don't prove it's unchanged.
 */
export const RACY_MS = 2000;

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

const P = 'tree:';
const F = 'fid:';

/** The synced tree, by path and by file id. It's how a delete made while Oxidian was off is recognised. */
export class TreeStore {
	private byPath = new Map<string, TreeRecord>();
	private byId = new Map<string, string>();
	/** The paths of each name, and of each content: made when first asked for (`named`, `holding`), and kept up from then on. */
	private lists: { names: Map<string, Set<string>>; contents: Map<string, Set<string>> } | null = null;

	constructor(
		private readonly store: LocalStore,
		private readonly now: () => number = Date.now
	) {}

	async load(): Promise<void> {
		for (const key of await this.store.keys(P)) {
			const rec = await this.store.get<TreeRecord>(key);
			if (rec) this.remember(rec);
		}
	}

	get(path: string): TreeRecord | undefined {
		return this.byPath.get(path);
	}

	byFile(fileId: string): TreeRecord | undefined {
		const path = this.byId.get(fileId);
		return path ? this.byPath.get(path) : undefined;
	}

	get size(): number {
		return this.byPath.size;
	}

	/** The files of a name, by its folded spelling (`foldPath`). */
	named(name: string): TreeRecord[] {
		return this.at(this.listed().names.get(name));
	}

	/** The files that hold this, as they were last synced; a stand-in, as the server has it. */
	holding(hash: string): TreeRecord[] {
		return this.at(this.listed().contents.get(hash));
	}

	private at(paths: Iterable<string> = []): TreeRecord[] {
		return [...paths].flatMap((path) => this.byPath.get(path) ?? []);
	}

	private listed() {
		if (this.lists) return this.lists;
		this.lists = { names: new Map(), contents: new Map() };
		for (const rec of this.byPath.values()) this.list(rec, true);
		return this.lists;
	}

	private list(rec: TreeRecord, isThere: boolean): void {
		if (!this.lists) return;
		const { names, contents } = this.lists;
		for (const [paths, key] of [[names, foldPath(rec.path.slice(rec.path.lastIndexOf('/') + 1))], [contents, rec.placeholder?.hash || rec.hash]] as const) {
			const same = paths.get(key) ?? new Set();
			if (isThere) paths.set(key, same.add(rec.path));
			else if (same.delete(rec.path) && !same.size) paths.delete(key);
		}
	}

	all(): TreeRecord[] {
		return [...this.byPath.values()];
	}

	/** @param sure - see `LocalStore.set` */
	async set(record: TreeRecord, sure = false): Promise<void> {
		const rec = { ...record, seen: this.now() };
		const old = this.byId.get(rec.fileId);
		if (old && old !== rec.path) await this.delete(old);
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
			await this.store.delete(F + rec.fileId);
		}
		await this.store.delete(P + path);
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
