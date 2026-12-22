/*
	──────────────────────────────
	   Agents and workspaces
	──────────────────────────────
	An AI agent works in a vault through a WORKSPACE: a name, a colour, the folders it may read or edit, an expiry and
	one secret key. It belongs to the person who made it, never sees or does more than they may, and any machine that
	holds the key joins it again without anyone's help (an agent's cloud machine is thrown away often). See
	Docs/Agents (design).md.

	→ KEY: the workspace key is a long-lived bearer secret. The server keeps only its SHA-256, shows it once, and takes
	  it in a request's body or `authorization` header alone: never in a URL's path or query, which servers and proxies
	  log. A workspace link carries it after `#`, which no HTTP client sends.
	→ KEY: a server without agents answers every route here `not-found`: that is how the plugin and the program tell.
	  Nothing here changes `PROTOCOL_VERSION`: older plugins and phones never call these routes, and ignore the one new
	  socket message (`changed`).
*/
import * as v from 'valibot';
import { LIMITS } from './limits';
import { NameSchema, VaultPathSchema } from './schemas';
import type { DeviceId, FileId, Level, PersonId } from './types';

// ── The key and the link ──

/** A workspace key taken apart: which workspace, and the 256-bit secret that proves it. */
export interface WorkspaceKey {
	agentId: string;
	/** 32 random bytes, base64url. Sent to the server only as `AgentSessionRequest.secret` or inside a bearer key. */
	secret: string;
}

const KEY = /^oxw1\.([A-Za-z0-9_-]{8,32})\.([A-Za-z0-9_-]{43})$/;

/**
 * @description The key as people and environments hold it. Its fixed start lets secret scanners, and Oxidian's own
 *   check of what an agent writes (`@oxidian/paths` `secretIn`), recognise one anywhere.
 * @example workspaceKey({ agentId: 'aB3dE5gH7jK9', secret: 'x'.repeat(43) }) // 'oxw1.aB3dE5gH7jK9.xxx…'
 */
export const workspaceKey = (key: WorkspaceKey): string => `oxw1.${key.agentId}.${key.secret}`;

/** The two parts of a workspace key, or null when the text isn't one (spaces around it are fine). */
export function parseWorkspaceKey(text: string): WorkspaceKey | null {
	const m = KEY.exec(text.trim());
	return m ? { agentId: m[1], secret: m[2] } : null;
}

/** Where a workspace is: its server and vault, and its key when the link carried one. */
export interface WorkspaceTarget {
	/** The server's origin, without a trailing slash. */
	server: string;
	vault: string;
	key: WorkspaceKey | null;
}

/**
 * The workspace's address, safe to show and log: `https://<server>/agent/<vault>`. Opening it answers a plain-text page
 * saying how to join (the same for every vault name, so it tells nobody which vaults exist).
 */
export const workspaceAddress = (server: string, vault: string): string => `${server.replace(/\/+$/, '')}/agent/${vault}`;

/** The address with the key after `#`: the one string an agent needs. Treat it as the key itself. */
export const workspaceLink = (target: { server: string; vault: string; key: WorkspaceKey }): string =>
	`${workspaceAddress(target.server, target.vault)}#${workspaceKey(target.key)}`;

/** Hosts a key may travel to without TLS: the machine itself (tests, a server run locally). */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * @description Reads a workspace link or address.
 * @returns null when it isn't one: another path, a vault name the server wouldn't take, `http://` to anything but this
 *   machine (the key would travel readable), or a key anywhere but after `#`
 * @example parseWorkspaceLink('https://sync.example.com/agent/family')
 *   // { server: 'https://sync.example.com', vault: 'family', key: null }
 */
export function parseWorkspaceLink(text: string): WorkspaceTarget | null {
	let url: URL;
	try {
		url = new URL(text.trim());
	} catch {
		// RECOVER: not a URL at all: "not a workspace link", which the caller words.
		return null;
	}
	if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return null;
	const m = /^\/agent\/([A-Za-z0-9-][A-Za-z0-9_-]{0,63})\/?$/.exec(url.pathname);
	if (!m || url.search || url.username || url.password) return null;
	const fragment = url.hash.slice(1);
	const key = fragment ? parseWorkspaceKey(fragment) : null;
	if (fragment && !key) return null;
	return { server: url.origin, vault: m[1], key };
}

// ── A workspace ──

/**
 * What a workspace may do in one folder and everything below it, the nearest folder winning (as "what this device
 * keeps" works): `Projects/Site` read with `Projects/Site/Agents/Claude` edit lets it read the project and write in
 * its own folder; a `hidden` folder inside a read one keeps that part from it. No folder covering a path: hidden.
 */
export interface AgentFolder {
	/** Inside the vault, no slash at either end; '' is the whole vault. Matched in any letter case. */
	path: string;
	level: Level;
}

