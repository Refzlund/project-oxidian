/*
	──────────────────────────────
	     A joined folder at work
	──────────────────────────────
	The engine over the disk and the store of one joined folder, and everything the commands ask of it. The background process
	and a command that runs alone both use this, so both do the same. Answers are the shapes of `index.ts`; the words are here
	too, as `code`, `message` and `hint` are part of them.

	→ KEY: whoever makes one holds the folder's `Lock`.
*/
import { join } from 'node:path';
import { agentReaches } from '@oxidian/access';
import { chosenHidden } from '@oxidian/paths';
import { hasEnd, LIMITS, SyncError, type AgentHidden, type AgentListEntry, type AgentSelf, type AgentSession, type Claim, type FileMeta, type Lane } from '@oxidian/protocol';
import { AgentApi, joinWorkspace, modeFor, SyncEngine, within, type DeviceModeSetting, type FlushOptions, type FlushReport, type UnsentReport } from '@oxidian/sync-client';
import { allSent, atWork, someQuiet, type AtWork } from './chats';
import { DiskRefusal, NodeFs } from './disk';
import { claimedBy, Failure, failureOf, localFailure, offline, signedOut } from './failure';
import { Gate } from './gate';
import { EXIT, type ClaimJson, type FlushJson, type HeldMove, type KeepJson, type LaneJson, type ListJson, type PathWhy, type StatusJson } from './index';
import { holdsFiles } from './join';
import { besideOthers, isTheirs, laneInFull, lanesCalled, lanesInside, openedBy, type Asker, type AtWorkIn } from './lanes';
import { whereListed } from './listed';
import { changesBetween, lookOf, type Look } from './looks';
import { Net, proxyHint } from './net';
import { clearLeftovers, MARKER, saveState, stateDir, type State } from './state';
import { FileStore } from './store';

/** Store key: the folders this machine has claimed, renewed while the background process runs. */
const CLAIMS = 'cli:claims';
/** No hidden folders: what a server that doesn't know them gives. */
const NONE: readonly string[] = [];
/** Store key: which chat works in which lane here (`AtWorkIn`). */
const LANES = 'cli:lanes';
/** Lanes named in one message. */
const LANES_SHOWN = 10;
/** Store key of the engine's own: what this machine keeps. Read here so that `ls` needs no engine at work. */
const DEVICE_MODES = 'device-modes';
/** Store keys of the engine's own: a synced file's record, by path; and its text as last synced, by file id (a note's, another's). */
const RECORD = 'tree:';
const SYNCED_TEXTS = ['text:', 'base:'];
/** How long the server gets to say which version it is: a nicety, never worth waiting for. */
const VERSION_MS = 5_000;
/** How long it gets to say whether what is written here is closed to others: past that it isn't said. */
const CLOSED_MS = 4_000;
/** Conflicts remembered for the next `flush` or `status`. */
const CONFLICTS_MAX = 200;
/**
 * Files synced at once. More than in Obsidian (`LIMITS.transfersDesktop`), which shares a browser's 6 connections to a server with
 * everything else there: a machine that joins has little else to do, and waits for most of its small files' answers. What they hold
 * together in memory, here and on the server, stays as much (`LIMITS.transferBytes`), and it is no request more.
 */
const TRANSFERS = 8;

export interface MachineOptions {
	/** The program's version. */
	version: string;
	/** Where to write what happens (the background process's log). */
	log?: (line: string) => void;
}

/** The two ends of an answer that also says what was done (`Outcome`). */
const settled = { ok: true, exit: EXIT.ok } as const;
const partly = (f: Failure) => f.json;

export class Machine {
	engine!: SyncEngine;
	private store!: FileStore;
	private fs!: NodeFs;
	private gate!: Gate;
	private readonly net = new Net();
	private look: Look | null = null;
	private conflicts: { path: string; copy: string }[] = [];
	/** The server refused a delete since the last `flush` began: its own limit, which no option here lifts. */
	private serverBraked = false;
	/** The answer to the sign-in made while opening, used by the engine's first request. */
	private session: AgentSession | null = null;
	/** The chats at work here as the last sign-in named them, or tried to. */
	private named = '';
	/** Told once the server gave this machine another id, or signed it out: the engine must be made anew, or stop. */
	onMoved: () => void = () => {};
	onSignedOut: (code: 'unauthorized' | 'agent-ended') => void = () => {};
	/** Told when what this machine remembers couldn't be written: nothing syncs from then on, until it's opened anew. */
	onBroken: (f: Failure) => void = () => {};
	private broken: Failure | null = null;
	/** It ended, and may write nothing any more. */
	private over = false;

	private constructor(
		public state: State,
		private readonly options: MachineOptions,
		/** It runs on between commands. */
		readonly watching: boolean
	) {}

	private log(line: string): void {
		this.options.log?.(line);
	}

	// ── Opening and closing ──

	/**
	 * @description Opens a joined folder: signs in first, as the server may know this machine by another id by now, or not at
	 *   all any more. Nothing syncs yet (`begin`).
	 * @throws Failure: signed out, the folder gone. Out of reach isn't one: what can be done without the server still can
	 */
	static async open(state: State, options: MachineOptions, watching = false): Promise<Machine> {
		const machine = new Machine(state, options, watching);
		try {
			machine.session = await machine.signIn();
		} catch (e) {
			if (!(e instanceof SyncError)) throw e;
			if (e.code === 'unauthorized' || e.code === 'agent-ended') throw signedOut(e.code);
			machine.log(`signing in: ${e.message}`);
		}
		await machine.make();
		return machine;
	}

