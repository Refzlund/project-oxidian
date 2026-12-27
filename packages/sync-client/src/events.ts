import type { Claim, FoldersState, PersonNotice, ServerMessage } from '@oxidian/protocol';
import type { HeldFolderMove } from './owed-moves';

export interface EngineEvents {
	/** A subscription's first answer or a change to it, over the socket. */
	subscription: Extract<ServerMessage, { t: 'sub' | 'sub-answer' }>;
	/** `incomplete`: idle, but some files couldn't be sent or fetched; they're tried again on the next pass. */
	status: { state: 'idle' | 'syncing' | 'offline' | 'paused' | 'incomplete'; connected: boolean };
	conflict: { path: string; copy: string };
	/** A file left this device: it's closed to this person, or a note they have open was deleted elsewhere. */
	'file-removed': { path: string; reason: 'hidden' | 'deleted' };
	/**
	 * So many files are missing here that the person is asked first (from which folder: `SyncProgress.missing`). Told at every look at the whole
	 * vault until there's an answer. `known`: all of them were among those that he was asked about last.
	 */
	paused: { reason: 'delete-brake'; deletes: number; known?: true };
	/**
	 * The store's file list wasn't this folder's, or every listed file vanished at once: nothing was deleted, and the
	 * folder is filled from the server again. `files`: how many were listed; `kept`: how many of them the disk proved
	 * (same path and content), kept as they were. See `folder-identity.ts`.
	 */
	'folder-reset': { reason: 'other-folder' | 'not-here' | 'emptied'; files: number; kept: number };
	/** Something this person should know: a device joined as them with their recovery link. */
	notice: PersonNotice;
	/** A device that joined took the vault's settings; its own differing ones were moved to `backup`. */
	'config-adopted': { files: string[]; backup: string };
	/** A plugin's update has waited a while for some of its code files: it still runs its old version here. */
	'plugin-waiting': { plugin: string; files: string[]; reason: 'fetch' | 'write' };
	/**
	 * Oxidian's own new code (`<config>/plugins/project-oxidian/`) was put in place on this device. Obsidian keeps
	 * running the old code until Oxidian is reloaded. `version`: the new manifest's, or null when it has none.
	 */
	'self-updated': { version: string | null };
	/**
	 * Oxidian's own new code arrived but isn't put in place: it speaks `protocol` (null: its manifest can't be read)
	 * and this vault's server speaks `serverProtocol`, so it couldn't sync. It waits in staging; this device keeps its
	 * old version. Said once per build while this engine lives (a new engine, after Obsidian restarts, says it again).
	 */
	'self-update-held': { version: string | null; protocol: number | null; serverProtocol: number };
	/** This device was removed from the vault (it can't sync any more), and by whom. */
	removed: { at: number | null; by: string | null; byRecovery: boolean };
	/** A conflict copy went past a cap: the file waits until `allowConflicts` (or, for one pass's cap, the next pass). */
	'conflict-cap': { path: string; kind: 'pass' | 'file' | 'vault' };
	/**
	 * The server refused what this device did to a file. `claimed` (an agent's machine only): another machine holds its
	 * folder (`claim`); the file waits and goes once the folder is free, and it's said once per file and claim. A move refused
	 * on an agent's machine (owed-moves.ts) is told once, with its new path. `copy`: where the text that was refused is kept, also
	 * when it lay there already and no `unsaved` was told of it.
	 */
	refused: { path: string; code: string; claim?: Claim; copy?: string };
	/** Something new waits for this person to share it, or is Private since it was found under another name: `Api.held` says what. */
	'waits-to-be-shared': Record<string, never>;
	/** Another program put a file over this one, which was this person's: it's deleted, and the other one waits in its place (`putOver`). */
	replaced: { path: string };
	/** A note was deleted elsewhere, and what was written in it here hadn't got there: it stays, and comes back as a new one. */
	stays: { path: string };
	/** What this person may do with a note changed between editing and only reading it (see `mayOnlyRead`). */
	'read-only': { path: string; readOnly: boolean };
	/**
	 * A folder moved on an agent's machine holds `others` files that aren't there: its move waits until `SyncEngine.flush` is
	 * told that they may go along (`allowMoves`), or it's moved back.
	 */
	'move-held': HeldFolderMove;
	/**
	 * Edits the server never took, kept on this device only. `deleted`: the file was deleted elsewhere, and only a newer server would have it
	 * come back (`mayComeBack`). `closed`: it was closed to this person. `standIn`: a program wrote it into the empty stand-in of a file on
	 * demand, and it was moved away, for the whole file to come down there.
	 */
	unsaved: { path: string; copy: string; deleted?: boolean; closed?: boolean; standIn?: boolean };
	/**
	 * What was at the place of a file that an older version was removing from this device as it ended, and that neither this device nor the server had
	 * like that: it's kept on this device only.
	 */
	'kept-aside': { path: string; copy: string };
	/** The server's change was written to (or removed from) this device's disk: for apps to pick it up. */
	'remote-file': { path: string; deleted: boolean };
	/** A note made on this device is now on the server and can be edited live. */
	'note-created': { path: string };
	error: { message: string; path?: string };
	/** A file wasn't sent because `Ports.outgoing` refused it as it is; it goes once its content changes and passes. */
	'held-back': { path: string; why: string };
	/** One of this person's agents did something: ask for them again (`AgentApi.list`). At most every 10 seconds. */
	'agents-changed': Record<string, never>;
	/** The vault's exact folders or claims, asked again and different from before (also `SyncEngine.folderState`). */
	'folders-changed': FoldersState;
	/** This agent's machine can't sign in any more (`SessionSource.signIn` said so): the engine stops trying. */
	'signed-out': { code: 'unauthorized' | 'agent-ended' };
}

type Handler<T> = (value: T) => void;

/** One typed emitter for everything the engine reports. The plugin shows the UI; the engine never does. */
export class Emitter {
	private readonly handlers = new Map<keyof EngineEvents, Set<Handler<never>>>();

	on<K extends keyof EngineEvents>(event: K, fn: Handler<EngineEvents[K]>): () => void {
		const set = this.handlers.get(event) ?? new Set();
		set.add(fn as Handler<never>);
		this.handlers.set(event, set);
		return () => set.delete(fn as Handler<never>);
	}

	emit<K extends keyof EngineEvents>(event: K, value: EngineEvents[K]): void {
		for (const fn of this.handlers.get(event) ?? []) (fn as Handler<EngineEvents[K]>)(value);
	}
}
