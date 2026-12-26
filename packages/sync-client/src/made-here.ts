import type { Clock, LocalStore } from './ports';

/** Where the paths are kept, so that a file made without a connection is still one made here after a restart. */
const KEY = 'made-here';
/** They're written down after so long: most files are sent by then, and needn't be. */
const SAVED_MS = 2_000;
/** Of more than this the oldest are let go of. */
const MOST = 5_000;
/** The time of a new file, whenever it was made. */
const NEW = 0;
/** A disk may keep times by two seconds. */
const SAME_MS = 2_000;
/** The app may tell of a write so long after it. */
const TOLD_MS = 3_000;
/** What was written in a file that is known counts for so long. */
const WROTE_MS = 24 * 3_600_000;

/**
 * @description The new files that were made in the app that sync runs in, by their paths, until they're sent: by the person, a plugin or sync, and not by another
 *   program. And those that are known and were written here last. It matters for copies of files with a mark of their own (`MayBe`). Asked as the app tells
 *   of a file, since it knows that only for a few seconds.
 */
export class MadeHere {
	/** When something was written in each of them, or `NEW`. */
	private readonly paths = new Map<string, number>();
	private saved = '';
	private timer: (() => void) | null = null;

	/** @param isSent - whether the server has the file at a path: nothing more is asked about a new one then */
	constructor(
		private readonly store: LocalStore,
		private readonly clock: () => Clock,
		private readonly isSent: (path: string) => boolean
	) {}

	async load(): Promise<void> {
		for (const [path, at] of (await this.store.get<[string, number][]>(KEY).catch(() => undefined)) ?? []) this.paths.set(path, at);
		this.saved = this.text();
	}

	has(path: string): boolean {
		return this.paths.has(path);
	}

	/**
	 * Whether what is in a known file was written here. If not, another program did that with nothing told of it, and nothing that was known of the file counts.
	 * → KEY: nor is it where the file is older than what was written here. A program that copies a file over it may keep that one's own time.
	 * @param mtime - when something was last written in it, by the disk (0: that isn't known)
	 */
	isWrittenHere(path: string, mtime: number): boolean {
		const at = this.paths.get(path) ?? NEW;
		if (at !== NEW && mtime <= at + SAME_MS && (!mtime || mtime >= at - TOLD_MS)) return true;
		this.is(path, null);
		return false;
	}

	/** @param isHere - else another program made it, whatever was there before */
	made(path: string, isHere: boolean): void {
		this.is(path, isHere ? NEW : null);
	}

	/** Something was written in a known file. */
	wrote(path: string, isHere: boolean): void {
		this.is(path, isHere ? this.clock().now() : null);
	}

	/** A known file is as it was last synced. */
	isSynced(path: string): void {
		this.is(path, null);
	}

	private is(path: string, at: number | null): void {
		if (this.paths.delete(path) || at !== null) this.saveSoon();
		if (at === null) return;
		this.paths.set(path, at);
		if (this.paths.size > MOST) this.paths.delete(this.paths.keys().next().value!);
	}

	/** It has another name now, or its folder has (both end in `/`). */
	moved(from: string, to: string): void {
		for (const path of from.endsWith('/') ? [...this.paths.keys()].filter((path) => path.startsWith(from)) : [from]) {
			const at = this.paths.get(path);
			if (at === undefined) continue;
			this.is(path, null);
			this.is(to + path.slice(from.length), at);
		}
	}

	/** Writes them down now, as sync ends. */
	async settled(): Promise<void> {
		this.timer?.();
		this.timer = null;
		const now = this.clock().now();
		for (const [path, at] of this.paths) if (at === NEW ? this.isSent(path) : now - at > WROTE_MS) this.paths.delete(path);
		const text = this.text();
		if (text === this.saved) return;
		this.saved = text;
		// RECOVER: a store that is full doesn't take it. A copy that was made here may wait then until it's shared, after the next start.
		await (this.paths.size ? this.store.set(KEY, [...this.paths]) : this.store.delete(KEY)).catch(() => undefined);
	}

	private saveSoon(): void {
		this.timer ??= this.clock().after(SAVED_MS, () => {
			this.timer = null;
			void this.settled();
		});
	}

	private text(): string {
		return [...this.paths].join('\n');
	}
}