/**
 * Whether a workspace may be given its person's Private notes (`includePrivate`), and files somebody who sees their folder
 * can't see. Off in this release: a machine that has such a file can send its text back as a new one, which opens it.
 * → KEY: the one switch. The server goes by it (`Agents.closedToo`), and the plugin shows the choice by it.
 */
export const AGENTS_MAY_GET_CLOSED: boolean = false;

/** A machine that joined a workspace with its key. */
export interface AgentMachine {
	/** Its id in session tokens and on the socket (a `Principal.device`), as a device's. */
	deviceId: DeviceId;
	/** What it called itself (its host name). */
	name: string;
	created: number;
	lastSeen: number;
	/** The program's version, when it said. */
	build?: string;
	/** The two-letter country the server saw it connect from, when the platform says. */
	country?: string;
}

/** A folder a workspace changed something in just now (`LIMITS.agentWorkingMs`), for the mark in the file list. */
export interface AgentWork {
	folder: string;
	/** Its last change there (ms). */
	at: number;
}

/** A workspace as its person's plugin lists it (`GET agents`). */
export interface Agent {
	agentId: string;
	/** Whose it is: everything it does is done within what this person may, and its files are theirs. */
	personId: PersonId;
	name: string;
	/** `#rrggbb`: its cursor, its mark in the file list, its row in settings. */
	color: string;
	folders: AgentFolder[];
	/** It may also see the person's own notes marked Private (in its folders). Always off for now: `AGENTS_MAY_GET_CLOSED`. */
	includePrivate: boolean;
	created: number;
	/** When its key was made (the last "New key"). */
	keyMade: number;
	expires: number;
	/** When it was ended (by hand, or with its person); null while it works. Ended ones are listed for 30 days. */
	ended: number | null;
	machines: AgentMachine[];
	working: AgentWork[];
	/** Files it changed since the person last looked (`POST agents/<id>/seen`). */
	unseen: number;
	/** Its deletes are being refused (`LIMITS.agentDeletesHour`) until this moment, or until the person allows them. */
	deletesHeldUntil: number | null;
	/** Its requests are being refused (`LIMITS.agentRequestsHour`, or all agents' `agentRequestsDay`) until this moment. */
	limitedUntil: number | null;
	/** The device its person made it on: whoever has that device had the key. Absent from an older server. */
	madeOn?: DeviceId;
}

/** What a workspace knows about itself (`GET agents/me`, and with each sign-in). */
export interface AgentSelf {
	agentId: string;
	name: string;
	color: string;
	/** The person it works for. */
	personName: string;
	folders: AgentFolder[];
	includePrivate: boolean;
	expires: number;
}

/** The answer to `POST agents/session`: an ordinary session, for a machine of the workspace. */
export interface AgentSession {
	/** Sent as `authorization: Bearer <token>`, as a device's (`LIMITS.sessionMs`). */
	token: string;
	expires: number;
	vault: string;
	person: PersonId;
	/** The machine's id: kept by the machine and sent as `AgentSessionRequest.machine` from then on. */
	device: DeviceId;
	agent: AgentSelf;
}

/** One file a workspace changed, once, with the latest thing it did to it. */
export interface AgentChange {
	fileId: FileId;
	/** Where the person sees it now (where it was, when deleted). */
	path: string;
	action: 'new' | 'changed' | 'moved' | 'deleted';
	/** 'moved': where it was before. */
	from?: string;
	/** Its first and its last change to the file (ms); the last is up to `LIMITS.agentChangeEveryMs` old. */
	first: number;
	last: number;
}

/** `GET agents/<id>/changes`: newest first. `next`: ask again with `?before=<next>`. */
export interface AgentChanges {
	/**
	 * Only when asked for (`?opened`), as it costs a look at many files: a file the person can read stays out of the workspace though it's in its folders, as somebody
	 * who would see a new file there can't see it. (Private ones aren't meant: the person marked those themselves.)
	 */
	leftOut?: true;
	/** When the person last looked: changes after it are new to them. */
	seen: number;
	changes: AgentChange[];
	next?: number;
}

/** What is written down about a workspace itself, for its person to check (`GET agents/<id>/log`). Never the key. */
export interface AgentLogEntry {
	at: number;
	/**
	 * `made`, `edited` (its name, folders or expiry), `new-key`, `ended`; `joined`: a machine used the key for the first
	 * time (`detail`: its name, and the country); `refused`: it tried something outside its folders (`detail`: how many
	 * times, at most one entry an hour); `deletes-held` and `limited`: a brake below stopped it (`limited` with the detail `history`: `history-full`).
	 */
	kind: 'made' | 'edited' | 'new-key' | 'ended' | 'joined' | 'refused' | 'deletes-held' | 'limited';
	detail?: string;
}