	private async make(): Promise<void> {
		const { state } = this;
		await clearLeftovers(state.id);
		this.store = await FileStore.open(join(stateDir(state.id), 'store'));
		this.store.onBroken = (e) => {
			this.broken = localFailure(e);
			this.log(`what this machine remembers can't be written: ${this.broken.message}`);
			this.onBroken(this.broken);
		};
		if (this.store.damaged) this.log('what this machine remembered was damaged, and begins anew; run `oxidian add` for what it should keep');
		const synced = () => this.store.keysNow(RECORD).map((key) => key.slice(RECORD.length));
		// The two need each other: the gate reads files from the disk, which asks the gate what to leave alone.
		this.gate = new Gate({
			root: state.folder,
			read: (path) => this.fs.read(path),
			synced,
			lastSynced: (path) => this.lastSynced(path),
			fileMax: state.fileMax,
			known: (path) => [...this.state.self.folders.map((f) => f.path), ...(this.engine?.fileIdOf(path) ? [path] : [])],
			hidden: () => this.state.self.hidden ?? NONE
		});
		const { gate } = this;
		gate.learnProjects(synced());
		this.fs = await NodeFs.open(state.folder, { marker: MARKER, id: state.id, known: synced(), ignored: gate.ignored, refresh: () => gate.refresh(), learn: (files, folders, skipped) => gate.learn(files, folders, skipped), hidden: (path) => this.mayKeepHidden(path), cannotHold: (path, why) => gate.unholdable.set(path, why) });
		this.engine = new SyncEngine({
			fs: this.fs,
			store: this.store,
			formerDevice: state.adopt,
			// (A folder that can't be read isn't known to be empty.)
			joinedEmpty: state.joinedEmpty && (async () => !(await holdsFiles(state.folder).catch(() => true))),
			keys: { signIn: () => this.signInAgain() },
			device: { server: state.server, vault: state.vault, ...state.device },
			fetch: this.net.fetch,
			socket: this.net.socket,
			joinChoices: { folders: [{ path: '', mode: 'skip' }] },
			presence: { name: state.self.name, color: state.self.color },
			build: this.options.version,
			transfers: TRANSFERS,
			ignored: (path) => gate.ignored(path),
			rescoped: () => this.learnSelf(),
			hidden: () => this.state.self.hidden ?? NONE,
			outgoing: gate.outgoing,
			deleteBrake: { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax },
			poll: { activeMs: LIMITS.offlinePollMs, idleMs: LIMITS.agentPollIdleMs }
		});
		this.engine.on('conflict', ({ path, copy }) => {
			this.conflicts = [...this.conflicts, { path, copy }].slice(-CONFLICTS_MAX);
			this.log(`both changed: ${path}; the version from here is ${copy}`);
		});
		this.engine.on('unsaved', ({ path, copy }) => this.log(`the server didn't take a change to ${path}; it is kept in ${copy}`));
		this.engine.on('held-back', ({ path, why }) => this.log(`not sent: ${path}: ${why}`));
		this.engine.on('refused', ({ path, code }) => {
			if (code === 'delete-brake') this.serverBraked = true;
			this.log(`refused (${code}): ${path}`);
		});
		this.engine.on('move-held', ({ from, to, others }) => this.log(`${from} was moved to ${to} here only: ${others} files in it aren't on this machine`));
		this.engine.on('paused', ({ deletes }) => this.log(`${deletes} files are missing here; not deleted from the vault`));
		this.engine.on('error', ({ message, path }) => this.log(`${path ? `${path}: ` : ''}${message}`));
		this.engine.on('signed-out', ({ code }) => this.onSignedOut(code));
	}

	/** Whether a hidden path is in a hidden folder this workspace was given, or a file synced while it was: that still has to go. */
	private mayKeepHidden(path: string): boolean {
		return chosenHidden(path, this.state.self.hidden ?? NONE) !== null || !!this.engine?.fileIdOf(path);
	}

	/** What its person changed about the workspace, asked for now: a sign-in says it too, but the next may be minutes away. */
	private async learnSelf(): Promise<void> {
		const self = await this.calls.me();
		if (JSON.stringify(self) !== JSON.stringify(this.state.self)) await this.save({ self });
	}

	/**
	 * @description Whether the server, asked now, says of the workspace what is known of it here. That is only compared: whoever asks isn't
	 *   waited for when this ends.
	 * @throws when the server is out of reach
	 */
	async knowsSelf(): Promise<boolean> {
		return JSON.stringify(await this.calls.me()) === JSON.stringify(this.state.self);
	}

	/** The text of a file as last synced; null when the engine doesn't keep it. */
	private async lastSynced(path: string): Promise<string | null> {
		const fileId = (await this.store.get<{ fileId: string }>(RECORD + path))?.fileId;
		for (const key of fileId ? SYNCED_TEXTS : []) {
			const text = await this.store.get<string>(key + fileId);
			if (typeof text === 'string') return text;
		}
		return null;
	}

	/**
	 * What a call needs said before the first pass (`begin`), which tells the server of a few missing files that they were deleted:
	 * one asked for again isn't, and with files named for deleting, nothing but those is.
	 * @returns to be called once the call is done, however it ended: until then that holds
	 */
	prepare(call: string, args: unknown): () => void {
		if (call === 'add') return this.engine.wantBack((args as { paths: string[] }).paths);
		const { allowDelete } = call === 'flush' ? (args as FlushOptions) : {};
		return allowDelete?.length ? this.engine.deleteOnly(allowDelete) : () => {};
	}

	/** Starts syncing: a pass over everything is queued. */
	async begin(): Promise<void> {
		await this.engine.start();
		// Taken over by now, if there was anything to take over.
		if (this.state.adopt) await this.save({ adopt: undefined });
	}

	/** Ends for good: from then on the state on the disk is somebody else's, or was removed with the key in it (`save`). */
	async end(): Promise<void> {
		try {
			await this.close();
		} finally {
			this.over = true;
		}
	}

