/*
	──────────────────────────────
	   The chats at work in a folder
	──────────────────────────────
	Which chats use a joined folder, for the server to be told at each sign-in (`AgentSessionRequest.chats`), so that a file's
	person can see whom to ask about it. A label and never a right.

	Commands of several chats run at once, each a process of its own, and only one process signs in: the one that holds the
	folder's `Lock`. So each command leaves a file of its chat's in the state folder (`cameBy`) before it asks for anything, and
	whoever signs in reads them all (`atWork`). Two at once write two files, and what is written outlives a process that is killed.

	→ KEY: a chat is known from its first command here. What it changes on the disk before that can only be put down to those
	  known by then.
	→ KEY: nobody says when a chat is over. One is left out once it ran no command for `QUIET_MS`, and everything that was changed
	  while it was there is on the server (`allSent`): only then is nothing of it put down to somebody else.
*/
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chatId, chatName, LIMITS, type AgentChatSaid } from '@oxidian/protocol';
import type { Asked } from './args';
import { pastRemoval } from './control';
import { usage } from './failure';
import { stateDir, writeJson } from './state';

/**
 * Where a chat's own id is found, by the program it runs in: only what that program's makers say it sets for the commands it
 * runs, and never one that is a guess.
 * → NOTE: a program started by another one has both; the first here is then taken, though the inner one may be at work.
 */
const SET_BY_PROGRAMS: readonly { variable: string; asShown?: (id: string) => string }[] = [
	// Claude Code in Anthropic's cloud: the same for the whole session, whichever machine it is on. Its address there has it with
	// another start (code.claude.com/docs/en/cloud-environments, "Link output back to the session").
	{ variable: 'CLAUDE_CODE_REMOTE_SESSION_ID', asShown: (id) => id.replace(/^cse_/, 'session_') },
	// Claude Code: what `claude --resume` takes (code.claude.com/docs/en/env-vars).
	{ variable: 'CLAUDE_CODE_SESSION_ID' },
	// Codex: its thread (github.com/openai/codex, codex-rs/exec-server/README.md).
	{ variable: 'CODEX_THREAD_ID' },
	// GitHub Copilot CLI (github.com/github/copilot-cli, changelog.md).
	{ variable: 'COPILOT_AGENT_SESSION_ID' },
	// OpenCode tells its model of it, in what it says of its shell (github.com/anomalyco/opencode, tool/plugin/shell.ts).
	{ variable: 'OPENCODE_SESSION_ID' }
];

/**
 * @description The chat a command is run by: as `--chat` and `--chat-name` say, or as its program does.
 * @returns null when nothing says so: an id is never made up
 * @throws Failure `usage` for an option that says nothing
 */
export function chatOf(options: Asked['options'], env: Record<string, string | undefined> = process.env): AgentChatSaid | null {
	const { chat: asked, 'chat-name': called } = options;
	const id = typeof asked === 'string' ? chatId(asked) : idIn(env);
	if (asked !== undefined && !id) throw usage('--chat needs the chat\'s id: letters, digits, and . _ : -');
	if (typeof called !== 'string') return id ? { id } : null;
	const name = chatName(called);
	if (!name) throw usage('--chat-name needs a name in plain words.');
	if (!id) throw usage('--chat-name needs --chat <id> beside it: nothing here says which chat this is.');
	return { id, name };
}

function idIn(env: Record<string, string | undefined>): string | null {
	for (const { variable, asShown } of SET_BY_PROGRAMS) {
		const said = env[variable]?.trim();
		const id = said ? chatId(asShown?.(said) ?? said) : null;
		if (id) return id;
	}
	return null;
}

// ── Kept in the state folder ──

/** Without a command for this long a chat is taken to be over (once everything is sent). */
export const QUIET_MS = 4 * 3_600_000;
/** The file of whoever gave no id, and the one whose time says up to when everything here is known to be on the server. */
const NOBODY = 'nobody.json';
const SENT = 'sent';

const folderOf = (stateId: string): string => join(stateDir(stateId), 'chats');
/** (An id may hold what a file's name can't, and two may differ by their letters' case alone.) */
const fileOf = (chat: AgentChatSaid | null): string => (chat ? `${createHash('sha256').update(chat.id).digest('hex').slice(0, 32)}.json` : NOBODY);

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
/** What `work` answers, or undefined when the file or folder isn't there. */
async function ifThere<T>(work: () => Promise<T>): Promise<T | undefined> {
	try {
		return await pastRemoval(work);
	} catch (e) {
		if (codeOf(e) === 'ENOENT') return undefined;
		throw e;
	}
}

