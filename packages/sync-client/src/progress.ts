/** What the engine is doing and has done, for a status display. A plain snapshot: safe to keep or compare. */
export interface SyncProgress {
	connected: boolean;
	state: 'idle' | 'syncing' | 'offline' | 'paused' | 'incomplete';
	/**
	 * The current pass over this device's files: how many of those needing a look are done, by count and by their
	 * size on disk. Null between passes.
	 */
	scan: { done: number; total: number; bytesDone: number; bytesTotal: number } | null;
	/** The server's change log: how far this device has read, and how far it goes (as last heard). */
	log: { position: number; head: number };
	/** The file being uploaded or downloaded now. */
	current: string | null;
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
	 * (the server's request limit was reached). While either is above zero, nothing claims to be in sync.
	 */
	incomplete: { failed: number; notTried: number; sample: { path: string; message: string }[]; pullFailed: string | null };
	/** Files waiting because a conflict copy would pass the day's or the vault's cap, until the person allows more. */
	conflictCap: { paths: string[]; kind: 'file' | 'vault' } | null;
}

/** The engine's counters behind `SyncProgress`. */
export class Progress {
	scan: SyncProgress['scan'] = null;
	position = 0;
	head = 0;
	current: string | null = null;
	readonly uploaded = { files: 0, bytes: 0 };
	readonly downloaded = { files: 0, bytes: 0 };
	lastSynced: number | null = null;
	lastError: SyncProgress['lastError'] = null;
	paused = false;
	readonly failed = new Map<string, string>();
	notTried = 0;
	/** Why the last read of the server's changes failed, until one succeeds. */
	pullFailed: string | null = null;
	conflictCap: SyncProgress['conflictCap'] = null;

	get complete(): boolean {
		return this.failed.size === 0 && this.notTried === 0 && this.pullFailed === null;
	}

	snapshot(connected: boolean, busy: boolean, synced: number): SyncProgress {
		return {
			connected,
			state: this.paused ? 'paused' : !connected ? 'offline' : busy ? 'syncing' : this.complete ? 'idle' : 'incomplete',
			scan: this.scan && { ...this.scan },
			log: { position: this.position, head: Math.max(this.head, this.position) },
			current: this.current,
			uploaded: { ...this.uploaded },
			downloaded: { ...this.downloaded },
			synced,
			lastSynced: this.lastSynced,
			lastError: this.lastError && { ...this.lastError },
			incomplete: {
				failed: this.failed.size,
				notTried: this.notTried,
				sample: [...this.failed].slice(0, 3).map(([path, message]) => ({ path, message })),
				pullFailed: this.pullFailed
			},
			conflictCap: this.conflictCap && { ...this.conflictCap, paths: [...this.conflictCap.paths] }
		};
	}
}
