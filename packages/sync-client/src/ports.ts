/**
 * The engine talks only to these. The plugin passes Obsidian-backed ones; tests pass in-memory ones.
 */
import type { MobileDataSettings } from '@oxidian/protocol';
import type { DeviceModeSetting } from './device-modes';
import type { FolderChange } from './folder-identity';
import type { NetworkState } from './mobile-data';
import type { NoteMerges } from './note-merges';

export interface Stat {
	size: number;
	mtime: number;
}

export interface Entry extends Stat {
	path: string;
}

/** Where a file goes once all of it has arrived (see `VaultFs.write`). */
export interface Landing {
	path: string;
	/**
	 * The file it replaces there, as last looked at: only that one is replaced. Null: it replaces nothing, and any file
	 * there by then stays.
	 */
	over: Stat | null;
}

/** A part of a vault's disk that can't be looked at now: a folder that may not be read, a link to a drive that isn't there, one file. */
export interface Unseen {
	path: string;
	/** What the disk said, for a person to read. */
	why: string;
}

export interface VaultFs {
	/**
	 * Every file in the vault, hidden folders included, but nothing inside a git repository or node_modules.
	 * @throws when the vault's own folder can't be listed (or, without `unseen`, any part of it)
	 */
	list(): Promise<Entry[]>;
	/**
	 * What the last `list` couldn't look at, and left out. The rest of it holds. Of what lies at or below these paths nothing is known: it
	 * isn't missing. Optional: without it, one such part fails the whole `list`.
	 */
	unseen?(): Unseen[];
	/** Folders holding a `.git`, found by the last `list`: never synced. A folder, or in a worktree or a submodule a file. */
	gitRepos(): string[];
	/** Whether a folder holds a `.git` now, without a `list`: see `inRepo`. @throws when the disk won't say */
	isRepo(folder: string): Promise<boolean>;
	stat(path: string): Promise<Stat | null>;
	/** The file in pieces, so large files are never held whole. */
	read(path: string): AsyncIterable<Uint8Array>;
	readText(path: string): Promise<string>;
	/**
	 * Writes to a temporary file, then puts it in place, over whatever is at `path`; creates parent folders.
	 * → KEY: pieces that come over the network take as long as the network does, and the file at `path` may be saved
	 *   meanwhile. `where` is for those: asked once they have all arrived, and again whenever the file it named is no
	 *   longer as it said just before being replaced. An implementation that didn't ask would write over that save.
	 * @param where - where the arrived file goes; null drops it
	 * @returns where it went (`path` without `where`), or null when it was dropped
	 */
	write(path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<Landing | null>): Promise<string | null>;
	writeText(path: string, text: string): Promise<void>;
	/**
	 * Writes `text` only if the file still holds `expected` (null: only if there is no file), so a change made since it
	 * was read is never written over.
	 * → KEY: the look and the write must be as near one step as the vault allows; a `readText` before a `writeText` is
	 *   the gap this is for.
	 * @returns false when nothing was written: the file was changed, made or removed meanwhile
	 */
	replaceText(path: string, expected: string | null, text: string): Promise<boolean>;
	rename(from: string, to: string): Promise<void>;
	/** `trash`: to the vault's trash (a normal delete); otherwise gone at once (lost access). */
	remove(path: string, trash: boolean): Promise<void>;
	/**
	 * `read` holds the whole file in memory before its first piece (a phone's file system has no stream): a file then
	 * costs its whole size in memory while it's read, not one chunk, and the engine counts it so (`transferBytes`).
	 */
	readonly readsWhole?: boolean;
	/** Removes the folder and folders in it that hold no files (after this device stops keeping them). Optional. */
	removeEmptyFolders?(path: string): Promise<void>;
}

/**
 * @description The name of a device's own local store (`LocalStore`): one per PAIRING. A store kept somewhere shared
 *   by several vault folders (a browser's IndexedDB is one per origin, and every Obsidian vault on a computer has
 *   the same one) must never be found again by a later pairing: a stale file list would make the first scan of a
 *   new, empty folder read every file as deleted. The device id is new at every join, so the name is too.
 * @example localStoreName({ server: 'https://s', vault: 'family', personId: 'p1', deviceId: 'd9' }) → 'oxidian-sync/family/p1/d9'
 */
