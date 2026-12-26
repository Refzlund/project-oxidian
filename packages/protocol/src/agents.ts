/*
	──────────────────────────────
	   Agents and workspaces
	──────────────────────────────
	AI agents work in a vault through a WORKSPACE: a name, a colour, the folders it may read or edit, perhaps an end, and
	one secret key. It belongs to the person who made it and never sees or does more than they may. It isn't one agent but
	a way in: any number of chats, on any number of machines, use it at once, and any machine that holds the key joins again
	without anyone's help (an agent's cloud machine is thrown away often). See Docs/Agents (design).md.

	→ NOTE: people read "AI access", and call one of these "an access". Here, on the wire, in the database and in commands it
	  keeps the names it began with (`agents`, `agentId`, workspace), so that plugins, programs and keys already out go on
	  working.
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

/** What every key starts with: a text that has it may hold one. */
const KEY_START = 'oxw1.';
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
 * The hidden folders (their name starts with a dot) a workspace's person chose for it; by default there are none, and it sees
 * nothing hidden. Beside `folders`, which goes on saying what it may do there: a hidden folder in a folder it may only read is
 * read only, unless it is itself one of `folders` with another level, and one in no folder of its stays shut.
 * Everything in a chosen folder belongs to it, `.gitignore` and `.github` included. Never, at any depth: Obsidian's and Oxidian's
 * own folders, `.trash`, `.git`, those programs keep logins in, and files that hold logins (`hiddenFromAgents` in `@oxidian/paths`).
 */
export interface AgentHidden {
	/**
	 * Names (`.scratch`: every folder of that name) and places (`Site/.scratch`: that one). Matched in any letter case. None at the
	 * top of the vault: a hidden folder there is each person's own, and never shared.
	 */
	hidden: string[];
	/**
	 * Files in them are kept exactly as they were written, and never merged (`FoldersState.exact`): each such folder is made exact
	 * as the first file is made in it, or when this is turned on, where its person may do that.
	 */
	hiddenExact: boolean;
}

// ── The chats that use it ──

/**
 * A chat as its program names it. A LABEL AND NEVER A RIGHT: whoever holds the key can say any name, so nothing is allowed,
 * refused or hidden by it. It says which chat to ask about a file.
 */
export interface AgentChatSaid {
	/** The chat's own id, as its program shows it elsewhere (Claude Code's session id), as `chatId` makes it. */
	id: string;
	/** What it's called, when the program or the agent gave it a name (`chatName`). */
	name?: string;
}

/**
 * @description A chat's id as it's kept and compared. A stranger's text: anything but letters, digits and `. _ : -` becomes
 *   `-`, and it's cut at `LIMITS.agentChatIdMax`, so it can stand in an address, a log line or a file name as it is.
 * @returns null when nothing is left to go by, and for a text with a workspace key in it, given here by mistake: labels are
 *   kept and shown
 * @example chatId('01J8-ZK/Δ2') // '01J8-ZK--2'
 */
export function chatId(text: string): string | null {
	if (text.includes(KEY_START)) return null;
	const id = text.trim().replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, LIMITS.agentChatIdMax);
	return /[A-Za-z0-9]/.test(id) ? id : null;
}

/**
 * @description A chat's name on one line, at most `LIMITS.nameMax` long, without the characters nobody sees: control
 *   characters, and those that turn the direction of the text around them, which can make a line read as another.
 * @returns null when nothing is left, and for a text with a workspace key in it
 */
export function chatName(text: string): string | null {
	if (text.includes(KEY_START)) return null;
	const line = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
	return [...line].slice(0, LIMITS.nameMax).join('').trim() || null;
}

/** What a program said of its chats, as far as it can be used: a label that doesn't fit must never keep a machine out. */
function chatsSaid(value: unknown): AgentChatSaid[] {
	const chats = new Map<string, AgentChatSaid>();
	for (const said of Array.isArray(value) ? value.slice(-LIMITS.agentChatsAtOnce) : []) {
		const { id: rawId, name: rawName } = (said ?? {}) as Record<string, unknown>;
		const id = typeof rawId === 'string' ? chatId(rawId) : null;
		const name = typeof rawName === 'string' ? chatName(rawName) : null;
		if (id) chats.set(id, name ? { id, name } : { id });
	}
	return [...chats.values()];
}