	private async close(): Promise<void> {
		try {
			await this.engine.stop();
		} catch (e) {
			// With the store broken it can't end cleanly either; that failure is told already, and is the one to tell.
			if (!this.broken) throw e;
		} finally {
			await this.store.close();
		}
	}

	/** Stops, and starts as the machine the server knows this one by now, over the same folder and store. */
	async startAnew(): Promise<void> {
		await this.close();
		await this.make();
		await this.begin();
	}

	private async save(changes: Partial<State>): Promise<void> {
		this.state = { ...this.state, ...changes };
		// (An answer that comes this late, to a sign-in for one: the process may still be there for a moment.)
		if (!this.over) await saveState(this.state);
	}

	private async signIn(): Promise<AgentSession> {
		const { state } = this;
		const login = { server: state.server, vault: state.vault, key: { agentId: state.agentId, secret: state.secret } };
		const chats = await atWork(state.id);
		this.named = whoOf(chats);
		const { session } = await joinWorkspace(this.net.fetch, login, { name: state.machine, build: this.options.version, machine: state.device.deviceId, hidden: true, ...chats });
		const moved = session.device !== state.device.deviceId;
		// Its memory is still the old id's, unless that was never taken over either.
		if (moved) await this.save({ device: { personId: session.person, deviceId: session.device }, adopt: state.adopt ?? state.device.deviceId, self: session.agent });
		else if (JSON.stringify(session.agent) !== JSON.stringify(state.self)) await this.save({ self: session.agent });
		return session;
	}

	private async signInAgain(): Promise<{ token: string; expires: number }> {
		if (this.session) {
			const { token, expires } = this.session;
			this.session = null;
			return { token, expires };
		}
		const before = this.state.device.deviceId;
		const session = await this.signIn();
		if (session.device !== before) this.onMoved();
		return session;
	}

	/** The naming under way: whoever asks for the next waits for it, and so knows that it's done. */
	private naming: Promise<unknown> = Promise.resolve();

	/**
	 * @description Tells the server who is at work here now, when that isn't what it was told last: before anything they changed
	 *   is sent.
	 */
	nameChats(): Promise<void> {
		const next = this.naming.then(() => this.nameNow());
		// RECOVER: its own caller has the error; the next one looks for itself.
		this.naming = next.catch(() => undefined);
		return next;
	}

	private async nameNow(): Promise<void> {
		if (whoOf(await atWork(this.state.id)) === this.named) return;
		// Of a sign-in that named fewer.
		this.session = null;
		try {
			await this.engine.api.signInAnew();
		} catch (e) {
			if (!(e instanceof SyncError)) throw e;
			this.log(`signing in: ${e.message}`);
			// Every request signs in first from now on; what goes over a socket wouldn't.
			this.net.hangUp();
		}
	}

	/** Leaves out the chats that ran no command for long, once everything changed while they were here is on the server. */
	async leaveOutChats(): Promise<void> {
		const now = Date.now();
		if (!(await someQuiet(this.state.id, now))) return;
		await this.catchUp();
		const { waiting, missing, moves } = await this.engine.unsent();
		if (waiting.length || missing.length || moves.length) return;
		await allSent(this.state.id, now);
		await this.nameChats();
	}

	private get calls(): AgentApi {
		return new AgentApi(this.engine.api);
	}

	/** Any error of a call, as its failure, with the reason a connection failed and what to do about a proxy. */
	failure(e: unknown, about?: string): Failure {
		if (e instanceof SyncError && e.code === 'network') return this.outOfReach();
		return failureOf(e, this.state.server, about);
	}

	/** Whether a call works on the server alone, without the engine at work. */
	static readonly SERVER_ALONE: ReadonlySet<string> = new Set(['list', 'claim', 'release']);

	/**
	 * @description Does what a command asks, by its name.
	 * @throws Failure, whatever went wrong
	 */
	async run(call: string, args: unknown): Promise<unknown> {
		const calls: Record<string, (args: never) => Promise<unknown>> = {
			add: (a) => this.add(a),
			drop: (a) => this.drop(a),
			list: (a) => this.list(a),
			status: () => this.status(),
			flush: (a) => this.flush(a),
			claim: (a) => this.claim(a),
			release: (a) => this.release(a),
			lane: (a) => this.lane(a),
			leave: (a) => this.leave(a)
		};
		if (!Object.hasOwn(calls, call)) throw new Failure(EXIT.failed, 'unknown-call', `The background process doesn't know "${call}".`, 'It may be of another version: run `oxidian stop`, then the command again.');
		try {
			const answer = await calls[call](args as never);
			// (`flush` says it beside what it did.)
			if (this.broken && call !== 'flush') throw this.broken;
			return answer;
		} catch (e) {
			const about = args as { path?: string } | null;
			throw this.broken ?? this.failure(e, about?.path || undefined);
		}
	}

	private outOfReach(): Failure {
		const f = offline(this.state.server, this.net.down ?? undefined);
		const proxy = proxyHint();
		return proxy ? new Failure(f.exit, f.code, f.message, `${proxy} ${f.hint}`) : f;
	}

	// ── The folder ──

	/** The look under way: a second one waits, as an older look compared after a newer one would take new files for deleted. */
	private looking: Promise<unknown> = Promise.resolve();

	/** Looks at the folder and tells the engine what changed since the last look. Returns how long the look took. */
	lookAround(): Promise<number> {
		const look = this.looking.then(() => this.lookNow());
		// RECOVER: its own caller has the error; the next look starts afresh.
		this.looking = look.catch(() => undefined);
		return look;
	}