export function localStoreName(device: DeviceInfo): string {
	return `oxidian-sync/${device.vault}/${device.personId}/${device.deviceId}`;
}

/**
 * Per pairing (`localStoreName`: `oxidian-sync/<vault>/<person>/<device>`; pairings from before keep their shared
 * `oxidian-sync/<vault>/<person>`): the synced tree, note states, the log position.
 */
export interface LocalStore {
	get<T>(key: string): Promise<T | undefined>;
	/**
	 * @param sure - resolves only once the value would survive the app ending, or the power going, the next instant: for
	 *   what must be written down before the disk is touched. Slower, so only for that.
	 */
	set(key: string, value: unknown, sure?: boolean): Promise<void>;
	delete(key: string): Promise<void>;
	keys(prefix: string): Promise<string[]>;
}

export interface Keys {
	/** Raw Ed25519 public key, base64. */
	publicKey(): Promise<string>;
	/** Signature, base64. */
	sign(message: Uint8Array): Promise<string>;
}

/**
 * How an agent's machine signs in, in place of a device's own keys: it shows its workspace's key (`workspaceSessions`).
 * An engine given one never does what only a person's device may (it sends no sync colour).
 */
export interface SessionSource {
	/** A new session. @throws SyncError unauthorized (a wrong or replaced key) or agent-ended: no use trying again */
	signIn(): Promise<{ token: string; expires: number }>;
}

/** What to do with a file that is about to go up (`Ports.outgoing`). */
export type Outgoing =
	| 'send'
	/** Not now (something still writes to it): the engine looks at it again on a later pass. It isn't a failure. */
	| 'wait'
	/** Never, as it is: `why` is for the person or the agent. Reported once per content (`held-back`), and by `flush`. */
	| { refuse: string };

/** When a pass that would delete much stops and asks (`brakeTripped`). */
export interface DeleteBrake {
	share: number;
	min: number;
	/** More than this many always stops, whatever share they are. */
	max?: number;
}

export interface SocketLike {
	binaryType: string;
	readyState: number;
	send(data: string | Uint8Array): void;
	close(code?: number, reason?: string): void;
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code: number; reason: string }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
}

/**
 * - 'here': deleted in the app that sync runs in, by the person, a plugin or sync itself;
 * - 'under way': being deleted there right now, and maybe a whole folder of which the app has told only a part so far;
 * - 'another': by another program.
 */
export type DeletedBy = 'here' | 'under way' | 'another';

/** Who made a file: 'here' is in the app that sync runs in, by the person, a plugin or sync itself; 'another': another program. */
export type MadeBy = 'here' | 'another';

export interface Clock {
	now(): number;
	after(ms: number, fn: () => void): () => void;
}

export const realClock: Clock = {
	now: () => Date.now(),
	after(ms, fn) {
		const t = setTimeout(fn, ms);
		return () => clearTimeout(t);
	}
};

/** Where this device belongs, saved after pairing. */
export interface DeviceInfo {
	server: string;
	vault: string;
	personId: string;
	deviceId: string;
}

/**
 * A step of a file operation, for timing one from a vault event on one device to the file on another:
 * - `local`: the vault reported a change here (`fileChanged`, `fileDeleted`, `fileRenamed`, `folderRenamed`);
 * - `send` / `ack`: a commit went to the server / was answered;
 * - `head`: the server's push said its log moved; `pull`: a read of the log began (`reason` why);
 * - `applied`: one log entry was applied here;
 * - `nudge`: the network came back or the app is in front again; `poll`: the socket is down, so the log is read.
 */
export type TraceEvent = 'local' | 'send' | 'ack' | 'head' | 'pull' | 'applied' | 'nudge' | 'poll';

