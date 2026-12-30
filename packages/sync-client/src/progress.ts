import type { ErrorCode } from '@oxidian/protocol';
import type { Unseen } from './ports';

/** What the engine is doing and has done, for a status display. A plain snapshot: safe to keep or compare. */
export interface SyncProgress {
	connected: boolean;
	state: 'idle' | 'syncing' | 'offline' | 'paused' | 'incomplete';
	/**
	 * The current pass over this device's files: how many of those needing a look are done, by count and by their
	 * size on disk. Null between passes.
	 */
	scan: { done: number; total: number; bytesDone: number; bytesTotal: number } | null;
	/**
	 * The files coming down from the server now, counted per file as each arrives here (written, or for a note, its
	 * text changed here: a note set up or kept through a start over may need no write at all): by count and by the
	 * files' sizes (what they are, not what travelled: chunks already here don't travel). Null when nothing is.
	 * - A read of the server's changes counts the files it will write here: new ones, and blobs whose content
	 *   differs. A note this device already has counts only once its sync has changed it here (`total` grows
	 *   with it): the log can't tell another device's edit from this device's own upload or a move, and the
	 *   server's answer carries the note's every deletion whatever is here, so only a real change counts. Not counted: files this
	 *   device doesn't keep, deletions, moves, files only followed by a placeholder, and this device's own uploads.
	 *   A file arriving as a placeholder (on demand) counts as one file of 0 bytes: it's written, but nothing of its
	 *   content is fetched. Notes count 0 bytes too (the server's list doesn't carry their size), so the bytes are
	 *   the attachments' alone: go by `done`/`total` for how far along.
	 * - A first sync longer than a page, or one a restart cut short, counts from the server's whole list of files
	 *   (asked for once per session), so `total` is known from the start and `more` is false. If the list can't
	 *   be had, it counts like any other read. Otherwise the total grows as each page of the log is read (500
	 *   entries at a time), and `more` says further pages wait: the total so far is a lower bound.
	 * - Downloads of parts this device keeps again count the same way, with `more` false.
	 * A file that fails counts as done (it's set aside and tried again later): `done` reaches `total`.
	 */
	pull: { done: number; total: number; bytesDone: number; bytesTotal: number; more: boolean } | null;
	/** The server's change log: how far this device has read, and how far it goes (as last heard). */
	log: { position: number; head: number };
	/** The file being uploaded or downloaded now. */
	current: string | null;
	/**
	 * The one file being downloaded whole now, with its bytes so far: a placeholder brought down (`downloadNow`, or
	 * its part kept again) or a file the server changed. What a view waiting for that file shows as a bar.
	 * - A file other than a note counts its chunks as they arrive: `bytesDone` climbs to `bytesTotal`.
	 * - A note comes down as one document, not in chunks: `bytesDone` stays 0 until it is written, and the entry
	 *   then goes. `bytesTotal` is its size as the placeholder recorded it.
	 * Null when no such download is running. (A text file's chunks read for a merge, and a version brought back
	 * from history, aren't this: the first isn't named, the second sets `file` without `current`.)
	 */
	file: { path: string; bytesDone: number; bytesTotal: number } | null;
	/** Since the engine started. Bytes count what actually travelled (chunks the server already had don't). */
	uploaded: { files: number; bytes: number };
	downloaded: { files: number; bytes: number };
	/** Files this device has in step with the server. */
	synced: number;
	/** When everything was last in step (nothing queued, sent or pulled), in milliseconds. */
	lastSynced: number | null;
	lastError: { message: string; path?: string; at: number } | null;
	/**
	 * Files the last look couldn't sync (each is tried again on the next pass), and files a pass stopped before
	 * (the server's request limit was reached). While either is above zero, nothing claims to be in sync. `lookFailed`: why
	 * the last pass over this device's files ended early (the vault's folder can't be listed, say): none of them is taken for deleted.
	 * `toCome`: how many files of the parts that this device keeps again haven't come down, by the last try; null: the server hasn't
	 * said yet which are missing. Those that can't come (in a Git repository here, say) aren't among them, nor what `failed` or the
	 * mobile-data limits tell of. Left out: none.
	 */
	incomplete: { failed: number; /** How many of these wait for the person (`conflictCap`). */ asks?: number; notTried: number; sample: { path: string; message: string }[]; pullFailed: string | null; lookFailed?: string; toCome?: number | null };
	/** The server's reason why the last read of its changes failed (`incomplete.pullFailed` in words). Left out: it gave none. */
	refusal?: ErrorCode;
	/** This device hasn't read all of the server's changes even once: its first sync isn't through. Nothing made here goes up before. */
	first?: true;
	/**
	 * The parts of this device's vault that the last look couldn't see, and how many of the synced files here lie in each. Those files are
	 * neither compared nor taken for deleted, and while there are any, nothing claims to be in sync. Left out: it saw everything.
	 */
	unseen?: (Unseen & { files: number })[];
	/** Files waiting because a conflict copy would pass the day's or the vault's cap, until the person allows more. */
	conflictCap: { paths: string[]; kind: 'file' | 'vault' } | null;
	/** The missing files the person is asked about: how many, and the folder all of them were in (null: the vault). */
	missing?: { files: number; folder: string | null };
	/** What comes down now are files that were missing here and that the person wanted back. */
	comingBack?: true;
}