	private async lookNow(): Promise<number> {
		const started = performance.now();
		const now = lookOf(await this.fs.list(), this.fs.folders);
		const before = this.look;
		this.look = now;
		this.gate.forget(new Set(now.files.keys()));
		if (before) {
			const c = changesBetween(before, now, (path, e) => this.fs.isOwn(path, e));
			for (const { from, to } of c.folders) this.engine.folderRenamed(from, to);
			for (const { from, to } of c.files) this.engine.fileRenamed(from, to);
			for (const path of c.changed) this.engine.fileChanged(path);
			for (const path of c.deleted) this.engine.fileDeleted(path);
		}
		return performance.now() - started;
	}

	/** Sends what the last look didn't see yet, as renames where they were ones. Only of use once there was a look before. */
	private async catchUp(): Promise<void> {
		if (this.look) await this.lookAround();
	}

	private leftOut(): PathWhy[] {
		return this.gate.leftOut(this.fs.gitRepos()).sort((a, b) => a.path.localeCompare(b.path));
	}

	/** What stays here for a reason the disk knows. */
	private unsendable(): PathWhy[] {
		return [
			...this.fs.links.map((path) => ({ path, why: 'It is a link; links aren\'t followed. Put the file itself there, or list the link in .oxidianignore.' })),
			...this.fs.unreadable.map((path) => ({ path, why: 'Its name isn\'t valid UTF-8. Rename it.' }))
		];
	}

	// ── What a machine keeps ──

	/** Fetches files or folders, those removed here included, and keeps them in step from now on. */
	async add(args: { paths: string[] }): Promise<KeepJson> {
		const done = this.prepare('add', args);
		try {
			return await this.addNow(args);
		} finally {
			done();
		}
	}

	private async addNow({ paths }: { paths: string[] }): Promise<KeepJson> {
		/** What is on the server below any of the paths, as far as this workspace may see. */
		const there: FileMeta[] = [];
		const missing: PathWhy[] = [];
		const downloaded = await this.engine.keepTogether(paths, async (files) => {
			for (const f of files) if (!f.deleted && paths.some((p) => within(f.path, p))) there.push(f);
			const { folders, hidden = NONE } = this.state.self;
			for (const path of paths) {
				// An empty folder it may write in is worth keeping: what other machines put there comes here.
				const own = agentReaches(path, { folders, hidden }) === 'edit' || folders.some((f) => within(f.path, path));
				if (!own && !there.some((f) => within(f.path, path))) throw this.failure(new SyncError('not-found'), path);
			}
			// Which of it is a project's build output is known before any of it comes down.
			this.gate.learnProjects(there.map((f) => f.path));
			const lanes = await this.calls.lanes();
			return (path) => {
				// What was kept already stays.
				const apart = lanesInside(path, there, lanes, folders).filter((folder) => modeFor(folder, this.engine.deviceModes()) === 'skip');
				for (const folder of apart) if (there.some((f) => within(f.path, folder))) missing.push({ path: folder, why: `The lanes there aren't fetched with what they change: \`oxidian lane list\` says which there are, and \`oxidian add "${folder}"\` gets them all.` });
				return apart;
			};
		});
		const { failed, closed, ...found } = await whereListed({ engine: this.engine, gate: this.gate, fs: this.fs }, there, paths, downloaded);
		const done = { paths, removed: [], left: [], ...found, missing: [...missing, ...found.missing] };
		// (As it's answered when that was so before.)
		if (closed.length && !failed) return { ...partly(this.failure(new SyncError('not-found'), closed[0])), ...done };
		if (!failed) return { ...settled, ...done };
		if (this.net.down !== null) return { ...partly(this.outOfReach()), ...done };
		return { ...partly(new Failure(EXIT.failed, 'not-fetched', `${count(failed, 'file')} didn't come down.`, 'Do what is said about each, or run the command again; what is here already isn\'t fetched twice.')), ...done };
	}

	/** Removes files or folders from this machine alone, and stops keeping them. */
	async drop({ paths }: { paths: string[] }): Promise<KeepJson> {
		await this.catchUp();
		const removed: string[] = [];
		const kept = new Map<string, string>();
		for (const path of paths) {
			const settings = this.engine.deviceModes().filter((s) => s.mode !== 'skip' && within(s.path, path));
			if (!settings.length && modeFor(path, this.engine.deviceModes()) === 'skip' && !this.engine.onDevice(path).files) throw new Failure(EXIT.failed, 'not-kept', `"${path}" isn't kept on this machine.`, 'Run `oxidian status` to see what is.');
			// Its own settings and those inside it; and when a folder above it is kept, an exception of its own.
			// (The whole vault has nothing above it to follow: without a setting it would be kept.)
			const steps: [string, 'skip' | null][] = settings.map((s) => [s.path, s.path === '' ? 'skip' : null]);
			if (modeFor(path, this.engine.deviceModes().filter((s) => !settings.includes(s))) !== 'skip') steps.push([path, 'skip']);
			for (const [at, mode] of steps) {
				const did = await this.engine.setDeviceMode(at, mode);
				removed.push(...did.removed);
				for (const k of did.kept) kept.set(k.path, 'Something in it isn\'t on the server yet. It goes from here once it is; `oxidian flush` says what is in the way.');
			}
		}
		// What was never synced stays, and is said, or the caller would take the folder for gone.
		const { refused } = await this.engine.unsent();
		const why = new Map([...refused, ...this.unsendable()].map((r) => [r.path, r.why]));
		for (const e of await this.fs.list()) if (!kept.has(e.path) && paths.some((p) => within(e.path, p))) kept.set(e.path, why.get(e.path) ?? 'It isn\'t in the vault.');
		return { ...settled, paths, downloaded: [], removed: removed.sort(), left: [...kept].map(([path, w]) => ({ path, why: w })), missing: [] };
	}