/** Receives the engine's debug lines (`Ports.trace`): `at` is the engine clock's time, in ms. */
export type Trace = (event: TraceEvent, fields: { at: number } & Record<string, unknown>) => void;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * How a text was saved in this app. `in step`: with reading the file, or by a view that shows it, so whoever saved it knew all that was in the file.
 * `by a plugin`: one that had read the file before, most likely some ms ago.
 */
export type SavedHere = 'in step' | 'by a plugin';

export interface Ports {
	fs: VaultFs;
	store: LocalStore;
	/**
	 * The id this machine had before the server gave it another one over the same folder and store (an agent's machine
	 * dropped for newer ones, or gone with an old key): the store is taken over whole, what wasn't sent yet included. Any
	 * other device's store is refused all the same (`StoreOfAnotherDevice`).
	 */
	formerDevice?: string;
	/**
	 * An agent's machine: whether it joined as a new one in an empty folder, and nothing was put into that since. With nothing in its store
	 * either, it begins at the end of the server's log (`SyncEngine.hasNothing`). None: it reads the whole log, as every other device does.
	 */
	joinedEmpty?: () => Promise<boolean>;
	/** A device's own keys, or an agent's machine's way to sign in. */
	keys: Keys | SessionSource;
	device: DeviceInfo;
	fetch: Fetch;
	socket: (url: string) => SocketLike;
	clock?: Clock;
	configDir?: string;
	exclusions?: string[];
	/** Files or folders that stay on this device (each device keeps its own; plugin code is never one). */
	deviceFiles?: string[];
	/**
	 * A phone: a change to Oxidian's own code goes to the vault only when Oxidian's updater made it (through
	 * `SyncEngine.changeOwnCode`). Any other gives way to the vault's version: the phone app puts lost files back from a
	 * copy that may be older. Default: every change goes (a computer, where the owner's own builds are installed).
	 */
	ownCodeByUpdaterOnly?: boolean;
	/**
	 * The folder isn't the one any more that the engine started in, or has lost its id: as long as that is so, the engine reads, writes and
	 * sends nothing. Whoever runs it stops it, and finds out anew whose folder that is.
	 * None: only `start` looks whose the folder is (an agent's machine, whose folder nobody else fills).
	 * @returns false: nothing can be done about it now. It's looked at again, and told of again
	 */
	folderChanged?: (change: FolderChange) => boolean;
	/**
	 * The id that the folder had as it was settled that this store syncs there (null: none). It may be another folder by the time `start` looks:
	 * that throws `FolderReplaced` then, before anything is changed. None: whatever folder is there.
	 */
	folder?: string | null;
	/** This device joined an existing vault: on its first complete sync the vault's settings win (see `Ctx.adoptConfig`). */
	adoptConfig?: boolean;
	/**
	 * Features' own merges for notes no editor holds, by path (see `NoteMerges`): kept by the caller, so they outlive
	 * the engine. None: every note merges line by line.
	 */
	merges?: NoteMerges;
	/** How long an open note's edits are gathered before they go out (default `LIMITS.liveBatchMs`; tests use less). */
	liveBatchMs?: number;
	/**
	 * What this device keeps, chosen before it joined (a ready vault's join file, from the setup program). Applied
	 * as `setDeviceMode`/`setDemandDays` would, while `start` loads (before the socket opens and before any pass), so
	 * a folder chosen `skip` never comes down and a `demand` folder's files arrive as placeholders. Give it at every
	 * start (the plugin keeps it with the pairing): the store marks it applied for this device, after which it is
	 * ignored and whatever the device chose since stays.
	 */
	joinChoices?: { folders?: DeviceModeSetting[]; quietDays?: number };
	/**
	 * A store this device shared with another device of its person (from before each pairing had its own), when the
	 * engine's own store is new: this device's choices of what it keeps, and the records its disk proves, are
	 * copied from it before anything else, so moving to its own store downloads nothing that is already here. It is
	 * only read.
	 */
	adoptFrom?: LocalStore;
	/**
	 * An agent's machine: what it may see changed other than by a file moving, and what it has is about to be compared with the
	 * vault. Resolves once it knows its folders anew: it would otherwise refuse to put files where it was just given them.
	 * @throws a transient failure: the comparing is then tried again
	 */
	rescoped?: () => Promise<void>;
	/** The hidden folders an agent's machine was given (`AgentHidden.hidden`), for saying why a move was refused. */
	hidden?: () => readonly string[];
	/**
	 * Display name and colour for cursors. The colour is also the person's on the server (servers 0.1.32+), sent on
	 * each connect and by `SyncEngine.setColor`.
	 */
	presence?: { name: string; color: string };
	/** This device's Oxidian build (the plugin's manifest version), reported at each sign-in. */
	build?: string;
	/** For tests: chunk sizes. */
	chunking?: { min: number; avg: number; max: number };
	/**
	 * Files synced at once by a pass or a read of the log (default `LIMITS.transfersDesktop`; a phone passes
	 * `LIMITS.transfersMobile`). 1: one after another, as before.
	 */
	transfers?: number;
	/** Most chunk bytes in flight at once across those files (default `LIMITS.transferBytes`). */
	transferBytes?: number;
	/** Debug lines with timings (see `TraceEvent`); none: nothing is traced. */
	trace?: Trace;
	/**
	 * The network this device is on now, asked before each file transfer (see mobile-data.ts). None (a desktop):
	 * never on mobile data. Tell the engine when it changes (`SyncEngine.networkChanged`).
	 */
	network?: () => NetworkState;
	/**
	 * The person's mobile-data limits as they are now (the plugin reads `MOBILE_DATA_FILE`), read before each batch of
	 * transfers. None: the defaults (`MOBILE_DATA_DEFAULTS`).
	 * @throws what reading them throws: the limits read before stay in force, and it is reported
	 */
	mobileData?: () => Promise<MobileDataSettings>;
	/**
	 * Paths this device leaves alone, beside `exclusions`, asked per path: an ignore file's patterns. Neither sent nor
	 * fetched. Ignoring a file that was synced is never a deletion, nor is removing it here while it's ignored. What changed on
	 * the server meanwhile, and what was removed here, comes once a path is no longer ignored, on a later pass.
	 * → Asked about paths that aren't on this disk too, before they'd come down. What the answer needs from the disk (the ignore
	 *   file itself) it may learn in `VaultFs.list`, which `start` calls once before anything is fetched.
	 */
	ignored?: (path: string) => boolean;
	/**
	 * Asked just before a new or changed file's content is sent, by every way it may go (a pass, a vault event, a batch of
	 * new files). None: everything goes at once. An agent's machine waits until a file is quiet, and refuses logins.
	 */
	outgoing?: (path: string, stat: Stat) => Promise<Outgoing>;
	/**
	 * The brake on deletes (default `LIMITS.deleteBrakeShare` and `deleteBrakeMin`). Given one, files that vanish are
	 * counted together before any delete is sent, however they were reported (`rm -rf` tells of them one by one); and all of
	 * them gone at once is a delete like any other, not a folder to fill again.
	 */
	deleteBrake?: DeleteBrake;
	/**
	 * Who deleted the file at a path, or is deleting it, asked when that's told of or it's found missing. None, or null: nobody knows, and it's
	 * taken for the person's own delete.
	 */
	deletedBy?: (path: string) => DeletedBy | null;
	/**
	 * Who made the file at a path, gave it its name, or wrote in it, asked as that's told of. None, or null: nobody knows, and a copy that another
	 * program makes of a file with a mark of its own is a copy like any other, also where it writes one over a file that is there.
	 */
	madeBy?: (path: string) => MadeBy | null;
	/**
	 * How the text that a file holds was saved in this app. None, or null: not in it, or nobody knows, and it may be a change of what the file held a
	 * moment before.
	 */
	savedHere?: (path: string, text: string) => Promise<SavedHere | null>;
	/**
	 * How often the log is read while the socket is down (default: always every `LIMITS.offlinePollMs`). `idleMs`: slowed
	 * to, step by step, while the reads bring nothing and nothing is sent; the first that does goes back to `activeMs`.
	 * Given, a socket that never gets through is tried only once an hour (see `Connection.blocked`).
	 */
	poll?: { activeMs: number; idleMs: number };
}