/** A chat that used a workspace in the last `LIMITS.agentForgetMs`, for its person (`GET agents/<id>/use`). */
export interface AgentChat {
	/** As in `AgentChange.by` and `AgentMachine.chats`, and what `?chat=` takes. */
	id: string;
	/**
	 * What the id stands for:
	 * - `chat`: one chat, by the id its own program gives it, which its person can find there;
	 * - `connection`: one connection of a program over MCP, usually one chat. The id was made here and is nowhere else, so
	 *   show the name (what the program calls itself) and when it was;
	 * - `unnamed`: nobody said which chat. It stands for everything that came so from one machine (the id is that machine's
	 *   `deviceId`; listed once it changed something), or, for requests with the key alone, from one program (its name) or from
	 *   any. It may be several chats.
	 */
	kind: 'chat' | 'connection' | 'unnamed';
	name?: string;
	/** The machine it last worked on. Its name is kept here, as the machine may be forgotten sooner than the chat. */
	deviceId: DeviceId;
	machine: string;
	/** When it was first and last heard of (ms); the last is up to ten minutes old. */
	first: number;
	last: number;
	/** Files it changed, or may have (`AgentChangeBy.chats`), and how many of them its person hasn't looked at yet. */
	files: number;
	unseen: number;
}

/** A chat beside something it did, for showing who that was: of one not heard of for `LIMITS.agentForgetMs` only its id is left. */
export type AgentChatLabel = Pick<AgentChat, 'id'> & Partial<Pick<AgentChat, 'kind' | 'name' | 'machine'>>;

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
	/**
	 * The chats at work in its folder, as it said when it last signed in (`AgentChat.id`); several share the one folder. Absent
	 * for requests with the key alone, which say it each time, from a server before 0.5, and to anyone but its person.
	 */
	chats?: string[];
}

/** A folder a workspace changed something in just now (`LIMITS.agentWorkingMs`), for the mark in the file list. */
export interface AgentWork {
	folder: string;
	/** Its last change there (ms). */
	at: number;
}

/** A workspace as its person's plugin lists it (`GET agents`). `AgentHidden` is absent from a server that doesn't know it: nothing hidden can be chosen there. */
export interface Agent extends Partial<AgentHidden> {
	agentId: string;
	/** Whose it is: everything it does is done within what this person may, and its files are theirs. */
	personId: PersonId;
	name: string;
	/** `#rrggbb`: its cursor, its mark in the file list, its row in settings. */
	color: string;
	folders: AgentFolder[];
	/**
	 * It gets everything its person can see in its folders, their Private files too, and files somebody else who sees the folder
	 * can't. Off: neither. Never what its person can't see, hidden folders or logins, on or off. What it makes in a place others
	 * see then waits for its person to share it (`HeldFile` `agent-made`).
	 */
	includePrivate: boolean;
	created: number;
	/** When its key was made (the last "New key"). */
	keyMade: number;
	/** When it ends by itself (ms), or `NO_END`: ask `hasEnd` before showing or counting down to it. */
	expires: number;
	/** When it was ended (by hand, or with its person); null while it works. Ended ones are listed for 30 days. */
	ended: number | null;
	/** The latest `LIMITS.agentMachinesListed` that were there. All of them: `GET agents/<id>/use`. */
	machines: AgentMachine[];
	working: AgentWork[];
	/** Files it changed since the person last looked (`POST agents/<id>/seen`). */
	unseen: number;
	/** Its deletes are being refused (`LIMITS.agentDeletesHour`) until this moment, or until the person allows them. */
	deletesHeldUntil: number | null;
	/**
	 * Requests made with it today, on all its machines (the day is UTC's, as Cloudflare's: a free server has 100,000 a day for
	 * everyone). Counted as Cloudflare bills them: messages over a live connection count as one for every 20. Nothing is
	 * refused by it. Absent from a server before 0.5, and to anyone but its person.
	 */
	requestsToday?: number;
	/** The device its person made it on: whoever has that device had the key. Absent from an older server. */
	madeOn?: DeviceId;
}