/**
 * The files one download run (a read of the server's changes, or a part kept again) brings down: each expected
 * file is counted once, however many times the log names it, and done once, the first time it's applied.
 */
export class PullCount {
	/** Expected and not yet applied: file id → its size counted (0 for a placeholder). */
	private readonly waiting = new Map<string, number>();
	/** Applied already: never counted again (a later page naming the file again isn't more work). */
	private readonly counted = new Set<string>();
	done = 0;
	total = 0;
	bytesDone = 0;
	bytesTotal = 0;
	/** Whether pages of the log not read yet may add to `total`. */
	more = false;

	/** A file this run will write here, `bytes` of it fetched. Counted once. */
	expect(fileId: string, bytes: number): void {
		if (this.waiting.has(fileId) || this.counted.has(fileId)) return;
		this.waiting.set(fileId, bytes);
		this.total++;
		this.bytesTotal += bytes;
	}

	/** A file was applied (written, or set aside after failing): done, if it was expected and not done yet. */
	applied(fileId: string): void {
		const bytes = this.waiting.get(fileId);
		if (bytes === undefined) return;
		this.waiting.delete(fileId);
		this.counted.add(fileId);
		this.done++;
		this.bytesDone += bytes;
	}

	/** The public shape; null while nothing is expected. */
	view(): SyncProgress['pull'] {
		if (this.total === 0) return null;
		return { done: this.done, total: this.total, bytesDone: this.bytesDone, bytesTotal: this.bytesTotal, more: this.more };
	}
}

