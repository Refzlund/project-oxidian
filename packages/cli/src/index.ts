/*
	──────────────────────────────
	   The `oxidian` program
	──────────────────────────────
	Oxidian's sync without Obsidian: a folder on a disk kept in step with part of a vault, for an AI agent's machine. The
	engine is the plugin's own (`@oxidian/sync-client`); what is here is the disk, a local store, the commands, and what
	keeps an agent's habits from hurting the vault. See Docs/Agents (design).md.

	This file is what others may rely on: the exit codes and what each command prints with `--json`. `main.ts` runs it.

	→ KEY: it runs on Node 20 and later, and on Bun, from one file (`scripts/build.ts`): no `bun:` import, and nothing that
	  needs installing.
*/
import type { AgentFolder, AgentListEntry, Claim, LaneDiff, LaneMergeResult, Lane } from '@oxidian/protocol';

/** How the program ended, for a script or an agent that reads the number rather than the text. */
export const EXIT = {
	ok: 0,
	/** Something went wrong that none of the others say. */
	failed: 1,
	/** The command or its arguments were wrong; nothing was done. */
	usage: 2,
	/** This folder isn't joined to a vault. */
	notJoined: 3,
	/** The access ended, or its key was replaced: only its person can change that. */
	signedOut: 4,
	/** `flush`: something isn't on the server yet; it printed what and why. */
	notSent: 5,
	/** The server couldn't be reached. */
	offline: 6,
	/** The server said no: a folder the workspace may not change, one another agent claimed, a lane's conflicts. */
	refused: 7,
	/**
	 * Held back until it's said that it was meant: many files missing here, not deleted from the vault (`--allow-delete`, `--allow-deletes`), or
	 * a folder moved here with files in the vault that aren't on this machine (`--allow-moves`).
	 */
	held: 8,
	/** This machine is in the way, not the server or the network: its disk is full, or a file or folder can't be used. */
	machine: 9
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** A file or folder, and a sentence about it. */
export interface PathWhy {
	path: string;
	why: string;
}

/** A folder moved here, which wasn't moved in the vault: `others` of its files there aren't on this machine. */
export interface HeldMove {
	from: string;
	to: string;
	others: number;
}

/** What a failed command prints with `--json`, on standard output like every answer; its exit code is `exit`. */
export interface FailureJson {
	ok: false;
	exit: ExitCode;
	/** The server's or the program's own code, for branching on. */
	code: string;
	/** One sentence saying what happened, and one what to do about it, when there is something to do. */
	message: string;
	hint?: string;
}

/** How a command that may do only part of its work ended, beside what it did. */
export type Outcome = { ok: true; exit: 0 } | FailureJson;

/** `oxidian join` */
export interface JoinJson {
	ok: true;
	/** The folder on this machine that the vault's folders appear in, absolute. */
	folder: string;
	/** What its person calls this access. */
	workspace: string;
	person: string;
	/** What it may read and edit there. Nothing is downloaded yet: `oxidian add` asks for it. */
	folders: AgentFolder[];
	/**
	 * Hidden folders its person gave it, by name (`.scratch`) or place (`Site/.scratch`), in the folders above and as far as those go.
	 * Absent: the server is too old for it, and it has none.
	 */
	hidden?: string[];
	/** Files in those are kept exactly as they are written, never merged. */
	hiddenExact?: boolean;
	/**
	 * It's given its person's files marked Private too, and what others in the vault can't see (`Agent.includePrivate`). False: neither, and
	 * nothing says which files those are. An older program doesn't say it.
	 */
	includePrivate: boolean;
	/** When the access ends by itself (ISO 8601); null: it doesn't. */
	expires: string | null;
	/** Syncing goes on in the background. */
	watching: boolean;
	/** The folder was joined before, and carries on with what it keeps. */
	again: boolean;
	/** The chat the server was told this is (`--chat`, or what the agent's own program says); null: nothing says which. */
	chat: string | null;
}

/** `oxidian status` */
export interface StatusJson {
	ok: true;
	folder: string;
	workspace: string;
	server: string;
	/**
	 * `live`: told of changes at once; `polling`: the socket doesn't get through, so it asks now and then; `idle`: the
	 * server answers, but nothing syncs between commands (`oxidian watch` starts that).
	 */
	connection: 'live' | 'polling' | 'offline' | 'idle';
	watching: boolean;
	/** What this machine keeps (`oxidian add`), and what the workspace may do there. */
	kept: { path: string; files: number; bytes: number }[];
	folders: AgentFolder[];
	/** As in `JoinJson`. */
	hidden?: string[];
	hiddenExact?: boolean;
	includePrivate: boolean;
	/**
	 * With `includePrivate`: whether every folder it may write in is closed to everybody else, whoever is invited next included, and no file of
	 * somebody else's is in one. The server is asked for it each time, and it's true of that moment: its person may open a folder at any time.
	 * Absent: not known.
	 */
	closedToOthers?: boolean;
	/** Files not on the server yet, and why. Empty: everything here is. */
	waiting: PathWhy[];
	/**
	 * How many files of what is kept here haven't come down, as the server didn't give them; null: it hasn't said yet whether any are missing.
	 * They are asked for again by themselves. Absent: none, or an older program, which doesn't say.
	 */
	toCome?: number | null;
	/** Files that are never sent as they are (a login in them, a name the vault can't hold), and why. */
	refused: PathWhy[];
	/** What this machine leaves alone, neither sent nor fetched: Git repositories, build output, names it can't hold. */
	leftOut: PathWhy[];
	/** Files changed on both sides at once, since the last `flush`: the vault's is at `path`, the one from here at `copy`. */
	conflicts: { path: string; copy: string }[];
	deletesHeld: number;
	/** Those files: missing here, and not deleted in the vault (`flush --allow-delete <file>`). An older program doesn't say. */
	missing?: string[];
	/** Folders moved here and not in the vault, until `flush --allow-moves`. */
	moves: HeldMove[];
	claims: Claim[];
	/** As in `JoinJson`. */
	expires: string | null;
	/** This program's version, and the one the server hands out when it's another: fetch it again then (`joinCommands`). */
	version: string;
	newer?: string;
}

/** `oxidian flush`: `ok` is true only when everything here is on the server (exit 0). */
export type FlushJson = Outcome & {
	/** Files sent while it ran. */
	sent: number;
	waiting: PathWhy[];
	refused: PathWhy[];
	leftOut: PathWhy[];
	moves: HeldMove[];
	/** Of the files named with `--allow-delete`, those that weren't missing here: nothing was done about them. */
	notMissing?: string[];
	conflicts: { path: string; copy: string }[];
	seconds: number;
};

/** `oxidian add` and `drop`: what came down or went from this machine (never from the vault). */
export type KeepJson = Outcome & {
	paths: string[];
	downloaded: string[];
	removed: string[];
	/** Left here by `drop`, because something in them isn't on the server yet, or never was. */
	left: PathWhy[];
	/**
	 * `add`: in the vault, but not here, and why: files, those that others moved to where this machine keeps nothing included, and folders of lanes,
	 * which come only when they're asked for.
	 */
	missing: PathWhy[];
	/**
	 * `add`: what was asked for and isn't at that path, with nothing missing because of it: moved or deleted in the vault while this ran, or moved here.
	 * Each says where it is now, and what is to be done, if anything is: a move made here that the vault didn't take waits for that, and a folder
	 * whose files others moved elsewhere has to be added there for what comes there later. An older program doesn't say it.
	 */
	movedOrDeleted?: PathWhy[];
};

/** `oxidian ls` */
export interface ListJson {
	ok: true;
	path: string;
	entries: (AgentListEntry & { here: boolean })[];
}

/** `oxidian claim` and `release`. `kept`: the background process renews the claim for as long as it runs. */
export type ClaimJson = { ok: true; claim: Claim; kept: boolean } | { ok: true; released: string };

/** `oxidian lane open`, `list`, `diff`, `take`, `remove`, `merge` and `discard` */
export type LaneJson = { ok: true; lanes: Lane[]; /** `open`: where on this machine the lane's files go. */ opened?: string } | ({ ok: true } & LaneDiff) | (Outcome & LaneMergeResult) | { ok: true; discarded: string; lane: Lane };

/** `oxidian watch`, `stop` and `leave` */
export interface DoneJson {
	ok: true;
	folder: string;
	watching: boolean;
}

/** `oxidian log`: the background process's own log, newest last. */
export interface LogJson {
	ok: true;
	lines: string[];
}