/** `GET agents`: the caller's workspaces, and an admin's view of other people's (`Agents.list` on the server). */
export interface AgentsAnswer {
	agents: Agent[];
	/** This server gives a workspace its person's Private files when they choose that (`Agent.includePrivate`). Absent: it can't. */
	privateToo?: true;
}

/**
 * What a workspace knows about itself (`GET agents/me`, and with each sign-in). `AgentHidden` is absent from a server that doesn't
 * know it, and for a program that didn't say it does (`AgentSessionRequest.hidden`).
 */
export interface AgentSelf extends Partial<AgentHidden> {
	agentId: string;
	name: string;
	color: string;
	/** The person it works for. */
	personName: string;
	folders: AgentFolder[];
	includePrivate: boolean;
	/** When it ends by itself (ms), or `NO_END` (`hasEnd`). */
	expires: number;
}

/** The answer to `GET agents/me?closed`. */
export interface AgentSelfNow extends AgentSelf {
	/**
	 * With `includePrivate`: whether whatever it writes now, in a new file or in one that is there, is closed to everybody else, whoever is
	 * invited next included. Its person may open a folder at any time. Absent: it has no Private files, or an older server.
	 */
	closedToOthers?: boolean;
}

/**
 * `expires` of a workspace without an end: a moment nobody waits for, rather than null.
 * → KEY: plugins up to 0.10 and programs up to 0.4 read `expires` as a number, count down to it and turn it into a date: to
 *   them it's a workspace that works until 2200. No later date will do: a server rolled back to 0.4 sets an alarm at the
 *   next `expires`, and Cloudflare counts those in nanoseconds, which end in 2262.
 */
export const NO_END = Date.UTC(2200, 0, 1);

/** Whether a workspace ends by itself at some moment. */
export const hasEnd = (expires: number): boolean => expires < NO_END;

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
	/** The workspace's first and last change to the file (ms); the last is up to `LIMITS.agentChangeEveryMs` old. */
	first: number;
	last: number;
	/**
	 * Who did it, as far as that is known, the latest first: one entry for each chat (or few chats, `AgentChangeBy.chats`)
	 * that changed the file, the last twenty. Absent: nobody can say, as it was changed before the server kept this (0.5).
	 */
	by?: AgentChangeBy[];
}

/** One chat's part in a file (`AgentChange.by`), or that of a few chats that can't be told apart. */
export interface AgentChangeBy {
	/**
	 * `AgentChat.id`s. One: that chat. Several: they worked in the same folder on the same machine, where a change on disk
	 * says nothing of who made it; it was one of them, and it isn't known which. Never empty. An id that `GET agents/<id>/use`
	 * doesn't list is of a chat not heard of for `LIMITS.agentForgetMs`.
	 */
	chats: string[];
	/** The latest thing they did to it: `new` for who made it, whatever they changed after. */
	action: AgentChange['action'];
	/** Their last change to it (ms). */
	last: number;
}

/**
 * `GET agents/<id>/use`: who uses a workspace, for its page: every chat and every machine that was there in the last
 * `LIMITS.agentForgetMs`, the latest first, 500 of each at most. Its person only. A server before 0.5: `not-found`.
 * Costs a look at every file the workspace changed: ask when the page is opened, not with each `changed`.
 */
export interface AgentUse {
	chats: AgentChat[];
	machines: AgentMachine[];
	/** Files of which nobody can say who changed them (`AgentChange.by` absent): what `?chat=` without an id lists. */
	unknown: number;
}

