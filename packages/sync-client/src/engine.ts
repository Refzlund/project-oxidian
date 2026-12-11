import { ERROR_MESSAGES, isErrorCode, LIMITS, olderVersion, SyncError, type CommitOp, type FileMeta, type LogEntry, type PersonNotice, type SubscriptionSpec } from '@oxidian/protocol';
import { PluginStaging } from './plugin-staging';
import { conflictName, deviceFilesOf, pluginCodeDir, syncs } from '@oxidian/paths';
import { Api } from './api';
import { syncBlob, uploadTogether } from './blob-sync';
import { Connection } from './connection';
import { classify, ConflictCapError, conflictPath, freePath, textHash, type Ctx, CONFIG_BACKUP } from './context';
import { Emitter, type EngineEvents } from './events';
import { NoteDocs, type LiveNote } from './live-notes';
import { syncNoteLocal, syncNoteRemote, writeNote } from './note-sync';
import { brakeTripped } from './planner';
import { realClock, type Ports } from './ports';
import { Progress, type SyncProgress } from './progress';
import { Transfers } from './transfers';
import { TreeStore, unchanged, type TreeRecord } from './tree';

/** Store key: folder renames whose `folder` op the server hasn't had yet (see `SyncEngine.folderRenamed`). */
const FOLDER_MOVES = 'folder-moves';

/**
 * The sync engine: a feed of the server's log, a scan of the disk, and one queue that handles one path at a
 * time. It runs the same inside Obsidian and in tests.
 */
export class SyncEngine {
	readonly api: Api;
	readonly events = new Emitter();
	private readonly ctx: Ctx;
	private readonly conn: Connection;
	private readonly notes: NoteDocs;
	private readonly tree: TreeStore;
	private queue: Promise<void> = Promise.resolve();
	private queued = 0;
	private position = 0;
	private pulling: Promise<void> | null = null;
	private pullAgain = false;
	private started = false;
	private ready: Promise<void> | null = null;
	private deletesAllowed = false;
	private readonly again = new Set<string>();
	/** The last scan looked at every path (it wasn't stopped, braked or cut short by the request limit). */
	private scanFinished = false;
	private readonly progressOf = new Progress();
	/** A full pass is queued and hasn't started: another request for one joins it. */
	private passQueued = false;
	/** Errors and refusals reported so far; a look that raised it failed. */
	private problems = 0;
	private lastProblem = '';
	/** Server changes that failed to apply for a reason other than the network or limits, tried again each pass. */
	private readonly retryRemote = new Map<string, string>();

	constructor(private readonly ports: Ports) {
		const clock = ports.clock ?? realClock;
		this.api = new Api(ports.fetch, ports.device, ports.keys, clock.now);
		this.tree = new TreeStore(ports.store, (ports.clock ?? realClock).now);
		this.conn = new Connection(this.api, ports.socket, clock, {
			message: (msg) => {
				if (msg.t === 'head' || msg.t === 'welcome') this.progressOf.head = Math.max(this.progressOf.head, msg.head);
				if (msg.t === 'sub' || msg.t === 'sub-answer') return this.events.emit('subscription', msg);
				if (msg.t === 'head' && msg.head > this.position) this.pull();
				else if (msg.t === 'notice') this.showNotices([msg.notice]);
				else if (msg.t === 'welcome') {
					if (msg.notices?.length) this.showNotices(msg.notices);
					this.notes.batches = !!msg.version && !olderVersion(msg.version, '0.1.17');
					this.serverVersion = msg.version ?? null;
					this.notes.reopenAll();
					this.notes.welcomed(msg.mark ?? 0);
					if (msg.head > this.position) this.pull();
				} else this.notes.handle(msg);
			},
			frame: (frame) => this.notes.frame(frame),
			state: (connected) => {
				if (!connected) this.notes.disconnected();
				this.status();
			}
		});
		this.notes = new NoteDocs(
			this.api,
			ports.store,
			this.conn,
			clock,
			(fileId) => this.enqueue(() => writeNote(this.ctx, fileId)),
			ports.presence ?? { name: ports.device.deviceId, color: '#7c3aed' }
		);
		if (ports.liveBatchMs !== undefined) {
			this.notes.batchMs = ports.liveBatchMs;
			this.notes.awarenessMs = Math.min(LIMITS.awarenessMs, ports.liveBatchMs);
			// Tests that send every edit at once (0) mark at once too.
			if (ports.liveBatchMs === 0) this.notes.markEveryMs = 0;
		}
		this.api.onRemoved = (removed) => this.events.emit('removed', removed);
		this.notes.refused = (fileId, code) => this.enqueue(() => this.refusedNote(fileId, code));
		// Unsent edits that wouldn't merge onto a note's new segments: kept as a conflict copy, or, past a conflict
		// cap (or with the note gone), in .oxidian/unsaved/ under a name of its own: never thrown away.
		this.notes.layoutConflict = (fileId, text) =>
			this.enqueue(async () => {
				const rec = this.tree.byFile(fileId);
				try {
					if (!rec) throw new Error('gone');
					const copy = await conflictPath(this.ctx, rec.path);
					await this.ports.fs.writeText(copy, text);
					this.events.emit('conflict', { path: rec.path, copy });
				} catch (e) {
					const path = rec?.path ?? `${fileId}.md`;
					const copy = `.oxidian/unsaved/${conflictName(path, this.ctx.label, '', this.ctx.clock.now())}`;
					await this.ports.fs.writeText(copy, text);
					this.events.emit('unsaved', { path, copy });
					if (e instanceof ConflictCapError) this.conflictCapped(e);
				}
			});
		this.notes.progress = this.progressOf;
		this.events.on('error', ({ message, path }) => {
			this.progressOf.lastError = { message, path, at: clock.now() };
			this.problems++;
			this.lastProblem = message;
		});
		this.events.on('refused', ({ path, code }) => {
			// Read-only files are the person's access, not a failure; anything else is.
			if (code === 'forbidden') return;
			this.problems++;
			this.lastProblem = isErrorCode(code) ? ERROR_MESSAGES[code] : code;
			this.progressOf.lastError = { message: this.lastProblem, path, at: clock.now() };
		});
		this.ctx = {
			api: this.api,
			fs: ports.fs,
			store: ports.store,
			tree: this.tree,
			transfers: new Transfers(this.api, ports.fs, ports.chunking, this.progressOf),
			notes: this.notes,
			events: this.events,
			progress: this.progressOf,
			clock,
			label: ports.presence?.name ?? ports.device.deviceId,
			configDir: ports.configDir ?? '.obsidian',
			exclusions: ports.exclusions ?? [],
			deviceFiles: deviceFilesOf(ports.configDir ?? '.obsidian', ports.deviceFiles),
			gitRepos: [],
			conflicts: 0,
			conflictLog: [],
			conflictAllowed: new Set(),
			adoptConfig: false,
			adoptPaths: new Set(),
			configAdopted: [],
			saveConflictLog: () => ports.store.set('conflict-log', this.ctx.conflictLog),
			refused: new Map(),
			held: new Set(),
			again: (path) => this.again.add(path)
		};
		this.ctx.staging = new PluginStaging(this.ctx);
	}