const agentFolder = v.object({ path: v.union([v.literal(''), VaultPathSchema]), level: v.picklist(['hidden', 'read', 'edit']) });
const agentFolders = v.pipe(v.array(agentFolder), v.minLength(1), v.maxLength(LIMITS.agentFoldersMax));
/**
 * Colours for a workspace nobody chose one for, in turn: apart from each other, and readable on light and dark. The plugin
 * offers them; the server gives them to one made without a colour.
 */
export const AGENT_COLORS = ['#e8590c', '#0c8599', '#5f3dc4', '#2b8a3e', '#c2255c', '#1864ab', '#a61e4d', '#846358'] as const;
const agentColor = v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/));
/** Days from now until it expires. There is no "never": a key nobody thinks of any more must stop by itself. */
const agentDays = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(LIMITS.agentDaysMax));

/** `POST agents` → `{ agent, key }`: the only answer (with `agents/<id>/key`) that ever holds the key. */
export const AgentCreateRequest = v.object({
	name: NameSchema,
	color: v.optional(agentColor),
	folders: agentFolders,
	/** `true` is refused (`no-private`) while `AGENTS_MAY_GET_CLOSED` is off. */
	includePrivate: v.optional(v.boolean(), false),
	days: v.optional(agentDays, LIMITS.agentDaysDefault)
});
export type AgentCreateRequest = v.InferOutput<typeof AgentCreateRequest>;
/** As a client writes it: what has a default may be left out. */
export type AgentCreateInput = v.InferInput<typeof AgentCreateRequest>;

/** `POST agents/<id>`: changes only what it names, at once, on machines already joined too. */
export const AgentEditRequest = v.object({
	name: v.optional(NameSchema),
	color: v.optional(agentColor),
	folders: v.optional(agentFolders),
	includePrivate: v.optional(v.boolean()),
	days: v.optional(agentDays)
});
export type AgentEditRequest = v.InferOutput<typeof AgentEditRequest>;

/** `POST agents/session`, before sign-in: the key becomes a session, for a new machine or one that joined before. */
export const AgentSessionRequest = v.object({
	agentId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,32}$/)),
	secret: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{43}$/)),
	/** The machine's own id from an earlier answer; absent, or one the server dropped: it joins as a new machine. */
	machine: v.optional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/))),
	name: NameSchema,
	build: v.optional(v.pipe(v.string(), v.maxLength(40)))
});
export type AgentSessionRequest = v.InferOutput<typeof AgentSessionRequest>;

/** `POST agents/<id>/seen`: the person has looked at its changes up to `at` (ms). */
export const AgentSeenRequest = v.object({ at: v.pipe(v.number(), v.integer(), v.minValue(0)) });

// ── Folders: exact files and claims ──

/** Who holds a claim. A person's devices never need one: a claim keeps other AGENT machines out, not people. */
export interface Claim {
	/** The claimed folder; everything below it is covered. No two claims overlap. */
	folder: string;
	agentId: string;
	/** The workspace's name and colour, and the machine's name. */
	name: string;
	color: string;
	machine: string;
	/** The caller's own machine holds it. */
	mine: boolean;
	since: number;
	/** When it frees itself unless its machine is heard from (`LIMITS.claimMs` after it last was). */
	until: number;
}

/** `GET folders`: the vault's folder settings and claims, as far as the caller may see those folders. */
export interface FoldersState {
	/**
	 * Folders holding EXACT files: never merged and never edited live, whatever their type, so what one device writes is
	 * what every other gets, byte for byte. A `.md` made there syncs as a whole file. Notes that were there before keep
	 * syncing live. Set by an admin, or by whoever owns every file in the folder.
	 */
	exact: string[];
	claims: Claim[];
}

/** `POST folders/exact`: turns exact files on or off for a folder (never the whole vault). Full devices only. */
export const ExactFolderRequest = v.object({ path: VaultPathSchema, on: v.boolean() });

/**
 * `POST claims` → `{ claim }`: takes or renews a claim (agents only; the folder must be one it may edit). Refused with
 * `claimed`, whose `current` is the `Claim` in the way, while another machine holds it or a folder above or below it.
 * `POST claims/release` gives it back: its own machine, or the workspace's person.
 */
export const ClaimFolderRequest = v.object({ folder: VaultPathSchema });

// ── Lanes ──

/**
 * A lane: one line of work over a base folder, holding ONLY what it changed, as ordinary files in a folder of its own
 * (so the person sees them grow, and they sync, keep history and can be brought back like any other). A file is TAKEN
 * from the base before it is changed; the server then remembers which text it was taken from, so a merge can tell what
 * the lane changed from what the base did meanwhile.
 */