/**
 * `GET agents/<id>/changes`: newest first. `next`: ask again with `?before=<next>`.
 * `?chat=<id>`: only files that chat changed or may have, by when the file was last changed; `?chat=`: only those nobody can
 * say it of. A server before 0.5 ignores it and answers with all of them: a page without any `by` says so.
 */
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
	 * times, at most one entry an hour); `deletes-held`: the brake on deletes stopped it; `limited` with the detail `history`: no
	 * more of what it replaces can be kept (`history-full`). `limited` without a detail is from a server before 0.5, which
	 * counted requests and made it wait.
	 */
	kind: 'made' | 'edited' | 'new-key' | 'ended' | 'joined' | 'refused' | 'deletes-held' | 'limited';
	detail?: string;
}

const agentFolder = v.object({ path: v.union([v.literal(''), VaultPathSchema]), level: v.picklist(['hidden', 'read', 'edit']) });
const agentFolders = v.pipe(v.array(agentFolder), v.minLength(1), v.maxLength(LIMITS.agentFoldersMax));
/** `AgentHidden.hidden`. What can't be chosen (`hiddenChoiceProblem` in `@oxidian/paths`) is refused by the vault: `bad-request`. */
const agentHidden = v.pipe(v.array(VaultPathSchema), v.maxLength(LIMITS.agentHiddenMax));
/**
 * Colours for a workspace nobody chose one for, in turn: apart from each other, and readable on light and dark. The plugin
 * offers them; the server gives them to one made without a colour.
 */
export const AGENT_COLORS = ['#e8590c', '#0c8599', '#5f3dc4', '#2b8a3e', '#c2255c', '#1864ab', '#a61e4d', '#846358'] as const;
const agentColor = v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/));
/**
 * Days from now until it ends by itself, or null: never. A server before 0.5 refuses null (`bad-request`) and takes an absent
 * one for 30 days: a client that means "no end" sends null, so that nobody gets an end they weren't told of.
 */
const agentDays = v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(LIMITS.agentDaysMax)));

/** `POST agents` → `{ agent, key }`: the only answer (with `agents/<id>/key`) that ever holds the key. */
export const AgentCreateRequest = v.object({
	name: NameSchema,
	color: v.optional(agentColor),
	folders: agentFolders,
	/**
	 * `Agent.includePrivate`. Absent: off, as plugins that don't send it tell their person that a workspace never gets such files.
	 * A server that can't give them refuses `true` (`no-private`); `AgentsAnswer.privateToo` says beforehand.
	 */
	includePrivate: v.optional(v.boolean(), false),
	/** `AgentHidden`. A server that doesn't know it drops both: its answer has neither, and nothing hidden is given. */
	hidden: v.optional(agentHidden, []),
	hiddenExact: v.optional(v.boolean(), false),
	days: v.optional(agentDays, null)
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
	hidden: v.optional(agentHidden),
	hiddenExact: v.optional(v.boolean()),
	days: v.optional(agentDays)
});
export type AgentEditRequest = v.InferOutput<typeof AgentEditRequest>;

