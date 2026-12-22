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
	/** This folder isn't joined to a workspace. */
	notJoined: 3,
	/** The workspace ended, or its key was replaced: joining needs a new key from its person. */
	signedOut: 4,
	/** `flush`: something isn't on the server yet; it printed what and why. */
	notSent: 5,
	/** The server couldn't be reached. */
	offline: 6,
	/** The server said no: a folder the workspace may not change, one another agent claimed, a lane's conflicts. */
	refused: 7,
	/** Too many files are missing here; they weren't deleted from the vault. `--allow-deletes` if that was meant. */
	deletesHeld: 8
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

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

/** `oxidian join` */
export interface JoinJson {
	ok: true;
	/** The folder on this machine that the vault's folders appear in, absolute. */
	folder: string;
	workspace: string;
	person: string;
	/** What it may read and edit there. Nothing is downloaded yet: `oxidian add` asks for it. */
	folders: AgentFolder[];
	expires: string;
	/** Syncing goes on in the background. */
	watching: boolean;
}

/** `oxidian status` */
export interface StatusJson {
	ok: true;
	folder: string;
	workspace: string;
	server: string;
	/** `live`: told of changes at once; `polling`: the socket doesn't get through, so it asks now and then. */
	connection: 'live' | 'polling' | 'offline';
	watching: boolean;
	/** What this machine keeps (`oxidian add`), and what the workspace may do there. */
	kept: { path: string; files: number; bytes: number }[];
	folders: AgentFolder[];
	/** Files not on the server yet, and why. Empty: everything here is. */
	waiting: { path: string; why: string }[];
	/** Files that are never sent as they are (a login in them, a name the vault can't hold), and why. */
	refused: { path: string; why: string }[];
	deletesHeld: number;
	claims: Claim[];
	expires: string;
	/** This program's version, and the one the server hands out when it's another: fetch it again then (`joinCommands`). */
	version: string;
	newer?: string;
}

/** `oxidian flush`: `ok` is true only when everything here is on the server (exit 0). */
export interface FlushJson {
	ok: boolean;
	exit: ExitCode;
	sent: number;
	waiting: { path: string; why: string }[];
	refused: { path: string; why: string }[];
	seconds: number;
}

/** `oxidian add` and `drop`: what came down or went from this machine (never from the vault). */
export interface KeepJson {
	ok: true;
	path: string;
	downloaded: string[];
	removed: string[];
	/** Left here by `drop`, because something in them isn't on the server yet. */
	left: { path: string; why: string }[];
}

/** `oxidian ls` */
export interface ListJson {
	ok: true;
	path: string;
	entries: (AgentListEntry & { here: boolean })[];
}

/** `oxidian lane open`, `list`, `diff`, `take`, `remove`, `merge` and `discard` */
export type LaneJson = { ok: true; lanes: Lane[] } | ({ ok: true } & LaneDiff) | ({ ok: boolean } & LaneMergeResult);