	/** What is in the vault, without fetching it. */
	async list(args: { path: string; deep: boolean; properties: boolean }): Promise<ListJson> {
		const modes = (await this.store.get<DeviceModeSetting[]>(DEVICE_MODES)) ?? [{ path: '', mode: 'skip' }];
		const entries: ListJson['entries'] = [];
		let after: string | undefined;
		do {
			const page = await this.calls.tool('list', { folder: args.path, deep: args.deep, properties: args.properties, after });
			for (const e of page.entries) entries.push({ ...e, here: await this.isHere(e, modes) });
			after = page.next;
		} while (after !== undefined);
		return { ok: true, path: args.path, entries };
	}

	private async isHere(e: AgentListEntry, modes: readonly DeviceModeSetting[]): Promise<boolean> {
		return e.kind === 'folder' ? modeFor(e.path, modes) !== 'skip' : this.isOnDisk(e.path);
	}

	private async isOnDisk(path: string): Promise<boolean> {
		try {
			return (await this.fs.stat(path)) !== null;
		} catch (error) {
			// RECOVER: a link where the file would be, or a name this disk can't hold: it isn't here.
			if (error instanceof DiskRefusal) return false;
			throw error;
		}
	}

	// ── Saying where things stand ──

	async status(): Promise<StatusJson> {
		await this.catchUp();
		const unsent = await this.engine.unsent();
		const { self, folder, server } = this.state;
		const modes = this.engine.deviceModes();
		// Everything kept is how a device begins, and so is no setting of its own.
		const whole = modeFor('', modes) === 'skip' ? [] : [''];
		const kept = [...new Set([...whole, ...modes.filter((s) => s.mode !== 'skip').map((s) => s.path)])].map((path) => {
			const { files, bytes } = this.engine.onDevice(path);
			return { path, files, bytes };
		}).sort((a, b) => a.path.localeCompare(b.path));
		const [version, claims, closed] = await Promise.all([this.serverVersion(), this.claims(), this.closedToOthers()]);
		const { toCome } = this.engine.progress.incomplete;
		return {
			ok: true,
			folder,
			workspace: self.name,
			server,
			connection: this.net.down !== null ? 'offline' : !this.watching ? 'idle' : this.engine.connected ? 'live' : 'polling',
			watching: this.watching,
			kept,
			folders: self.folders,
			...givenHidden(self),
			includePrivate: self.includePrivate,
			...closed,
			...(await this.told(unsent)),
			...(toCome === undefined ? {} : { toCome }),
			leftOut: this.leftOut(),
			conflicts: this.conflicts,
			deletesHeld: unsent.missing.length,
			missing: unsent.missing,
			moves: unsent.moves,
			claims,
			expires: endOf(self.expires),
			version: this.options.version,
			...(version !== null && version !== this.options.version ? { newer: version } : {})
		};
	}

	/** Whether what it writes is closed to everybody else, as the server says now: its person may have opened a folder since anything was heard. */
	private async closedToOthers(): Promise<Pick<StatusJson, 'closedToOthers'>> {
		if (!this.state.self.includePrivate) return {};
		const signal = AbortSignal.timeout(CLOSED_MS);
		const late = new Promise<undefined>((done) => signal.addEventListener('abort', () => done(undefined)));
		// RECOVER: out of reach, or too slow: it isn't known, and not said.
		const closedToOthers = await Promise.race([this.calls.closed(signal).catch(() => undefined), late]);
		return closedToOthers === undefined ? {} : { closedToOthers };
	}

	/** What isn't on the server, with what the engine can't know: links, names, changes in a folder left out, and how a file comes back. */
	private async told({ waiting, refused }: Unsent): Promise<Unsent> {
		const all = [...refused, ...this.unsendable(), ...(await this.changedLeftOut())];
		// Refused, and not here: deleted where this workspace may only read.
		const told = await Promise.all(all.map(async (r) => (this.engine.fileIdOf(r.path) && !(await this.isOnDisk(r.path)) ? { ...r, why: `${r.why} \`oxidian add "${r.path}"\` gets it back.` } : r)));
		return { waiting, refused: told.sort((a, b) => a.path.localeCompare(b.path)) };
	}

	/** Synced files whose content changed here in a folder that is left out by now: nothing would ever send that. */
	private async changedLeftOut(): Promise<PathWhy[]> {
		const repos = this.fs.gitRepos();
		return (await this.engine.changedLeftAlone()).flatMap((path) => {
			const why = this.gate.changeStays(path, repos);
			return why === null ? [] : [{ path, why }];
		});
	}

	/** The version of the server, which is the version of the program it hands out; null when it can't be asked. */
	private async serverVersion(): Promise<string | null> {
		if (this.engine.serverVersion) return this.engine.serverVersion;
		try {
			const answer = await this.net.fetch(`${this.state.server}/api/health`, { signal: AbortSignal.timeout(VERSION_MS) });
			const { version } = (await answer.json()) as { version?: unknown };
			return typeof version === 'string' ? version : null;
		} catch {
			// RECOVER: out of reach (which `connection` says), or too slow: no version to compare with.
			return null;
		}
	}

	private async claims(): Promise<Claim[]> {
		try {
			return (await this.calls.folders()).claims;
		} catch {
			// RECOVER: out of reach: what was last heard.
			return this.engine.folderState().claims;
		}
	}

	/** Sends everything, and says for certain whether the server has it. */
	async flush(options: FlushOptions = {}): Promise<FlushJson> {
		// (Said before what this machine missed is looked for, too.)
		const done = this.prepare('flush', options);
		try {
			return await this.flushNow(options);
		} finally {
			done();
		}
	}