/** The engine's counters behind `SyncProgress`. */
export class Progress {
	scan: SyncProgress['scan'] = null;
	/** The download run going on now (see `SyncProgress.pull`). */
	pull: PullCount | null = null;
	position = 0;
	head = 0;
	current: string | null = null;
	/** See `SyncProgress.file`; set by the download itself (`Transfers.download`, `SyncEngine.downloadPlaceholder`). */
	file: SyncProgress['file'] = null;
	readonly uploaded = { files: 0, bytes: 0 };
	readonly downloaded = { files: 0, bytes: 0 };
	/**
	 * Notes whose sync changed them here, by file id, for a read of the log to count as come down (see
	 * `SyncEngine.readLog`): by id, so a note opened meanwhile, outside the read, isn't taken for one of its own.
	 */
	readonly notesChanged = new Set<string>();
	lastSynced: number | null = null;
	lastError: SyncProgress['lastError'] = null;
	paused = false;
	/** `SyncProgress.missing`: told of while `paused`. */
	missing: { files: number; folder: string | null } | null = null;
	/** `SyncProgress.comingBack`. */
	comingBack = false;
	readonly failed = new Map<string, string>();
	/** What was moved here and the server fails over, by where it is now, and what waits for its old name or its new one: a look at that says nothing of it. */
	readonly unmoved = new Map<string, string>();
	/** The notes whose changes this device's store refuses (it's full, say): in sync or not, a restart would lose them here. */
	unkept: () => { path: string; message: string }[] = () => [];
	notTried = 0;
	/** `SyncProgress.incomplete.toCome`; 0: none. */
	toCome: () => number | null = () => 0;
	/** Why the last read of the server's changes failed, until one succeeds. */
	pullFailed: string | null = null;
	/** `SyncProgress.refusal`. */
	pullCode: ErrorCode | null = null;
	/** `SyncProgress.first`. */
	first = false;
	/** Why the last pass ended early for another reason than the server's, until one doesn't. */
	lookFailed: string | null = null;
	/** See `SyncProgress.unseen`. */
	unseen: NonNullable<SyncProgress['unseen']> = [];
	conflictCap: SyncProgress['conflictCap'] = null;
	/** Those of `conflictCap` that were seen to wait: one that no longer does has settled without a word from the person. */
	private readonly capped = new Set<string>();

	/** Takes out of `conflictCap` what is in sync again, or gone: the two versions became the same, or a new day began. */
	settleConflictCap(): void {
		if (!this.conflictCap) return this.capped.clear();
		const paths = this.conflictCap.paths.filter((path) => {
			if (!this.failed.has(path)) return !this.capped.delete(path);
			this.capped.add(path);
			return true;
		});
		this.conflictCap = paths.length ? { ...this.conflictCap, paths } : null;
	}

	get complete(): boolean {
		const allSeen = this.lookFailed === null && !this.unseen.some(({ files }) => files > 0);
		return this.failed.size === 0 && this.unmoved.size === 0 && !this.unkept().length && this.notTried === 0 && this.pullFailed === null && allSeen && this.toCome() === 0;
	}

	snapshot(connected: boolean, busy: boolean, synced: number): SyncProgress {
		const failing = new Map([...this.unkept().map(({ path, message }) => [path, message] as const), ...this.unmoved, ...this.failed]);
		const asks = this.conflictCap?.paths.filter((path) => failing.has(path)).length ?? 0;
		const toCome = this.toCome();
		return {
			connected,
			state: this.paused ? 'paused' : !connected ? 'offline' : busy ? 'syncing' : this.complete ? 'idle' : 'incomplete',
			scan: this.scan && { ...this.scan },
			pull: this.pull?.view() ?? null,
			log: { position: this.position, head: Math.max(this.head, this.position) },
			current: this.current,
			file: this.file && { ...this.file },
			uploaded: { ...this.uploaded },
			downloaded: { ...this.downloaded },
			synced,
			lastSynced: this.lastSynced,
			lastError: this.lastError && { ...this.lastError },
			incomplete: {
				failed: failing.size,
				...(asks ? { asks } : {}),
				notTried: this.notTried,
				sample: [...failing].slice(0, 3).map(([path, message]) => ({ path, message })),
				pullFailed: this.pullFailed,
				...(this.lookFailed === null ? {} : { lookFailed: this.lookFailed }),
				...(toCome === 0 ? {} : { toCome })
			},
			...(this.pullCode ? { refusal: this.pullCode } : {}),
			...(this.first ? { first: true as const } : {}),
			...(this.unseen.length ? { unseen: this.unseen.map((part) => ({ ...part })) } : {}),
			conflictCap: this.conflictCap && { ...this.conflictCap, paths: [...this.conflictCap.paths] },
			...(this.paused && this.missing ? { missing: { ...this.missing } } : {}),
			...(this.comingBack ? { comingBack: true as const } : {})
		};
	}
}