	on<K extends keyof EngineEvents>(event: K, fn: (value: EngineEvents[K]) => void): () => void {
		return this.events.on(event, fn);
	}

	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		this.ready = (async () => {
			await this.tree.load();
			await this.notes.load();
			this.position = (await this.ports.store.get<number>('position')) ?? 0;
			this.ctx.conflictLog = (await this.ports.store.get<{ path: string; at: number }[]>('conflict-log')) ?? [];
			await this.ctx.staging!.load();
			this.ctx.adoptConfig = !!this.ports.adoptConfig && !(await this.ports.store.get<boolean>('config-settled'));
			if (this.ctx.adoptConfig) {
				// What this device had when it joined, recorded once (a restart part-way keeps the same list).
				let atJoin = await this.ports.store.get<string[]>('config-at-join');
				if (!atJoin) {
					atJoin = (await this.ports.fs.list()).map((e) => e.path).filter((p) => p.startsWith(this.ctx.configDir + '/'));
					await this.ports.store.set('config-at-join', atJoin);
				}
				this.ctx.adoptPaths = new Set(atJoin);
			}
			this.progressOf.position = this.position;
			for (const [fileId, key] of (await this.ports.store.get<[string, string][]>('retry-remote')) ?? []) {
				this.retryRemote.set(fileId, key);
				this.progressOf.failed.set(key.replace(/^hidden:/, ''), 'Not synced yet; tried again on the next pass.');
			}
		})();
		await this.ready;
		this.conn.start();
		this.queuePass();
	}

	async stop(): Promise<void> {
		this.started = false;
		this.conn.stop();
		await this.idle();
	}

	/** Subscribes over the socket; the answer and later changes arrive as 'subscription' events. */
	subscribe(spec: SubscriptionSpec): boolean {
		return this.conn.send(JSON.stringify({ t: 'subscribe', sub: spec }));
	}

	get connected(): boolean {
		return this.conn.connected;
	}

	/** What's happening now and what has travelled since the engine started, for a status display. */
	get progress(): SyncProgress {
		return this.progressOf.snapshot(this.conn.connected, this.busy(), this.tree.size);
	}

	/** One full pass: the server's changes, then the disk's. Resolves when everything queued is done. */
	async syncNow(): Promise<void> {
		this.queuePass();
		await this.idle();
	}

	/** Waits until nothing is queued, pulled or waiting to be sent. */
	async idle(): Promise<void> {
		for (let i = 0; i < 50; i++) {
			await this.queue;
			if (this.pulling) await this.pulling;
			await this.notes.idle();
			await this.queue;
			if (!this.queued && !this.pulling && !this.notes.pending() && !this.again.size) return;
			this.drainAgain();
		}
	}

	// ── From the plugin ──

	fileChanged(path: string): void {
		this.enqueue(() => this.look(path).then(() => {}));
	}

	fileDeleted(path: string): void {
		this.enqueue(() => this.look(path).then(() => {}));
	}

	/** The server's release, from its welcome (null until then, and from servers before 0.1.17). */
	serverVersion: string | null = null;

	/**
	 * A folder renamed in the vault: one commit moves the person's Private marks on it (the `folder` op, first) and
	 * renames the synced files inside, so they never sit outside their mark. Commits past the batch limit follow
	 * at once; a file not in them yet only loosens after the 30-second wait. Files whose own rename event comes
	 * later find themselves already moved (see `fileRenamed`).
	 *
	 * The move is written down first (`folder-moves` in the store) and crossed off once the server has it. Made
	 * offline, or when the commit fails, it's sent again at the start of the next pass, before the scan uploads
	 * anything at the new place, so the files there arrive already covered by their mark.
	 */
	folderRenamed(from: string, to: string): void {
		this.enqueue(async () => {
			await this.ports.store.set(FOLDER_MOVES, [...(await this.folderMoves()), { from, to }]);
			const prefix = from + '/';
			const moves: { rec: TreeRecord; to: string }[] = [];
			for (const rec of this.tree.all()) {
				if (!rec.path.startsWith(prefix)) continue;
				const dest = to + rec.path.slice(from.length);
				const target = classify(this.ctx, dest);
				if (syncs(target) && (target === 'note') === (rec.kind === 'note')) moves.push({ rec, to: dest });
			}
			// Servers before 0.1.23 don't know the op and would refuse the whole commit.
			const marks = !this.serverVersion || !olderVersion(this.serverVersion, '0.1.23');
			const first: CommitOp[] = marks ? [{ op: 'folder', from, to }] : [];
			// Nothing to send then, now or later.
			if (!marks) await this.forgetFolderMove(from, to);
			for (let i = 0; i === 0 || i < moves.length; ) {
				const lead = i === 0 ? first : [];
				const batch = moves.slice(i, i + LIMITS.commitBatch - lead.length);
				i += Math.max(batch.length, 1);
				const ops: CommitOp[] = [...lead, ...batch.map((m) => ({ op: 'rename' as const, fileId: m.rec.fileId, to: m.to, base: m.rec.version }))];
				if (!ops.length) break;
				const results = await this.api.commit(ops);
				if (lead.length) await this.forgetFolderMove(from, to);
				const renamed = results.slice(lead.length);
				for (const [j, result] of renamed.entries()) {
					const { rec, to: dest } = batch[j];
					if (!result.ok) continue;
					const stat = await this.ports.fs.stat(dest);
					await this.tree.set({ ...rec, path: dest, version: result.version, mtime: stat?.mtime ?? rec.mtime, size: stat?.size ?? rec.size });
				}
			}
			for (const m of moves) await this.syncPath(m.to);
		});
	}

	private async folderMoves(): Promise<{ from: string; to: string }[]> {
		return (await this.ports.store.get<{ from: string; to: string }[]>(FOLDER_MOVES)) ?? [];
	}

	private async forgetFolderMove(from: string, to: string): Promise<void> {
		const left = (await this.folderMoves()).filter((m) => m.from !== from || m.to !== to);
		await this.ports.store.set(FOLDER_MOVES, left);
	}

	/**
	 * Folder moves the server hasn't had yet (made offline, or their commit failed), in order. Stops at the first
	 * that can't be sent (still offline): the scan can't upload anything then either.
	 */
	private async resendFolderMoves(): Promise<void> {
		if (this.serverVersion && olderVersion(this.serverVersion, '0.1.23')) return;
		for (const m of await this.folderMoves()) {
			try {
				await this.api.commit([{ op: 'folder', from: m.from, to: m.to }]);
			} catch {
				return;
			}
			// Sent, refused or not: a refused one (a path the server won't mark) would be refused again.
			await this.forgetFolderMove(m.from, m.to);
		}
	}

	/** A rename seen by the vault: sent as a rename, so the file keeps its id, history and sharing. */
	fileRenamed(from: string, to: string): void {
		this.enqueue(async () => {
			const rec = this.tree.get(from);
			// Already moved with its folder (see folderRenamed).
			if (!rec && this.tree.get(to) && !(await this.ports.fs.stat(from))) return;
			const target = classify(this.ctx, to);
			if (!rec || !syncs(target) || (target === 'note') !== (rec.kind === 'note')) {
				await this.syncPath(from);
				await this.syncPath(to);
				return;
			}
			const [result] = await this.api.commit([{ op: 'rename', fileId: rec.fileId, to, base: rec.version }]);
			if (result.ok) {
				const stat = await this.ports.fs.stat(to);
				await this.tree.set({ ...rec, path: to, version: result.version, mtime: stat?.mtime ?? rec.mtime, size: stat?.size ?? rec.size });
			}
			await this.syncPath(to);
		});
	}

	/** Whether some files inside a folder (those `only` picks, if given) failed to sync and wait for the next pass. */
	waitingUnder(dir: string, only: (path: string) => boolean = () => true): boolean {
		const inside = (p: string) => p.startsWith(dir.endsWith('/') ? dir : dir + '/') && only(p);
		return [...this.progressOf.failed.keys()].some(inside) || [...this.retryRemote.values()].some((k) => inside(k.replace(/^hidden:/, '')));
	}

	/** Where a synced file is on this device, by the server's id, or null. */
	pathOfFile(fileId: string): string | null {
		return this.tree.byFile(fileId)?.path ?? null;
	}

	/** The server's id for a synced file on this device, or null. */
	fileIdOf(path: string): string | null {
		return this.tree.get(path)?.fileId ?? null;
	}

	/** Whether a synced file is a note (live text) or a file kept whole (a very large .md is one too). */
	kindOf(path: string): 'note' | 'blob' | null {
		return this.tree.get(path)?.kind ?? null;
	}

	/**
	 * Brings back an earlier version of a file (not a note): its content is written to the disk from chunks the
	 * server still has, then sent as the newest version, so every device gets it and the history keeps both. A
	 * change here not sent yet goes first, so it's in the history too. A deleted file comes back as a new file at
	 * its old path (or beside it, if that's taken). Resolves with the path it's at.
	 */
	restoreVersion(fileId: string, version: number): Promise<string> {
		return new Promise((resolve, reject) =>
			this.enqueue(async () => {
				try {
					let rec = this.tree.byFile(fileId);
					if (rec && rec.kind !== 'blob') throw new SyncError('not-found');
					if (rec) {
						await this.syncPath(rec.path);
						rec = this.tree.byFile(fileId);
					}
					const info = await this.api.versions(fileId);
					const v = info.versions.find((x) => x.version === version);
					if (!v || (!rec && !info.deleted)) throw new SyncError('not-found');
					let path = rec?.path ?? info.path;
					if (!rec && ((await this.ports.fs.stat(path)) || this.tree.get(path))) path = await freePath(this.ctx, path);
					if (!v.current || !rec) {
						await this.ctx.transfers.download({ fileId, path, kind: 'blob', scope: 'vault', owner: '', version, hash: v.hash, size: v.size, mtime: v.mtime, deleted: false, level: 'edit', chunks: v.chunks }, path);
						await this.syncPath(path);
					}
					resolve(path);
				} catch (e) {
					reject(e);
				}
			})
		);
	}

	/**
	 * Brings back a deleted note from its newest kept text: written at its old path (or beside it, if that's
	 * taken) and synced as a new note. Resolves with the path it's at.
	 */
	restoreDeletedNote(fileId: string): Promise<string> {
		return new Promise((resolve, reject) =>
			this.enqueue(async () => {
				try {
					const { path: old, versions } = await this.api.noteVersions(fileId);
					if (!versions.length) throw new SyncError('not-found');
					const { text } = await this.api.noteVersion(fileId, versions[0].n);
					let path = old;
					if ((await this.ports.fs.stat(path)) || this.tree.get(path)) path = await freePath(this.ctx, path);
					await this.ports.fs.writeText(path, text);
					await this.syncPath(path);
					resolve(path);
				} catch (e) {
					reject(e);
				}
			})
		);
	}

	/**
	 * After the person was asked: each file that was waiting may make one more conflict copy past the day's or the
	 * vault's cap, and they're looked at again.
	 */
	allowConflicts(): void {
		for (const path of this.progressOf.conflictCap?.paths ?? []) this.ctx.conflictAllowed.add(path);
		this.progressOf.conflictCap = null;
		this.queuePass();
	}

	/** A conflict copy went past a cap: the file waits, and the person is asked (once per cap and file). */
	private conflictCapped(e: ConflictCapError): void {
		if (e.kind === 'pass') return;
		const cap = this.progressOf.conflictCap;
		if (cap?.paths.includes(e.path)) return;
		this.progressOf.conflictCap = { kind: cap?.kind === 'vault' ? 'vault' : e.kind, paths: [...(cap?.paths ?? []), e.path].slice(-1000) };
		this.events.emit('conflict-cap', { path: e.path, kind: e.kind });
	}

	/** Tells the person (an event each), then tells the server this device has shown them. */
	private showNotices(notices: PersonNotice[]): void {
		for (const n of notices) this.events.emit('notice', n);
		const last = Math.max(...notices.map((n) => n.id));
		void this.api.seeNotices(last).catch(() => {});
	}

	/** Lets a pass that tripped the delete brake go ahead. */
	confirmDeletes(): void {
		this.deletesAllowed = true;
		this.progressOf.paused = false;
		this.queuePass();
	}

	/** Opens a note for live editing. The editor then owns the disk file until `close()`. */
	async openNote(path: string): Promise<LiveNote | null> {
		// Only the tree must be loaded: waiting for the queue (uploads, the network) would hold up the editor.
		await this.ready;
		const rec = this.tree.get(path);
		if (!rec || rec.kind !== 'note') return null;
		const fileId = rec.fileId;
		// Whatever is on disk now (a save or another app's change not yet read) goes into the document first:
		// from here on the editor owns the file, and the document is written back over it on close.
		try {
			try {
				await syncNoteLocal(this.ctx, path, true);
			} catch (e) {
				if (!(e instanceof ConflictCapError && e.kind === 'pass')) throw e;
				// This pass already made its copies, but the person opening one file can't be a loop: its copy is made now.
				const made = this.ctx.conflicts;
				this.ctx.conflicts = 0;
				try {
					await syncNoteLocal(this.ctx, path, true);
				} finally {
					this.ctx.conflicts = made + this.ctx.conflicts;
				}
			}
		} catch (e) {
			// Waiting past a conflict cap: its disk text is the version that waits, so no editor is bound to the
			// document (it would be written over the file on close). It opens as an ordinary file.
			if (e instanceof ConflictCapError && e.kind !== 'pass') {
				this.conflictCapped(e);
				return null;
			}
			this.events.emit('error', { message: e instanceof Error ? e.message : String(e), path });
		}
		if (this.tree.get(path)?.fileId !== fileId) return null;
		this.ctx.held.add(fileId);
		const live = await this.notes.open(fileId);
		const close = live.close.bind(live);
		live.close = () => {
			close();
			this.ctx.held.delete(fileId);
			// The editor was bound to the document, so the document is the truth: it's written to the disk (if the
			// file is still there), and the editor's last, possibly older, save isn't read back in. Then the path is
			// looked at once more, so a delete made while it was open goes through.
			this.enqueue(async () => {
				await writeNote(this.ctx, fileId, undefined, true);
				const now = this.tree.byFile(fileId);
				if (now) await this.syncPath(now.path);
			});
		};
		return live;
	}

	// ── Inside ──

	private enqueue(task: () => Promise<void>): void {
		this.queued++;
		this.queue = this.queue
			.then(task)
			.catch((e: unknown) => this.events.emit('error', { message: e instanceof Error ? e.message : String(e) }))
			.finally(() => {
				this.queued--;
				if (!this.queued) this.drainAgain();
				this.status();
			});
	}

	private drainAgain(): void {
		const paths = [...this.again];
		this.again.clear();
		for (const p of paths) this.enqueue(() => this.syncPath(p));
	}

	/** Queues a full pass, unless one is already waiting to start (a long first upload isn't followed by a pile). */
	private queuePass(): void {
		if (this.passQueued) return;
		this.passQueued = true;
		this.enqueue(() => {
			this.passQueued = false;
			return this.fullPass();
		});
	}

	private busy(): boolean {
		return this.queued > 0 || !!this.pulling || this.notes.pending();
	}

	private async fullPass(): Promise<void> {
		if (!this.started) return;
		this.ctx.conflicts = 0;
		await this.pullNow();
		await this.retryFailedRemote();
		// Plugin files staged before a restart: the log has moved past them, so they're fetched again.
		for (const path of this.ctx.staging!.takeLeft()) if (!(await this.look(path)).code) await this.ctx.staging!.settled(path);
		await this.placeStagedPlugins();
		await this.resendFolderMoves();
		await this.scan();
		await this.notes.flush();
		// The first pass of a device that joined that read the whole log and looked at every file: from now on its
		// settings sync like any other files (a plugin installed here later goes to everyone). A file that failed
		// elsewhere doesn't keep it on: that would move settings made later out of the way.
		// Settings files still waiting (the vault's version not fetched yet) keep it on, so they're still replaced
		// rather than made into conflict copies; only files that were here at the switch are ever moved aside.
		const configWaiting = [...this.progressOf.failed.keys()].some((p) => this.ctx.adoptPaths.has(p));
		const throughAll = this.progressOf.pullFailed === null && this.progressOf.notTried === 0 && !this.progressOf.paused && !configWaiting;
		if (this.ctx.adoptConfig && this.started && this.scanFinished && throughAll) {
			this.ctx.adoptConfig = false;
			await this.ports.store.set('config-settled', true);
			if (this.ctx.configAdopted.length) this.events.emit('config-adopted', { files: [...new Set(this.ctx.configAdopted.splice(0))], backup: CONFIG_BACKUP });
		}
	}

	/** Pulls the log from this device's position. Concurrent calls fold into one. */
	private pull(): void {
		if (this.pulling) {
			this.pullAgain = true;
			return;
		}
		this.pulling = (async () => {
			do {
				this.pullAgain = false;
				await new Promise<void>((resolve) => this.enqueue(() => this.pullNow().finally(resolve)));
			} while (this.pullAgain);
		})().finally(() => (this.pulling = null));
	}

	/**
	 * Reads the server's log from this device's position. A network failure or the server's limits stop the read
	 * (it's tried again from the same place); a single file that fails otherwise is set aside and retried each
	 * pass, so it can't hold up everything after it.
	 */
	private async pullNow(): Promise<void> {
		try {
			for (;;) {
				if (!this.started) return;
				const page = await this.api.changes(this.position);
				for (const entry of page.entries) {
					const path = entry.action === 'hidden' ? entry.path : entry.file.path;
					this.progressOf.current = path;
					try {
						await this.apply(entry);
						if (this.retryRemote.delete(entry.action === 'hidden' ? entry.fileId : entry.file.fileId)) {
							this.progressOf.failed.delete(path);
							await this.saveRetries();
						}
					} catch (e) {
						if (transient(e)) throw e;
						// A removal that failed here (the file is locked by another program, say) waits on this device
						// like any other failure; the server already stopped sending it, so nothing else is held up.
						const fileId = entry.action === 'hidden' ? entry.fileId : entry.file.fileId;
						this.retryRemote.set(fileId, entry.action === 'hidden' ? `hidden:${path}` : path);
						// Saved before the position moves past it, so a restart still retries it.
						await this.saveRetries();
						const why = e instanceof Error ? e.message : String(e);
						if (e instanceof ConflictCapError) this.conflictCapped(e);
						this.progressOf.failed.set(path, entry.action === 'hidden' ? `Couldn't remove it from this device: ${why}` : why);
						this.events.emit('error', { message: why, path });
					} finally {
						this.progressOf.current = null;
					}
				}
				this.position = page.next;
				this.progressOf.position = page.next;
				await this.ports.store.set('position', this.position);
				if (!page.more) break;
			}
			this.progressOf.pullFailed = null;
			await this.placeStagedPlugins();
		} catch (e) {
			this.progressOf.pullFailed = e instanceof Error ? e.message : String(e);
			throw e;
		}
	}

	/** Puts plugins' staged code files in place, each plugin's together, once none of its code still waits. */
	private async placeStagedPlugins(): Promise<void> {
		const code = (p: string) => pluginCodeDir(p, this.ctx.configDir) !== null;
		try {
			await this.ctx.staging!.flush((dir) => this.waitingUnder(dir, code));
		} catch (e) {
			this.events.emit('error', { message: e instanceof Error ? e.message : String(e) });
		}
	}

	private async saveRetries(): Promise<void> {
		await this.ports.store.set('retry-remote', [...this.retryRemote]);
	}

	private async retryFailedRemote(): Promise<void> {
		for (const [fileId, key] of [...this.retryRemote]) {
			if (!this.started) return;
			if (key.startsWith('hidden:')) {
				const path = key.slice('hidden:'.length);
				try {
					await this.lostAccess(fileId);
					this.retryRemote.delete(fileId);
					await this.saveRetries();
					this.progressOf.failed.delete(path);
				} catch (e) {
					this.progressOf.failed.set(path, `Couldn't remove it from this device: ${e instanceof Error ? e.message : String(e)}`);
				}
				continue;
			}
			const path = key;
			let file: FileMeta | null;
			try {
				file = await this.api.file(fileId);
			} catch (e) {
				if (!(e instanceof SyncError && e.code === 'not-found')) continue;
				file = null;
			}
			try {
				if (file) await this.apply({ seq: 0, action: file.kind === 'note' ? 'note' : 'put', file } as LogEntry);
				this.retryRemote.delete(fileId);
				await this.saveRetries();
				this.progressOf.failed.delete(path);
			} catch (e) {
				this.progressOf.failed.set(path, e instanceof Error ? e.message : String(e));
			}
		}
	}

	private async apply(entry: LogEntry): Promise<void> {
		if (entry.action === 'hidden') return this.lostAccess(entry.fileId);
		const file = entry.file;
		if (!syncs(classify(this.ctx, file.path))) return;
		// A page of the log can name a file several times, each with the file as it was when the page was read.
		// After this device has already sent a newer version (an earlier entry's pass did), the rest are out of
		// date: acting on them would look like both sides changed and make a conflict copy.
		const known = this.tree.byFile(file.fileId);
		if (known && file.version < known.version) return;
		if (file.kind === 'note') return syncNoteRemote(this.ctx, file);
		const rec = this.tree.byFile(file.fileId);
		if (rec && !file.deleted && rec.path !== file.path) {
			// Renamed on the server: move the disk file along when the new path is free.
			// A change of letter case only is the same file on Windows and macOS: never "occupied".
			const caseOnly = rec.path.toLowerCase() === file.path.toLowerCase();
			if ((caseOnly || !(await this.ports.fs.stat(file.path))) && (await this.ports.fs.stat(rec.path))) {
				await this.ports.fs.rename(rec.path, file.path);
				const stat = await this.ports.fs.stat(file.path);
				await this.tree.set({ ...rec, path: file.path, mtime: stat?.mtime ?? rec.mtime });
				this.events.emit('remote-file', { path: rec.path, deleted: true });
				this.events.emit('remote-file', { path: file.path, deleted: false });
			} else {
				await this.tree.delete(rec.path);
				this.ctx.again(rec.path);
			}
		}
		await syncBlob(this.ctx, this.tree.byFile(file.fileId)?.path ?? file.path, file);
	}

	/** Access was taken away: the file goes without passing through the trash, and its offline copy goes too. */
	private async lostAccess(fileId: string): Promise<void> {
		const rec = this.tree.byFile(fileId);
		if (!rec) return;
		await this.keepUnsaved(rec);
		await this.ports.fs.remove(rec.path, false);
		await this.tree.delete(rec.path);
		await this.notes.drop(fileId, 'hidden');
		await this.ports.store.delete(`text:${fileId}`);
		await this.ports.store.delete(`base:${fileId}`);
		this.events.emit('file-removed', { path: rec.path, reason: 'hidden' });
	}

	/**
	 * Edits this device made that the server never took (the file became hidden first) are kept in
	 * `.oxidian/unsaved/`, which never syncs, rather than deleted with the file.
	 */
	private async keepUnsaved(rec: TreeRecord): Promise<void> {
		const stat = await this.ports.fs.stat(rec.path);
		if (!stat || (stat.mtime === rec.mtime && stat.size === rec.size)) return;
		if (rec.kind === 'note') {
			const text = await this.ports.fs.readText(rec.path);
			if ((await textHash(text)) === rec.hash) return;
			if (!(await this.saveUnsaved(rec.path, text))) return;
		} else {
			const hashed = await this.ctx.transfers.hashFile(rec.path);
			if (hashed.hash === rec.hash) return;
			await this.ports.fs.rename(rec.path, `.oxidian/unsaved/${rec.path}`);
		}
		this.events.emit('unsaved', { path: rec.path, copy: `.oxidian/unsaved/${rec.path}` });
	}

	/**
	 * Writes a note's unsent text to `.oxidian/unsaved/`. False when that exact text is already kept there (a
	 * retry while the file is locked), so it isn't announced again.
	 */
	private async saveUnsaved(path: string, text: string): Promise<boolean> {
		const copy = `.oxidian/unsaved/${path}`;
		if ((await this.ports.fs.stat(copy)) && (await this.ports.fs.readText(copy)) === text) return false;
		await this.ports.fs.writeText(copy, text);
		return true;
	}

	/**
	 * The server refused this device's edits to a note: read-only for this person, or (`too-large`) a paste that
	 * would make one part of it larger than the server keeps. The edited text is kept in `.oxidian/unsaved/`, which
	 * never syncs (a conflict copy would be ours, outside the owner's rules), and the note goes back to the
	 * server's text, so no device is left with a copy the others never get.
	 */
	private async refusedNote(fileId: string, code = 'forbidden'): Promise<void> {
		const rec = this.tree.byFile(fileId);
		if (!rec) return;
		const stat = await this.ports.fs.stat(rec.path);
		// The note's own text here, taken as the server's replaces it: in an open editor it can be ahead of the disk.
		let text: string | null = null;
		await this.notes.reset(fileId, (t) => (text = t));
		const theirs = await this.notes.text(fileId).catch(() => null);
		const mine: string | null = text ?? (stat ? await this.ports.fs.readText(rec.path) : null);
		// Nothing to keep when what was refused had reached the server anyway.
		if (stat && mine !== null && mine !== theirs && (await this.saveUnsaved(rec.path, mine))) {
			this.events.emit('unsaved', { path: rec.path, copy: `.oxidian/unsaved/${rec.path}` });
		}
		this.events.emit('refused', { path: rec.path, code });
		await writeNote(this.ctx, fileId, undefined, true);
	}

	private async syncPath(path: string): Promise<void> {
		const cls = classify(this.ctx, path);
		if (!syncs(cls)) return;
		if (cls === 'note') {
			const rec = this.tree.get(path);
			// An open note belongs to its editor; its saves aren't read back in while it's open. A delete still is.
			if (rec && this.ctx.held.has(rec.fileId) && (await this.ports.fs.stat(path))) return;
			if (rec && rec.kind !== 'note') return syncBlob(this.ctx, path, undefined);
			// A note too large for live editing syncs as a whole file.
			const stat = rec ? null : await this.ports.fs.stat(path);
			if (stat && stat.size > LIMITS.noteLiveMax) return syncBlob(this.ctx, path, undefined);
			return syncNoteLocal(this.ctx, path);
		}
		const rec = this.tree.get(path);
		if (rec?.kind === 'note') return;
		await syncBlob(this.ctx, path, undefined);
	}

	/**
	 * Every path on disk or in the tree, compared with the last synced state. On a vault's first sync that's every
	 * file, uploaded one after another; stopping part-way loses nothing, as each finished file is in the tree and
	 * isn't looked at again.
	 */
	private async scan(): Promise<void> {
		this.scanFinished = false;
		const entries = await this.ports.fs.list();
		this.ctx.gitRepos = this.ports.fs.gitRepos();
		const onDisk = new Set(entries.map((e) => e.path));
		const gone = this.tree.all().filter((r) => !onDisk.has(r.path));
		const braked = !this.deletesAllowed && brakeTripped(gone.length, this.tree.size, LIMITS.deleteBrakeShare, LIMITS.deleteBrakeMin);
		this.deletesAllowed = false;
		const changed = entries.filter((e) => {
			const rec = this.tree.get(e.path);
			return !unchanged(rec, e) && syncs(classify(this.ctx, e.path));
		});
		// A failed file that's gone from the disk and was never synced has nothing left to try.
		for (const path of this.progressOf.failed.keys()) {
			const waiting = [...this.retryRemote.values()].map((k) => k.replace(/^hidden:/, ''));
			if (!onDisk.has(path) && !this.tree.get(path) && !waiting.includes(path)) this.progressOf.failed.delete(path);
		}
		const scan = {
			done: 0,
			total: changed.length + (braked ? 0 : gone.length),
			bytesDone: 0,
			bytesTotal: changed.reduce((n, e) => n + e.size, 0)
		};
		this.progressOf.scan = scan;
		this.progressOf.notTried = 0;
		// Over the server's request limit, the rest of the pass would only use up more of it: stop, count what's
		// left, and let the next pass (a minute on) try again.
		const limited = (r: { code?: string }) => {
			if (r.code !== 'rate-limited') return false;
			this.progressOf.notTried = scan.total - scan.done;
			return true;
		};
		try {
			if (braked) {
				this.progressOf.paused = true;
				this.events.emit('paused', { reason: 'delete-brake', deletes: gone.length });
			} else {
				this.progressOf.paused = false;
				for (const r of gone) {
					if (!this.started) return;
					const result = await this.look(r.path);
					scan.done++;
					if (limited(result)) return;
				}
			}
			// A plugin's code files that changed here go in one commit, so no device gets half of an install or update.
			const together = new Set<string>();
			const groups = new Map<string, string[]>();
			for (const e of changed) {
				const dir = pluginCodeDir(e.path, this.ctx.configDir);
				if (dir) groups.set(dir, [...(groups.get(dir) ?? []), e.path]);
			}
			for (const paths of groups.values()) {
				if (paths.length < 2 || !this.started) continue;
				try {
					const left = new Set(await uploadTogether(this.ctx, paths));
					for (const p of paths) if (!left.has(p)) together.add(p);
				} catch {
					// Looked at one by one below, where a failure is reported as usual.
				}
			}
			for (const e of changed) {
				if (!this.started) return;
				if (together.has(e.path)) {
					scan.done++;
					scan.bytesDone += e.size;
					continue;
				}
				const result = await this.look(e.path);
				scan.done++;
				scan.bytesDone += e.size;
				if (limited(result)) return;
			}
			this.scanFinished = !braked;
		} finally {
			this.progressOf.scan = null;
		}
	}

	/**
	 * One path: a failure is reported, remembered until a later look at the path succeeds, and the caller goes on.
	 * Returns the error code when it failed.
	 */
	private async look(path: string): Promise<{ code?: string }> {
		this.progressOf.current = path;
		const before = this.problems;
		let code: string | undefined;
		try {
			await this.syncPath(path);
		} catch (err) {
			if (err instanceof SyncError && err.code === 'forbidden') return {};
			if (err instanceof ConflictCapError) this.conflictCapped(err);
			code = err instanceof SyncError ? err.code : 'error';
			this.events.emit('error', { message: err instanceof Error ? err.message : String(err), path });
		} finally {
			this.progressOf.current = null;
		}
		if (this.problems > before) this.progressOf.failed.set(path, this.lastProblem);
		// A server change set aside for this path (a download or removal to retry) is still failing: only its own
		// retry clears it.
		else if (![...this.retryRemote.values()].some((k) => k === path || k === `hidden:${path}`)) this.progressOf.failed.delete(path);
		return { code };
	}

	private status(): void {
		const connected = this.conn.connected;
		const busy = this.busy();
		const complete = this.progressOf.complete;
		if (connected && !busy && complete) this.progressOf.lastSynced = (this.ports.clock ?? realClock).now();
		const state = this.progressOf.paused ? 'paused' : !connected ? 'offline' : this.queued ? 'syncing' : complete ? 'idle' : 'incomplete';
		this.events.emit('status', { state, connected });
	}
}

/**
 * Failures worth retrying the whole read for: no answer from the server, its limits, the server itself. Anything
 * else (a locked file, a bug hit by one file) only sets that file aside.
 */
function transient(e: unknown): boolean {
	if (!(e instanceof SyncError)) return false;
	return e.code === 'network' || e.code === 'rate-limited' || e.code === 'server-error' || e.code === 'unauthorized';
}