	private async flushNow({ allowDeletes = false, allowDelete = [], allowMoves = false, allowNew = [], waitMs }: FlushOptions): Promise<FlushJson> {
		const started = performance.now();
		const before = this.engine.progress.uploaded.files;
		const waited = this.gate.hurry();
		this.serverBraked = false;
		let report;
		try {
			await this.catchUp();
			report = await this.engine.flush({ allowDeletes, allowDelete, allowMoves, allowNew, waitMs });
		} finally {
			waited();
		}
		// Stopped early, it didn't look at everything: what is here and not there is then worked out from the disk.
		const seen = report.stopped === null ? report : withoutTwice(report, await this.engine.unsent());
		const { waiting, refused } = await this.told(seen);
		const did = {
			sent: this.engine.progress.uploaded.files - before,
			waiting,
			refused,
			leftOut: this.leftOut(),
			moves: report.moves,
			...(report.notMissing ? { notMissing: report.notMissing } : {}),
			conflicts: this.conflicts,
			seconds: Math.round((performance.now() - started) / 100) / 10
		};
		this.conflicts = [];
		// A pass after the one the server cut short finds the rest missing, and holds it back as if nobody had allowed it.
		const stopped = report.stopped === 'delete-brake' && this.serverBraked ? 'deletes-refused' : report.stopped;
		const f = this.broken ?? (stopped === 'local' ? (report.error instanceof SyncError ? this.failure(report.error) : localFailure(report.error)) : await this.flushFailure(stopped, report.done, did));
		return f ? { ...partly(f), ...did } : { ...settled, ...did };
	}

	private async flushFailure(stopped: Exclude<FlushReport['stopped'], 'local'>, done: boolean, { waiting, refused, moves }: { waiting: PathWhy[]; refused: PathWhy[]; moves: HeldMove[] }): Promise<Failure | null> {
		const again = 'Then run `oxidian flush` again.';
		switch (stopped) {
			case 'signed-out':
				// Which of the two is asked again: the engine's report doesn't say.
				return this.signIn().then(
					() => signedOut('unauthorized'),
					(e: unknown) => signedOut(e instanceof SyncError && e.code === 'agent-ended' ? 'agent-ended' : 'unauthorized')
				);
			case 'offline':
				return this.outOfReach();
			case 'limited':
				return this.failure(new SyncError('rate-limited'));
			// The server's own limit: what it did take is deleted there, the rest stays.
			case 'deletes-refused':
				return this.failure(new SyncError('delete-brake'));
			case 'delete-brake': {
				const { length: missing } = (await this.engine.unsent()).missing;
				return new Failure(
					EXIT.held,
					'deletes-held',
					`${count(missing, 'file')} this machine keeps ${missing === 1 ? 'is' : 'are'} missing here, and nobody said yet that this was meant. ${missing === 1 ? 'It wasn\'t' : 'None of them was'} deleted from the vault.`,
					'`oxidian status` names them. Delete those you meant to with `oxidian flush --allow-delete <file>…`, or all of them with `oxidian flush --allow-deletes` (they stay under Recently deleted for 30 days). `oxidian add <folder>` gets the others again.'
				);
			}
		}
		if (moves.length) {
			const [{ from, to, others }] = moves;
			return new Failure(
				EXIT.held,
				'move-held',
				`Moving "${from}" to "${to}" in the vault would also move ${count(others, 'file')} there that ${others === 1 ? 'isn\'t' : 'aren\'t'} on this machine, for everyone. The vault is as it was${moves.length > 1 ? `; ${count(moves.length - 1, 'more folder')} likewise` : ''}.`,
				`If you meant the whole folder, run \`oxidian flush --allow-moves\`. If not, move it back to "${from}", and make a new folder for the files you mean.`
			);
		}
		if (refused.length) return new Failure(EXIT.notSent, 'not-sent', `${count(refused.length, 'file')} can't go to the vault as ${refused.length === 1 ? 'it is' : 'they are'}${waiting.length ? `, and ${count(waiting.length, 'more')} not sent yet` : ''}.`, `Do what is said about each. ${again}`);
		if (waiting.length) return new Failure(EXIT.notSent, 'not-sent', `${count(waiting.length, 'file')} ${waiting.length === 1 ? 'isn\'t' : 'aren\'t'} on the server yet.`, `Let whatever writes to them finish, or see what is said about each. ${again}`);
		return done ? null : new Failure(EXIT.notSent, 'not-sent', 'Files changed while they were being sent.', again.replace('Then run', 'Run'));
	}

	// ── Claims ──

	private async myClaims(): Promise<string[]> {
		return (await this.store.get<string[]>(CLAIMS)) ?? [];
	}

	async claim({ folder }: { folder: string }): Promise<ClaimJson> {
		const claim = await this.calls.claim(folder).catch((e: unknown) => {
			throw this.failure(e, folder);
		});
		await this.store.set(CLAIMS, [...new Set([...(await this.myClaims()), claim.folder])]);
		return { ok: true, claim, kept: this.watching };
	}

	async release({ folder }: { folder: string }): Promise<ClaimJson> {
		await this.store.set(CLAIMS, (await this.myClaims()).filter((f) => f.toLowerCase() !== folder.toLowerCase()));
		await this.calls.releaseClaim(folder).catch((e: unknown) => {
			throw this.failure(e, folder);
		});
		return { ok: true, released: folder };
	}

	/** Takes this machine's claims again before they free themselves. One another machine has meanwhile is given up, and said. */
	async renewClaims(): Promise<void> {
		for (const folder of await this.myClaims()) {
			try {
				await this.calls.claim(folder);
			} catch (e) {
				if (!(e instanceof SyncError) || !['claimed', 'forbidden', 'not-found'].includes(e.code)) {
					this.log(`renewing the claim on ${folder}: ${e instanceof Error ? e.message : String(e)}`);
					continue;
				}
				await this.store.set(CLAIMS, (await this.myClaims()).filter((f) => f !== folder));
				this.log(`the claim on ${folder} is lost: ${e.code === 'claimed' ? claimedBy(e.detail) : e.message}`);
			}
		}
	}