export interface Lane {
	laneId: string;
	name: string;
	/** The folder it changes, and the folder its changed files are in: `<folder>/a/b.md` stands for `<base>/a/b.md`. */
	base: string;
	folder: string;
	/** Who made it: a person, or one of their agents. */
	personId: PersonId;
	agentId: string | null;
	by: string;
	created: number;
	state: 'open' | 'merged' | 'discarded';
	/** Files it changes now. */
	files: number;
}

/** One file of a lane compared with the base as it is now. */
export interface LaneFile {
	/** Relative to the base (and to the lane's folder). */
	path: string;
	change: 'new' | 'changed' | 'deleted';
	/**
	 * `ready`: merges as it is, the base's own later changes to other lines of a note kept. `same`: nothing left to do.
	 * `conflict`: the base changed in the same place, or can't be merged line by line (not a note), or the lane holds a
	 * file the base has that was never taken from it: someone must choose (`LaneMergeRequest.keep`).
	 */
	state: 'ready' | 'same' | 'conflict';
	/**
	 * What was compared, and what merging it would do, as one opaque value: it differs once the lane's file or the base's
	 * does. Sent back as `LaneMergeRequest.seen`, it keeps a merge to what someone looked at.
	 */
	version: string;
	/** Why nobody can merge it, whatever they choose: a live note made in the lane, for an exact folder (`ERROR_MESSAGES`). */
	blocked?: 'exact-folder';
}

export interface LaneDiff {
	lane: Lane;
	files: LaneFile[];
}

/** `GET lanes/<id>/file?path=`: a note's three texts, to show a change or resolve a conflict; null where there is none. */
export interface LaneTexts {
	/** What the lane was taken from (told only to the lane's maker and its person), what the base holds now, and what the lane holds. */
	taken: string | null;
	base: string | null;
	lane: string | null;
	/** The file's `LaneFile.version` for exactly these texts. */
	version: string;
}

export interface LaneMergeResult {
	lane: Lane;
	merged: string[];
	/** Left as they were, in the lane and in the base. The lane stays open while any are left. */
	conflicts: LaneFile[];
	/** The caller may not change these in the base (a read-only folder): its person can merge them. */
	refused: string[];
	/**
	 * Left as they were because they aren't what the caller saw (`LaneMergeRequest.seen`), each as it is now: show it again.
	 * Empty when the request had no `seen`.
	 */
	changed: LaneFile[];
}

/** `POST lanes`: opens a lane, or answers the open one of that name on that base (so a new machine carries on). */
export const LaneOpenRequest = v.object({
	name: v.pipe(NameSchema, v.regex(/^[^\\/:*?"<>|.][^\\/:*?"<>|]*$/)),
	base: VaultPathSchema,
	/**
	 * Where its files go. Persons only (`bad-request` from an agent, whose answer would tell it what is in the folder);
	 * absent: `Lanes/<name> <random>` in the base, for an agent in the first folder it may edit. `Lane.folder` says which.
	 */
	folder: v.optional(VaultPathSchema)
});
const lanePaths = v.pipe(v.array(VaultPathSchema), v.minLength(1), v.maxLength(LIMITS.laneBatch));
/** `POST lanes/<id>/take`: copies base files into the lane to change them. `remove`: marks them deleted by the lane. */
export const LaneTakeRequest = v.object({ paths: lanePaths, remove: v.optional(v.boolean(), false) });
/**
 * `POST lanes/<id>/merge`. No `paths`: everything. `keep`: for conflicts, whose version stands.
 * `seen`: the `version` of each file as it was shown. Only a file named here that is still that version is merged (or, by
 * `keep`, dropped); any other, one that came since included, answers in `changed`. A person must send it, for every file they
 * were shown (`bad-request` without it), and so must an agent with `keep`; without `keep`, an agent merging its own lane may
 * leave it out: everything as it is now.
 */
export const LaneMergeRequest = v.object({
	paths: v.optional(lanePaths),
	keep: v.optional(v.record(VaultPathSchema, v.picklist(['lane', 'base']))),
	seen: v.optional(v.record(VaultPathSchema, v.pipe(v.string(), v.maxLength(64))))
});
/**
 * `POST lanes/<id>/discard`. Deletes the files its agent took or made there; files a person wrote in the folder stay.
 * `seen`, as in `LaneMergeRequest`, is needed from a person. When a file it would delete isn't as it was shown, nothing is
 * deleted: refused with `changed`, whose `current` is those files now (`LaneFile[]`).
 */
export const LaneDiscardRequest = v.object({ seen: LaneMergeRequest.entries.seen });
export type LaneDiscardRequest = v.InferOutput<typeof LaneDiscardRequest>;
export type LaneOpenRequest = v.InferOutput<typeof LaneOpenRequest>;
export type LaneTakeRequest = v.InferOutput<typeof LaneTakeRequest>;
export type LaneMergeRequest = v.InferOutput<typeof LaneMergeRequest>;