/** `POST agents/session`, before sign-in: the key becomes a session, for a new machine or one that joined before. */
export const AgentSessionRequest = v.object({
	agentId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,32}$/)),
	secret: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{43}$/)),
	/**
	 * The machine's own id from an earlier answer. Absent, or one the server dropped (a new key; unseen for
	 * `LIMITS.agentForgetMs`): it joins as a new machine, and carries on with what it had not sent yet under its new id.
	 */
	machine: v.optional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/))),
	name: NameSchema,
	build: v.optional(v.pipe(v.string(), v.maxLength(40))),
	/**
	 * The chats at work in this machine's folder (`AgentChatSaid`), `LIMITS.agentChatsAtOnce` at most, the latest last. What the
	 * latest sign-in says holds for everything the machine writes from then on, over HTTP and over its socket, until the next
	 * one: a write needs nothing with it. Absent or empty: nobody said, and what it writes counts as the machine's own
	 * (`AgentChat.kind` `unnamed`).
	 * → KEY: when the list changes, sign in again at once (a token from before goes on working), and every sign-in says it anew.
	 *   Name a chat before what it changed is sent, and leave one out only once everything changed while it was there is sent:
	 *   otherwise a file is put down to a chat that never touched it.
	 * → What doesn't fit is cleaned or left out, never refused: a label mustn't keep a machine from joining.
	 */
	chats: v.optional(v.pipe(v.unknown(), v.transform(chatsSaid)), []),
	/** Someone works in the folder who gave no chat id (another program, a person's own shell): it may have been them too. */
	unnamed: v.optional(v.boolean(), false),
	/**
	 * This program can keep the hidden folders the workspace was given (`AgentHidden`). One that doesn't say so sees nothing of them
	 * and may write nothing there, as before they could be chosen: it would fetch files it refuses to put on its disk.
	 */
	hidden: v.optional(v.boolean(), false)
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
	/**
	 * Open lanes of the caller's own workspace inside the folder: no part of it, so the claim doesn't keep the caller from
	 * writing there. Absent when there are none.
	 */
	lanes?: string[];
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
	/**
	 * The chat of that agent it was opened from (several: one of them, as in `AgentChangeBy.chats`). A label: any chat of the
	 * workspace may go on with it. Told to its person and to the workspace itself; absent for a person's own lane, and for one
	 * opened before 0.5.
	 */
	chats?: AgentChatLabel[];
	/**
	 * Only in the answer to `POST lanes`: nothing was opened, this lane was open already under that name on that base. Another
	 * chat may be at work in it, one that gave no id too (`chats` says which, as far as it's known): whoever asked goes on in it
	 * on purpose, or opens one of their own under another name.
	 */
	already?: true;
	created: number;
	state: 'open' | 'merged' | 'discarded';
	/** Files it changes now. */
	files: number;
}

/** `GET lanes`: those whose base and folder the caller may see, the newest first; merged and discarded ones for 30 days. */
export interface LanesAnswer {
	lanes: Lane[];
	/**
	 * To a person: every folder that is a lane's or was one, as long as it's named so and they see a file in it, however long ago
	 * the lane was closed. What is there stands for something in the lane's base still. Absent from an older server.
	 */
	folders?: string[];
}

/**
 * The folder a base's lanes go to. A workspace that reads the base and may edit this one proposes changes: its chats work in
 * lanes there, and its person merges them. (An empty base is the whole vault.)
 * @example lanesFolder('Projects/Site') // 'Projects/Site/Lanes'
 */
export const lanesFolder = (base: string): string => (base === '' ? 'Lanes' : `${base}/Lanes`);

/**
 * The folders a path is in that are named as the server names a lane's: `Lanes/<name> <4 random characters>`. Which of them are
 * lanes only the server's record says (`LanesAnswer.folders`): a person can have a folder with just such a name. For what counts
 * the notes of a folder by what is in them, as events and their reminders: a note in a lane stands for one in the base, which is
 * counted there.
 * @example laneFolders('Calendar/Lanes/plan the week x7Qa/Gym.md') // ['Calendar/Lanes/plan the week x7Qa']
 */
export function laneFolders(path: string): string[] {
	const parts = path.split('/');
	return parts.slice(1, -1).flatMap((name, i) => (/^lanes$/i.test(parts[i]) && /. [\w-]{4}$/.test(name) ? [parts.slice(0, i + 2).join('/')] : []));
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

/**
 * `POST lanes`: opens a lane, or answers the open one of that name on that base (so a new machine carries on; `Lane.already`).
 * Its files go to `Lanes/<name> <random>` in the base; for an agent that may not write there, in the first folder it may edit.
 * `Lane.folder` says which. A lane inside its base is no part of it: it's never compared, merged or claimed with it.
 */
export const LaneOpenRequest = v.object({
	name: v.pipe(NameSchema, v.regex(/^[^\\/:*?"<>|.][^\\/:*?"<>|]*$/)),
	base: VaultPathSchema,
	/**
	 * A hidden folder in the base to put it in, by its name: `<base>/.scratch/<name> <random>`. For an agent, one it was given and may
	 * edit (`forbidden` otherwise). An older server ignores it: `Lane.folder` says where the lane is.
	 */
	in: v.optional(v.pipe(NameSchema, v.regex(/^\.[^\\/]+$/)))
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