	private async releaseAll(): Promise<void> {
		for (const folder of await this.myClaims()) await this.release({ folder });
	}

	// ── Lanes ──

	private async openLanes(): Promise<Lane[]> {
		return (await this.calls.lanes()).filter((l) => l.state === 'open');
	}

	/**
	 * @description The lane a command is about, and the rest of its arguments: the one it names, or the asker's only open one.
	 *   `named`: `--lane`; otherwise the first argument is a lane when there is one of that name or id.
	 * → KEY: several chats have lanes, of the same name too. A name only ever means one of the asker's own, and another chat's is
	 *   taken only by its id and with `goOn`: else one chat discards what another made.
	 * @throws Failure when it isn't clear which, with those there are; nothing was done then
	 */
	private async laneOf(what: string, named: string | undefined, args: string[], asker: Asker, goOn: boolean): Promise<{ lane: Lane; rest: string[] }> {
		const lanes = await this.openLanes();
		const here = await this.atWorkIn();
		const listed = (some: readonly Lane[]) => `${some.slice(0, LANES_SHOWN).map(laneInFull).join('; ')}${some.length > LANES_SHOWN ? `; and ${some.length - LANES_SHOWN} more (\`oxidian lane list\`)` : ''}.`;
		const none = 'No lane is open: `oxidian lane open <name> --base <folder>` makes one.';

		const word = named ?? args[0];
		const { byId, all, theirs } = word === undefined ? { byId: false, all: [], theirs: [] } : lanesCalled(word, lanes, asker, here);
		if (all.length) {
			const rest = named === undefined ? args.slice(1) : args;
			if (theirs.length === 1) return { lane: theirs[0], rest };
			if (byId && goOn) return { lane: all[0], rest };
			if (theirs.length) throw new Failure(EXIT.usage, 'which-lane', `You have ${theirs.length} open lanes "${word}", so nothing was done.`, `Name it by its id, with --lane=<id>. ${listed(theirs)}`);
			throw new Failure(
				EXIT.refused,
				'lane-taken',
				`No open lane "${word}" is known to be yours, so nothing was done.`,
				`${listed(all)} If you mean to go on in another chat's lane, say so and by its id: \`oxidian lane ${what} --lane=${all.length === 1 ? all[0].laneId : '<id>'} --go-on\`.`
			);
		}
		if (named !== undefined) throw new Failure(EXIT.failed, 'no-lane', `There is no open lane "${named}".`, lanes.length ? `Open are: ${listed(lanes)}` : none);

		const own = lanes.filter((lane) => isTheirs(lane, asker, here));
		if (own.length === 1) return { lane: own[0], rest: args };
		throw new Failure(EXIT.usage, 'usage', lanes.length ? 'Say which lane, as the first argument or with --lane.' : 'There is no open lane.', lanes.length ? `Open are: ${listed(own.length ? own : lanes)}` : none);
	}

	/** A file of a lane's base as the server names it: relative to the base, however the caller wrote it. */
	private inBase(lane: Lane, path: string): string {
		// (The lane's folder first: it's inside the base, mostly.)
		for (const top of [lane.folder, lane.base]) if (path !== top && within(path, top)) return path.slice(top.length + 1);
		return path;
	}

	/** Everything of a lane that is on this disk must be on the server before the server compares or merges it. */
	private async laneSent(): Promise<void> {
		const sent = await this.flush();
		if (!sent.ok) throw new Failure(sent.exit, sent.code, `The lane's files must be on the server first. ${sent.message}`, sent.hint);
	}

	private async atWorkIn(): Promise<AtWorkIn> {
		return (await this.store.get<AtWorkIn>(LANES)) ?? {};
	}

	/** Remembers that a chat works in a lane here. */
	private async worksIn({ laneId }: Lane, { chat = '' }: Asker): Promise<void> {
		const all = await this.atWorkIn();
		await this.store.set(LANES, { ...all, [laneId]: [...new Set([...(all[laneId] ?? []), chat])] });
	}

	/** Keeps a lane here, and not the others beside it. */
	private async keepLane(lane: Lane): Promise<void> {
		const all = besideOthers(lane);
		// Its base may have been kept before there was a lane in it.
		if (all !== lane.folder && modeFor(all, this.engine.deviceModes()) !== 'skip' && !this.engine.onDevice(all).files) await this.engine.setDeviceMode(all, 'skip');
		if (modeFor(lane.folder, this.engine.deviceModes()) === 'skip') await this.engine.setDeviceMode(lane.folder, 'keep');
	}

	/**
	 * @param args - `chat`: which one asks, when that is known; `goOn`: it means to go on in a lane though another chat opened it
	 */
	async lane(args: { do: string; args: string[]; lane?: string; base?: string; keep?: Record<string, 'lane' | 'base'>; chat?: string; goOn?: boolean; in?: string }): Promise<LaneJson> {
		try {
			return await this.laneNow(args);
		} catch (e) {
			throw this.failure(e, args.base);
		}
	}

	private async laneNow({ do: what, args, lane: named, base, keep, chat, goOn, in: into }: Parameters<Machine['lane']>[0]): Promise<LaneJson> {
		const asker: Asker = { chat, machine: this.state.device.deviceId };
		if (what === 'list') return { ok: true, lanes: await this.openLanes() };
		if (what === 'open') {
			const lane = await this.calls.openLane({ name: args[0], base: base!, ...(into === undefined ? {} : { in: into }) });
			// Nothing was done yet when it was open already.
			const theirs = !!chat && isTheirs(lane, asker, await this.atWorkIn());
			if (lane.already && !goOn && !theirs)
				throw new Failure(
					EXIT.refused,
					'lane-taken',
					`Lane "${lane.name}" on ${lane.base} is open already${lane.chats?.length ? `, opened by ${openedBy(lane)}` : '; nobody knows by which chat'}.`,
					`Open one of your own under another name. If you mean to go on in this one, say so: \`oxidian lane open "${lane.name}" --base "${lane.base}" --go-on\`.`
				);
			await this.worksIn(lane, asker);
			await this.keepLane(lane);
			return { ok: true, lanes: [lane], opened: join(this.state.folder, ...lane.folder.split('/')) };
		}
		// Its one word is a lane, whether there is such a one or not: taken for a file, it would leave the chat's only other lane.
		const discards = what === 'discard' && named === undefined ? args[0] : undefined;
		if (what === 'discard' && args.length > (discards === undefined ? 0 : 1)) throw new Failure(EXIT.usage, 'usage', 'A lane is discarded whole: name one lane and no files. Nothing was done.', '`oxidian lane list` shows which there are.');
		const { lane, rest } = await this.laneOf(what, named ?? discards, args, asker, !!goOn);
		const paths = rest.map((p) => this.inBase(lane, p));
		switch (what) {
			case 'diff':
				await this.laneSent();
				return { ok: true, ...(await this.calls.laneDiff(lane.laneId)) };
			case 'take':
			case 'remove': {
				if (!paths.length) throw new Failure(EXIT.usage, 'usage', `Say which files to ${what}.`, `For example \`oxidian lane ${what} "${lane.name}" <file in ${lane.base}>\`.`);
				let diff;
				for (let i = 0; i < paths.length; i += LIMITS.laneBatch) diff = await this.calls.laneTake(lane.laneId, paths.slice(i, i + LIMITS.laneBatch), what === 'remove');
				// The copies come down now: the caller is about to change them.
				await this.worksIn(lane, asker);
				await this.keepLane(lane);
				await this.engine.syncNow();
				return { ok: true, ...diff! };
			}
			case 'merge': {
				await this.laneSent();
				const kept = keep && Object.fromEntries(Object.entries(keep).map(([path, whose]) => [this.inBase(lane, path), whose]));
				// Giving up a version needs saying which: what is there now, and nothing that comes while this runs.
				const seen = kept && Object.fromEntries((await this.calls.laneDiff(lane.laneId)).files.map((f) => [f.path, f.version]));
				const result = await this.calls.laneMerge(lane.laneId, { ...(paths.length ? { paths } : {}), ...(kept ? { keep: kept, seen } : {}) });
				await this.engine.syncNow();
				const f = laneFailure(result.conflicts.length, result.refused.length);
				return f ? { ...partly(f), ...result } : { ...settled, ...result };
			}
			case 'discard':
				await this.calls.laneDiscard(lane.laneId);
				await this.engine.syncNow();
				return { ok: true, discarded: lane.name, lane };
			default:
				throw new Failure(EXIT.usage, 'usage', `There is no \`oxidian lane ${what}\`.`, 'There are open, list, take, remove, diff, merge and discard.');
		}
	}

	/** Before the folder is let go of: everything sent (unless told not to care), and its claims given back. */
	async leave({ force }: { force: boolean }): Promise<null> {
		if (!force) {
			const sent = await this.flush();
			if (!sent.ok) throw new Failure(sent.exit, sent.code, `Not everything here is on the server, so the folder stays joined. ${sent.message}`, `${sent.hint ?? ''} \`oxidian leave --force\` leaves all the same; the files stay in the folder.`.trim());
		}
		await this.releaseAll().catch((e: unknown) => {
			// They free themselves within minutes; leaving without the server at hand is what `--force` is for.
			if (!force) throw this.failure(e);
		});
		return null;
	}
}