/** Sets a file's time. False: it isn't there. */
const touch = async (at: string, when: Date): Promise<boolean> => (await ifThere(async () => (await utimes(at, when, when), true))) ?? false;

/**
 * @description Notes that a chat (null: somebody who gave no id) runs a command in a joined folder. Called before anything is
 *   asked of whoever has the folder open, who then reads it.
 */
export async function cameBy(stateId: string, chat: AgentChatSaid | null, now = Date.now()): Promise<void> {
	try {
		await note(stateId, chat, now);
	} catch (e) {
		// RECOVER: it's a label: a full disk must not keep anyone from freeing it with `oxidian drop`.
		if (!codeOf(e)) throw e;
	}
}

async function note(stateId: string, chat: AgentChatSaid | null, now: number): Promise<void> {
	const at = join(folderOf(stateId), fileOf(chat));
	// Its name stays as it was unless it's given anew. In a file that is there only the time changes: nothing to tear.
	if (!chat?.name && (await touch(at, new Date(now)))) return;
	await mkdir(folderOf(stateId), { mode: 0o700 }).catch((e: unknown) => {
		if (codeOf(e) !== 'EEXIST') throw e;
	});
	// (One who says a name replaces; of several at once who say none, the first one's stays.)
	await writeJson(at, chat ?? {}, !chat?.name);
	await touch(at, new Date(now));
}

/** The chats at work in a folder, as a sign-in names them: the latest last. */
export interface AtWork {
	chats: AgentChatSaid[];
	unnamed: boolean;
}

interface Seen {
	file: string;
	at: number;
}

/** Everybody who ran a command here and isn't left out yet, the latest last. */
async function present(stateId: string): Promise<Seen[]> {
	const folder = folderOf(stateId);
	const timeOf = async (file: string) => (await ifThere(() => stat(join(folder, file))))?.mtimeMs;
	const names = ((await ifThere(() => readdir(folder))) ?? []).filter((name) => /^([0-9a-f]{32}|nobody)\.json$/.test(name));
	const sent = (await timeOf(SENT)) ?? 0;
	const seen = await Promise.all(names.map(async (file) => ({ file, at: (await timeOf(file)) ?? 0 })));
	return seen.filter((s) => s.at > sent - QUIET_MS).sort((a, b) => a.at - b.at || a.file.localeCompare(b.file));
}

/** Whom the next sign-in names. More than one may name: the rest are said to be there, as somebody. */
export async function atWork(stateId: string): Promise<AtWork> {
	const seen = await present(stateId);
	const named = seen.filter((s) => s.file !== NOBODY);
	const read = await Promise.all(named.slice(-LIMITS.agentChatsAtOnce).map((s) => readChat(join(folderOf(stateId), s.file))));
	const chats = read.filter((chat) => chat !== null);
	return { chats, unnamed: chats.length < seen.length };
}

/** A chat as its file says; null when it's gone, or was cut off by a power cut: somebody, then. */
async function readChat(at: string): Promise<AgentChatSaid | null> {
	const text = (await ifThere(() => readFile(at, 'utf8'))) ?? '';
	try {
		const { id, name } = JSON.parse(text) as Partial<AgentChatSaid>;
		return typeof id === 'string' ? { id, ...(typeof name === 'string' ? { name } : {}) } : null;
	} catch {
		return null;
	}
}

/** Whether somebody named may be left out once everything here is on the server (`allSent`). */
export const someQuiet = async (stateId: string, now = Date.now()): Promise<boolean> => (await present(stateId)).some((s) => s.at <= now - QUIET_MS);

/** Notes that everything changed here before `when` is on the server, and forgets those the server has forgotten too. */
export async function allSent(stateId: string, when: number): Promise<void> {
	const folder = folderOf(stateId);
	const at = join(folder, SENT);
	if (!(await touch(at, new Date(when)))) {
		await writeFile(at, '', { mode: 0o600 });
		await touch(at, new Date(when));
	}
	for (const name of await readdir(folder)) {
		const file = join(folder, name);
		const s = await ifThere(() => stat(file));
		if (name !== SENT && s && s.mtimeMs < when - LIMITS.agentForgetMs) await ifThere(() => unlink(file));
	}
}