/** Who is at work, for telling whether that changed: not by who was there last. */
const whoOf = ({ chats, unnamed }: AtWork): string => JSON.stringify([unnamed, ...chats.map(({ id, name }) => [id, name]).sort(([a], [b]) => (a! < b! ? -1 : 1))]);

type Unsent = Pick<UnsentReport, 'waiting' | 'refused'>;

/** Two reports in one, each file once: as the first says when both name it. */
function withoutTwice(first: Unsent, second: Unsent): Unsent {
	const known = new Set([...first.waiting, ...first.refused].map((f) => f.path));
	const rest = (files: PathWhy[]) => files.filter((f) => !known.has(f.path));
	return { waiting: [...first.waiting, ...rest(second.waiting)], refused: [...first.refused, ...rest(second.refused)] };
}

/** Why a merge didn't merge everything, or null when it did. */
function laneFailure(conflicts: number, refused: number): Failure | null {
	if (conflicts)
		return new Failure(EXIT.refused, 'lane-conflicts', `${count(conflicts, 'file')} changed in the same place in the base meanwhile, and stay${conflicts === 1 ? 's' : ''} in the lane.`, 'For each, either put both changes together in the lane\'s file and merge it with `--keep <file>=lane`, or give the lane\'s up with `--keep <file>=base`.');
	if (refused) return new Failure(EXIT.refused, 'forbidden', `This access may only read the base, so ${count(refused, 'file')} stay${refused === 1 ? 's' : ''} in the lane.`, 'Tell the person you work for that the lane is ready: they can merge it from Obsidian.');
	return null;
}

/** The hidden folders of a workspace, as the answers say them. Nothing, when the server doesn't know such: none can be given there. */
export const givenHidden = ({ hidden, hiddenExact }: AgentSelf): Partial<AgentHidden> => (hidden ? { hidden, hiddenExact: !!hiddenExact } : {});

/** When an access ends by itself, as the answers say it; null: it doesn't. */
export const endOf = (expires: number): string | null => (hasEnd(expires) ? new Date(expires).toISOString() : null);

/** `1 file`, `3 files`; `more` stays as it is. */
export const count = (n: number, what: string): string => `${n} ${what}${n === 1 || what === 'more' ? '' : 's'}`;
